# Packing list and Smart packing: technical details

*Owner: Pyae Phyo Maung (Luis)*. Overview and setup are in the [README](../README.md).

## Environment variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `GROQ_API_KEY` | For AI suggestions | none | Groq API key (free at https://console.groq.com/keys) |
| `GENERATE_RATE_MAX` | No | `10` | AI suggestion requests allowed per user every 15 minutes |

## API endpoints

All endpoints need a logged-in user (`Authorization: Bearer <token>`). A user who is not the trip owner or a member gets `404`, so other people's trips are not revealed.

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/trips/:tripId/packing` | List items, with `total` and `packed` counts |
| POST | `/api/trips/:tripId/packing` | Add an item: `{ item_name, category? }` (max 200 items per trip) |
| PATCH | `/api/packing/:itemId` | Rename, recategorise or tick: `{ item_name?, category?, is_checked? }` |
| DELETE | `/api/packing/:itemId` | Delete an item |
| GET | `/api/trips/:tripId/weather` | Weather for the trip's destination and dates |
| POST | `/api/trips/:tripId/packing/generate` | AI packing suggestions; nothing is saved |

Permissions:
- Any trip member can add and tick items.
- The trip owner can edit or delete any item. Other members can only edit or delete items they added.

The generate endpoint returns:

```json
{
  "trip_id": 1,
  "items": [
    { "item_name": "Waterproof jacket", "category": "Clothing", "reason": "Rain expected on 2 days" }
  ],
  "weather": [ { "date": "2026-12-14", "label": "Mon 14", "temp": "4–7°C", "summary": "Mostly dry", "source": "typical" } ],
  "note": "Your trip is 16 days away, so this is typical weather for Paris, France…"
}
```

**Errors:**

| Code | When |
|---|---|
| 429 | More than 10 generate requests from one user in 15 minutes |
| 503 | No API key, or the AI is busy |
| 502 | The AI or Open-Meteo failed, or the AI's answer was unusable |

## How it works

- **Weather** (`server/services/weatherService.js`)
  - [Open-Meteo](https://open-meteo.com) (free, no key) converts the destination to coordinates.
  - Trip days up to 15 days from today get the live forecast. Later days get typical weather: the average of the same dates over the last 3 years.
  - "Today" is counted in the destination's timezone.
  - Results are cached in memory: forecasts for 1 hour, places and past weather for 24 hours.
- **AI suggestions** (`server/services/packingAiService.js`)
  - The trip details, weather and current items are sent to Groq (model `openai/gpt-oss-120b`).
  - Groq's strict JSON-schema mode makes the AI reply as `{ item_name, category, reason }`, with the category limited to Documents, Clothing, Electronics, Toiletries or Others.
  - The server still checks every item: it removes duplicates and items already on the list, changes unknown categories to `Others`, and returns at most 12.

## Tests

| File | IDs | What it covers |
|---|---|---|
| `tests/api/packing.test.js` | PKG-01 – PKG-23 | Packing list API: validation, permissions, limits |
| `tests/api/weather.test.js` | WTH-01 – WTH-08 | Forecast, typical and mixed weather; errors |
| `tests/api/packingAi.test.js` | AIG-01 – AIG-10 | AI request, cleaning of suggestions, errors |

```bash
npx jest tests/api/weather.test.js     # no database needed
npx jest tests/api/packingAi.test.js   # no database needed
```

The weather and AI tests replace `fetch` with fake responses, so they and CI never call Open-Meteo or Groq and need no API key.

Full test cases, including manual API and UI checks: [qa/packing-test-cases.md](qa/packing-test-cases.md).
