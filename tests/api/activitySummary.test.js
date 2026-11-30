// tests/api/activitySummary.test.js  (Jason)
// Unit tests for server/services/activitySummaryService.js (the Activity Summarizer).
// fetch is mocked, so these never call Groq and need no database or real API key.

const summary = require('../../server/services/activitySummaryService');

const { summarizeItinerary, SummaryError, _internal } = summary;

const TRIP = {
  title: 'Japan trip',
  destination: 'Tokyo, Japan',
  start_date: '2027-01-10',
  end_date: '2027-01-12',
  traveler_count: 3,
};

const ACTIVITIES = [
  { activity_id: 1, activity_date: '2027-01-10', start_time: '09:00', end_time: '11:00',
    title: 'Senso-ji temple', location: 'Asakusa', status: 'Planned', notes: 'Go early' },
  { activity_id: 2, activity_date: '2027-01-10', start_time: '19:00', end_time: null,
    title: 'Sushi dinner', location: 'Ginza', status: 'Booked', notes: null },
  { activity_id: 3, activity_date: '2027-01-11', start_time: null, end_time: null,
    title: 'TeamLab Planets', location: null, status: 'Planned', notes: null },
];

const GOOD = {
  overview: 'A relaxed three-day Tokyo trip mixing temples, art and food.',
  days: [
    { date: '2027-01-11', summary: 'A slow day at TeamLab.', highlights: ['TeamLab Planets'] },
    { date: '2027-01-10', summary: 'Temple in the morning, sushi at night.', highlights: ['Senso-ji', 'Sushi dinner'] },
  ],
  reminders: ['Book TeamLab tickets, still marked Planned.'],
};

// Makes fetch answer like Groq's chat completions endpoint
function mockGroq({ status = 200, json = GOOD, content, finishReason = 'stop', body } = {}) {
  const reply = body ?? {
    choices: [{
      finish_reason: finishReason,
      message: { role: 'assistant', content: content ?? JSON.stringify(json) },
    }],
  };
  global.fetch = jest.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => reply,
  }));
}

const realFetch = global.fetch;

beforeEach(() => {
  process.env.GROQ_SUMMARY_API_KEY = 'test-key';
  delete process.env.GROQ_API_KEY;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  global.fetch = realFetch;
  jest.restoreAllMocks();
});

describe('summarizeItinerary', () => {
  test('returns the overview, days in date order and reminders', async () => {
    mockGroq();
    const result = await summarizeItinerary({ trip: TRIP, activities: ACTIVITIES });

    expect(result.overview).toBe(GOOD.overview);
    expect(result.days.map((d) => d.date)).toEqual(['2027-01-10', '2027-01-11']);
    expect(result.days[0].highlights).toEqual(['Senso-ji', 'Sushi dinner']);
    expect(result.reminders).toEqual(GOOD.reminders);
  });

  test('sends the trip and activities to Groq with the strict JSON schema', async () => {
    mockGroq();
    await summarizeItinerary({ trip: TRIP, activities: ACTIVITIES });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(options.headers.Authorization).toBe('Bearer test-key');

    const sent = JSON.parse(options.body);
    expect(sent.model).toBe(_internal.MODEL);
    expect(sent.response_format.json_schema.strict).toBe(true);
    expect(sent.response_format.json_schema.schema).toEqual(_internal.RESPONSE_SCHEMA);
    expect(sent.messages[0].content).toContain('Senso-ji temple');
    expect(sent.messages[0].content).toContain('Tokyo, Japan');
  });

  test('drops days that have no activities, repeated days and empty summaries', async () => {
    mockGroq({ json: {
      overview: 'Trip.',
      days: [
        { date: '2027-01-10', summary: 'Real day.', highlights: [] },
        { date: '2027-01-10', summary: 'Same day again.', highlights: [] },
        { date: '2027-01-12', summary: 'No activities on this day.', highlights: [] },
        { date: 'not-a-date', summary: 'Invented.', highlights: [] },
        { date: '2027-01-11', summary: '   ', highlights: [] },
      ],
      reminders: [],
    } });
    const result = await summarizeItinerary({ trip: TRIP, activities: ACTIVITIES });

    expect(result.days).toEqual([{ date: '2027-01-10', summary: 'Real day.', highlights: [] }]);
  });

  test('cleans text: control characters, extra spaces, long text, duplicate and extra list items', async () => {
    mockGroq({ json: {
      overview: `Line one\u0007\n\n   line two ${'x'.repeat(700)}`,
      days: [{ date: '2027-01-10', summary: 'Day.', highlights: ['A', 'A', 'B', 'C', 'D', 'E'] }],
      reminders: ['R1', '', 42, 'R2', 'R3', 'R4', 'R5', 'R6', 'R7'],
    } });
    const result = await summarizeItinerary({ trip: TRIP, activities: ACTIVITIES });

    expect(result.overview.startsWith('Line one line two')).toBe(true);
    expect(result.overview.length).toBeLessThanOrEqual(600);
    expect(result.days[0].highlights).toEqual(['A', 'B', 'C', 'D']);
    expect(result.reminders).toEqual(['R1', 'R2', 'R3', 'R4', 'R5', 'R6']);
  });

  test('uses GROQ_SUMMARY_API_KEY rather than the packing key', async () => {
    process.env.GROQ_API_KEY = 'packing-key';
    mockGroq();
    await summarizeItinerary({ trip: TRIP, activities: ACTIVITIES });
    expect(global.fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer test-key');
  });

  test('falls back to GROQ_API_KEY when there is no summary key', async () => {
    delete process.env.GROQ_SUMMARY_API_KEY;
    process.env.GROQ_API_KEY = 'packing-key';
    mockGroq();
    await summarizeItinerary({ trip: TRIP, activities: ACTIVITIES });
    expect(global.fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer packing-key');
  });

  test('only sends up to the activity limit, with long notes shortened', async () => {
    mockGroq();
    const many = Array.from({ length: _internal.MAX_ACTIVITIES + 20 }, (_, i) => ({
      ...ACTIVITIES[0], activity_id: i + 1, title: `Activity ${i + 1}`, notes: 'n'.repeat(1000),
    }));
    await summarizeItinerary({ trip: TRIP, activities: many });

    const prompt = JSON.parse(global.fetch.mock.calls[0][1].body).messages[0].content;
    expect(prompt).toContain(`Activity ${_internal.MAX_ACTIVITIES}"`);
    expect(prompt).not.toContain(`Activity ${_internal.MAX_ACTIVITIES + 1}"`);
    expect(prompt).not.toContain('n'.repeat(301));
  });
});

describe('errors', () => {
  const expectError = async (status, message) => {
    const error = await summarizeItinerary({ trip: TRIP, activities: ACTIVITIES }).catch((e) => e);
    expect(error).toBeInstanceOf(SummaryError);
    expect(error.status).toBe(status);
    if (message) expect(error.message).toMatch(message);
  };

  test('503 without any API key, and Groq is not called', async () => {
    delete process.env.GROQ_SUMMARY_API_KEY;
    mockGroq();
    await expectError(503, /not set up/);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('503 when Groq rejects the key', async () => {
    mockGroq({ status: 401, body: { error: { message: 'Invalid API Key' } } });
    await expectError(503, /not set up/);
  });

  test('503 when Groq is rate limited', async () => {
    mockGroq({ status: 429, body: { error: { message: 'Rate limit' } } });
    await expectError(503, /busy/);
  });

  test('502 when Groq fails', async () => {
    mockGroq({ status: 500, body: {} });
    await expectError(502);
  });

  test('502 when the network request fails', async () => {
    global.fetch = jest.fn(async () => { throw new Error('ECONNRESET'); });
    await expectError(502);
  });

  test('502 when the answer was cut off', async () => {
    mockGroq({ finishReason: 'length' });
    await expectError(502);
  });

  test('502 when the answer is not JSON', async () => {
    mockGroq({ content: 'Here is your summary!' });
    await expectError(502);
  });

  test('502 when the answer has no usable overview or days', async () => {
    mockGroq({ json: { overview: '', days: [{ date: '1999-01-01', summary: 'x', highlights: [] }], reminders: [] } });
    await expectError(502);
  });
});
