

// Tests activity reordering through the trip API using a separate PostgreSQL database.
// Checks same-day and cross-day moves, saved positions, date edits, concurrent activity writes,
// insights refresh, validation and access permissions.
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

// Use the place service's output contract for trip fixtures; no external calls are needed
// to verify activity ordering. The trip suite separately exercises real service validation.
jest.mock('../../server/services/places', () => ({
  ...jest.requireActual('../../server/services/places'),
  verifyPlace: jest.fn(async (id) => id === 'R101' ? {
    id, name: 'Tokyo', label: 'Tokyo, Japan', kind: 'city', country: 'Japan',
    country_code: 'JP', lat: 35.6762, lon: 139.6503
  } : null)
}));
jest.mock('../../server/services/coverPhoto', () => ({ findCoverPhoto: jest.fn(async () => null) }));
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

// Build the reorder request and read back the saved date and position of every activity.
const reorderUrl = () => `${activities()}/reorder`;
const move = (id, date, before = null, user = owner) => call('patch', reorderUrl(), user, { activity_id: id, activity_date: date, before_activity_id: before });
const ordered = async () => (await call('get', activities(), owner)).body.activities.map(a => [a.activity_id, a.activity_date, a.display_order]);

// Use three dates within the test trip to cover same-day moves and moves to other days.
const day1 = '2026-12-01', day2 = '2026-12-02', day3 = '2026-12-03';
describe('PATCH /api/trips/:tripId/activities/reorder', () => {
  // Verify the order returned by the API, not just the success response from the reorder endpoint.
  test('owner moves activity before another on the same day; order persists', async () => {
    const a = await makeActivity(), b = await makeActivity(), c = await makeActivity();
    expect((await move(c, day2, a)).status).toBe(200);
    expect(await ordered()).toEqual([[c,day2,0],[a,day2,1],[b,day2,2]]);
  });

  // Check that a member can move an activity and that its original time, title and status are preserved.
  test('member moves an activity between days and both orders are rebuilt', async () => {
    const a = await makeActivity(), b = await makeActivity(), c = await makeActivity(owner, {activity_date:day3});
    expect((await move(a, day3, c, member)).status).toBe(200);
    expect(await ordered()).toEqual([[b,day2,0],[a,day3,0],[c,day3,1]]);
    expect((await call('get', activities(), member)).body.activities.find(x => x.activity_id === a)).toMatchObject({title:activityBody.title,start_time:'09:00',end_time:'10:00',status:'Planned'});
  });

  // A null target should put the activity at the end of the selected day, even if the day is empty.
  test('append to an empty day and append within a day', async () => {
    const a = await makeActivity(), b = await makeActivity(), c = await makeActivity();
    expect((await move(a,day2)).status).toBe(200);
    expect(await ordered()).toEqual([[b,day2,0],[c,day2,1],[a,day2,2]]);
    expect((await move(c,day1)).status).toBe(200);
    expect(await ordered()).toEqual([[c,day1,0],[b,day2,0],[a,day2,1]]);
  });

  // Changing the date through the existing edit endpoint should append the activity to its new day.
  test('ordinary date edit appends to its new day instead of duplicating order', async () => {
    const a = await makeActivity(), b = await makeActivity(owner,{activity_date:day3});
    expect((await call('patch', item(a), owner, {...activityBody, activity_date:day3})).status).toBe(200);
    expect(await ordered()).toEqual([[b,day3,0],[a,day3,1]]);
  });

  test('rejects invalid date, IDs, self-target, wrong day and foreign activities without changing order', async () => {
    const a = await makeActivity(), b = await makeActivity(owner,{activity_date:day3});
    const foreign = await makeActivity(outsider,{},`${ROOT}/${otherTripId}/activities`);
    // Capture the saved order so every rejected request can be checked for unintended changes.
    const original = await ordered();
    for (const [id,date,before,status] of [[a,'2026-11-30',null,400],[a,'2026-02-30',null,400],[0,day2,null,400],[a,day2,a,400],[a,day2,b,400],[a,day2,foreign,400],[foreign,day2,null,404],[UNKNOWN,day2,null,404]]) {
      expect((await move(id,date,before)).status).toBe(status);
      expect(await ordered()).toEqual(original);
    }
    expect((await call('get',`${ROOT}/${otherTripId}/activities`,outsider)).body.activities[0].activity_id).toBe(foreign);
  });

  // Verify authentication and trip membership before allowing any reorder operation.
  test('rejects unauthorized access, invalid token, invalid and missing trips', async () => {
    const a = await makeActivity();
    const body = {activity_id:a,activity_date:day1};
    expect((await call('patch',reorderUrl(),null,body)).status).toBe(401);
    expect((await call('patch',reorderUrl(),{token:'bad'},body)).status).toBe(401);
    expect((await move(a,day1,null,outsider)).status).toBe(404);
    expect((await call('patch',`${ROOT}/0/activities/reorder`,owner,body)).status).toBe(400);
    expect((await call('patch',`${ROOT}/${UNKNOWN}/activities/reorder`,owner,body)).status).toBe(404);
    expect(await ordered()).toEqual([[a,day2,0]]);
  });

  // Once activities are in chronological order, insights should stop suggesting a reorder.
  test('saved ordering is reflected in the insights endpoint', async () => {
    const late = await makeActivity(owner, { start_time: '12:00', end_time: '13:00' });
    const early = await makeActivity(member, { start_time: '09:00', end_time: '10:00' });
    const before = await call('get', `${activities()}/insights`, owner);
    expect(before.status).toBe(200);
    expect(before.body.suggestions[0].suggested_order).toEqual([early, late]);
    expect((await move(early, day2, late)).status).toBe(200);
    const after = await call('get', `${activities()}/insights`, member);
    expect(after.status).toBe(200);
    expect(after.body.suggestions).toEqual([]);
    expect(await ordered()).toEqual([[early,day2,0],[late,day2,1]]);
  });

  // Two members adding items at the same time must not receive the same display position.
  test('concurrent activity creation keeps unique positions', async () => {
    const ids = await Promise.all([makeActivity(owner), makeActivity(member), makeActivity(owner)]);
    const rows = await ordered();
    expect(rows.map(row => row[0]).sort((a,b) => a-b)).toEqual(ids.sort((a,b) => a-b));
    expect(rows.map(row => row[2])).toEqual([0,1,2]);
  });
  
  // A deleted or edited activity must not prevent the remaining items from being reordered.
  test('same-day edit preserves order and a later reorder closes position gaps', async () => {
    const a = await makeActivity(), b = await makeActivity(), c = await makeActivity();
    expect((await call('patch', item(c), member, {...activityBody,title:'Updated museum'})).status).toBe(200);
    expect(await ordered()).toEqual([[a,day2,0],[b,day2,1],[c,day2,2]]);
    expect((await call('delete', item(b), owner)).status).toBe(200);
    expect((await move(c,day2,a)).status).toBe(200);
    expect(await ordered()).toEqual([[c,day2,0],[a,day2,1]]);
  });

});
