# QA test cases: Packing list, weather and Smart packing

**Feature owner:** Pyae Phyo Maung (Luis)
**Covers:** packing list API, trip weather, AI packing suggestions, packing page UI
**Last updated:** 29 Nov 2026

## How these tests are run

| Group | IDs | How | Where |
|---|---|---|---|
| Packing list API | PKG-01 to PKG-23 | Automated (Jest + Supertest, test database) | `tests/api/packing.test.js` |
| Weather service | WTH-01 to WTH-08 | Automated (Jest, `fetch` mocked) | `tests/api/weather.test.js` |
| AI suggestion service | AIG-01 to AIG-10 | Automated (Jest, `fetch` mocked) | `tests/api/packingAi.test.js` |
| Weather and generate endpoints | PKA-01 to PKA-10 | Manual (API client such as Postman or curl) | This document |
| Packing page UI | PKU-01 to PKU-20 | Manual (browser) | This document |

- **Automated tests** run on every push and pull request to `main` through GitHub Actions (`npm test`).
- **No live APIs in CI:** the weather and AI tests replace `fetch` with fake Open-Meteo and Groq responses, so CI needs no network, API key or Groq account.
- **Status of automated tests:** "Pass" means passed in CI run
  [46183348794](https://github.com/JekielYoung/CICD_CODERS_CA2/actions/runs/46183348794) on commit `31c2cfe`.
- **Manual tests:** fill in **Actual result** and **Status** (Pass / Fail) when you run them.

**Test users for the automated packing tests:**
- **owner:** created the trip.
- **member:** added to the trip.
- **outsider:** not on the trip.

---

## 1. Packing list API (automated)

File: `tests/api/packing.test.js`

### 1A. Add an item: `POST /api/trips/:tripId/packing`

| ID | Scenario | Test data | Expected result | Status |
|---|---|---|---|---|
| PKG-01 | Add an item with spaces around the name and no category | `item_name: "  Passport  "` | 201; name saved as `Passport`; category `Others`; unchecked; `created_by` is the owner | Pass |
| PKG-02 | Every category in the enum is accepted | Clothing, Electronics, Toiletries, Documents, Others | 201 for each; category saved as sent | Pass |
| PKG-03 | Invalid input is rejected and the field is named | Missing name, blank, zero-width only, control character, 256 characters, `null`, number; category `Food`, `clothing`, `null` | 400 with `field` = `item_name` or `category` | Pass |
| PKG-04 | SQL injection text is stored as plain text | `Robert'); DROP TABLE packing_item;--` | 201; name saved exactly as typed; table intact | Pass |
| PKG-05 | Outsider adds to someone else's trip | Outsider's token | 404 (the trip is not revealed) | Pass |
| PKG-06 | Invalid or unknown trip ID | `abc`, `0`, `-1`, `1.5`, `1e3`, `99999999999`; unknown valid ID | 400 for malformed IDs; 404 for an unknown trip | Pass |
| PKG-07 | Not logged in | No token | 401 | Pass |
| PKG-08 | Item limit per trip | Trip already has 200 items | 400; item not added | Pass |

### 1B. View the list: `GET /api/trips/:tripId/packing`

| ID | Scenario | Test data | Expected result | Status |
|---|---|---|---|---|
| PKG-09 | Member views the list with counts | 3 items, 1 ticked | 200; `total` 3, `packed` 1, all 3 items returned | Pass |
| PKG-10 | Each item says who added it | Item added by member | `created_by` is the member's ID | Pass |
| PKG-11 | Outsider or logged-out user views the list | Outsider's token; no token | 404 for outsider; 401 with no token | Pass |
| PKG-12 | Invalid or unknown trip ID | `abc`, `0`, `-1`, `1.5`; unknown ID | 400; 404 | Pass |

### 1C. Edit or tick an item: `PATCH /api/packing/:itemId`

| ID | Scenario | Test data | Expected result | Status |
|---|---|---|---|---|
| PKG-13 | Creator renames and changes the category | `"  New  "`, `Documents` | 200; name `New`, category `Documents` | Pass |
| PKG-14 | Trip owner edits an item a member added | Owner renames member's item | 200; name changed | Pass |
| PKG-15 | Member edits someone else's item | Member renames or recategorises owner's item | 403 for both; item unchanged | Pass |
| PKG-16 | Any member ticks and unticks an item | `is_checked: true`, then `false` | 200; value saved each time | Pass |
| PKG-17 | Empty or invalid body | `{}`, blank name, `null` name, category `Food`, `is_checked: "true"`, `is_checked: 1` | 400 for each | Pass |
| PKG-18 | Unknown item, or an item on a trip the user cannot see | Item `99999999`; item on another user's private trip | 404 for both | Pass |

### 1D. Delete an item: `DELETE /api/packing/:itemId`

| ID | Scenario | Test data | Expected result | Status |
|---|---|---|---|---|
| PKG-19 | Member deletes their own item, then tries again | Member's item | 200 `deleted: true`; second delete 404 | Pass |
| PKG-20 | Owner deletes any item | Item added by member | 200 | Pass |
| PKG-21 | Member deletes someone else's item | Owner's item | 403; item still on the list | Pass |
| PKG-22 | Outsider or logged-out user deletes | Outsider's token; no token | 404; 401 | Pass |
| PKG-23 | Item's author account is deleted | Delete the member who added it | Item kept with `created_by: null`; owner can still delete it (200) | Pass |

---

## 2. Weather service (automated, Open-Meteo mocked)

File: `tests/api/weather.test.js`. "Today" is fixed at 10 Jan 2026 in these tests.

| ID | Scenario | Test data | Expected result | Status |
|---|---|---|---|---|
| WTH-01 | Trip within the forecast window | Paris, 12–14 Jan | `source: "forecast"`; 3 days; e.g. `Mon 12`, `2–8°C`, `Rain`; archive API not called | Pass |
| WTH-02 | Trip beyond the forecast window | Paris, 1–2 Mar | `source: "typical"`; averages of 3 past years (3 archive calls); forecast API not called | Pass |
| WTH-03 | Trip crosses the 16-day limit | 24–27 Jan | `source: "mixed"`; first 2 days forecast, last 2 typical | Pass |
| WTH-04 | Trip longer than 16 days | 10 Jan – 20 Feb | Only 16 days returned; `truncated: true` | Pass |
| WTH-05 | Country given after a comma | "Paris, France" when the search also returns Paris, Texas | France is chosen | Pass |
| WTH-06 | Destination cannot be found | "Nowhereville" | `WeatherError` 404 | Pass |
| WTH-07 | Open-Meteo is down | API answers 500 | `WeatherError` 502 | Pass |
| WTH-08 | Typical weather for 29 February | 29 Feb 2028, 1 and 4 years back | 28 Feb 2027 (not a leap year); 29 Feb 2024 | Pass |

---

## 3. AI suggestion service (automated, Groq mocked)

File: `tests/api/packingAi.test.js`

| ID | Scenario | Test data | Expected result | Status |
|---|---|---|---|---|
| AIG-01 | Request sent to Groq | Paris trip, 2 weather days, "Passport" on the list | Groq URL, `Bearer` key, model `openai/gpt-oss-120b`, strict JSON schema; message includes destination, dates, weather and current items | Pass |
| AIG-02 | Valid suggestions | 2 items with valid categories | Both returned unchanged | Pass |
| AIG-03 | Duplicates removed | "passport" (already on list), "Umbrella" twice | Only one "Umbrella" returned | Pass |
| AIG-04 | Bad items cleaned | Category `Food`; blank name; control character; 101-character name | `Food` becomes `Others`; the other three dropped | Pass |
| AIG-05 | Too many suggestions | 20 items | 12 returned | Pass |
| AIG-06 | Answer cut off | `finish_reason: "length"` | `AiError` 502 | Pass |
| AIG-07 | Answer is not JSON | `"not json"` | `AiError` 502 | Pass |
| AIG-08 | Groq rate limit | Groq answers 429 | `AiError` 503 ("AI service is busy") | Pass |
| AIG-09 | Bad key or Groq error | Groq answers 401; then 500 | 503; then 502 | Pass |
| AIG-10 | No API key on the server | `GROQ_API_KEY` not set | `AiError` 503; Groq never called | Pass |

---

## 4. Weather and generate endpoints (manual)

The services behind these routes are covered by WTH and AIG above. These cases check the routes themselves: login, trip access and rate limit.

**Preconditions:**
- The server is running, and you can log in as a trip member and as an outsider.
- For PKA-07 and PKA-08, `GROQ_API_KEY` is set in `.env`.

| ID | Scenario | Steps | Expected result | Actual result | Status |
|---|---|---|---|---|---|
| PKA-01 | Weather for a trip member | `GET /api/trips/:tripId/weather` with a member's token | 200; `location`, `source`, `note`, `truncated`, `days[]` (each with `label`, `temp`, `summary`, `source`) | | |
| PKA-02 | Weather without logging in | Same request, no token | 401 | | |
| PKA-03 | Weather for an outsider | Same request, outsider's token | 404 | | |
| PKA-04 | Weather with an invalid trip ID | `GET /api/trips/abc/weather` | 400 "Invalid trip ID." | | |
| PKA-05 | Weather for an unknown destination | Trip with destination "Xyzzyqq" | 404 "Could not find …" | | |
| PKA-06 | Generate without logging in | `POST /api/trips/:tripId/packing/generate`, no token | 401 | | |
| PKA-07 | Generate for a trip member | Same request with a member's token | 200; `items[]` (each with `item_name`, `category` from the 5 categories, `reason`), `weather[]`, `note`; nothing added to the packing list | | |
| PKA-08 | Generate for an outsider | Outsider's token | 404 "Trip not found." | | |
| PKA-09 | Generate rate limit | Send 11 generate requests within 15 minutes as one user | Requests 1–10 processed; request 11 gets 429 "Too many suggestion requests…" | | |
| PKA-10 | Generate with no API key | Remove `GROQ_API_KEY`, restart, send a generate request | 503 "AI suggestions are not set up on this server." | | |

---

## 5. Packing page UI (manual)

**Preconditions:**
- Logged in as a trip member, with `GROQ_API_KEY` set.
- Open `/packing.html?tripId=<id>` and press Ctrl+F5 to load the latest files.

### 5A. Access and navigation

| ID | Scenario | Steps | Expected result | Actual result | Status |
|---|---|---|---|---|---|
| PKU-01 | Logged out | Log out, then open `/packing.html?tripId=<id>` | Sent to the login page before the packing page shows | | |
| PKU-02 | Logo goes home | Click the Orbit logo | Home page (list of trips) opens | | |

### 5B. Smart packing column

| ID | Scenario | Steps | Expected result | Actual result | Status |
|---|---|---|---|---|---|
| PKU-03 | Open and close the column | Click **☰ Smart packing**; click it again; open it and click **×** | Column appears on the right and closes each time; the packing list stays usable while it is open | | |
| PKU-04 | Choice is remembered | Open the column, refresh; close it, refresh | Stays open after the first refresh, closed after the second | | |
| PKU-05 | Weather summary | Open the column | Note (forecast or typical weather) and one box per trip day (date, temperature, conditions). No AI call is made (check the Network tab) | | |
| PKU-06 | Loading state | Click **Generate suggestions** | Button shows "Generating…" and is disabled; list shows "Generating suggestions…"; a second click sends no second request | | |
| PKU-07 | Suggestions shown | Wait for the result | Cards with item name, reason, category and **Add to list**; button changes to "Regenerate suggestions" | | |
| PKU-08 | Keep a suggestion | Click **Add to list** on one card | Item appears in the matching category; toast "Added …"; card removed from the suggestions | | |
| PKU-09 | Discard a suggestion | Click **×** on one card | Card removed; nothing added to the list | | |
| PKU-10 | All suggestions used | Keep or discard every card | "Everything suggested is on your list. Click Regenerate …" | | |
| PKU-11 | Error state | Remove `GROQ_API_KEY`, restart, click Generate | Panel shows "AI suggestions are not set up on this server."; button works again | | |
| PKU-12 | Rate-limit message | Click Generate or Regenerate 11 times within 15 minutes | 11th attempt shows "Too many suggestion requests…" in the panel | | |

### 5C. Packing list layout

| ID | Scenario | Steps | Expected result | Actual result | Status |
|---|---|---|---|---|---|
| PKU-13 | No gaps between cards | Have categories of very different lengths | Cards stack in two columns with no empty space beside short cards | | |
| PKU-14 | Click anywhere on a row | Click an item's name or the empty space in its row | Item is ticked or unticked | | |
| PKU-15 | Packed items move down | Tick the first item in a category | It moves below the unticked items, struck through and dimmed | | |
| PKU-16 | Finished category folds | Tick every item in a category | Count changes to green "✓ All packed"; card folds to its heading; **Show** opens it, **Hide** folds it | | |
| PKU-17 | Packed filter does not fold | Finish a category, then choose the **Packed** filter | The category's items are listed (not folded) | | |
| PKU-18 | Delete icon | Hover over a row; then Tab to a row's delete button | Bin icon appears on hover and on keyboard focus; clicking it removes the item and shows a toast | | |
| PKU-19 | Add an item | Click **+ Add item**, type a name, press Enter | Item added to that category; input stays open for the next item | | |
| PKU-20 | Narrow screen | Resize the window below 900px with the column open | Smart packing shows above the list; categories in one column below 760px | | |
