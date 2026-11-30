// Itinerary insights: rule-based checks on a trip's activities.
// 1. Finds activities that overlap or leave too little time between them.
// 2. Suggests putting each day's activities in time order.
//
// Pure functions with no database access, so they are easy to test and
// can later be combined with an AI model without changing the API.
// You Jun

const DEFAULT_MIN_GAP_MINUTES = 30;

// "09:30" -> 570. Returns null for missing or invalid times.
function toMinutes(time) {
  if (typeof time !== 'string') return null;
  const match = /^(\d{2}):(\d{2})/.exec(time);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function sameText(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}

// Small version of an activity for the API response.
function brief(activity) {
  return {
    activity_id: activity.activity_id,
    title: activity.title,
    start_time: activity.start_time || null,
    end_time: activity.end_time || null,
    location: activity.location || null,
  };
}

// The order the itinerary page shows activities in (same as itinerary.js).
function byDisplayOrder(a, b) {
  return (a.display_order ?? 0) - (b.display_order ?? 0) || a.activity_id - b.activity_id;
}

// Earlier start first; if two start together, the one with an end time first.
function byTime(a, b) {
  const startDiff = toMinutes(a.start_time) - toMinutes(b.start_time);
  if (startDiff !== 0) return startDiff;
  const endA = toMinutes(a.end_time);
  const endB = toMinutes(b.end_time);
  if (endA !== endB) {
    if (endA === null) return 1;
    if (endB === null) return -1;
    return endA - endB;
  }
  return a.activity_id - b.activity_id;
}

function groupByDate(activities) {
  const days = new Map();
  for (const activity of activities) {
    if (!days.has(activity.activity_date)) days.set(activity.activity_date, []);
    days.get(activity.activity_date).push(activity);
  }
  return [...days.entries()].sort(([a], [b]) => a.localeCompare(b));
}

// ======================================
// 1. ACTIVITIES TOO CLOSE TOGETHER
// ======================================

function findTimingIssues(date, dayActivities, minGapMinutes) {
  const timed = dayActivities
    .filter((a) => toMinutes(a.start_time) !== null)
    .sort(byTime);

  const issues = [];
  // The earlier activity that finishes last. The next activity can only
  // start once this one is over, so it is the one to compare with.
  let latest = null;
  // The activity just before this one in time order.
  let previous = null;

  for (const current of timed) {
    const currentStart = toMinutes(current.start_time);
    let issue = null;

    if (latest && toMinutes(latest.end_time) !== null) {
      const latestEnd = toMinutes(latest.end_time);
      if (currentStart < latestEnd) {
        issue = makeIssue('overlap', date, latest, current, currentStart - latestEnd);
      } else if (currentStart - latestEnd < minGapMinutes) {
        issue = makeIssue('tight', date, latest, current, currentStart - latestEnd);
      }
    }

    // An activity with no end time could run any length, so the only
    // certain clash is another activity starting at the same time.
    if (!issue && previous && toMinutes(previous.end_time) === null &&
        toMinutes(previous.start_time) === currentStart) {
      issue = makeIssue('overlap', date, previous, current, null);
    }

    if (issue) issues.push(issue);

    if (!latest || (toMinutes(current.end_time) ?? -1) > (toMinutes(latest.end_time) ?? -1)) {
      latest = current;
    }
    previous = current;
  }

  return issues;
}

function makeIssue(type, date, first, second, gapMinutes) {
  const differentLocations = Boolean(
    first.location && second.location && !sameText(first.location, second.location)
  );

  let message;
  if (type === 'overlap') {
    message = `"${second.title}" starts before "${first.title}" ends.`;
  } else {
    const gapText = gapMinutes === 0 ? 'no time' : `only ${gapMinutes} min`;
    message = `There is ${gapText} between "${first.title}" and "${second.title}".`;
    if (differentLocations) message += ' They are at different places, so allow time to travel.';
  }

  return {
    type, // 'overlap' or 'tight'
    activity_date: date,
    gap_minutes: gapMinutes, // negative when overlapping; null if unknown
    different_locations: differentLocations,
    first: brief(first),
    second: brief(second),
    message,
  };
}

// ======================================
// 2. SUGGESTED ORDER
// ======================================

// Timed activities are put in time order. Activities without a start time
// keep the position the user gave them, so the suggestion changes as
// little as possible.
function suggestDayOrder(date, dayActivities) {
  const current = [...dayActivities].sort(byDisplayOrder);
  const timedInOrder = current.filter((a) => toMinutes(a.start_time) !== null).sort(byTime);

  let next = 0;
  const suggested = current.map((a) =>
    toMinutes(a.start_time) === null ? a : timedInOrder[next++]
  );

  const moved = suggested.filter((a, i) => a.activity_id !== current[i].activity_id);
  if (moved.length === 0) return null;

  return {
    activity_date: date,
    current_order: current.map((a) => a.activity_id),
    suggested_order: suggested.map((a) => a.activity_id),
    activities: suggested.map(brief),
    moved_count: moved.length,
    message: `${moved.length} activities on this day are listed out of time order.`,
  };
}

// ======================================
// MAIN FUNCTION
// ======================================

function analyzeItinerary(activities, options = {}) {
  const minGapMinutes = options.minGapMinutes ?? DEFAULT_MIN_GAP_MINUTES;
  const issues = [];
  const suggestions = [];

  for (const [date, dayActivities] of groupByDate(activities || [])) {
    issues.push(...findTimingIssues(date, dayActivities, minGapMinutes));
    const suggestion = suggestDayOrder(date, dayActivities);
    if (suggestion) suggestions.push(suggestion);
  }

  return {
    min_gap_minutes: minGapMinutes,
    summary: {
      overlaps: issues.filter((i) => i.type === 'overlap').length,
      tight_gaps: issues.filter((i) => i.type === 'tight').length,
      days_to_reorder: suggestions.length,
    },
    issues,
    suggestions,
  };
}

module.exports = { analyzeItinerary, toMinutes, DEFAULT_MIN_GAP_MINUTES };
