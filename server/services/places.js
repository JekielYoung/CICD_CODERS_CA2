// server/services/places.js  (Jason)
// Destination search and checking, using Photon (https://photon.komoot.io),
// a free OpenStreetMap geocoder that needs no API key.
//
//   searchPlaces(q, limit)  -> [{ id, label, name, kind, country, country_code, lat, lon }]
//   verifyPlace(id, label)  -> the same place object, or null when it is not a real place
//   PlacesUnavailableError  -> thrown when Photon cannot be reached (the route answers 503)
//
// id is the OpenStreetMap type + id, e.g. 'R357794' for Kyoto. It never changes for a place,
// so the server can look a place up again instead of trusting what the browser sent.
//
// Photon's public server asks for modest use, so answers are cached for an hour
// and /api/places is rate limited per user.

const PHOTON_URL = (process.env.PHOTON_URL || 'https://photon.komoot.io').replace(/\/+$/, '');
const USER_AGENT = 'Orbit-trip-planner/1.0 (student project)';
const TIMEOUT_MS = 5000;

// Towns, cities, regions and countries only: no streets or buildings
const LAYERS = ['city', 'locality', 'district', 'county', 'state', 'country'];

const CACHE_TTL_MS = 60 * 60 * 1000;
const CACHE_MAX = 2000; // search answers + places by id
const ID_RE = /^[NWR]\d{1,18}$/;

class PlacesUnavailableError extends Error {
  constructor(message = 'The place search service is unavailable.') {
    super(message);
    this.name = 'PlacesUnavailableError';
  }
}

// ---------- small cache (oldest entry goes first when full) ----------

const cache = new Map();

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (hit.expires < Date.now()) {
    cache.delete(key);
    return undefined;
  }
  return hit.value;
}

function cacheSet(key, value) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { value, expires: Date.now() + CACHE_TTL_MS });
}

// ---------- Photon ----------

// One Photon feature -> our place object, or null if it lacks what we need
function toPlace(feature) {
  const p = feature && feature.properties;
  const coords = feature && feature.geometry && feature.geometry.coordinates;
  if (!p || !p.osm_type || p.osm_id == null || !p.name) return null;

  const id = `${p.osm_type}${p.osm_id}`;
  if (!ID_RE.test(id)) return null;

  // 'Kyoto, Kyoto Prefecture, Japan'. Skips parts that repeat (a country's own name, etc.)
  const parts = [];
  [p.name, p.city, p.state, p.country].forEach((part) => {
    if (typeof part === 'string' && part.trim() && !parts.includes(part.trim())) parts.push(part.trim());
  });

  const [lon, lat] = Array.isArray(coords) ? coords.map(Number) : [];
  const validCoords = Number.isFinite(lat) && Number.isFinite(lon)
    && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

  return {
    id,
    label: parts.join(', ').slice(0, 255),
    name: p.name.slice(0, 255),
    kind: LAYERS.includes(p.type) ? p.type : null, // city, state, country... (shown in the list)
    country: typeof p.country === 'string' ? p.country : null,
    country_code: /^[A-Za-z]{2}$/.test(p.countrycode || '') ? p.countrycode.toUpperCase() : null,
    lat: validCoords ? Number(lat.toFixed(6)) : null,
    lon: validCoords ? Number(lon.toFixed(6)) : null,
  };
}

async function searchPlaces(q, limit = 6) {
  const query = String(q || '').trim();
  if (query.length < 2) return [];
  const max = Math.min(Math.max(Number(limit) || 6, 1), 10);

  const key = `${max}|${query.toLowerCase()}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  const params = new URLSearchParams({ q: query, limit: String(max), lang: 'en' });
  LAYERS.forEach((layer) => params.append('layer', layer));

  let res;
  try {
    res = await fetch(`${PHOTON_URL}/api/?${params}`, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new PlacesUnavailableError(`Photon request failed: ${err.message}`);
  }
  if (!res.ok) throw new PlacesUnavailableError(`Photon answered ${res.status}`);

  let data;
  try {
    data = await res.json();
  } catch {
    throw new PlacesUnavailableError('Photon sent a response that is not JSON');
  }

  // Same place can come back twice (e.g. as city and as county): keep the first
  const seen = new Set();
  const places = (Array.isArray(data.features) ? data.features : [])
    .map(toPlace)
    .filter((place) => place && !seen.has(place.id) && seen.add(place.id));

  cacheSet(key, places);
  places.forEach((place) => cacheSet(`id|${place.id}`, place));
  return places;
}

// Checks that id is a real place.
// Usually the user picked it from a search this server ran in the last hour, so it is
// already cached by id and Photon is not asked again. Otherwise it searches again and
// looks for the same id: the full label first, then just the place name
// (in case Photon ranks it lower).
async function verifyPlace(id, label) {
  if (typeof id !== 'string' || !ID_RE.test(id)) return null;
  if (typeof label !== 'string' || !label.trim() || label.length > 255) return null;

  const known = cacheGet(`id|${id}`);
  if (known) return known;

  const name = label.split(',')[0].trim();
  const queries = [label.trim()];
  if (name && name !== label.trim()) queries.push(name);

  for (const query of queries) {
    const match = (await searchPlaces(query, 10)).find((place) => place.id === id);
    if (match) return match;
  }
  return null;
}

module.exports = { searchPlaces, verifyPlace, PlacesUnavailableError, toPlace };
