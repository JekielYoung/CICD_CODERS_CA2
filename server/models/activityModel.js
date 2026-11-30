// PostgreSQL queries for itinerary activities
// Jekiel Young
const pool = require('../db');

const activityColumns = `a.activity_id,a.trip_id,a.title,a.location,
  to_char(a.activity_date,'YYYY-MM-DD') AS activity_date,
  to_char(a.start_time,'HH24:MI') AS start_time,
  to_char(a.end_time,'HH24:MI') AS end_time,a.notes,a.status,a.display_order`;

// Resolve equal positions by ID so the API, itinerary and insights agree on the displayed order.
async function findByTrip(tripId) {
  const { rows } = await pool.query(`SELECT ${activityColumns} FROM public.activity a
    WHERE a.trip_id=$1 ORDER BY activity_date,display_order,activity_id`,[tripId]);
  return rows;
}

// Run activity changes one at a time per trip so simultaneous edits cannot interfere with the saved order.
async function withTripLock(tripId, work) {
  const client = await pool.connect();
  try {
    // Lock the trip until the activity changes finish so concurrent writes cannot calculate conflicting positions.
    await client.query('BEGIN');
    await client.query('SELECT trip_id FROM public.trip WHERE trip_id=$1 FOR UPDATE', [tripId]);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    // Undo the transaction if any database update fails to avoid a partially reordered itinerary.
    await client.query('ROLLBACK');
    throw error;
  } finally {
    // Return the connection to the pool even if the operation fails.
    client.release();
  }
}

// Add new activities to the end of their scheduled day while holding the trip lock.
async function create(tripId, b) {
  return withTripLock(tripId, async client => {
    const { rows } = await client.query(`INSERT INTO public.activity
      (trip_id,title,location,activity_date,start_time,end_time,notes,status,display_order)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,
        (SELECT COALESCE(MAX(display_order)+1,0) FROM public.activity
         WHERE trip_id=$1 AND activity_date=$4)) RETURNING activity_id`,
      [tripId,b.title,b.location,b.activity_date,b.start_time,b.end_time,b.notes,b.status]);
    return rows[0];
  });
}

// Preserve the position for same-day edits; append to the new day if the date changes.
async function update(tripId,activityId,b) {
  return withTripLock(tripId, async client => {
    const {rowCount} = await client.query(`UPDATE public.activity a
      SET title=$1,location=$2,activity_date=$3,start_time=$4,end_time=$5,notes=$6,status=$7,
      display_order=CASE WHEN a.activity_date=$3::date THEN a.display_order ELSE
        (SELECT COALESCE(MAX(other.display_order)+1,0) FROM public.activity other
         WHERE other.trip_id=$8 AND other.activity_date=$3::date) END
      WHERE a.trip_id=$8 AND a.activity_id=$9`,
      [b.title,b.location,b.activity_date,b.start_time,b.end_time,b.notes,b.status,tripId,activityId]);
    return rowCount > 0;
  });
}

// Delete only an activity belonging to this trip, without racing a reorder operation.
async function remove(tripId,activityId) {
  return withTripLock(tripId, async client => {
    const {rowCount}=await client.query('DELETE FROM public.activity WHERE trip_id=$1 AND activity_id=$2',[tripId,activityId]);
    return rowCount>0;
  });
}

// Move one activity before another activity, or append it to the target day.
async function reorder(tripId, activityId, targetDate, beforeId) {
  return withTripLock(tripId, async client => {
    // Reject destination dates outside the trip’s start and end dates.
    const { rowCount } = await client.query(
      'SELECT 1 FROM public.trip WHERE trip_id=$1 AND $2::date BETWEEN start_date AND end_date',
      [tripId, targetDate]);
    if (!rowCount) return 'invalid-date';

    // Read the trip’s existing activity order to prevent moving activities from another trip.
    const { rows } = await client.query(`SELECT activity_id,
      to_char(activity_date,'YYYY-MM-DD') AS activity_date
      FROM public.activity WHERE trip_id=$1
      ORDER BY activity_date,display_order,activity_id`, [tripId]);
    const moved = rows.find(a => a.activity_id === activityId);
    if (!moved) return 'not-found';
    // Remove the moving item from the destination list before inserting it at its new position.
    const destination = rows.filter(a => a.activity_date === targetDate && a.activity_id !== activityId);
    const index = beforeId === null ? destination.length : destination.findIndex(a => a.activity_id === beforeId);
    if (index < 0) return 'invalid-target';
    destination.splice(index, 0, moved);

    // Rebuild the source and target day orders in one transaction.
    const groups = [[targetDate, destination]];
    if (moved.activity_date !== targetDate) {
      groups.push([moved.activity_date, rows.filter(a => a.activity_date === moved.activity_date && a.activity_id !== activityId)]);
    }
    // Save consecutive positions starting at zero for each affected day, skipping empty days.
    for (const [date, items] of groups) {
      if (!items.length) continue;
      await client.query(`UPDATE public.activity a SET activity_date=$2::date,
        display_order=(ordered.position - 1)::int
        FROM unnest($3::int[]) WITH ORDINALITY AS ordered(id, position)
        WHERE a.trip_id=$1 AND a.activity_id=ordered.id`,
        [tripId, date, items.map(a => a.activity_id)]);
    }
    return 'ok';
  });
}

module.exports={findByTrip,create,update,remove,reorder};
