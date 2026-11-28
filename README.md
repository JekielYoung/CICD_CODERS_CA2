## Setup

This repo does **not** track `node_modules`, so clone and pull never touch
installed dependencies. Everyone installs them locally.

```bash
npm install     # first-time setup, or after pulling dependency changes
npm run dev     # start in development mode

#To create/update the database (PostgreSQL must be running)
npm run db:init
```

## Packing list and Smart packing

*Owner: Pyae Phyo Maung (Luis)*

The packing page (`/packing.html?tripId=<id>`) is a shared checklist for each trip. It also has a **Smart packing** column that shows the weather for the trip and suggests items with AI.

### Features

- **Shared checklist**
  - Items are sorted into five categories: Documents, Clothing, Electronics, Toiletries and Others.
  - Any trip member can add items and tick them off.
  - The trip owner can edit or delete any item. Other members can only edit or delete items they added.
- **Packing progress**
  - The heading shows "X of Y packed".
  - Packed items move to the bottom of their category, dimmed.
  - A finished category shows **✓ All packed** and folds to its heading.
- **Trip weather**
  - For trip days up to 15 days from today: the live forecast.
  - For later days: typical weather, the average of the same dates over the last 3 years.
- **AI suggestions**
  - **Generate suggestions** asks the AI for items that fit the destination, dates, weather and what is already packed.
  - Users keep a suggestion with **Add to list** or discard it with **×**. Nothing is added until they choose.
- **Layout**
  - The Smart packing column is shown or hidden with the **☰ Smart packing** button, and the choice is remembered.
  - The checklist stays usable while the column is open.

### Setup for AI suggestions

Weather works with no setup. AI suggestions need a free Groq API key (no credit card):

1. Create a key at https://console.groq.com/keys.
2. Add it to your `.env`:
   ```
   GROQ_API_KEY=gsk_your_key_here
   ```
3. Restart the server (`.env` is read only at start-up).

Without a key, everything else still works; the Smart packing column shows "AI suggestions are not set up on this server."

Never commit or share your key. `.env` is git-ignored, and CI fails if `.env` is committed.

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `GROQ_API_KEY` | For AI suggestions | none | Groq API key |
| `GENERATE_RATE_MAX` | No | `10` | AI suggestion requests allowed per user every 15 minutes |

### API endpoints

All endpoints need a logged-in user (`Authorization: Bearer <token>`). A user who is not the trip owner or a member gets `404`, so other people's trips are not revealed.

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/trips/:tripId/packing` | List items, with `total` and `packed` counts |
| POST | `/api/trips/:tripId/packing` | Add an item: `{ item_name, category? }` (max 200 items per trip) |
| PATCH | `/api/packing/:itemId` | Rename, recategorise or tick: `{ item_name?, category?, is_checked? }` |
| DELETE | `/api/packing/:itemId` | Delete an item |
| GET | `/api/trips/:tripId/weather` | Weather for the trip's destination and dates |
| POST | `/api/trips/:tripId/packing/generate` | AI packing suggestions; nothing is saved |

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

### How it works

- **Weather** (`server/services/weatherService.js`)
  - [Open-Meteo](https://open-meteo.com) (free, no key) converts the destination to coordinates, then gets the forecast or past weather.
  - "Today" is counted in the destination's timezone.
  - Results are cached in memory: forecasts for 1 hour, places and past weather for 24 hours.
- **AI suggestions** (`server/services/packingAiService.js`)
  - The trip details, weather and current items are sent to Groq (model `openai/gpt-oss-120b`).
  - Groq's strict JSON-schema mode makes the AI reply as `{ item_name, category, reason }`, with the category limited to the five above.
  - The server still checks every item: it removes duplicates and items already on the list, changes unknown categories to `Others`, and returns at most 12.

### Tests

```bash
npm test                                   # all API tests (needs TEST_DATABASE_URL)
npx jest tests/api/weather.test.js         # weather service, no database needed
npx jest tests/api/packingAi.test.js       # AI service, no database needed
```

| File | IDs | What it covers |
|---|---|---|
| `tests/api/packing.test.js` | PKG-01 – PKG-23 | Packing list API: validation, permissions, limits |
| `tests/api/weather.test.js` | WTH-01 – WTH-08 | Forecast, typical and mixed weather; errors |
| `tests/api/packingAi.test.js` | AIG-01 – AIG-10 | AI request, cleaning of suggestions, errors |

The weather and AI tests replace `fetch` with fake responses, so they and CI never call Open-Meteo or Groq and need no API key.

Full test cases, including manual API and UI checks, are in [docs/qa/packing-test-cases.md](docs/qa/packing-test-cases.md).