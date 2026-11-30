// tests/api/insights.test.js  (You Jun)
// Tests GET /api/trips/:tripId/activities/insights (INS-API-01 to INS-API-07).
// Uses the PostgreSQL test database, like packing.test.js.
// TEST_DATABASE_URL must be set before running the tests.

process.env.DOTENV_CONFIG_QUIET = 'true';
require('dotenv').config();

if (!process.env.TEST_DATABASE_URL) {
  throw new Error(
    'Set TEST_DATABASE_URL in .env (e.g. postgresql://postgres:postgres@localhost:5432/trip_planner_test)'
  );
}
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || 'test-only-secret';
process.env.BCRYPT_ROUNDS = '4';
process.env.LOGIN_RATE_MAX = '1000';

const request = require('supertest');
const app = require('../../server/app');
const db = require('../../server/db');

const DOMAIN = '@insights-test.example';
const PASSWORD = 'Passw0rdTest';
const UNKNOWN_TRIP = '2147483647';

let counter = 0;
const newEmail = (label) => `${label}${Date.now()}${counter++}${DOMAIN}`;
const cleanup = () => db.query('DELETE FROM app_user WHERE email LIKE $1', [`%${DOMAIN}`]);
const auth = (user) => ({ Authorization: `Bearer ${user.token}` });
const insightsUrl = (tripId) => `/api/trips/${tripId}/activities/insights`;

async function makeUser(label) {
  const email = newEmail(label);
  const res = await request(app)
    .post('/api/auth/register')
    .send({ name: `Insights ${label}`, email, password: PASSWORD });
  expect(res.status).toBe(201);
  return { id: res.body.user.id, email, token: res.body.token };
}

async function makeTrip(owner) {
  const { rows } = await db.query(
    `INSERT INTO trip (user_id, title, destination, start_date, end_date)
     VALUES ($1, 'Insights test trip', 'Paris', '2026-12-01', '2026-12-03')
     RETURNING trip_id`,
    [owner.id]
  );
  return rows[0].trip_id;
}

// Adds activities through the real activities API, in the order given.
async function addActivities(tripId, user, activities) {
  for (const body of activities) {
    const res = await request(app)
      .post(`/api/trips/${tripId}/activities`)
      .set(auth(user))
      .send({ activity_date: '2026-12-01', ...body });
    expect(res.status).toBe(201);
  }
}

let owner, member, outsider;

beforeAll(async () => {
  const { rows } = await db.query('SELECT current_database() AS name');
  if (!/test/i.test(rows[0].name) && process.env.ALLOW_TEST_DB_ANY_NAME !== '1') {
    throw new Error(`Refusing to run against "${rows[0].name}": point TEST_DATABASE_URL at a *_test database.`);
  }
  await cleanup();
  owner = await makeUser('owner');
  member = await makeUser('member');
  outsider = await makeUser('outsider');
});

afterAll(async () => {
  await cleanup();
  await db.end();
});

describe('GET /api/trips/:tripId/activities/insights', () => {
  test('INS-API-01: finds a tight gap and suggests time order for activities saved out of order', async () => {
    const tripId = await makeTrip(owner);
    await addActivities(tripId, owner, [
      { title: 'Dinner cruise', start_time: '19:00', end_time: '21:00', location: 'Seine' },
      { title: 'Louvre', start_time: '09:00', end_time: '12:00', location: 'Louvre Museum' },
      { title: 'Lunch', start_time: '12:10', end_time: '13:00', location: 'Le Marais' },
    ]);

    const res = await request(app).get(insightsUrl(tripId)).set(auth(owner));

    expect(res.status).toBe(200);
    expect(res.body.summary).toEqual({ overlaps: 0, tight_gaps: 1, days_to_reorder: 1 });
    expect(res.body.issues[0]).toMatchObject({
      type: 'tight',
      activity_date: '2026-12-01',
      gap_minutes: 10,
      different_locations: true,
      first: { title: 'Louvre' },
      second: { title: 'Lunch' },
    });
    expect(res.body.suggestions[0].activities.map((a) => a.title))
      .toEqual(['Louvre', 'Lunch', 'Dinner cruise']);
  });

  test('INS-API-02: a trip with no activities returns an empty result', async () => {
    const tripId = await makeTrip(owner);

    const res = await request(app).get(insightsUrl(tripId)).set(auth(owner));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      min_gap_minutes: 30,
      summary: { overlaps: 0, tight_gaps: 0, days_to_reorder: 0 },
      issues: [],
      suggestions: [],
    });
  });

  test('INS-API-03: the minGap query changes the minimum gap', async () => {
    const tripId = await makeTrip(owner);
    await addActivities(tripId, owner, [
      { title: 'Museum', start_time: '09:00', end_time: '10:00' },
      { title: 'Cafe', start_time: '10:45', end_time: '11:15' },
    ]);

    const relaxed = await request(app).get(insightsUrl(tripId)).set(auth(owner));
    const strict = await request(app).get(`${insightsUrl(tripId)}?minGap=60`).set(auth(owner));

    expect(relaxed.body.summary.tight_gaps).toBe(0);
    expect(strict.body.min_gap_minutes).toBe(60);
    expect(strict.body.summary.tight_gaps).toBe(1);
  });

  test.each(['-5', '1.5', 'abc', '241'])('INS-API-04: invalid minGap "%s" gives 400', async (value) => {
    const tripId = await makeTrip(owner);

    const res = await request(app).get(`${insightsUrl(tripId)}?minGap=${value}`).set(auth(owner));

    expect(res.status).toBe(400);
  });

  test('INS-API-05: a trip member can see the insights', async () => {
    const tripId = await makeTrip(owner);
    await db.query(`INSERT INTO trip_member (trip_id, user_id, role) VALUES ($1, $2, 'Member')`, [tripId, member.id]);

    const res = await request(app).get(insightsUrl(tripId)).set(auth(member));

    expect(res.status).toBe(200);
  });

  test('INS-API-06: someone outside the trip gets 404, and an unknown trip gets 404', async () => {
    const tripId = await makeTrip(owner);

    const notMine = await request(app).get(insightsUrl(tripId)).set(auth(outsider));
    const unknown = await request(app).get(insightsUrl(UNKNOWN_TRIP)).set(auth(owner));

    expect(notMine.status).toBe(404);
    expect(unknown.status).toBe(404);
  });

  test('INS-API-07: not logged in gives 401', async () => {
    const tripId = await makeTrip(owner);

    const res = await request(app).get(insightsUrl(tripId));

    expect(res.status).toBe(401);
  });
});
