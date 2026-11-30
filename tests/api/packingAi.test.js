// Author: Pyae Phyo Maung ( Luis )
// Student ID: 2535128
// Class: DIT/2B/02

// tests/api/packingAi.test.js
// Unit tests for server/services/packingAiService.js (AIG-01 to AIG-10).
// fetch is mocked, so these never call Groq and need no database or real API key.

const packingAi = require('../../server/services/packingAiService');

const TRIP = {
  destination: 'Paris, France',
  start_date: '2026-12-14',
  end_date: '2026-12-19',
  traveler_count: 3,
  description: 'Winter break, lots of walking',
};

const WEATHER = {
  days: [
    { date: '2026-12-14', temp: '4–7°C', summary: 'Rain', precipChance: 80, source: 'forecast' },
    { date: '2026-12-15', temp: '3–8°C', summary: 'Mostly dry', precipChance: 33, source: 'typical' },
  ],
};

const EXISTING = [{ item_name: 'Passport', category: 'Documents' }];

// Makes fetch answer like Groq's chat completions endpoint
function mockGroq({ status = 200, items = [], content, finishReason = 'stop', body } = {}) {
  const reply = body ?? {
    choices: [{
      finish_reason: finishReason,
      message: { role: 'assistant', content: content ?? JSON.stringify({ items }) },
    }],
  };
  global.fetch = jest.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => reply,
  }));
}

const generate = () =>
  packingAi.generateSuggestions({ trip: TRIP, weather: WEATHER, existingItems: EXISTING });

let savedKey;

beforeEach(() => {
  savedKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = 'test-key';
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  if (savedKey === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = savedKey;
  jest.restoreAllMocks();
});

test('AIG-01 sends the trip, weather and existing items with a strict JSON schema', async () => {
  mockGroq();
  await generate();

  const [url, options] = global.fetch.mock.calls[0];
  const body = JSON.parse(options.body);
  const message = body.messages[0].content;

  expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
  expect(options.headers.Authorization).toBe('Bearer test-key');
  expect(body.model).toBe('openai/gpt-oss-120b');
  expect(body.response_format).toEqual({
    type: 'json_schema',
    json_schema: { name: 'packing_suggestions', strict: true, schema: packingAi._internal.RESPONSE_SCHEMA },
  });
  expect(message).toContain('Paris, France');
  expect(message).toContain('2026-12-14');
  expect(message).toContain('Rain');
  expect(message).toContain('typical');
  expect(message).toContain('Passport (Documents)');
});

test('AIG-02 returns valid suggestions with their categories', async () => {
  mockGroq({ items: [
    { item_name: 'Waterproof jacket', category: 'Clothing', reason: 'Rain on the first day' },
    { item_name: 'EU plug adapter (Type C/E)', category: 'Electronics', reason: 'France uses Type C/E' },
  ] });

  await expect(generate()).resolves.toEqual([
    { item_name: 'Waterproof jacket', category: 'Clothing', reason: 'Rain on the first day' },
    { item_name: 'EU plug adapter (Type C/E)', category: 'Electronics', reason: 'France uses Type C/E' },
  ]);
});

test('AIG-03 removes items already on the list and repeated suggestions', async () => {
  mockGroq({ items: [
    { item_name: '  passport ', category: 'Documents', reason: 'Needed' },
    { item_name: 'Umbrella', category: 'Others', reason: 'Rain' },
    { item_name: 'UMBRELLA', category: 'Others', reason: 'Rain again' },
  ] });

  const items = await generate();
  expect(items.map((i) => i.item_name)).toEqual(['Umbrella']);
});

test('AIG-04 unknown categories become Others; empty or bad names are dropped', async () => {
  mockGroq({ items: [
    { item_name: 'Snacks', category: 'Food', reason: 'Long train ride' },
    { item_name: '   ', category: 'Clothing', reason: 'Blank' },
    { item_name: 'Bad\u0007name', category: 'Clothing', reason: 'Control character' },
    { item_name: 'x'.repeat(101), category: 'Clothing', reason: 'Too long' },
  ] });

  await expect(generate()).resolves.toEqual([
    { item_name: 'Snacks', category: 'Others', reason: 'Long train ride' },
  ]);
});

test('AIG-05 returns at most 12 suggestions', async () => {
  mockGroq({ items: Array.from({ length: 20 }, (_, i) => ({
    item_name: `Item ${i}`, category: 'Others', reason: 'Useful',
  })) });

  await expect(generate()).resolves.toHaveLength(12);
});

test('AIG-06 a cut-off answer gives a 502 AiError', async () => {
  mockGroq({ finishReason: 'length', content: '{"items": [' });
  await expect(generate()).rejects.toMatchObject({ name: 'AiError', status: 502 });
});

test('AIG-07 a reply that is not JSON gives a 502 AiError', async () => {
  mockGroq({ content: 'not json' });
  await expect(generate()).rejects.toMatchObject({ status: 502 });
});

test('AIG-08 Groq rate limiting (429) gives a 503 AiError', async () => {
  mockGroq({ status: 429, body: { error: { message: 'Rate limit reached', type: 'rate_limit' } } });
  await expect(generate()).rejects.toMatchObject({ name: 'AiError', status: 503 });
});

test('AIG-09 a rejected API key (401) or a Groq server error (500) is handled', async () => {
  mockGroq({ status: 401, body: { error: { message: 'Invalid API Key' } } });
  await expect(generate()).rejects.toMatchObject({ status: 503 });

  mockGroq({ status: 500, body: {} });
  await expect(generate()).rejects.toMatchObject({ status: 502 });
});

test('AIG-10 no API key configured gives a 503 AiError without calling Groq', async () => {
  delete process.env.GROQ_API_KEY;
  mockGroq();

  await expect(generate()).rejects.toMatchObject({ name: 'AiError', status: 503 });
  expect(global.fetch).not.toHaveBeenCalled();
});
