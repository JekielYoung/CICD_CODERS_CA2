// Itinerary check panel: shows activities that are too close together
// and a suggested time order, from GET /api/trips/:tripId/activities/insights.
// Listens for "itinerary:refreshed" from itinerary.js, so it updates
// whenever activities are added, edited or deleted.
// You Jun

(() => {
  "use strict";

  const TOKEN_KEYS = ["orbit_token", "token", "authToken"];
  const GAP_STORAGE_KEY = "orbit_min_gap";
  const GAP_OPTIONS = [15, 30, 45, 60];

  const panel = document.querySelector("#insightsPanel");
  const content = document.querySelector("#itineraryContent");
  if (!panel || !content) return;

  let tripId = null;
  let latest = null; // last response, used to re-mark cards after re-renders
  let requestNumber = 0;

  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[ch]);

  const getToken = () => {
    for (const key of TOKEN_KEYS) {
      const token = localStorage.getItem(key) || sessionStorage.getItem(key);
      if (token) return token;
    }
    return "";
  };

  // localStorage can throw in some private-browsing modes
  const savedGap = () => {
    try {
      const value = Number(localStorage.getItem(GAP_STORAGE_KEY));
      return GAP_OPTIONS.includes(value) ? value : 30;
    } catch {
      return 30;
    }
  };

  const saveGap = (value) => {
    try {
      localStorage.setItem(GAP_STORAGE_KEY, String(value));
    } catch {
      // Not saved; the panel still works for this visit
    }
  };

  const dayName = (date) =>
    new Date(date + "T12:00:00").toLocaleDateString("en-GB", {
      weekday: "short", day: "numeric", month: "short",
    });

  const timeRange = (a) =>
    a.start_time ? a.start_time + (a.end_time ? `–${a.end_time}` : "") : "Any time";

  // ======================================
  // LOAD
  // ======================================

  async function load() {
    if (!tripId) return;
    const thisRequest = ++requestNumber;

    try {
      const response = await fetch(
        `/api/trips/${tripId}/activities/insights?minGap=${savedGap()}`,
        { headers: { Authorization: `Bearer ${getToken()}` } },
      );
      const data = await response.json().catch(() => ({}));

      // An older request finishing late must not overwrite a newer one
      if (thisRequest !== requestNumber) return;

      if (!response.ok) throw Error(data.error || "Could not check the itinerary.");

      latest = data;
      render();
      markCards();
    } catch (error) {
      if (thisRequest !== requestNumber) return;
      latest = null;
      markCards();
      panel.querySelector("#insightsBody").innerHTML =
        `<p class="insights-error">${esc(error.message)}</p>`;
    }
  }

  // ======================================
  // RENDER PANEL
  // ======================================

  function shell() {
    panel.innerHTML = `
      <div class="insights-head">
        <div class="ai-placeholder-title"><span aria-hidden="true">✦</span>Itinerary check</div>
        <label class="insights-gap">
          Minimum gap
          <select id="insightsGap" class="form-select form-select-sm" aria-label="Minimum gap between activities">
            ${GAP_OPTIONS.map((m) => `<option value="${m}" ${m === savedGap() ? "selected" : ""}>${m} min</option>`).join("")}
          </select>
        </label>
      </div>
      <div id="insightsBody" aria-live="polite">
        <p class="insights-muted">Checking your itinerary…</p>
      </div>
    `;

    panel.querySelector("#insightsGap").addEventListener("change", (e) => {
      saveGap(Number(e.target.value));
      load();
    });
  }

  function render() {
    const { issues, suggestions } = latest;
    const body = panel.querySelector("#insightsBody");

    if (issues.length === 0 && suggestions.length === 0) {
      body.innerHTML = `
        <div class="insights-clear">
          <strong>All clear</strong>
          <p>No clashes, every gap is at least ${latest.min_gap_minutes} min, and each day is in time order.</p>
        </div>`;
      return;
    }

    body.innerHTML = `
      ${issues.length ? `
        <section class="insights-section">
          <h3>Timing (${issues.length})</h3>
          ${issues.map(issueItem).join("")}
        </section>` : ""}
      ${suggestions.length ? `
        <section class="insights-section">
          <h3>Suggested order</h3>
          ${suggestions.map(suggestionItem).join("")}
        </section>` : ""}
      <p class="insights-note">Based on the times you entered. Activities without a time are not checked.</p>
    `;
  }

  function issueItem(issue) {
    const label = issue.type === "overlap" ? "Overlap" : "Tight gap";
    return `
      <button type="button" class="insight-item ${issue.type}"
        data-jump="${issue.second.activity_id}" data-day="${esc(issue.activity_date)}">
        <span class="insight-tag">${label} · ${esc(dayName(issue.activity_date))}</span>
        <span>${esc(issue.message)}</span>
      </button>`;
  }

  function suggestionItem(suggestion) {
    return `
      <div class="insight-order">
        <span class="insight-tag">${esc(dayName(suggestion.activity_date))} · ${suggestion.moved_count} to move</span>
        <ol>
          ${suggestion.activities.map((a) => `
            <li><span class="insight-time">${esc(timeRange(a))}</span> ${esc(a.title)}</li>`).join("")}
        </ol>
      </div>`;
  }

  // ======================================
  // MARK ACTIVITY CARDS
  // ======================================

  // Cards are rebuilt whenever itinerary.js re-renders (view or filter
  // change), so the marks are re-applied each time the board changes.
  function markCards() {
    const flagged = new Map();
    for (const issue of latest?.issues || []) {
      for (const a of [issue.first, issue.second]) {
        // An overlap is more serious than a tight gap, so it wins
        if (flagged.get(a.activity_id) !== "overlap") flagged.set(a.activity_id, issue.type);
      }
    }

    content.querySelectorAll(".activity[data-id]").forEach((card) => {
      const type = flagged.get(Number(card.dataset.id));
      card.classList.toggle("insight-overlap", type === "overlap");
      card.classList.toggle("insight-tight", type === "tight");
      card.title = type === "overlap" ? "Overlaps another activity"
        : type === "tight" ? "Very little time before or after this activity" : "";
    });
  }

  new MutationObserver(markCards).observe(content, { childList: true });

  // Clicking a warning scrolls to the activity and flashes it
  panel.addEventListener("click", (e) => {
    const item = e.target.closest("[data-jump]");
    if (!item) return;
    const card = content.querySelector(`.activity[data-id="${item.dataset.jump}"]`);
    if (!card) return;
    card.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
    card.classList.remove("insight-flash");
    void card.offsetWidth; // restart the animation
    card.classList.add("insight-flash");
  });

  document.addEventListener("itinerary:refreshed", (e) => {
    const firstLoad = tripId === null;
    tripId = e.detail.tripId;
    if (firstLoad) shell();
    load();
  });
})();
