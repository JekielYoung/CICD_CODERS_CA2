// Itinerary Page (Jekiel Young)
const express = require('express');

const trip = require('../controllers/tripController');
const activity = require('../controllers/activityController');
const insights = require('../controllers/insightsController');
const weather = require('../controllers/weatherController');
const summary = require('../controllers/summaryController');
const { summaryLimiter } = require('../middleware/rateLimiters');

const requireAuth = require('../middleware/requireAuth');

// Check if the user is a owner or member of the trip
const requireTripAccess = require('../middleware/requireTripAccess');

const router = express.Router();

// Authenticate user before every endpoint
router.use(requireAuth);

// Trips
// Display all trips
router.get('/', trip.list);

// Create a new trip
router.post('/', trip.create);

// Display the trip details
router.get('/:tripId', requireTripAccess(), trip.detail);

// Edit the trip's name, destination and dates (Owner only) (Jason)
router.patch('/:tripId', requireTripAccess(true), trip.update);

// Delete the trip and everything in it (Owner only) (Jason)
router.delete('/:tripId', requireTripAccess(true), trip.remove);

// Extend the trip's end date by one day. (Owner only)
router.post('/:tripId/extend-day', requireTripAccess(true), trip.extendDay);

// Add an existing registered Orbit user to a trip
router.post('/:tripId/members', requireTripAccess(true), trip.addMember);

// Weather for the trip's destination and dates (Pyae Phyo Maung)
// Live forecast within 16 days, typical weather beyond that
router.get('/:tripId/weather', requireTripAccess(), weather.forTrip);


// Activities
// Display all activities saved for a trip
router.get('/:tripId/activities', requireTripAccess(), activity.list);

// Add a new activity to a trip
router.post('/:tripId/activities', requireTripAccess(), activity.create);

// Timing warnings and a suggested activity order
router.get('/:tripId/activities/insights', requireTripAccess(), insights.getInsights);

// AI summary of the whole itinerary: overview, each day, reminders (Jason)
router.post('/:tripId/activities/summary', requireTripAccess(), summaryLimiter, summary.summarize);

// Saves the day when a user drags a activity (Sprint 3)
// router.patch('/:tripId/activities/reorder', requireTripAccess(), activity.reorder);

// Saves the day when a user drags a activity (Sprint 3)
// router.patch('/:tripId/activities/reorder', requireTripAccess(), activity.reorder);
// Save the new day and position before the parameterized activity route.
router.patch('/:tripId/activities/reorder', requireTripAccess(), activity.reorder);

// Update an existing activity details
router.patch('/:tripId/activities/:activityId', requireTripAccess(), activity.update);

// Delte an Activity
router.delete('/:tripId/activities/:activityId', requireTripAccess(), activity.remove);


module.exports = router;
