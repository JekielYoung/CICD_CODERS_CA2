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

A shared packing checklist for each trip (`/packing.html?tripId=<id>`):

- **Checklist**: items in five categories that any trip member can add and tick off, with packing progress.
- **Trip weather**: a live forecast for trip days up to 15 days from today; typical weather for later days.
- **AI suggestions**: the **☰ Smart packing** column suggests items that fit the destination, dates and weather. Users keep or discard each one.

AI suggestions need a free Groq API key (no credit card). Add it to `.env` and restart the server:

```
GROQ_API_KEY=gsk_your_key_here
```

Get one at https://console.groq.com/keys. Without it, everything else still works. Never commit or share your key.

Endpoints, how it works and tests: [docs/packing.md](docs/packing.md).
