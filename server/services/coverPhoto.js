// server/services/coverPhoto.js  (Jason)
// Finds a photo of a trip's destination: the lead photo of its English Wikipedia
// article, which is a freely licensed image on Wikimedia Commons. No API key needed.
//
//   findCoverPhoto(place) -> { url, alt, photographer, photographer_url, page_url } or null
//
//   photographer      'Deensel · CC BY 2.0'   (author + licence, shown on the card)
//   photographer_url  the image's page on Wikimedia Commons (author, full licence)
//
// Never throws: no article, no usable photo, or Wikipedia down all give null,
// and the trip is created without a photo.
//
// How the article is chosen (place comes from services/places.js):
//   'Kyoto, Kyoto Prefecture, Japan' -> tries 'Kyoto, Kyoto Prefecture', 'Kyoto, Japan', 'Kyoto'
//   countries                        -> 'Tourism in Japan' first (the 'Japan' photo is the flag)
// An article only counts if it is not a disambiguation page and its coordinates are
// near the place, so 'Springfield' never gives a photo of the wrong Springfield.

const WIKI_API = 'https://en.wikipedia.org/w/api.php';
// Wikimedia asks API clients for a way to contact them; set WIKIMEDIA_CONTACT in .env
// (a repo URL or email) to be rate limited less. Without it a generic name is sent.
const USER_AGENT = `Orbit-trip-planner/1.0 (${process.env.WIKIMEDIA_CONTACT || 'student project'})`;
const TIMEOUT_MS = 5000;
const THUMB_WIDTH = 960; // a standard Wikimedia thumbnail size
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX = 500;

// How far (km) the article's coordinates may be from the place
const MAX_DISTANCE_KM = { city: 50, locality: 50, district: 50, county: 150, state: 600 };

// Lead images that are maps, flags or emblems rather than photos
const NOT_A_PHOTO = /\.svg$|(^|[_\s-])(map|locator|location|flag|coat_of_arms|seal|logo|emblem)([_\s.-]|$)/i;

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

async function wikiQuery(params) {
  const url = `${WIKI_API}?${new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', ...params })}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Wikipedia answered ${res.status}`);
  return res.json();
}

// Great-circle distance in km
function distanceKm(lat1, lon1, lat2, lon2) {
  const rad = (d) => (d * Math.PI) / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2
    + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

// Article titles to try, best first
function candidateTitles(place) {
  const parts = place.label.split(',').map((s) => s.trim()).filter(Boolean);
  const titles = [];
  if (place.kind === 'country') titles.push(`Tourism in ${place.name}`, place.name);
  else {
    if (parts[1]) titles.push(`${place.name}, ${parts[1]}`); // 'Springfield, Illinois'
    if (place.country) titles.push(`${place.name}, ${place.country}`);
    titles.push(place.name);
    // 'Tourism in Bali' for regions; never for towns ('Japan, Missouri' must not get Japan's photo)
    if (place.kind === 'state') titles.push(`Tourism in ${place.name}`);
  }
  return [...new Set(titles)];
}

// Is this article about our place, and does it have a real photo?
function usableArticle(page, place, title) {
  if (!page || page.missing || page.invalid) return false;
  if (page.pageprops && 'disambiguation' in page.pageprops) return false;
  if (!page.pageimage || NOT_A_PHOTO.test(page.pageimage)) return false;
  if (!page.thumbnail || typeof page.thumbnail.source !== 'string') return false;

  const coords = Array.isArray(page.coordinates) ? page.coordinates[0] : null;
  const limit = MAX_DISTANCE_KM[place.kind];

  // 'Tourism in X' articles and countries have no single point to compare
  if (place.kind === 'country' || (place.kind === 'state' && title.startsWith('Tourism in '))) return true;
  if (!coords || place.lat == null || place.lon == null) return false;
  return distanceKm(place.lat, place.lon, coords.lat, coords.lon) <= (limit || 50);
}

// '<a href="...">Deensel</a>' -> 'Deensel'
function plainText(html) {
  return String(html || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Author and licence of a Commons file
async function attribution(fileName) {
  const data = await wikiQuery({
    titles: `File:${fileName}`,
    prop: 'imageinfo',
    iiprop: 'extmetadata',
    iiextmetadatafilter: 'Artist|LicenseShortName',
  });
  const page = data.query && data.query.pages && data.query.pages[0];
  const meta = (page && page.imageinfo && page.imageinfo[0] && page.imageinfo[0].extmetadata) || {};
  return {
    artist: plainText(meta.Artist && meta.Artist.value).slice(0, 150),
    licence: plainText(meta.LicenseShortName && meta.LicenseShortName.value).slice(0, 60),
  };
}

// Looks up all candidate titles in ONE request (Wikipedia rate limits bursts),
// then returns the first usable article in our order of preference.
async function bestArticle(place) {
  const titles = candidateTitles(place);
  const data = await wikiQuery({
    titles: titles.join('|'),
    redirects: '1',
    prop: 'pageimages|pageprops|coordinates',
    piprop: 'thumbnail|name',
    pithumbsize: String(THUMB_WIDTH),
    ppprop: 'disambiguation',
    colimit: 'max',
  });
  const q = data.query || {};
  const pages = Array.isArray(q.pages) ? q.pages : [];
  // Wikipedia answers with the final title: follow 'Lisbon, Portugal' -> normalized -> redirect -> 'Lisbon'
  const follow = (list, title) => ((list || []).find((x) => x.from === title) || {}).to || title;

  for (const title of titles) {
    const finalTitle = follow(q.redirects, follow(q.normalized, title));
    const page = pages.find((p) => p.title === finalTitle);
    // 'Tourism in Bali' redirects to 'Tourism in Indonesia': a redirected tourism article is about somewhere else
    const redirected = finalTitle !== follow(q.normalized, title);
    if (title.startsWith('Tourism in ') && redirected) continue;
    if (usableArticle(page, place, title)) return page;
  }
  return null;
}

async function photoFromArticle(page, place) {
  const src = page.thumbnail.source.split('?')[0]; // drop Wikipedia's tracking parameters
  if (!src.startsWith('https://')) return null;

  const { artist, licence } = await attribution(page.pageimage);
  const filePage = `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(page.pageimage)}`;

  return {
    url: src.slice(0, 1000),
    alt: `Photo of ${place.name}`.slice(0, 255),
    photographer: [artist || 'Wikimedia Commons', licence].filter(Boolean).join(' · ').slice(0, 255),
    photographer_url: filePage.slice(0, 1000),
    page_url: filePage.slice(0, 1000),
  };
}

async function findCoverPhoto(place) {
  if (!place || !place.id || !place.name || !place.label) return null;

  const cached = cacheGet(place.id);
  if (cached !== undefined) return cached;

  try {
    const page = await bestArticle(place);
    const photo = page ? await photoFromArticle(page, place) : null;
    cacheSet(place.id, photo);
    return photo;
  } catch (err) {
    // Not cached: Wikipedia may be back next time
    console.warn(`Cover photo skipped: ${err.message}`);
  }
  return null;
}

module.exports = { findCoverPhoto, candidateTitles };
