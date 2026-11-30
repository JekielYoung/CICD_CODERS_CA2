// PostgreSQL queries relating to trips
// Jekiel Young 
const pool = require('../db');

const tripColumns = `t.trip_id, t.user_id, t.title, t.destination,
  to_char(t.start_date, 'YYYY-MM-DD') AS start_date,
  to_char(t.end_date, 'YYYY-MM-DD') AS end_date,
  t.description, t.is_public, t.traveler_count,
  t.destination_place_id, t.destination_country_code,
  t.destination_lat::float8 AS destination_lat, t.destination_lon::float8 AS destination_lon,
  t.cover_url, t.cover_alt, t.cover_photographer, t.cover_photographer_url, t.cover_page_url`;

async function findForUser(userId) {
  const { rows } = await pool.query(`SELECT ${tripColumns} FROM public.trip t
    WHERE t.user_id=$1 OR EXISTS
    (SELECT 1 FROM public.trip_member m WHERE m.trip_id=t.trip_id AND m.user_id=$1)
    ORDER BY t.start_date DESC, t.trip_id DESC`, [userId]);
  return rows;
}

// values.place: verified place from services/places.js (or null)
// values.cover: photo from services/coverPhoto.js (or null)
async function create(userId, values) {
  const place = values.place || {};
  const cover = values.cover || {};
  const { rows } = await pool.query(`INSERT INTO public.trip
    (user_id,title,destination,start_date,end_date,description,traveler_count,
     destination_place_id,destination_country_code,destination_lat,destination_lon,
     cover_url,cover_alt,cover_photographer,cover_photographer_url,cover_page_url)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING trip_id`,
    [userId,values.title,values.destination,values.start_date,
      values.end_date,values.description,values.travelers,
      place.id ?? null,place.country_code ?? null,place.lat ?? null,place.lon ?? null,
      cover.url ?? null,cover.alt ?? null,cover.photographer ?? null,
      cover.photographer_url ?? null,cover.page_url ?? null]);
  return rows[0];
}

async function findById(id) {
  const { rows } = await pool.query(`SELECT ${tripColumns} FROM public.trip t WHERE t.trip_id=$1`,[id]);
  return rows[0] || null;
}

async function getMembers(id) {
  const { rows } = await pool.query(`SELECT u.user_id,u.name,u.email,m.role::text AS role
    FROM public.trip_member m JOIN public.app_user u ON u.user_id=m.user_id
    WHERE m.trip_id=$1 ORDER BY CASE WHEN m.role='Owner' THEN 0 ELSE 1 END,u.name`,[id]);
  return rows;
}

async function getAccess(tripId, userId, db = pool) {
  const { rows } = await db.query(`SELECT t.user_id,
    CASE WHEN t.user_id=$2 THEN 'Owner' ELSE tm.role::text END AS role
    FROM public.trip t LEFT JOIN public.trip_member tm
      ON tm.trip_id=t.trip_id AND tm.user_id=$2
    WHERE t.trip_id=$1 AND (t.user_id=$2 OR tm.trip_member_id IS NOT NULL)`,[tripId,userId]);
  return rows[0] || null;
}

async function dateIsWithinTrip(tripId, date, db = pool) {
  const { rowCount } = await db.query(
    'SELECT 1 FROM public.trip WHERE trip_id=$1 AND $2::date BETWEEN start_date AND end_date',
    [tripId,date]);
  return rowCount > 0;
}

async function extendDay(id) {
  const { rows } = await pool.query(`UPDATE public.trip SET end_date=end_date+1 WHERE trip_id=$1
    RETURNING to_char(end_date,'YYYY-MM-DD') AS end_date`,[id]);
  return rows[0] || null;
}

async function findUserByEmail(email) {
  const { rows } = await pool.query('SELECT user_id,name FROM public.app_user WHERE LOWER(email)=$1',[email]);
  return rows[0] || null;
}

async function addMember(tripId,userId) {
  const { rows } = await pool.query(`INSERT INTO public.trip_member(trip_id,user_id,role)
    VALUES($1,$2,'Member') ON CONFLICT(trip_id,user_id) DO NOTHING
    RETURNING trip_member_id`,[tripId,userId]);
  return rows[0] || null;
}

// Activities dated outside [start, end]. Used before changing a trip's dates,
// so shortening a trip cannot leave activities on days that no longer exist.
async function countActivitiesOutside(tripId, start, end) {
  const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM public.activity
    WHERE trip_id=$1 AND (activity_date < $2::date OR activity_date > $3::date)`,
    [tripId, start, end]);
  return rows[0].n;
}

// Edit trip (Jason). values.place / values.cover are only given when the destination
// changed; otherwise the stored place and photo are kept as they are.
async function update(tripId, values) {
  const sets = ['title=$2', 'start_date=$3', 'end_date=$4', 'traveler_count=$5'];
  const params = [tripId, values.title, values.start_date, values.end_date, values.travelers];
  if (values.place) {
    const place = values.place;
    const cover = values.cover || {};
    params.push(values.destination, place.id, place.country_code ?? null,
      place.lat ?? null, place.lon ?? null,
      cover.url ?? null, cover.alt ?? null, cover.photographer ?? null,
      cover.photographer_url ?? null, cover.page_url ?? null);
    ['destination', 'destination_place_id', 'destination_country_code',
      'destination_lat', 'destination_lon', 'cover_url', 'cover_alt',
      'cover_photographer', 'cover_photographer_url', 'cover_page_url']
      .forEach((col, i) => sets.push(`${col}=$${6 + i}`));
  }
  const { rows } = await pool.query(`UPDATE public.trip t SET ${sets.join(', ')}
    WHERE t.trip_id=$1 RETURNING ${tripColumns}`, params);
  return rows[0] || null;
}

// Delete trip (Jason). Activities, packing items, documents and members go with it
// (ON DELETE CASCADE). Returns the uploaded files' URLs so the caller can remove them
// from disk, or null when the trip did not exist.
async function remove(tripId) {
  const { rows } = await pool.query(`WITH docs AS (
      SELECT file_url FROM public.document WHERE trip_id=$1)
    DELETE FROM public.trip WHERE trip_id=$1
    RETURNING (SELECT COALESCE(array_agg(file_url), '{}') FROM docs) AS file_urls`, [tripId]);
  return rows[0] ? rows[0].file_urls : null;
}

module.exports = {findForUser,create,findById,getMembers,getAccess,dateIsWithinTrip,
  extendDay,findUserByEmail,addMember,countActivitiesOutside,update,remove};
