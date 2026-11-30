// Itinerary insights API: timing warnings and a suggested activity order.
// You Jun

const Activity = require('../models/activityModel');
const { analyzeItinerary, DEFAULT_MIN_GAP_MINUTES } = require('../services/itineraryInsights');

const MAX_GAP_MINUTES = 240;

// GET /api/trips/:tripId/activities/insights?minGap=30
// requireTripAccess() runs first and sets req.tripId.
async function getInsights(req, res) {
  let minGapMinutes = DEFAULT_MIN_GAP_MINUTES;

  if (req.query.minGap !== undefined) {
    const value = Number(req.query.minGap);
    if (!Number.isInteger(value) || value < 0 || value > MAX_GAP_MINUTES) {
      return res.status(400).json({
        error: `minGap must be a whole number of minutes from 0 to ${MAX_GAP_MINUTES}.`,
      });
    }
    minGapMinutes = value;
  }

  try {
    const activities = await Activity.findByTrip(req.tripId);
    return res.status(200).json(analyzeItinerary(activities, { minGapMinutes }));
  } catch (error) {
    console.error('Error building itinerary insights:', error);
    return res.status(500).json({
      error: 'Unable to check the itinerary. Please try again.',
    });
  }
}

module.exports = { getInsights };
