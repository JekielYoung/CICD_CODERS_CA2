// Activity Summarizer API (Jason)
// POST /api/trips/:tripId/activities/summary
//   -> 200 { trip_id, activity_count, overview, days: [{ date, summary, highlights }], reminders,
//            generated_at }
// requireTripAccess() runs first (any member of the trip) and sets req.tripId.
// summaryLimiter limits how often one user can ask, because each call uses the AI.
const Trip = require('../models/tripModel');
const Activity = require('../models/activityModel');
const { summarizeItinerary, SummaryError } = require('../services/activitySummaryService');

async function summarize(req, res) {
  try {
    const tripId = req.tripId;
    const [trip, activities] = await Promise.all([
      Trip.findById(tripId),
      Activity.findByTrip(tripId),
    ]);

    if (!trip) return res.status(404).json({ error: 'Trip not found.' });

    // Nothing to summarize: answer straight away without calling the AI
    if (activities.length === 0) {
      return res.status(400).json({ error: 'Add some activities first, then summarize the trip.' });
    }

    const summary = await summarizeItinerary({ trip, activities });

    return res.status(200).json({
      trip_id: tripId,
      activity_count: activities.length,
      ...summary,
      generated_at: new Date().toISOString(),
    });
  } catch (error) {
    if (error instanceof SummaryError) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('Error summarizing itinerary:', error);
    return res.status(500).json({ error: 'Unable to summarize the itinerary. Please try again.' });
  }
}

module.exports = { summarize };
