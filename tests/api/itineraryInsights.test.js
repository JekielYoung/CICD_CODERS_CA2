// tests/api/itineraryInsights.test.js  (You Jun)
// Unit tests for server/services/itineraryInsights.js (INS-01 to INS-14).
// No database needed: the service only works on plain activity objects.

const { analyzeItinerary, toMinutes } = require('../../server/services/itineraryInsights');

let nextId = 1;
function act(overrides) {
  return {
    activity_id: nextId++,
    title: 'Activity',
    activity_date: '2027-03-21',
    start_time: null,
    end_time: null,
    location: null,
    display_order: 0,
    ...overrides,
  };
}

beforeEach(() => {
  nextId = 1;
});

describe('Activities too close together', () => {
  test('INS-01: overlapping activities are flagged as an overlap', () => {
    const result = analyzeItinerary([
      act({ title: 'Louvre', start_time: '09:00', end_time: '12:00' }),
      act({ title: 'Lunch', start_time: '11:30', end_time: '12:30', display_order: 1 }),
    ]);

    expect(result.summary.overlaps).toBe(1);
    expect(result.issues[0]).toMatchObject({
      type: 'overlap',
      gap_minutes: -30,
      first: { title: 'Louvre' },
      second: { title: 'Lunch' },
    });
  });

  test('INS-02: a gap shorter than 30 minutes is flagged as tight', () => {
    const result = analyzeItinerary([
      act({ title: 'Louvre', start_time: '09:00', end_time: '12:00' }),
      act({ title: 'Lunch', start_time: '12:10', end_time: '13:00', display_order: 1 }),
    ]);

    expect(result.summary.tight_gaps).toBe(1);
    expect(result.issues[0]).toMatchObject({ type: 'tight', gap_minutes: 10 });
  });

  test('INS-03: back-to-back activities (no gap) are tight, not overlapping', () => {
    const result = analyzeItinerary([
      act({ start_time: '09:00', end_time: '10:00' }),
      act({ start_time: '10:00', end_time: '11:00', display_order: 1 }),
    ]);

    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({ type: 'tight', gap_minutes: 0 });
    expect(result.issues[0].message).toContain('no time');
  });

  test('INS-04: a gap of exactly 30 minutes or more is fine', () => {
    const result = analyzeItinerary([
      act({ start_time: '09:00', end_time: '10:00' }),
      act({ start_time: '10:30', end_time: '11:00', display_order: 1 }),
    ]);

    expect(result.issues).toEqual([]);
  });

  test('INS-05: the minimum gap can be changed', () => {
    const activities = [
      act({ start_time: '09:00', end_time: '10:00' }),
      act({ start_time: '10:45', end_time: '11:00', display_order: 1 }),
    ];

    expect(analyzeItinerary(activities, { minGapMinutes: 60 }).summary.tight_gaps).toBe(1);
    expect(analyzeItinerary(activities, { minGapMinutes: 30 }).summary.tight_gaps).toBe(0);
  });

  test('INS-06: a tight gap between different places mentions travel time', () => {
    const result = analyzeItinerary([
      act({ start_time: '09:00', end_time: '10:00', location: 'Louvre' }),
      act({ start_time: '10:15', end_time: '11:00', location: 'Eiffel Tower', display_order: 1 }),
    ]);

    expect(result.issues[0].different_locations).toBe(true);
    expect(result.issues[0].message).toContain('allow time to travel');
  });

  test('INS-07: the same place written differently counts as the same place', () => {
    const result = analyzeItinerary([
      act({ start_time: '09:00', end_time: '10:00', location: 'Louvre' }),
      act({ start_time: '10:15', end_time: '11:00', location: '  louvre ', display_order: 1 }),
    ]);

    expect(result.issues[0].different_locations).toBe(false);
  });

  test('INS-08: a long activity is compared with every activity inside it', () => {
    // The day trip covers both later activities, so both overlap with it.
    const result = analyzeItinerary([
      act({ title: 'Day trip', start_time: '08:00', end_time: '17:00' }),
      act({ title: 'Coffee', start_time: '10:00', end_time: '10:30', display_order: 1 }),
      act({ title: 'Museum', start_time: '13:00', end_time: '14:00', display_order: 2 }),
    ]);

    expect(result.summary.overlaps).toBe(2);
    expect(result.issues.map((i) => i.first.title)).toEqual(['Day trip', 'Day trip']);
  });

  test('INS-09: activities without times are not checked; without an end time only the same start clashes', () => {
    const result = analyzeItinerary([
      act({ title: 'Any time' }),
      act({ title: 'Breakfast', start_time: '08:00', display_order: 1 }),
      act({ title: 'Walk', start_time: '08:10', end_time: '09:00', display_order: 2 }),
      act({ title: 'Street art tour', start_time: '15:00', display_order: 3 }),
      act({ title: 'Photo walk', start_time: '15:00', display_order: 4 }),
    ]);

    // Breakfast has no end time, so Walk at 08:10 is not flagged.
    // The two 15:00 activities start together, which is a certain clash.
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({
      type: 'overlap',
      gap_minutes: null,
      first: { title: 'Street art tour' },
      second: { title: 'Photo walk' },
    });
  });

  test('INS-10: activities on different days are never compared', () => {
    const result = analyzeItinerary([
      act({ activity_date: '2027-03-21', start_time: '22:00', end_time: '23:59' }),
      act({ activity_date: '2027-03-22', start_time: '00:00', end_time: '01:00' }),
    ]);

    expect(result.issues).toEqual([]);
  });
});

describe('Suggested order', () => {
  test('INS-11: activities saved out of time order get a suggested order', () => {
    const result = analyzeItinerary([
      act({ activity_id: 10, title: 'Dinner', start_time: '19:00', display_order: 0 }),
      act({ activity_id: 11, title: 'Louvre', start_time: '09:00', display_order: 1 }),
      act({ activity_id: 12, title: 'Lunch', start_time: '12:30', display_order: 2 }),
    ]);

    expect(result.summary.days_to_reorder).toBe(1);
    expect(result.suggestions[0]).toMatchObject({
      activity_date: '2027-03-21',
      current_order: [10, 11, 12],
      suggested_order: [11, 12, 10],
      moved_count: 3,
    });
    expect(result.suggestions[0].activities.map((a) => a.title)).toEqual(['Louvre', 'Lunch', 'Dinner']);
  });

  test('INS-12: a day already in time order gets no suggestion', () => {
    const result = analyzeItinerary([
      act({ start_time: '09:00', display_order: 0 }),
      act({ start_time: '12:00', display_order: 1 }),
    ]);

    expect(result.suggestions).toEqual([]);
  });

  test('INS-13: activities without a time keep their position', () => {
    const result = analyzeItinerary([
      act({ activity_id: 1, title: 'Lunch', start_time: '12:00', display_order: 0 }),
      act({ activity_id: 2, title: 'Souvenirs (any time)', display_order: 1 }),
      act({ activity_id: 3, title: 'Breakfast', start_time: '08:00', display_order: 2 }),
    ]);

    expect(result.suggestions[0].suggested_order).toEqual([3, 2, 1]);
    expect(result.suggestions[0].moved_count).toBe(2);
  });

  test('INS-14: empty or missing activity lists return an empty result', () => {
    for (const input of [[], undefined, null]) {
      expect(analyzeItinerary(input)).toEqual({
        min_gap_minutes: 30,
        summary: { overlaps: 0, tight_gaps: 0, days_to_reorder: 0 },
        issues: [],
        suggestions: [],
      });
    }
  });
});

describe('toMinutes', () => {
  test('converts HH:MM and HH:MM:SS, and rejects anything else', () => {
    expect(toMinutes('09:30')).toBe(570);
    expect(toMinutes('23:59:00')).toBe(1439);
    expect(toMinutes('')).toBeNull();
    expect(toMinutes(null)).toBeNull();
    expect(toMinutes('9am')).toBeNull();
  });
});
