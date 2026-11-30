// server/routes/placesRoutes.js  (Jason)
// GET /api/places?q=kyo  -> { places: [{ id, label, name, kind, country, country_code, lat, lon }] }
// Used by public/js/shared/place-picker.js while the user types a destination.
const express = require('express');
const { rateLimit } = require('express-rate-limit');

const requireAuth = require('../middleware/requireAuth');
const { searchPlaces, PlacesUnavailableError } = require('../services/places');

const router = express.Router();

// Photon's public server asks for modest use: 60 searches a minute per user
const placesLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: Number(process.env.PLACES_RATE_MAX) || 60,
  keyGenerator: (req) => `user:${req.user.id}`,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ error: 'Too many searches. Please wait a moment.' }),
});

router.get('/', requireAuth, placesLimiter, async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length > 100) return res.status(400).json({ error: 'Search text must be at most 100 characters.' });
  if (q.length < 2) return res.json({ places: [] });

  try {
    const places = await searchPlaces(q, 6);
    return res.json({ places });
  } catch (err) {
    if (err instanceof PlacesUnavailableError) {
      console.warn(err.message);
      return res.status(503).json({ error: "We can't search destinations right now. Please try again shortly." });
    }
    console.error('Place search failed:', err);
    return res.status(500).json({ error: 'Place search failed.' });
  }
});

module.exports = router;
