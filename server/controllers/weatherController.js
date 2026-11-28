// Author: Pyae Phyo Maung ( Luis )
// Student ID: 2535128
// Class: DIT/2B/02

// GET /api/trips/:tripId/weather
// requireAuth and requireTripAccess run first, so req.tripId is a trip the user can see.

const Trip = require('../models/tripModel');
const weatherService = require('../services/weatherService');
const { serverError } = require('../utils/errors');

exports.forTrip = async (req, res) => {
  let trip;
  try {
    trip = await Trip.findById(req.tripId);
  } catch (err) {
    return serverError(res, err);
  }

  if (!trip) {
    return res.status(404).json({ error: 'Trip not found or you do not have access.' });
  }

  try {
    const weather = await weatherService.getTripWeather(trip);
    return res.json(weather);
  } catch (err) {
    if (err instanceof weatherService.WeatherError) {
      return res.status(err.status).json({ error: err.message });
    }
    return serverError(res, err);
  }
};
