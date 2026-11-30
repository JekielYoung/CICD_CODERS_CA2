// "✦ Summarize trip" button on the Itinerary page (Jason)
// Opens the Activity Summarizer page (trip-summary.html?trip=<id>) for this trip.
// The trip id comes from "itinerary:refreshed", sent by itinerary.js once the trip loads;
// until then the link does nothing.

(() => {
  "use strict";

  const link = document.querySelector("#summaryLink");
  if (!link) return;

  // Not ready yet: ignore clicks
  link.addEventListener("click", (e) => {
    if (link.getAttribute("aria-disabled") === "true") e.preventDefault();
  });

  document.addEventListener("itinerary:refreshed", (e) => {
    const { tripId, activities = [] } = e.detail;
    link.href = `/trip-summary.html?trip=${encodeURIComponent(tripId)}`;
    link.removeAttribute("aria-disabled");
    link.title = activities.length
      ? "AI summary of this trip's activities"
      : "Add some activities first, then summarize the trip";
  });
})();
