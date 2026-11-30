// Author: Pyae Phyo Maung ( Luis )
// Student ID: 2535128
// Class: DIT/2B/02

// tests/api/weather.test.js
// Unit tests for server/services/weatherService.js.
// fetch is mocked, so these never call Open-Meteo and need no database.

const weather = require('../../server/services/weatherService');

const TODAY = '2026-01-10';
const PARIS = {
  name: 'Paris', country: 'France', country_code: 'FR',
  latitude: 48.85, longitude: 2.35, timezone: 'Europe/Paris',
};

// Answers each Open-Meteo URL with fake data for exactly the dates asked for
function mockOpenMeteo({ places = [PARIS] } = {}) {
  global.fetch = jest.fn(async (url) => {
    const u = new URL(url);
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });

    if (u.hostname.startsWith('geocoding')) return ok({ results: places });

    const days = [];
    for (let d = u.searchParams.get('start_date'); d <= u.searchParams.get('end_date');) {
      days.push(d);
      const next = new Date(`${d}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      d = next.toISOString().slice(0, 10);
    }

    return ok({
      daily: {
        time: days,
        weather_code: days.map(() => 61),
        temperature_2m_min: days.map(() => 2),
        temperature_2m_max: days.map(() => 8),
        precipitation_sum: days.map(() => 6),
        precipitation_probability_max: days.map(() => 80),
      },
    });
  });
}

const calls = (host) => global.fetch.mock.calls.filter(([url]) => new URL(url).hostname.startsWith(host));

beforeEach(() => {
  weather.clearCache();
  mockOpenMeteo();
});

test('WTH-01 trip within 16 days uses the live forecast', async () => {
  const r = await weather.getTripWeather(
    { destination: 'Paris, France', start_date: '2026-01-12', end_date: '2026-01-14' }, TODAY);

  expect(r.source).toBe('forecast');
  expect(r.days).toHaveLength(3);
  expect(r.days[0]).toMatchObject({ date: '2026-01-12', label: 'Mon 12', temp: '2–8°C', summary: 'Rain', source: 'forecast' });
  expect(calls('archive')).toHaveLength(0);
});

test('WTH-02 trip beyond 16 days uses typical weather from past years', async () => {
  const r = await weather.getTripWeather(
    { destination: 'Paris', start_date: '2026-03-01', end_date: '2026-03-02' }, TODAY);

  expect(r.source).toBe('typical');
  expect(r.days.every((d) => d.source === 'typical')).toBe(true);
  expect(r.days[0]).toMatchObject({ temp: '2–8°C', summary: 'Often wet', precipChance: 100 });
  expect(calls('api.open-meteo')).toHaveLength(0);
  expect(calls('archive')).toHaveLength(3); // one per past year
});

test('WTH-03 trip crossing the 16-day limit mixes forecast and typical days', async () => {
  const r = await weather.getTripWeather(
    { destination: 'Paris', start_date: '2026-01-24', end_date: '2026-01-27' }, TODAY);

  expect(r.source).toBe('mixed');
  expect(r.days.map((d) => d.source)).toEqual(['forecast', 'forecast', 'typical', 'typical']);
});

test('WTH-04 long trips are capped at 16 days', async () => {
  const r = await weather.getTripWeather(
    { destination: 'Paris', start_date: '2026-01-10', end_date: '2026-02-20' }, TODAY);

  expect(r.days).toHaveLength(16);
  expect(r.truncated).toBe(true);
});

test('WTH-05 country after a comma picks the matching place', async () => {
  mockOpenMeteo({
    places: [
      { ...PARIS, name: 'Paris', country: 'United States', country_code: 'US', admin1: 'Texas' },
      PARIS,
    ],
  });

  const r = await weather.getTripWeather(
    { destination: 'Paris, France', start_date: '2026-01-12', end_date: '2026-01-12' }, TODAY);

  expect(r.location.country).toBe('France');
});

test('WTH-06 unknown destination gives a 404 WeatherError', async () => {
  mockOpenMeteo({ places: [] });

  await expect(weather.getTripWeather(
    { destination: 'Nowhereville', start_date: '2026-01-12', end_date: '2026-01-12' }, TODAY))
    .rejects.toMatchObject({ name: 'WeatherError', status: 404 });
});

test('WTH-07 Open-Meteo being down gives a 502 WeatherError', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }));
  jest.spyOn(console, 'error').mockImplementation(() => {});

  await expect(weather.getTripWeather(
    { destination: 'Paris', start_date: '2026-01-12', end_date: '2026-01-12' }, TODAY))
    .rejects.toMatchObject({ status: 502 });
});

test('WTH-08 29 February maps to 28 February in non-leap years', () => {
  expect(weather._internal.shiftYears('2028-02-29', 1)).toBe('2027-02-28');
  expect(weather._internal.shiftYears('2028-02-29', 4)).toBe('2024-02-29');
});
