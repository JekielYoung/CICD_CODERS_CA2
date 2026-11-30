// Author: Jekiel Young
// Student ID: 2542656
// Class: DIT/2B/02

// Tests the trip and activity APIs using Jest, Supertest and a separate PostgreSQL database.
// Covers all thirteen trip routes: trip CRUD, destination verification, cover photos, weather,
// invitations, activity CRUD, itinerary insights and access permissions. External HTTP responses are simulated.
// Load the test configuration before importing the app so requests use the test database.

require('dotenv').config();
process.env.NODE_ENV = 'test';
if (!process.env.TEST_DATABASE_URL) throw new Error('Set TEST_DATABASE_URL in .env first.');

// Reject a test URL that points to the same database as the application.
if (process.env.TEST_DATABASE_URL === process.env.DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must not be the development database.');
}
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || 'test-only-secret';
// Keep password hashing fast and avoid login throttling during repeated test requests.
process.env.BCRYPT_ROUNDS = '4';
process.env.LOGIN_RATE_MAX = '1000';

// Use a fixed Photon host so the fixtures cannot accidentally call a real service.
process.env.PHOTON_URL = 'https://photon.orbit-test.example';
const request = require('supertest');
const app = require('../../server/app');
const db = require('../../server/db');
const { randomUUID } = require('crypto');
const weatherService = require('../../server/services/weatherService');
// These fictional OSM IDs and sample responses exercise the real Photon and Wikimedia
// service code without relying on the internet or the current state of either service.

const places = {
  Tokyo: { id: 101, name: 'Tokyo', lat: 35.6762, lon: 139.6503 },
  Osaka: { id: 102, name: 'Osaka', lat: 34.6937, lon: 135.5023 },
  Kyoto: { id: 103, name: 'Kyoto', lat: 35.0116, lon: 135.7681 }
};
const coverUrl = 'https://upload.wikimedia.org/example/Tokyo.jpg';
const commonsUrl = 'https://commons.wikimedia.org/wiki/File:Tokyo.jpg';
const ok = body => ({ ok: true, status: 200, json: async () => body });
const unavailable = () => ({ ok: false, status: 503 });

// Return realistic service responses, including missing photos and service outages.
// The real services still validate IDs, select photos and format metadata.
async function externalResponse(url) {
  const u = new URL(url);
  if (u.hostname === 'photon.orbit-test.example') {
    const query = u.searchParams.get('q') || '';
    if (query === 'Unavailable destination') return unavailable();
    const place = places[query.split(',')[0].trim()];
    return ok({ features: place ? [{
      properties: { osm_type: 'R', osm_id: place.id, name: place.name,
        country: 'Japan', countrycode: 'JP', type: 'city' },
      geometry: { coordinates: [place.lon, place.lat] }
    }] : [] });
  }
  if (u.hostname === 'en.wikipedia.org') {
    const titles = u.searchParams.get('titles') || '';
    if (titles.includes('Kyoto')) return unavailable();
    if (u.searchParams.get('prop') === 'imageinfo') {
      return ok({ query: { pages: [{ imageinfo: [{ extmetadata: {
        Artist: { value: 'Sample Photographer' }, LicenseShortName: { value: 'CC BY 4.0' }
      } }] }] } });
    }
    if (titles.includes('Tokyo')) {
      return ok({ query: { pages: [{ title: 'Tokyo', pageimage: 'Tokyo.jpg',
        thumbnail: { source: coverUrl }, coordinates: [{ lat: places.Tokyo.lat, lon: places.Tokyo.lon }] }] } });
    }
    // Osaka has no usable article image, so its trip should keep a grey cover.
    return ok({ query: { pages: [] } });
  }
  throw new Error(`Unexpected external request: ${u.hostname}`);
}

// Track the accounts created by this suite so cleanup leaves other test data alone.
const emails = [];
const ROOT = '/api/trips';
// Use a valid integer ID that is expected not to exist for missing-record tests.
const UNKNOWN = 2147483647;
// Reuse a valid five-day trip and activity; individual tests override only the fields under test.
const tripBody = { title: 'Japan trip', destination: 'Tokyo', destination_place_id: 'R101', start_date: '2026-12-01', end_date: '2026-12-05', travelers: 2 };
const activityBody = { title: 'Visit museum', activity_date: '2026-12-02', start_time: '09:00', end_time: '10:00', location: 'Tokyo', notes: 'Bring tickets' };
const auth = user => ({ Authorization: `Bearer ${user.token}` });
// Send real API requests with optional authentication and JSON data, including unauthenticated requests.
const call = (method, path, user, body) => {
  let req = request(app)[method](path);
  if (user) req = req.set(auth(user));
  if (body !== undefined) req = req.send(body);
  return req;
};

let owner, member, outsider, tripId, otherTripId;
const tripUrl = () => `${ROOT}/${tripId}`;
const activities = () => `${tripUrl()}/activities`;
const item = id => `${activities()}/${id}`;

// Register a unique account and return its token for subsequent authenticated requests.
async function makeUser(label) {
  // Keep descriptive test names without putting spaces in their email addresses.
  const emailLabel = label.trim().toLowerCase().replace(/\s+/g, '-');
  const email = `${emailLabel}-${randomUUID()}@orbit-trips-test.example`;
  const res = await request(app).post('/api/auth/register').send({ name: label, email, password: 'Passw0rdTest' });
  expect({ status: res.status, error: res.body.error }).toEqual({ status: 201, error: undefined });
  emails.push(email);
  return { ...res.body.user, token: res.body.token };
}

// Create a trip through the API so ownership and membership are set up as in the real app.
async function makeTrip(user) {
  const res = await call('post', ROOT, user, tripBody);
  expect({ status: res.status, error: res.body.error }).toEqual({ status: 201, error: undefined });
  return res.body.trip_id;
}

// Create an activity with valid defaults, allowing tests to choose a different date, user or trip.
async function makeActivity(user = owner, body = {}, url = activities()) {
  const res = await call('post', url, user, { ...activityBody, ...body });
  expect(res.status).toBe(201);
  return res.body.activity_id;
}

let safeDb = false;
// Verify the database name before creating the owner, invited member and unrelated user.
beforeAll(async () => {
  const { rows } = await db.query('SELECT current_database() AS name');
  if (!/test/i.test(rows[0].name)) throw new Error('Use a separate test database.');
  safeDb = true;
  owner = await makeUser('Owner');
  member = await makeUser('Member');
  outsider = await makeUser('Outsider');
});

// Give each test fresh trips and invite the member only to the owner’s trip.
beforeEach(async () => {
  // Simulate external HTTP calls before creating the trips used by each test.
  jest.spyOn(global, 'fetch').mockImplementation(externalResponse);
  tripId = await makeTrip(owner);
  otherTripId = await makeTrip(outsider);
  expect((await call('post', `${tripUrl()}/members`, owner, { email: member.email })).status).toBe(201);
});

// Remove trips belonging to these test accounts so one test cannot affect the next.
afterEach(async () => {
  try {
    if (safeDb && owner && outsider) await db.query('DELETE FROM trip WHERE user_id = ANY($1::int[])', [[owner.id, outsider.id]]);
  } finally {
    jest.restoreAllMocks();
  }
});

// Delete the registered test accounts and close the database connection when the suite finishes.
afterAll(async () => {
  try { if (safeDb && emails.length) await db.query('DELETE FROM app_user WHERE email = ANY($1::text[])', [emails]); }
  finally { await db.end(); }
});

// Check that the homepage only receives trips the current user owns or has joined.
describe('GET /api/trips', () => {
  test('returns only trips owned by or shared with the authenticated user', async () => {
    for (const user of [owner, member, outsider]) {
      const res = await call('get', ROOT, user);
      expect(res.status).toBe(200);
      expect(res.body.trips.map(t => t.trip_id)).toEqual([user === outsider ? otherTripId : tripId]);
    }
  });
  test('returns an empty list for a new user', async () => {
    const user = await makeUser('No trips');
    const res = await call('get', ROOT, user);
    expect(res.status).toBe(200);
    expect(res.body.trips).toEqual([]);
  });
});

// Check trip creation, default values, owner membership and rejected form inputs.
describe('POST /api/trips', () => {
  test('creates a trip with verified destination, trimmed title, default travelers and owner membership', async () => {
    const res = await call('post', ROOT, owner, { ...tripBody, title: '  Holiday  ', destination: '  Untrusted browser label  ', travelers: undefined });
    expect(res.status).toBe(201);
    const detail = await call('get', `${ROOT}/${res.body.trip_id}`, owner);
    expect(detail.status).toBe(200);
    // Persist the canonical place from Photon instead of the browser-supplied destination label.
    expect(detail.body.trip).toMatchObject({ title: 'Holiday', destination: 'Tokyo, Japan',
      traveler_count: 1, user_id: owner.id, destination_place_id: 'R101',
      destination_country_code: 'JP', destination_lat: 35.6762, destination_lon: 139.6503,
      cover_url: coverUrl, cover_alt: 'Photo of Tokyo',
      cover_photographer: 'Sample Photographer · CC BY 4.0',
      cover_photographer_url: commonsUrl, cover_page_url: commonsUrl });
    expect(detail.body.members).toEqual(expect.arrayContaining([expect.objectContaining({ user_id: owner.id, role: 'Owner' })]));
  });
  test.each([
    ['empty title', { title: '' }], ['long title', { title: 'a'.repeat(256) }],
    ['missing destination', { destination: undefined }], ['long destination', { destination: 'a'.repeat(256) }],
    ['missing place ID', { destination_place_id: undefined }],
    ['malformed place ID', { destination_place_id: 'invalid' }],
    ['unknown place ID', { destination_place_id: 'R999' }],
    ['invalid start date', { start_date: '2026-02-30' }], ['invalid end date', { end_date: 'bad' }],
    ['reversed dates', { end_date: '2026-11-30' }], ['zero travelers', { travelers: 0 }],
    ['too many travelers', { travelers: 101 }], ['fractional travelers', { travelers: 1.5 }],
    ['non-text description', { description: 12 }]
  ])('rejects %s', async (_, changes) => {
    expect((await call('post', ROOT, owner, { ...tripBody, ...changes })).status).toBe(400);
  });
});

// Ensure external service failures are handled according to the new trip creation contract.
describe('POST /api/trips — destination and cover services', () => {
  test('returns 503 when Photon cannot verify an uncached destination and does not create a trip', async () => {
    const res = await call('post', ROOT, owner, { ...tripBody,
      destination: 'Unavailable destination', destination_place_id: 'R104' });
    expect(res.status).toBe(503);
    const list = await call('get', ROOT, owner);
    expect(list.body.trips.map(t => t.trip_id)).toEqual([tripId]);
  });
  test.each([['Osaka', 'R102'], ['Kyoto', 'R103']])(
    'creates a trip without a cover when %s has no photo or Wikipedia is down', async (destination, id) => {
      const res = await call('post', ROOT, owner, { ...tripBody, destination, destination_place_id: id });
      expect(res.status).toBe(201);
      const detail = await call('get', `${ROOT}/${res.body.trip_id}`, owner);
      expect(detail.status).toBe(200);
      expect(detail.body.trip).toMatchObject({ destination: `${destination}, Japan`,
        destination_place_id: id, cover_url: null, cover_alt: null,
        cover_photographer: null, cover_photographer_url: null, cover_page_url: null });
    }
  );
  test('legacy trips without destination metadata remain accessible', async () => {
    // Simulate a trip created before the new nullable columns were introduced.
    await db.query(`UPDATE public.trip SET destination_place_id=NULL, destination_country_code=NULL,
      destination_lat=NULL, destination_lon=NULL, cover_url=NULL, cover_alt=NULL,
      cover_photographer=NULL, cover_photographer_url=NULL, cover_page_url=NULL WHERE trip_id=$1`, [tripId]);
    const detail = await call('get', tripUrl(), owner);
    expect(detail.status).toBe(200);
    expect(detail.body.trip).toMatchObject({ destination_place_id: null, destination_lat: null, cover_url: null });
    const list = await call('get', ROOT, owner);
    expect(list.body.trips).toEqual([expect.objectContaining({ trip_id: tripId, cover_url: null })]);
  });
});

// Test the weather route and its access/error handling. The weather service's own
// calculations are outside the scope of this route integration suite.
describe('GET /api/trips/:tripId/weather', () => {
  test('owner and member receive weather for the saved trip', async () => {
    const forecast = { source: 'forecast', days: [{ date: '2026-12-01', summary: 'Rain' }] };
    const service = jest.spyOn(weatherService, 'getTripWeather').mockResolvedValue(forecast);
    for (const user of [owner, member]) {
      const res = await call('get', `${tripUrl()}/weather`, user);
      expect(res.status).toBe(200);
      expect(res.body).toEqual(forecast);
    }
    expect(service).toHaveBeenCalledTimes(2);
    expect(service).toHaveBeenCalledWith(expect.objectContaining({ trip_id: tripId,
      destination: 'Tokyo, Japan', start_date: tripBody.start_date, end_date: tripBody.end_date }));
  });
  test.each([404, 502])('passes through weather service error %s', async status => {
    jest.spyOn(weatherService, 'getTripWeather').mockRejectedValue(new weatherService.WeatherError('Weather unavailable', status));
    const res = await call('get', `${tripUrl()}/weather`, owner);
    expect(res.status).toBe(status);
    expect(res.body.error).toBe('Weather unavailable');
  });
});

// Check that both the owner and invited member can view trip details and the member list.
describe('GET /api/trips/:tripId', () => {
  test('owner and member can see trip details and members', async () => {
    for (const user of [owner, member]) {
      const res = await call('get', tripUrl(), user);
      expect(res.status).toBe(200);
      expect(res.body.trip.trip_id).toBe(tripId);
      expect(res.body.members).toEqual(expect.arrayContaining([
        expect.objectContaining({ user_id: owner.id, role: 'Owner' }),
        expect.objectContaining({ user_id: member.id, role: 'Member' })
      ]));
    }
  });
});

// Check that only the owner can extend the itinerary and use the new final day.
describe('POST /api/trips/:tripId/extend-day', () => {
  test('owner extends the end date by exactly one day and can add an activity there', async () => {
    const res = await call('post', `${tripUrl()}/extend-day`, owner);
    expect(res.status).toBe(200);
    expect(res.body.end_date).toBe('2026-12-06');
    expect((await call('get', tripUrl(), owner)).body.trip.end_date).toBe('2026-12-06');
    await makeActivity(owner, { activity_date: '2026-12-06' });
  });
  test('member cannot extend the trip', async () => {
    expect((await call('post', `${tripUrl()}/extend-day`, member)).status).toBe(403);
    expect((await call('get', tripUrl(), owner)).body.trip.end_date).toBe(tripBody.end_date);
  });
});

// Check invitations, email normalization, duplicate membership and owner-only permissions.
describe('POST /api/trips/:tripId/members', () => {
  test('owner adds a registered user by normalized email and user gains access', async () => {
    const res = await call('post', `${tripUrl()}/members`, owner, { email: ` ${outsider.email.toUpperCase()} ` });
    expect(res.status).toBe(201);
    expect((await call('get', tripUrl(), outsider)).status).toBe(200);
  });
  test.each([['duplicate member', () => member.email, 409], ['owner already a member', () => owner.email, 409], ['invalid email', () => 'bad', 400], ['unknown email', () => `${randomUUID()}@example.com`, 404]])('rejects %s', async (_, email, status) => {
    expect((await call('post', `${tripUrl()}/members`, owner, { email: email() })).status).toBe(status);
  });
  test('member cannot invite another user', async () => {
    expect((await call('post', `${tripUrl()}/members`, member, { email: outsider.email })).status).toBe(403);
  });
});

// Check empty itineraries, trip isolation and the order used to display activities.
describe('GET /api/trips/:tripId/activities', () => {
  test('returns an empty array for a new trip', async () => {
    const res = await call('get', activities(), owner);
    expect(res.status).toBe(200);
    expect(res.body.activities).toEqual([]);
  });
  test('returns only activities in this trip, sorted by day and display order', async () => {
    const late = await makeActivity(owner, { activity_date: '2026-12-04' });
    const first = await makeActivity(owner, { activity_date: '2026-12-01' });
    const second = await makeActivity(member, { activity_date: '2026-12-01' });
    await makeActivity(outsider, {}, `${ROOT}/${otherTripId}/activities`);
    const res = await call('get', activities(), member);
    expect(res.status).toBe(200);
    expect(res.body.activities.map(a => a.activity_id)).toEqual([first, second, late]);
    expect(res.body.activities.slice(0, 2).map(a => a.display_order)).toEqual([0, 1]);
  });
});

// Reuse the same invalid activity inputs for both creation and editing.
const invalidActivities = [
  ['blank title', { title: ' ' }], ['long title', { title: 'x'.repeat(256) }],
  ['invalid date', { activity_date: '2026-02-30' }], ['before trip', { activity_date: '2026-11-30' }],
  ['after trip', { activity_date: '2026-12-06' }], ['invalid start time', { start_time: '25:00' }],
  ['invalid end time', { end_time: '10:70' }], ['reversed times', { end_time: '08:00' }],
  ['invalid status', { status: 'Cancelled' }], ['long location', { location: 'x'.repeat(256) }],
  ['non-text notes', { notes: 123 }]
];

// Check activity creation for both roles, accepted dates and statuses, and rejected inputs.
describe('POST /api/trips/:tripId/activities', () => {
  test.each(['owner', 'member'])('%s can create an activity and see normalized data', async role => {
    const id = await makeActivity(role === 'owner' ? owner : member, { title: '  Museum  ', start_time: '', end_time: '', location: '' });
    const res = await call('get', activities(), owner);
    expect(res.body.activities).toEqual([expect.objectContaining({ activity_id: id, title: 'Museum', status: 'Planned', start_time: null, end_time: null, location: null, display_order: 0 })]);
  });
  test.each(invalidActivities)('rejects %s', async (_, changes) => {
    expect((await call('post', activities(), owner, { ...activityBody, ...changes })).status).toBe(400);
    expect((await call('get', activities(), owner)).body.activities).toEqual([]);
  });
  test.each(['Planned', 'Booked', 'Completed'])('accepts %s status', async status => { await makeActivity(owner, { status }); });
  test.each(['2026-12-01', '2026-12-05'])('accepts trip boundary %s', async activity_date => { await makeActivity(owner, { activity_date }); });
});

// Check that edits are saved and invalid requests do not overwrite existing activity data.
describe('PATCH /api/trips/:tripId/activities/:activityId', () => {
  test.each(['owner', 'member'])('%s can update an activity and persisted values', async role => {
    const id = await makeActivity();
    const res = await call('patch', item(id), role === 'owner' ? owner : member, { ...activityBody, title: 'Updated', activity_date: '2026-12-03', status: 'Booked' });
    expect(res.status).toBe(200);
    expect((await call('get', activities(), owner)).body.activities[0]).toMatchObject({ activity_id: id, title: 'Updated', activity_date: '2026-12-03', status: 'Booked' });
  });
  test.each(invalidActivities)('rejects %s without changing activity', async (_, changes) => {
    const id = await makeActivity();
    expect((await call('patch', item(id), owner, { ...activityBody, ...changes })).status).toBe(400);
    expect((await call('get', activities(), owner)).body.activities[0].title).toBe(activityBody.title);
  });
  test('rejects a partial body because existing PATCH requires the full activity', async () => {
    expect((await call('patch', item(await makeActivity()), owner, { status: 'Booked' })).status).toBe(400);
  });
});

// Check that both roles can delete activities and that a deleted activity cannot be deleted again.
describe('DELETE /api/trips/:tripId/activities/:activityId', () => {
  test.each(['owner', 'member'])('%s can delete an activity', async role => {
    const id = await makeActivity();
    expect((await call('delete', item(id), role === 'owner' ? owner : member)).status).toBe(200);
    expect((await call('get', activities(), owner)).body.activities).toEqual([]);
    expect((await call('delete', item(id), owner)).status).toBe(404);
  });
});

// Use the stored canonical destination when testing edits that do not change the place.
const editBody = { ...tripBody, destination: 'Tokyo, Japan' };
const readTrip = async () => {
  const res = await call('get', tripUrl(), owner);
  expect(res.status).toBe(200);
  return res.body.trip;
};

// Verify owner-only edits, retained destination metadata, and activity date protection.
describe('PATCH /api/trips/:tripId', () => {
  test('owner can rename and extend a trip without refreshing its destination or cover', async () => {
    const original = await readTrip();
    const fetchMock = global.fetch;
    fetchMock.mockClear();
    const res = await call('patch', tripUrl(), owner, { ...editBody,
      title: '  Updated holiday  ', start_date: '2026-11-30', end_date: '2026-12-06', travelers: 4 });
    expect(res.status).toBe(200);
    expect(res.body.trip).toEqual({ ...original, title: 'Updated holiday',
      start_date: '2026-11-30', end_date: '2026-12-06', traveler_count: 4 });
    expect(await readTrip()).toEqual(res.body.trip);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  test('omitted travelers keeps the existing traveler count', async () => {
    const res = await call('patch', tripUrl(), owner, { ...editBody, travelers: undefined });
    expect(res.status).toBe(200);
    expect((await readTrip()).traveler_count).toBe(2);
  });
  test('member cannot edit the trip and stored details remain unchanged', async () => {
    const original = await readTrip();
    expect((await call('patch', tripUrl(), member, { ...editBody, title: 'Forbidden edit' })).status).toBe(403);
    expect(await readTrip()).toEqual(original);
  });
  test.each([
    ['blank title', { title: ' ' }], ['oversized title', { title: 'x'.repeat(256) }],
    ['missing destination', { destination: undefined }], ['oversized destination', { destination: 'x'.repeat(256) }],
    ['invalid start', { start_date: '2026-02-30' }], ['invalid end', { end_date: 'bad' }],
    ['reversed dates', { end_date: '2026-11-30' }], ['zero travelers', { travelers: 0 }],
    ['too many travelers', { travelers: 101 }], ['fractional travelers', { travelers: 1.5 }],
    ['missing place ID for a changed destination', { destination: 'Osaka', destination_place_id: undefined }],
    ['malformed place ID', { destination_place_id: 'bad' }], ['unknown place ID', { destination_place_id: 'R999' }]
  ])('rejects %s without modifying the trip', async (_, changes) => {
    const original = await readTrip();
    expect((await call('patch', tripUrl(), owner, { ...editBody, ...changes })).status).toBe(400);
    expect(await readTrip()).toEqual(original);
  });
  test('rejects a status-only or title-only edit because PATCH expects the trip form fields', async () => {
    expect((await call('patch', tripUrl(), owner, { title: 'Only a title' })).status).toBe(400);
  });
  test('rejects shortening either boundary when activities would be stranded', async () => {
    const first = await makeActivity(owner, { activity_date: tripBody.start_date });
    const last = await makeActivity(owner, { activity_date: tripBody.end_date });
    const original = await readTrip();
    for (const change of [{ start_date: '2026-12-02' }, { end_date: '2026-12-04' }]) {
      const res = await call('patch', tripUrl(), owner, { ...editBody, ...change });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/outside these dates/);
      expect(await readTrip()).toEqual(original);
    }
    expect((await call('get', activities(), owner)).body.activities.map(a => a.activity_id)).toEqual([first, last]);
  });
  test('allows shortening to a single day when all activities still fit', async () => {
    const id = await makeActivity();
    const res = await call('patch', tripUrl(), owner, { ...editBody,
      start_date: activityBody.activity_date, end_date: activityBody.activity_date });
    expect(res.status).toBe(200);
    expect((await readTrip()).start_date).toBe(activityBody.activity_date);
    expect((await readTrip()).end_date).toBe(activityBody.activity_date);
    expect((await call('get', activities(), owner)).body.activities[0].activity_id).toBe(id);
    expect((await call('post', activities(), owner, { ...activityBody, activity_date: '2026-12-01' })).status).toBe(400);
  });
  test('changing to a verified destination replaces coordinates and clears the old cover if no new photo exists', async () => {
    const res = await call('patch', tripUrl(), owner, { ...editBody, destination: 'Osaka', destination_place_id: 'R102' });
    expect(res.status).toBe(200);
    expect(await readTrip()).toMatchObject({ destination: 'Osaka, Japan', destination_place_id: 'R102',
      destination_country_code: 'JP', destination_lat: 34.6937, destination_lon: 135.5023,
      cover_url: null, cover_alt: null, cover_photographer: null, cover_photographer_url: null, cover_page_url: null });
  });
  test('returns 503 without overwriting the trip when Photon is unavailable', async () => {
    const original = await readTrip();
    const res = await call('patch', tripUrl(), owner, { ...editBody,
      destination: 'Unavailable destination', destination_place_id: 'R105' });
    expect(res.status).toBe(503);
    expect(await readTrip()).toEqual(original);
  });
  test('legacy trips can be renamed without a place ID or external lookup', async () => {
    await db.query(`UPDATE public.trip SET destination_place_id=NULL, destination_country_code=NULL,
      destination_lat=NULL, destination_lon=NULL, cover_url=NULL, cover_alt=NULL,
      cover_photographer=NULL, cover_photographer_url=NULL, cover_page_url=NULL WHERE trip_id=$1`, [tripId]);
    global.fetch.mockClear();
    const res = await call('patch', tripUrl(), owner, { ...editBody, destination_place_id: undefined, title: 'Legacy holiday' });
    expect(res.status).toBe(200);
    expect(await readTrip()).toMatchObject({ title: 'Legacy holiday', destination_place_id: null, cover_url: null });
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

// Seed linked database records directly to isolate trip deletion from other teams' APIs.
// The document URL is deliberately external: no real uploaded file is touched by this test.
describe('DELETE /api/trips/:tripId', () => {
  test('owner deletes trip and cascades its dependent records without touching other trips', async () => {
    await makeActivity();
    await makeActivity(outsider, {}, `${ROOT}/${otherTripId}/activities`);
    const { rows: [packing] } = await db.query(`INSERT INTO public.packing_item
      (trip_id,item_name,created_by) VALUES ($1,'Demo charger',$2) RETURNING item_id`, [tripId, owner.id]);
    const { rows: [membership] } = await db.query(`SELECT trip_member_id FROM public.trip_member
      WHERE trip_id=$1 AND user_id=$2`, [tripId, member.id]);
    await db.query(`INSERT INTO public.item_assignment (trip_id,item_id,trip_member_id)
      VALUES ($1,$2,$3)`, [tripId, packing.item_id, membership.trip_member_id]);
    await db.query(`INSERT INTO public.document (trip_id,file_name,file_url)
      VALUES ($1,'Test ticket','https://example.test/ticket.pdf')`, [tripId]);
    const res = await call('delete', tripUrl(), owner);
    expect(res.status).toBe(204);
    expect(res.text).toBe('');
    // Confirm every dependent table has been cleared, not just the homepage trip list.
    for (const table of ['trip','activity','trip_member','packing_item','item_assignment','document']) {
      const { rows } = await db.query(`SELECT COUNT(*)::int AS count FROM public.${table} WHERE trip_id=$1`, [tripId]);
      expect(rows[0].count).toBe(0);
    }
    expect((await call('get', ROOT, owner)).body.trips).toEqual([]);
    expect((await call('get', ROOT, member)).body.trips).toEqual([]);
    expect((await call('get', `${ROOT}/${otherTripId}/activities`, outsider)).body.activities).toHaveLength(1);
    expect((await call('get', tripUrl(), member)).status).toBe(404);
    expect((await call('delete', tripUrl(), owner)).status).toBe(404);
  });
  test('member cannot delete the trip or its activities', async () => {
    const id = await makeActivity();
    expect((await call('delete', tripUrl(), member)).status).toBe(403);
    expect((await readTrip()).trip_id).toBe(tripId);
    expect((await call('get', activities(), owner)).body.activities[0].activity_id).toBe(id);
  });
});

// Exercise the real rule-based insights service through the route, without mocking its calculations.
describe('GET /api/trips/:tripId/activities/insights', () => {
  const insightsUrl = () => `${activities()}/insights`;
  test('returns an empty report with the default 30-minute gap for owners and members', async () => {
    for (const user of [owner, member]) {
      const res = await call('get', insightsUrl(), user);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ min_gap_minutes: 30,
        summary: { overlaps: 0, tight_gaps: 0, days_to_reorder: 0 }, issues: [], suggestions: [] });
    }
  });
  test.each(['0','240'])('accepts boundary gap %s', async gap => {
    const res = await call('get', `${insightsUrl()}?minGap=${gap}`, owner);
    expect(res.status).toBe(200);
    expect(res.body.min_gap_minutes).toBe(Number(gap));
  });
  test.each(['-1','241','1.5','invalid'])('rejects invalid gap %s', async gap => {
    expect((await call('get', `${insightsUrl()}?minGap=${gap}`, owner)).status).toBe(400);
  });
  test('reports overlaps and tight gaps, suggests time order, preserves untimed positions and ignores other trips', async () => {
    const late = await makeActivity(owner, { title: 'Lunch', start_time: '10:15', end_time: '11:00', location: 'B' });
    const untimed = await makeActivity(owner, { title: 'Free time', start_time: null, end_time: null });
    const early = await makeActivity(owner, { title: 'Museum', start_time: '09:00', end_time: '10:00', location: 'A' });
    const clash = await makeActivity(owner, { title: 'Tour', start_time: '09:30', end_time: '09:45', location: 'A' });
    await makeActivity(outsider, {}, `${ROOT}/${otherTripId}/activities`);
    await makeActivity(outsider, {}, `${ROOT}/${otherTripId}/activities`);
    const saved = (await call('get', activities(), owner)).body.activities;
    const res = await call('get', insightsUrl(), member);
    expect(res.status).toBe(200);
    expect(res.body.summary).toEqual({ overlaps: 1, tight_gaps: 1, days_to_reorder: 1 });
    expect(res.body.issues).toEqual([
      expect.objectContaining({ type: 'overlap', gap_minutes: -30, first: expect.objectContaining({ activity_id: early }), second: expect.objectContaining({ activity_id: clash }) }),
      expect.objectContaining({ type: 'tight', gap_minutes: 15, different_locations: true, first: expect.objectContaining({ activity_id: early }), second: expect.objectContaining({ activity_id: late }) })
    ]);
    expect(res.body.suggestions).toEqual([expect.objectContaining({ activity_date: activityBody.activity_date,
      current_order: [late, untimed, early, clash], suggested_order: [early, untimed, clash, late], moved_count: 3 })]);
    // Suggestions must be read-only; only a separate reorder request may save them.
    expect((await call('get', activities(), owner)).body.activities).toEqual(saved);
    const smallerGap = await call('get', `${insightsUrl()}?minGap=15`, owner);
    expect(smallerGap.body.summary).toEqual({ overlaps: 1, tight_gaps: 0, days_to_reorder: 1 });
  });
});

// Access checks are applied individually to every existing route.
const scopedRoutes = [
  ['get', '', undefined], ['patch', '', editBody], ['delete', '', undefined], ['post', '/extend-day', {}], ['post', '/members', { email: 'new@example.com' }],
  ['get', '/weather', undefined], ['get', '/activities/insights', undefined], ['get', '/activities', undefined], ['post', '/activities', activityBody],
  ['patch', '/activities/1', activityBody], ['delete', '/activities/1', undefined]
];
// Check that every trip route rejects missing or invalid tokens and blocks outsiders where required.
describe('authentication and trip access', () => {
  test.each([['get', '', undefined], ['post', '', tripBody]])('%s collection requires authentication', async (method, suffix, body) => {
    expect((await call(method, ROOT + suffix, null, body)).status).toBe(401);
    expect((await call(method, ROOT + suffix, { token: 'invalid' }, body)).status).toBe(401);
  });
  test.each(scopedRoutes)('%s %s enforces authentication, valid trip ID and membership', async (method, suffix, body) => {
    expect((await call(method, tripUrl() + suffix, null, body)).status).toBe(401);
    expect((await call(method, tripUrl() + suffix, { token: 'invalid' }, body)).status).toBe(401);
    expect((await call(method, tripUrl() + suffix, outsider, body)).status).toBe(404);
    expect((await call(method, `${ROOT}/0${suffix}`, owner, body)).status).toBe(400);
    expect((await call(method, `${ROOT}/${UNKNOWN}${suffix}`, owner, body)).status).toBe(404);
  });
  test.each(['patch', 'delete'])('%s rejects invalid, missing and cross-trip activity IDs', async method => {
    // Confirm that an activity ID from another trip cannot be used to edit or delete that activity.
    const foreign = await makeActivity(outsider, {}, `${ROOT}/${otherTripId}/activities`);
    const body = method === 'patch' ? activityBody : undefined;
    expect((await call(method, item('abc'), owner, body)).status).toBe(400);
    expect((await call(method, item(UNKNOWN), owner, body)).status).toBe(404);
    expect((await call(method, item(foreign), owner, body)).status).toBe(404);
    expect((await call('get', `${ROOT}/${otherTripId}/activities`, outsider)).body.activities[0]).toMatchObject({ activity_id: foreign, title: activityBody.title });
  });
});
