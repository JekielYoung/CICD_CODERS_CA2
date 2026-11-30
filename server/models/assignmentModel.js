// Packing item assignments: who is bringing which shared item (Jason)
// Table: item_assignment (trip_id, item_id, trip_member_id), see database/schema.sql section 7.
// The composite foreign keys there make sure the item and the member belong to the same trip.
const db = require('../db');

// Everyone on the trip, owner first, for the "Who's bringing it?" dialog and the filter
async function listMembers(tripId) {
  const { rows } = await db.query(
    `SELECT m.trip_member_id, m.user_id, u.name, m.role::text AS role
       FROM trip_member m
       JOIN app_user u ON u.user_id = m.user_id
      WHERE m.trip_id = $1
      ORDER BY CASE WHEN m.role = 'Owner' THEN 0 ELSE 1 END, u.name, m.trip_member_id`,
    [tripId]
  );
  return rows;
}

// All assignments on the trip as { item_id -> [trip_member_id, ...] }
async function mapForTrip(tripId) {
  const { rows } = await db.query(
    `SELECT item_id, trip_member_id
       FROM item_assignment
      WHERE trip_id = $1
      ORDER BY assignment_id`,
    [tripId]
  );
  const byItem = new Map();
  for (const row of rows) {
    if (!byItem.has(row.item_id)) byItem.set(row.item_id, []);
    byItem.get(row.item_id).push(row.trip_member_id);
  }
  return byItem;
}

// Replaces the item's assignees with memberIds (an empty list unassigns it).
// Runs in one transaction so two people saving at once can't leave a half-saved list.
// Returns false when the item is not on this trip.
async function setForItem(tripId, itemId, memberIds) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');

    // Lock the item row so concurrent saves for the same item run one after the other
    const item = await client.query(
      'SELECT 1 FROM packing_item WHERE item_id = $1 AND trip_id = $2 FOR UPDATE',
      [itemId, tripId]
    );
    if (item.rowCount === 0) {
      await client.query('ROLLBACK');
      return false;
    }

    await client.query(
      'DELETE FROM item_assignment WHERE item_id = $1 AND trip_id = $2',
      [itemId, tripId]
    );
    if (memberIds.length) {
      await client.query(
        `INSERT INTO item_assignment (trip_id, item_id, trip_member_id)
         SELECT $1, $2, UNNEST($3::int[])`,
        [tripId, itemId, memberIds]
      );
    }

    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { listMembers, mapForTrip, setForItem };
