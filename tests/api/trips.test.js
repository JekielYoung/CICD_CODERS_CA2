// Author: Jekiel
// Student ID: 2542656
// Class: DIT/2B/02

// Tests the trip and activity APIs using Jest, Supertest and a separate PostgreSQL database.
// Covers trip creation, viewing, invitations, extension, activity CRUD, validation and access permissions.
// Load the test configuration before importing the app so requests use the test database. (TEST_DATABASE_URL)

require('dotenv').config();
if (!process.env.TEST_DATABASE_URL) throw new Error('Set TEST_DATABASE_URL in .env first.');
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || 'test-only-secret';

// Keep password hashing fast and avoid login throttling during repeated test requests.
process.env.BCRYPT_ROUNDS = '4';
process.env.LOGIN_RATE_MAX = '1000';
const request = require('supertest');
const app = require('../../server/app');
const db = require('../../server/db');
const { randomUUID } = require('crypto');

// Track the accounts created by this suite so cleanup leaves other test data alone.
const emails = [];
const ROOT = '/api/trips';

// Use a valid integer ID that is expected not to exist for missing-record tests.
const UNKNOWN = 2147483647;

// Reuse a valid five-day trip and activity; individual tests override only the fields under test.
const tripBody = { title: 'Japan trip', destination: 'Tokyo', start_date: '2026-12-01', end_date: '2026-12-05', travelers: 2 };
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

  // Replace spaces with hyphens to generate a valid email address.
  const emailLabel = label.trim().toLowerCase().replace(/\s+/g, '-');
  const email = `${emailLabel}-${randomUUID()}@orbit-trips-test.example`;

  const res = await request(app)
    .post('/api/auth/register')
    .send({
      name: label,
      email,
      password: 'Passw0rdTest'
    });

  expect(res.status).toBe(201);
  emails.push(email);

  return { ...res.body.user, token: res.body.token };
}

// Create a trip through the API so ownership and membership are set up as in the real app.
async function makeTrip(user) {
  const res = await call('post', ROOT, user, tripBody);
  expect(res.status).toBe(201);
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
  tripId = await makeTrip(owner);
  otherTripId = await makeTrip(outsider);
  expect((await call('post', `${tripUrl()}/members`, owner, { email: member.email })).status).toBe(201);
});

// Remove trips belonging to these test accounts so one test cannot affect the next.
afterEach(async () => {
  if (safeDb && owner && outsider) await db.query('DELETE FROM trip WHERE user_id = ANY($1::int[])', [[owner.id, outsider.id]]);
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
  // Verify that newly registered users without any trips receive an empty trip list.
  test('returns an empty list for a new user', async () => {
  const user = await makeUser('No trips');

  const res = await call('get', ROOT, user);

  expect(res.status).toBe(200);
  expect(res.body.trips).toEqual([]);
});
});

// Check trip creation, default values, owner membership and rejected form inputs.
describe('POST /api/trips', () => {
  test('creates a trip with trimmed fields, default traveler count and owner membership', async () => {
    const res = await call('post', ROOT, owner, { ...tripBody, title: '  Holiday  ', destination: '  Osaka  ', travelers: undefined });
    expect(res.status).toBe(201);
    const detail = await call('get', `${ROOT}/${res.body.trip_id}`, owner);
    expect(detail.body.trip).toMatchObject({ title: 'Holiday', destination: 'Osaka', traveler_count: 1, user_id: owner.id });
    expect(detail.body.members).toEqual(expect.arrayContaining([expect.objectContaining({ user_id: owner.id, role: 'Owner' })]));
  });
  test.each([
    ['empty title', { title: '' }], ['long title', { title: 'a'.repeat(256) }],
    ['missing destination', { destination: undefined }], ['long destination', { destination: 'a'.repeat(256) }],
    ['invalid start date', { start_date: '2026-02-30' }], ['invalid end date', { end_date: 'bad' }],
    ['reversed dates', { end_date: '2026-11-30' }], ['zero travelers', { travelers: 0 }],
    ['too many travelers', { travelers: 101 }], ['fractional travelers', { travelers: 1.5 }],
    ['non-text description', { description: 12 }]
  ])('rejects %s', async (_, changes) => {
    expect((await call('post', ROOT, owner, { ...tripBody, ...changes })).status).toBe(400);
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

// Access checks are applied individually to every existing route.
const scopedRoutes = [
  ['get', '', undefined], ['post', '/extend-day', {}], ['post', '/members', { email: 'new@example.com' }],
  ['get', '/activities', undefined], ['post', '/activities', activityBody],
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
