// Author: Pyae Phyo Maung ( Luis )
// Student ID: 2535128
// Class: DIT/2B/02

const express = require('express');
const packing = require('../controllers/packingController');
const requireAuth = require('../middleware/requireAuth');
const { generateLimiter } = require('../middleware/rateLimiters');
const requireTripAccess = require('../middleware/requireTripAccess');
const assignments = require('../controllers/assignmentController');

const router = express.Router();

// Get all packing items for a specific trip
router.get('/trips/:tripId/packing', requireAuth, packing.listItems);

// Add a new packing item to a trip
router.post('/trips/:tripId/packing', requireAuth, packing.createItem);

// Ask the AI for packing suggestions (destination, dates and weather). Nothing is saved.
router.post('/trips/:tripId/packing/generate', requireAuth, generateLimiter, packing.generateSuggestions);

// Choose who is bringing a shared item; [] unassigns it (Jason)
router.put('/trips/:tripId/packing/:itemId/assignees', requireAuth, requireTripAccess(), assignments.setAssignees);

// Update an existing packing item
router.patch('/packing/:itemId', requireAuth, packing.updateItem);

// Delete a packing item
router.delete('/packing/:itemId', requireAuth, packing.deleteItem);

module.exports = router;