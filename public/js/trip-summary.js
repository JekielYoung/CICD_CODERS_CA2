// Activity Summarizer page (Jason)
// trip-summary.html?trip=<id>, opened from "✦ Summarize trip" on the Itinerary page.
//   GET  /api/trips/:tripId                      -> trip details for the header
//   GET  /api/trips/:tripId/activities           -> to know what the summary covers
//   POST /api/trips/:tripId/activities/summary   -> { overview, days, reminders, ... }
// The summary is made when the page opens. Each call uses the AI and is rate limited
// (10 per user every 15 minutes), so the result is kept in sessionStorage and shown
// again on a refresh, as long as the activities have not changed since.
// Everything the AI or a user wrote is added with textContent, never innerHTML.

(() => {
  "use strict";

  const TOKEN_KEYS = ["orbit_token", "token", "authToken"];
  const $ = (selector) => document.querySelector(selector);

  const body = $("#summaryBody");
  const button = $("#summaryBtn");

  let tripId = null;
  let signature = "";   // the activities as they are now
  let activityCount = 0;
  let busy = false;

  const getToken = () => {
    for (const key of TOKEN_KEYS) {
      const token = localStorage.getItem(key) || sessionStorage.getItem(key);
      if (token) return token;
    }
    return "";
  };

  async function api(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: { Authorization: `Bearer ${getToken()}`, ...(options.headers || {}) },
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      window.location.replace("/login.html");
      throw Error("Your session has expired. Please log in again.");
    }
    if (!response.ok) {
      const error = Error(data.error || `Request failed (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  // Changes whenever an activity is added, removed or edited in a way the summary uses
  const signatureOf = (activities) =>
    JSON.stringify(
      [...activities]
        .sort((a, b) => a.activity_id - b.activity_id)
        .map((a) => [a.activity_id, a.title, a.location, a.activity_date,
          a.start_time, a.end_time, a.status, a.notes]),
    );

  const fmtDay = (date) =>
    new Date(date + "T12:00:00").toLocaleDateString("en-GB", {
      weekday: "short", day: "numeric", month: "short",
    });

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  // ---------- saved summary (this browser tab only) ----------

  const storeKey = () => `orbit_trip_summary_${tripId}`;

  function loadSaved() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storeKey()) || "null");
      return saved && saved.signature === signature ? saved.data : null;
    } catch {
      return null;
    }
  }

  function save(data) {
    try {
      sessionStorage.setItem(storeKey(), JSON.stringify({ signature, data }));
    } catch {
      // Not saved; the summary is still shown
    }
  }

  // ---------- rendering ----------

  function setButton() {
    button.disabled = busy || activityCount === 0;
    button.setAttribute("aria-busy", String(busy));
    button.textContent = busy ? "Summarizing…" : "Summarize again";
  }

  function showMessage(text, className = "ts-error") {
    body.replaceChildren(el("p", className, text));
  }

  function showEmpty() {
    const box = el("div", "ts-card ts-empty");
    box.append(el("p", null, "This trip has no activities yet, so there is nothing to summarize."));
    const back = el("a", "btn btn-dark", "Add activities in the itinerary");
    back.href = `/itinerary.html?trip=${encodeURIComponent(tripId)}`;
    box.append(back);
    body.replaceChildren(box);
  }

  function showSummary(data) {
    const parts = [];

    if (data.overview) {
      const card = el("section", "ts-card ts-overview");
      card.append(el("h2", null, "Overview"), el("p", null, data.overview));
      parts.push(card);
    }

    if (data.days?.length) {
      const card = el("section", "ts-card");
      card.append(el("h2", null, "Day by day"));
      const list = el("ol", "ts-days");
      for (const day of data.days) {
        const item = el("li", "ts-day");
        item.append(el("span", "ts-day-label", fmtDay(day.date)));
        item.append(el("p", "ts-day-text", day.summary));
        if (day.highlights?.length) {
          const chips = el("ul", "ts-highlights");
          chips.setAttribute("aria-label", "Highlights");
          for (const h of day.highlights) chips.append(el("li", null, h));
          item.append(chips);
        }
        list.append(item);
      }
      card.append(list);
      parts.push(card);
    }

    if (data.reminders?.length) {
      const card = el("section", "ts-card ts-reminders");
      card.append(el("h2", null, "Reminders"));
      const ul = el("ul");
      for (const r of data.reminders) ul.append(el("li", null, r));
      card.append(ul);
      parts.push(card);
    }

    const time = new Date(data.generated_at || Date.now()).toLocaleTimeString("en-GB", {
      hour: "2-digit", minute: "2-digit",
    });
    const count = data.activity_count;
    parts.push(el("p", "ts-note",
      `AI summary of ${count} ${count === 1 ? "activity" : "activities"}, made at ${time}. ` +
      "Check important details such as times and bookings against the itinerary."));

    body.replaceChildren(...parts);
  }

  // ---------- ask the server ----------

  async function summarize() {
    if (busy || !tripId) return;
    busy = true;
    setButton();
    const hadSummary = Boolean(body.querySelector(".ts-card"));
    if (!hadSummary) showMessage("Reading your itinerary and writing the summary…", "ts-muted");

    try {
      const data = await api(`/api/trips/${tripId}/activities/summary`, { method: "POST" });
      save(data);
      showSummary(data);
    } catch (error) {
      // Keep an older summary on screen and show the problem above it
      if (hadSummary) {
        body.querySelector(".ts-error")?.remove();
        body.prepend(el("p", "ts-error", error.message));
      } else {
        showMessage(error.message);
      }
    } finally {
      busy = false;
      setButton();
    }
  }

  button.addEventListener("click", summarize);

  // ---------- start ----------

  async function init() {
    const queryId = new URLSearchParams(window.location.search).get("trip");
    if (!queryId || !/^[1-9]\d*$/.test(queryId) || !Number.isSafeInteger(Number(queryId))) {
      window.location.replace("/home.html");
      return;
    }
    tripId = Number(queryId);
    $("#backLink").href = `/itinerary.html?trip=${tripId}`;

    let detail;
    let activities;
    try {
      [detail, { activities = [] } = {}] = await Promise.all([
        api(`/api/trips/${tripId}`),
        api(`/api/trips/${tripId}/activities`),
      ]);
      activities = activities || [];
    } catch (error) {
      $("#tripTitle").textContent = "Trip summary";
      $("#tripSubtitle").textContent = "";
      showMessage(error.status === 403 || error.status === 404
        ? "This trip does not exist, or you do not have access to it."
        : error.message);
      return;
    }

    const trip = detail.trip;
    $("#tripTitle").textContent = trip.title;
    $("#tripSubtitle").textContent =
      `${trip.destination} · ${fmtDay(trip.start_date)} – ${fmtDay(trip.end_date)}`;
    document.title = `Orbit | Summary of ${trip.title}`;

    activityCount = activities.length;
    signature = signatureOf(activities);
    setButton();

    if (activityCount === 0) {
      showEmpty();
      return;
    }

    // Same activities as the last summary in this tab: show it again without a new AI call
    const saved = loadSaved();
    if (saved) showSummary(saved);
    else summarize();
  }

  init();
})();
