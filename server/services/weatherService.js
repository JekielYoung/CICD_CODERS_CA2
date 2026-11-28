// Author: Pyae Phyo Maung ( Luis )
// Student ID: 2535128
// Class: DIT/2B/02

// server/services/weatherService.js
// Weather for a trip, from Open-Meteo (free, no API key).
//
// 1. Geocoding API turns the trip's destination text into latitude/longitude.
// 2. Days within the forecast window (today + 15 days) use the Forecast API.
// 3. Days further away use "typical" weather: the same calendar dates in the
//    last few years, averaged, from the Historical (archive) API.
//
// Every day in the result says which source it came from ("forecast" or "typical").
// Results are cached in memory so repeat page loads do not call Open-Meteo again.

const GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const ARCHIVE_URL = 'https://archive-api.open-meteo.com/v1/archive';

const FORECAST_DAYS = 16;   // Open-Meteo forecasts up to 16 days ahead (today + 15)
const MAX_TRIP_DAYS = 16;   // Only the first 16 days of a long trip are returned
const CLIMATE_YEARS = 3;    // How many past years make up "typical" weather
const TIMEOUT_MS = 8000;

const GEO_TTL_MS = 24 * 60 * 60 * 1000;     // Places do not move
const FORECAST_TTL_MS = 60 * 60 * 1000;     // Forecast refreshes hourly
const CLIMATE_TTL_MS = 24 * 60 * 60 * 1000; // Past weather never changes
const CACHE_MAX = 500;

// Errors the controller turns into HTTP responses
class WeatherError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'WeatherError';
    this.status = status;
  }
}

// ==========================================
// 1. SMALL IN-MEMORY CACHE
// ==========================================

const cache = new Map();

async function cached(key, ttlMs, load) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const value = await load();

  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value); // drop the oldest
  cache.set(key, { value, expires: Date.now() + ttlMs });
  return value;
}

function clearCache() {
  cache.clear();
}

// ==========================================
// 2. HTTP HELPER
// ==========================================

async function getJson(baseUrl, params) {
  const url = `${baseUrl}?${new URLSearchParams(params)}`;

  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    console.error('Open-Meteo request failed:', err.message);
    throw new WeatherError('Weather service is unavailable. Please try again later.', 502);
  }

  if (!response.ok) {
    console.error(`Open-Meteo answered ${response.status} for ${baseUrl}`);
    throw new WeatherError('Weather service is unavailable. Please try again later.', 502);
  }

  return response.json();
}

// ==========================================
// 3. DATE HELPERS (all dates are 'YYYY-MM-DD', handled in UTC)
// ==========================================

const toDate = (iso) => new Date(`${iso}T00:00:00Z`);
const toIso = (date) => date.toISOString().slice(0, 10);

function addDays(iso, days) {
  const date = toDate(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return toIso(date);
}

function daysBetween(fromIso, toIsoDate) {
  return Math.round((toDate(toIsoDate) - toDate(fromIso)) / 86400000);
}

function dateRange(startIso, endIso) {
  const days = [];
  for (let d = startIso; d <= endIso; d = addDays(d, 1)) days.push(d);
  return days;
}

const isLeapYear = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

// Same calendar day, `years` earlier. 29 Feb becomes 28 Feb in non-leap years.
function shiftYears(iso, years) {
  const year = Number(iso.slice(0, 4)) - years;
  let monthDay = iso.slice(5);
  if (monthDay === '02-29' && !isLeapYear(year)) monthDay = '02-28';
  return `${year}-${monthDay}`;
}

// "Mon 14", matching the labels the packing page already shows
const dayLabel = (iso) =>
  toDate(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });

// ==========================================
// 4. WEATHER CODES (WMO) TO TEXT
// ==========================================

function describeCode(code) {
  if (code === 0) return 'Clear';
  if (code <= 2) return 'Partly cloudy';
  if (code === 3) return 'Cloudy';
  if (code <= 48) return 'Fog';
  if (code <= 57) return 'Drizzle';
  if (code <= 67) return 'Rain';
  if (code <= 77) return 'Snow';
  if (code <= 82) return 'Showers';
  if (code <= 86) return 'Snow showers';
  if (code <= 99) return 'Thunderstorm';
  return 'Unknown';
}

// Typical weather has no single code, so describe it from rain and temperature
function describeTypical(precipMm, tempMax) {
  if (precipMm >= 1 && tempMax <= 1) return 'Snow likely';
  if (precipMm >= 5) return 'Often wet';
  if (precipMm >= 1) return 'Showers possible';
  return 'Mostly dry';
}

const round = (n) => Math.round(n);
const tempText = (min, max) => `${round(min)}–${round(max)}°C`;
const average = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;

// ==========================================
// 5. GEOCODING
// ==========================================

// "Paris, France" -> searches "Paris", prefers a result in France.
async function geocode(destination) {
  const text = String(destination || '').trim();
  if (text.length < 2) throw new WeatherError('Trip destination is too short to look up.', 422);

  return cached(`geo:${text.toLowerCase()}`, GEO_TTL_MS, async () => {
    const [place, ...rest] = text.split(',').map((part) => part.trim()).filter(Boolean);
    const hint = rest.join(' ').toLowerCase();

    const search = async (name) => {
      if (!name || name.length < 2) return [];
      const data = await getJson(GEOCODE_URL, { name, count: 10, language: 'en', format: 'json' });
      return data.results || [];
    };

    let results = await search(place);
    if (results.length === 0 && place !== text) results = await search(text);

    if (results.length === 0) {
      throw new WeatherError(`Could not find "${text}" to look up the weather.`, 404);
    }

    const matchesHint = (r) =>
      [r.country, r.country_code, r.admin1]
        .filter(Boolean)
        .some((value) => hint.includes(value.toLowerCase()) || value.toLowerCase().includes(hint));

    const best = (hint && results.find(matchesHint)) || results[0];

    return {
      name: best.name,
      country: best.country || null,
      latitude: best.latitude,
      longitude: best.longitude,
      timezone: best.timezone || 'auto',
    };
  });
}

// ==========================================
// 6. FORECAST (next 16 days)
// ==========================================

async function forecastDays(place, startIso, endIso) {
  const key = `fc:${place.latitude},${place.longitude}:${startIso}:${endIso}`;

  const data = await cached(key, FORECAST_TTL_MS, () =>
    getJson(FORECAST_URL, {
      latitude: place.latitude,
      longitude: place.longitude,
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max',
      timezone: place.timezone,
      start_date: startIso,
      end_date: endIso,
    })
  );

  const daily = data.daily || {};

  return (daily.time || []).map((date, i) => {
    const min = daily.temperature_2m_min[i];
    const max = daily.temperature_2m_max[i];
    const code = daily.weather_code[i];

    return {
      date,
      label: dayLabel(date),
      source: 'forecast',
      tempMin: min,
      tempMax: max,
      temp: tempText(min, max),
      summary: describeCode(code),
      weatherCode: code,
      precipMm: daily.precipitation_sum[i],
      precipChance: daily.precipitation_probability_max?.[i] ?? null,
    };
  });
}

// ==========================================
// 7. TYPICAL CLIMATE (beyond 16 days)
// ==========================================

// Fetches the same dates in each of the last CLIMATE_YEARS years and averages them.
async function typicalDays(place, dates) {
  const startIso = dates[0];
  const endIso = dates[dates.length - 1];

  const years = Array.from({ length: CLIMATE_YEARS }, (_, i) => i + 1);

  const perYear = await Promise.all(
    years.map((back) => {
      const from = shiftYears(startIso, back);
      const to = shiftYears(endIso, back);
      const key = `cl:${place.latitude},${place.longitude}:${from}:${to}`;

      return cached(key, CLIMATE_TTL_MS, () =>
        getJson(ARCHIVE_URL, {
          latitude: place.latitude,
          longitude: place.longitude,
          daily: 'temperature_2m_max,temperature_2m_min,precipitation_sum',
          timezone: place.timezone,
          start_date: from,
          end_date: to,
        })
      ).then((data) => ({ back, daily: data.daily || {} }));
    })
  );

  return dates.map((date) => {
    const samples = [];

    for (const { back, daily } of perYear) {
      const i = (daily.time || []).indexOf(shiftYears(date, back));
      const max = daily.temperature_2m_max?.[i];
      const min = daily.temperature_2m_min?.[i];
      if (i === -1 || max == null || min == null) continue;
      samples.push({ max, min, precip: daily.precipitation_sum?.[i] ?? 0 });
    }

    if (samples.length === 0) {
      return { date, label: dayLabel(date), source: 'typical', temp: 'n/a', summary: 'No data' };
    }

    const min = average(samples.map((s) => s.min));
    const max = average(samples.map((s) => s.max));
    const precip = average(samples.map((s) => s.precip));
    const wetYears = samples.filter((s) => s.precip >= 1).length;

    return {
      date,
      label: dayLabel(date),
      source: 'typical',
      tempMin: Math.round(min * 10) / 10,
      tempMax: Math.round(max * 10) / 10,
      temp: tempText(min, max),
      summary: describeTypical(precip, max),
      weatherCode: null,
      precipMm: Math.round(precip * 10) / 10,
      precipChance: Math.round((wetYears / samples.length) * 100),
    };
  });
}

// ==========================================
// 8. PUBLIC: WEATHER FOR A TRIP
// ==========================================

// trip: { destination, start_date, end_date } as returned by the trip model
// today: optional 'YYYY-MM-DD' (defaults to today in the destination's timezone)
async function getTripWeather(trip, today) {
  const place = await geocode(trip.destination);
  const zone = place.timezone === 'auto' ? 'UTC' : place.timezone;
  today = today || new Date().toLocaleDateString('en-CA', { timeZone: zone });

  // Long trips: only the first MAX_TRIP_DAYS days
  const lastDay = addDays(trip.start_date, MAX_TRIP_DAYS - 1);
  const dates = dateRange(trip.start_date, trip.end_date < lastDay ? trip.end_date : lastDay);

  // Dates from today up to today + 15 use the forecast; everything else uses typical weather
  const forecastEnd = addDays(today, FORECAST_DAYS - 1);
  const inForecast = (d) => d >= today && d <= forecastEnd;

  const forecastDates = dates.filter(inForecast);
  const typicalDates = dates.filter((d) => !inForecast(d));

  const [forecast, typical] = await Promise.all([
    forecastDates.length
      ? forecastDays(place, forecastDates[0], forecastDates[forecastDates.length - 1])
      : [],
    typicalDates.length ? typicalDays(place, typicalDates) : [],
  ]);

  const days = [...forecast, ...typical].sort((a, b) => a.date.localeCompare(b.date));

  let source;
  if (typical.length === 0) source = 'forecast';
  else if (forecast.length === 0) source = 'typical';
  else source = 'mixed';

  const where = place.country ? `${place.name}, ${place.country}` : place.name;
  const daysAway = daysBetween(today, trip.start_date);

  let note;
  if (source === 'forecast') {
    note = `Live forecast for ${where}.`;
  } else if (source === 'mixed') {
    note = `Live forecast for ${where} where available. Later days show typical weather from the last ${CLIMATE_YEARS} years.`;
  } else if (daysAway > 0) {
    note = `Your trip is ${daysAway} days away, so this is typical weather for ${where} from the last ${CLIMATE_YEARS} years. A live forecast appears about ${FORECAST_DAYS - 1} days before departure.`;
  } else {
    note = `Typical weather for ${where} from the last ${CLIMATE_YEARS} years.`;
  }

  return {
    location: place,
    source,
    note,
    truncated: dates[dates.length - 1] !== trip.end_date,
    days,
  };
}

module.exports = {
  getTripWeather,
  WeatherError,
  clearCache,
  // Exported for unit tests
  _internal: { shiftYears, describeCode, describeTypical, dayLabel, dateRange },
};
