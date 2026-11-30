// Packing item assignments (Jason)
// PUT /api/trips/:tripId/packing/:itemId/assignees   { trip_member_ids: [3, 7] }
//   -> 200 { item_id, assignees: [{ trip_member_id, user_id, name }] }
// Any member of the trip may assign or unassign an item, for anyone on the trip,
// in the same way any member can tick an item as packed.
// requireTripAccess() has already checked that the user is on the trip (req.tripId).
const Assignments = require('../models/assignmentModel');
const { serverError } = require('../utils/errors');

const MAX_ID = 2147483647; // largest PostgreSQL INT
const MAX_ASSIGNEES = 100; // a trip has at most 100 travellers

function parseId(value) {
  if (!/^\d+$/.test(String(value))) return null;
  const n = Number(value);
  return n >= 1 && n <= MAX_ID ? n : null;
}

const badRequest = (res, error, field) => res.status(400).json({ error, field });

async function setAssignees(req, res) {
  try {
    const tripId = req.tripId;
    const itemId = parseId(req.params.itemId);
    if (!itemId) return badRequest(res, 'Invalid item id.', 'itemId');

    const ids = req.body?.trip_member_ids;
    if (!Array.isArray(ids) || ids.length > MAX_ASSIGNEES) {
      return badRequest(res, 'trip_member_ids must be a list of trip members.', 'trip_member_ids');
    }
    const memberIds = [...new Set(ids.map(parseId))];
    if (memberIds.includes(null)) {
      return badRequest(res, 'trip_member_ids must be a list of trip members.', 'trip_member_ids');
    }

    // Every id must be someone on this trip (the database would also refuse it,
    // but checking first gives a clear 400 instead of a foreign key error)
    const members = await Assignments.listMembers(tripId);
    const byId = new Map(members.map((m) => [m.trip_member_id, m]));
    if (memberIds.some((id) => !byId.has(id))) {
      return badRequest(res, 'You can only assign items to people on this trip.', 'trip_member_ids');
    }

    const saved = await Assignments.setForItem(tripId, itemId, memberIds);
    if (!saved) return res.status(404).json({ error: 'Packing item not found.' });

    return res.json({
      item_id: itemId,
      assignees: memberIds.map((id) => {
        const { trip_member_id, user_id, name } = byId.get(id);
        return { trip_member_id, user_id, name };
      }),
    });
  } catch (err) {
    return serverError(res, err);
  }
}

module.exports = { setAssignees };
