// Author: Pyae Phyo Maung ( Luis )
// Student ID: 2535128
// Class: DIT/2B/02


// The left panel displays the packing list, organised by category.
// The right panel displays suggested items that users can add to the list.
// Access rules:
// - Everyone in the trip can see all packing items and mark them as completed.
// - Only the trip owner or the person who added the item can update or remove it.

(() => {
  "use strict";

  // ==========================================
  // 1. CONFIGURATION AND HELPERS
  // ==========================================

  const TOKEN_KEYS = ["orbit_token", "token", "authToken"];

  // Must match the packing_category enum in database/schema.sql
  const CATEGORIES = [
    "Documents",
    "Clothing",
    "Electronics",
    "Toiletries",
    "Others",
  ];

  const $ = (selector) => document.querySelector(selector);

  // Retrieve JWT authentication token
  const getToken = () => {
    for (const key of TOKEN_KEYS) {
      const token =
        localStorage.getItem(key) ||
        sessionStorage.getItem(key);

      if (token) return token;
    }

    return "";
  };

  // Store frontend data
  const state = {
    trip: null,
    members: [],
    items: [],
    isOwner: false,
    userId: null,
    filter: "all",
    suggestions: [],
    weather: [],
    weatherNote: "",
    generated: false,       // true once the AI has returned suggestions
    generating: false,      // true while waiting for the AI
    suggestionError: "",
    addingTo: null, // which category has its inline add form open
    expanded: new Set(), // finished categories the user has opened again
    // Item assignment (Jason)
    tripMembers: [], // [{ trip_member_id, user_id, name, role }] from GET /packing
    who: "all",      // person filter: "all" | "mine" | "none" | a trip_member_id (as a string)
  };

  let tripId = null;

  // ==========================================
  // 2. DATE HELPERS
  // ==========================================

  const fmt = (date) =>
    new Date(date + "T12:00:00").toLocaleDateString("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
    });

  // ==========================================
  // 3. API REQUEST HELPER
  // ==========================================

  async function api(path, options = {}) {
    const token = getToken();

    // No token found
    if (!token) {
      window.location.replace("/login.html");
      throw Error("Please log in to continue.");
    }

    const response = await fetch(path, {
      ...options,

      headers: {
        Authorization: `Bearer ${token}`,

        ...(options.body ? { "Content-Type": "application/json" } : {}),

        ...(options.headers || {}),
      },
    });

    const data = await response.json().catch(() => ({}));

    // Token missing, expired or invalid
    if (response.status === 401) {
      for (const key of TOKEN_KEYS) {
        localStorage.removeItem(key);
        sessionStorage.removeItem(key);
      }

      window.location.replace("/login.html");

      throw Error("Your session has expired. Please log in again.");
    }

    if (!response.ok) {
      const error = Error(
        data.error || `Request failed (${response.status}).`
      );
      error.status = response.status;
      throw error;
    }

    return data;
  }

  // ==========================================
  // 4. NOTIFICATIONS
  // ==========================================

  function toast(message) {
    const node = $("#toast");

    node.textContent = message;
    node.classList.remove("hidden");

    clearTimeout(toast.timer);

    toast.timer = setTimeout(
      () => node.classList.add("hidden"),
      3500,
    );
  }

  function showAlert(message) {
    const node = $("#packAlert");
    node.textContent = message;
    node.classList.remove("hidden");
  }

  const hideAlert = () => $("#packAlert").classList.add("hidden");

  // ==========================================
  // 5. RENDER TRIP HEADER
  // ==========================================

  function renderHeader() {
    if (!state.trip) return;

    const t = state.trip;

    $("#tripTitle").textContent = t.title;
    document.title = "Orbit | " + t.title;

    const parts = [t.destination];

    if (t.start_date && t.end_date) {
      parts.push(`${fmt(t.start_date)} – ${fmt(t.end_date)}`);
    }

    parts.push(`${t.traveler_count ?? 1} travellers`);

    $("#tripSubtitle").textContent = parts.join(" · ");
  }

  // ==========================================
  // 6. RENDER PACKING LIST
  // ==========================================

  // The server's rule, repeated here only to decide what to draw.
  const canManage = (item) =>
    state.isOwner ||
    (item.created_by !== null && item.created_by === state.userId);

  const visibleByStatus = (item) =>
    state.filter === "all" ||
    (state.filter === "packed" ? item.is_checked : !item.is_checked);

  // Both filters: status (All / To pack / Packed) and person (see section 6b)
  const visible = (item) => visibleByStatus(item) && visibleByPerson(item);

  // Shown before each category name, so the list is quicker to scan
  const CATEGORY_ICONS = {
    Documents: "📄",
    Clothing: "👕",
    Electronics: "🔌",
    Toiletries: "🧴",
    Others: "📦",
  };

  // Still to pack first, packed items last; the order inside each group stays the same
  const packedLast = (items) =>
    [...items].sort((a, b) => Number(a.is_checked) - Number(b.is_checked));

  // Bin icon for the delete button (an SVG, so no image file is needed)
  function binIcon() {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "17");
    svg.setAttribute("height", "17");
    svg.setAttribute("aria-hidden", "true");

    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", "M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.8");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");

    svg.append(path);
    return svg;
  }

  function buildItemRow(item) {
    const row = document.createElement("div");
    row.className = "check-row pk-item";
    row.classList.toggle("is-packed", item.is_checked);
    row.dataset.itemId = item.item_id;

    const label = document.createElement("label");

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = item.is_checked;
    checkbox.addEventListener("change", () =>
      toggleItem(row, item, checkbox),
    );

    const name = document.createElement("span");
    name.className = "pk-item-name";
    // textContent, never innerHTML: an item name is whatever a member typed
    name.textContent = item.item_name;

    label.append(checkbox, name);

    const right = document.createElement("div");
    right.className = "pk-item-right";

    // Marks the items that came from a smart suggestion
    if (item.from_suggestion) {
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = "AI";
      right.append(tag);
    }

    // Who is bringing it (Jason)
    right.append(buildAssignButton(item));

    if (canManage(item)) {
      const del = document.createElement("button");
      del.type = "button";
      del.className = "pk-del";
      del.append(binIcon());
      del.title = "Delete";
      del.setAttribute("aria-label", `Delete ${item.item_name}`);
      del.addEventListener("click", () => deleteItem(row, item));
      right.append(del);
    }

    row.append(label, right);
    return row;
  }

  function buildCategoryPanel(category, items) {
    const panel = document.createElement("section");
    panel.className = "feature-panel category-group";

    const head = document.createElement("div");
    head.className = "pk-cat-head";

    const title = document.createElement("h2");
    const icon = document.createElement("span");
    icon.className = "pk-cat-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = CATEGORY_ICONS[category] || "📦";
    title.append(icon, category);

    const packedHere = items.filter((i) => i.is_checked).length;
    const allPacked = items.length > 0 && packedHere === items.length;

    const count = document.createElement("span");
    count.className = "pk-count";
    count.classList.toggle("is-done", allPacked);
    count.textContent = allPacked ? "✓ All packed" : `${packedHere} of ${items.length}`;

    head.append(title, count);
    panel.append(head);

    // A finished category folds down to its heading (only in the "All" view,
    // so "Packed" still lists everything). Show / Hide opens it again.
    if (!allPacked) state.expanded.delete(category); // fold again next time it is finished
    const foldable = allPacked && state.filter === "all" && state.who === "all";
    const folded = foldable && !state.expanded.has(category);

    if (foldable) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "pk-fold";
      toggle.textContent = folded ? "Show" : "Hide";
      toggle.setAttribute("aria-expanded", String(!folded));
      toggle.setAttribute("aria-label", `${folded ? "Show" : "Hide"} ${category} items`);
      toggle.addEventListener("click", () => {
        if (folded) state.expanded.add(category);
        else state.expanded.delete(category);
        render();
      });
      head.append(toggle);
    }

    panel.classList.toggle("is-folded", folded);
    if (folded) return panel;

    const shown = packedLast(items.filter(visible));

    if (shown.length === 0) {
      const none = document.createElement("p");
      none.className = "pk-count";
      none.style.margin = "10px 0 0";
      none.textContent =
        items.length === 0 ? "Nothing here yet." : "Nothing matches this filter.";
      panel.append(none);
    } else {
      for (const item of shown) panel.append(buildItemRow(item));
    }

    // Inline "+ Add item", one per category
    if (state.addingTo === category) {
      panel.append(buildAddForm(category));
    } else {
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "pk-add-btn";
      addBtn.textContent = "+ Add item";
      addBtn.addEventListener("click", () => {
        state.addingTo = category;
        render();
        const input = $(`#packGrid input[data-add="${category}"]`);
        if (input) input.focus();
      });
      panel.append(addBtn);
    }

    return panel;
  }

  function buildAddForm(category) {
    const form = document.createElement("form");
    form.className = "pk-add-form";

    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 255;
    input.placeholder = `Add to ${category}`;
    input.dataset.add = category;
    input.setAttribute("aria-label", `New item in ${category}`);

    const save = document.createElement("button");
    save.type = "submit";
    save.className = "btn btn-dark";
    save.textContent = "Add";

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "btn";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => {
      state.addingTo = null;
      render();
    });

    form.append(input, save, cancel);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();

      const itemName = input.value.trim();

      if (itemName === "") {
        input.focus();
        toast("Enter an item name.");
        return;
      }

      save.disabled = true;

      try {
        await addItem(itemName, category);
        input.value = "";
        await load();
        const again = $(`#packGrid input[data-add="${category}"]`);
        if (again) again.focus();
      } catch (error) {
        toast(error.message);
      } finally {
        save.disabled = false;
      }
    });

    return form;
  }

  function renderCount() {
    const total = state.items.length;
    const packed = state.items.filter((i) => i.is_checked).length;
    const percent = total === 0 ? 0 : Math.round((packed / total) * 100);

    $("#packedCount").textContent = `${packed} of ${total} packed`;
    $("#packedBarFill").style.width = `${percent}%`;
    $("#packedBar").setAttribute("aria-valuenow", String(percent));
  }

  function render() {
    const grid = $("#packGrid");
    grid.replaceChildren();

    renderCount();

    // All five categories are always on screen, each with its own
    // "+ Add item", so every kind of item has a place waiting for it
    // whether the list has one yet or not.
    for (const category of CATEGORIES) {
      const items = state.items.filter((i) => i.category === category);
      grid.append(buildCategoryPanel(category, items));
    }
  }

  // ==========================================
  // 6b. ITEM ASSIGNMENT (Jason)
  // ==========================================
  //
  // "John brings the portable charger": each shared item can be given to one or
  // more people on the trip, and the person filter shows one person's items.
  //   GET /api/trips/:tripId/packing  -> items[].assignees = [trip_member_id, ...]
  //                                      members = [{ trip_member_id, user_id, name }]
  //   PUT /api/trips/:tripId/packing/:itemId/assignees  { trip_member_ids: [...] }
  // Anyone on the trip can assign items, the same way anyone can tick them.

  const memberById = (id) => state.tripMembers.find((m) => m.trip_member_id === id);

  // The signed-in user's trip_member_id
  function myMemberId() {
    const me = state.tripMembers.find((m) => Number(m.user_id) === Number(state.userId));
    return me ? me.trip_member_id : null;
  }

  function visibleByPerson(item) {
    const assignees = item.assignees || [];
    if (state.who === "all") return true;
    if (state.who === "none") return assignees.length === 0;
    const id = state.who === "mine" ? myMemberId() : Number(state.who);
    return assignees.includes(id);
  }

  const firstName = (name) => String(name || "?").trim().split(/\s+/)[0];

  function initialsOf(name) {
    return String(name || "?")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join("");
  }

  // "You", "John", "You and John", "John, Mary and 2 others"
  function namesOf(ids) {
    const mine = myMemberId();
    const names = ids
      .map((id) => (id === mine ? "You" : firstName(memberById(id)?.name)))
      .filter(Boolean);
    if (names.length <= 2) return names.join(" and ");
    return `${names.slice(0, 2).join(", ")} and ${names.length - 2} other${names.length === 3 ? "" : "s"}`;
  }

  // Shows who is bringing the item; click to change. "Assign" when nobody is.
  function buildAssignButton(item) {
    const ids = (item.assignees || []).filter((id) => memberById(id));
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pk-assign";
    button.classList.toggle("is-empty", ids.length === 0);

    if (ids.length === 0) {
      button.textContent = "Assign";
      button.setAttribute("aria-label", `Assign ${item.item_name} to someone`);
    } else {
      // Up to three initials, then "+N"
      const mine = myMemberId();
      for (const id of ids.slice(0, 3)) {
        const dot = document.createElement("span");
        dot.className = "pk-assign-avatar";
        dot.classList.toggle("is-me", id === mine);
        dot.textContent = initialsOf(memberById(id).name);
        button.append(dot);
      }
      if (ids.length > 3) {
        const more = document.createElement("span");
        more.className = "pk-assign-avatar is-more";
        more.textContent = `+${ids.length - 3}`;
        button.append(more);
      }
      const label = document.createElement("span");
      label.className = "pk-assign-names";
      label.textContent = namesOf(ids);
      button.append(label);
      button.setAttribute("aria-label", `${namesOf(ids)} ${ids.length === 1 && ids[0] !== mine ? "is" : "are"} bringing ${item.item_name}. Change`);
    }
    button.title = "Who's bringing this?";
    button.addEventListener("click", () => openAssign(item, button));
    return button;
  }

  // Person filter: Everyone / Mine / Unassigned / one option per other member, with counts
  function renderPersonFilter() {
    const select = $("#packWho");
    if (!select) return;

    const count = (test) => state.items.filter(test).length;
    const mine = myMemberId();
    const option = (value, text) => {
      const o = document.createElement("option");
      o.value = value;
      o.textContent = text;
      return o;
    };

    const options = [
      option("all", "Everyone"),
      option("mine", `Mine (${count((i) => (i.assignees || []).includes(mine))})`),
      option("none", `Unassigned (${count((i) => !(i.assignees || []).length)})`),
    ];
    const others = state.tripMembers.filter((m) => m.trip_member_id !== mine);
    if (others.length) {
      const group = document.createElement("optgroup");
      group.label = "By person";
      for (const m of others) {
        group.append(option(String(m.trip_member_id),
          `${m.name} (${count((i) => (i.assignees || []).includes(m.trip_member_id))})`));
      }
      options.push(group);
    }
    select.replaceChildren(...options);

    // Keep the current choice unless that person has left the trip
    const stillThere = [...select.querySelectorAll("option")].some((o) => o.value === state.who);
    if (!stillThere) state.who = "all";
    select.value = state.who;
  }

  // "Who's bringing <item>?" dialog: one checkbox per trip member
  function openAssign(item, opener) {
    if (!state.tripMembers.length) {
      toast("Could not load the people on this trip. Refresh the page.");
      return;
    }

    // Static markup only; member and item names are added with textContent below
    $("#modalRoot").innerHTML = `
      <div class="orbit-dialog-backdrop" id="assignBackdrop">
        <div class="orbit-dialog" role="dialog" aria-modal="true" aria-labelledby="assignTitle">
          <button class="close" id="assignClose" aria-label="Close" type="button">x</button>
          <h2 id="assignTitle">Who's bringing it?</h2>
          <p class="pk-assign-item" id="assignItem"></p>
          <form id="assignForm" novalidate>
            <fieldset class="pk-assign-list" id="assignList">
              <legend class="visually-hidden">Trip members</legend>
            </fieldset>
            <p class="pk-invite-error" id="assignError" role="alert" hidden></p>
            <div class="modal-actions">
              <button type="button" class="btn" id="assignNobody">Nobody</button>
              <button type="button" class="btn" id="assignCancel">Cancel</button>
              <button type="submit" class="btn btn-dark">Save</button>
            </div>
          </form>
        </div>
      </div>
    `;

    $("#assignItem").textContent = item.item_name;

    const mine = myMemberId();
    const current = new Set(item.assignees || []);
    const list = $("#assignList");
    for (const m of state.tripMembers) {
      const label = document.createElement("label");
      label.className = "pk-assign-option";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = String(m.trip_member_id);
      box.checked = current.has(m.trip_member_id);
      const dot = document.createElement("span");
      dot.className = "pk-assign-avatar";
      dot.classList.toggle("is-me", m.trip_member_id === mine);
      dot.setAttribute("aria-hidden", "true");
      dot.textContent = initialsOf(m.name);
      const name = document.createElement("span");
      name.textContent = m.trip_member_id === mine ? `${m.name} (you)` : m.name;
      label.append(box, dot, name);
      list.append(label);
    }

    const form = $("#assignForm");
    const errorBox = $("#assignError");

    const close = () => {
      $("#modalRoot").replaceChildren();
      document.removeEventListener("keydown", onKey);
      if (opener && opener.isConnected) opener.focus();
    };
    const onKey = (e) => {
      if (e.key === "Escape") close();
    };

    $("#assignClose").addEventListener("click", close);
    $("#assignCancel").addEventListener("click", close);
    $("#assignNobody").addEventListener("click", () => {
      list.querySelectorAll("input").forEach((box) => { box.checked = false; });
      form.requestSubmit();
    });
    $("#assignBackdrop").addEventListener("mousedown", (e) => {
      if (e.target.id === "assignBackdrop") close();
    });
    document.addEventListener("keydown", onKey);
    (list.querySelector("input:checked") || list.querySelector("input"))?.focus();

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      errorBox.hidden = true;
      const ids = [...list.querySelectorAll("input:checked")].map((box) => Number(box.value));
      const buttons = form.querySelectorAll("button");
      buttons.forEach((b) => { b.disabled = true; });

      try {
        const data = await api(endpoint(`/packing/${item.item_id}/assignees`), {
          method: "PUT",
          body: JSON.stringify({ trip_member_ids: ids }),
        });
        item.assignees = (data.assignees || []).map((a) => a.trip_member_id);
        close();
        renderPersonFilter();
        render();
        toast(ids.length ? `${namesOf(item.assignees)} will bring “${item.item_name}”.` : `“${item.item_name}” is unassigned.`);
      } catch (error) {
        if (error.status === 404) {
          close();
          toast("That item has been removed.");
          await load();
          return;
        }
        // Shown inside the dialog: the toast would sit behind the backdrop
        errorBox.textContent = error.message;
        errorBox.hidden = false;
        buttons.forEach((b) => { b.disabled = false; });
      }
    });
  }

  // ==========================================
  // 7. PACKING LIST SERVER CALLS
  // ==========================================

  const endpoint = (suffix) => `/api/trips/${tripId}${suffix}`;

  async function load() {
    try {
      const data = await api(endpoint("/packing"));

      state.items = data.items || [];
      state.isOwner = Boolean(data.is_owner);
      state.tripMembers = data.members || [];

      hideAlert();
      renderPersonFilter();
      render();
    } catch (error) {
      state.items = [];
      render();

      showAlert(
        error.status === 404
          ? "This trip does not exist, or you do not have access to it."
          : error.message,
      );
    } finally {
      $("#packLoading").classList.add("hidden");
    }
  }

  function addItem(itemName, category) {
    return api(endpoint("/packing"), {
      method: "POST",
      body: JSON.stringify({ item_name: itemName, category }),
    });
  }

  async function toggleItem(row, item, checkbox) {
    const wanted = checkbox.checked;
    row.classList.add("is-busy");

    try {
      await api(`/api/packing/${item.item_id}`, {
        method: "PATCH",
        body: JSON.stringify({ is_checked: wanted }),
      });

      item.is_checked = wanted;
      hideAlert();
      render();
    } catch (error) {
      checkbox.checked = !wanted; // put the tick back the way it was
      row.classList.remove("is-busy");
      toast(error.message);
    }
  }

  async function deleteItem(row, item) {
    row.classList.add("is-busy");

    try {
      await api(`/api/packing/${item.item_id}`, { method: "DELETE" });

      toast(`Removed “${item.item_name}”.`);
      await load();
    } catch (error) {
      row.classList.remove("is-busy");

      toast(
        error.status === 404
          ? "That item has already been removed."
          : error.message,
      );
    }
  }

  // ==========================================
  // 8. SMART PACKING SUGGESTIONS
  // ==========================================
  //
  // Weather:     GET  /api/trips/:tripId/weather           (on page load)
  // Suggestions: POST /api/trips/:tripId/packing/generate  (only when the user
  //              clicks Generate / Regenerate, because each call uses the AI
  //              and is rate limited to 10 per user every 15 minutes)

  async function loadWeather() {
    try {
      const data = await api(endpoint("/weather"));
      state.weather = data.days || [];
      state.weatherNote = data.note || "";
    } catch (error) {
      // Show the error message, never sample numbers
      state.weather = [];
      state.weatherNote = error.message || "Weather is unavailable right now.";
    }

    renderSuggestions();
  }

  async function generateSuggestions() {
    if (state.generating) return; // one request at a time

    state.generating = true;
    state.suggestionError = "";
    renderSuggestions();

    try {
      const data = await api(endpoint("/packing/generate"), { method: "POST" });

      state.suggestions = data.items || [];
      state.generated = true;

      // The response carries the weather the suggestions were based on
      if (data.weather?.length) state.weather = data.weather;
      if (data.note) state.weatherNote = data.note;
    } catch (error) {
      // e.g. 429 "Too many suggestion requests..." or 503 "The AI service is busy..."
      state.suggestionError =
        error.message || "Could not generate suggestions. Please try again.";
    } finally {
      state.generating = false;
      renderSuggestions();
    }
  }

  // Shows "Generating…" on the button and stops double clicks while waiting
  function renderGenerateButtons() {
    const button = $("#suggRegen");

    button.textContent = state.generating
      ? "Generating…"
      : state.generated
        ? "Regenerate suggestions"
        : "Generate suggestions";
    button.disabled = state.generating;
    button.setAttribute("aria-busy", String(state.generating));
  }

  // A one-line message in place of the suggestion cards
  function listMessage(text) {
    const node = document.createElement("p");
    node.className = "disclaimer";
    node.textContent = text;
    return node;
  }

  function renderSuggestions() {
    renderGenerateButtons();

    const destination = state.trip?.destination || "this trip";

    $("#suggContextTitle").textContent = `Smart list for ${destination}`;

    $("#suggContextBody").textContent = state.weatherNote;

    // Weather strip
    const weatherBox = $("#suggWeather");
    weatherBox.replaceChildren();

    for (const day of state.weather) {
      const cell = document.createElement("div");

      const label = document.createElement("b");
      label.textContent = day.label;

      const temp = document.createElement("div");
      temp.textContent = day.temp;

      const summary = document.createElement("span");
      summary.textContent = day.summary;

      cell.append(label, temp, summary);
      weatherBox.append(cell);
    }

    // Suggested items
    const list = $("#suggList");
    list.replaceChildren();

    if (state.generating) {
      list.append(listMessage("Generating suggestions for this trip… this can take a few seconds."));
      return;
    }

    if (state.suggestionError) {
      list.append(listMessage(state.suggestionError));
      return;
    }

    if (!state.generated) {
      list.append(listMessage(
        "Click “Generate suggestions” for items that fit this trip's destination, dates and weather."
      ));
      return;
    }

    if (state.suggestions.length === 0) {
      list.append(listMessage(
        "Everything suggested is on your list. Click “Regenerate suggestions” for more ideas."
      ));
      return;
    }

    for (const suggestion of state.suggestions) {
      list.append(buildSuggestionCard(suggestion));
    }
  }

  function buildSuggestionCard(suggestion) {
    const card = document.createElement("div");
    card.className = "suggestion-card";

    const row = document.createElement("div");
    row.className = "pk-sugg";

    const top = document.createElement("div");
    top.className = "suggestion-top";

    const name = document.createElement("h3");
    name.textContent = suggestion.item_name;

    const why = document.createElement("p");
    why.textContent = suggestion.reason || "";

    top.append(name, why);

    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "pk-sugg-dismiss";
    dismiss.textContent = "×";
    dismiss.setAttribute("aria-label", `Dismiss ${suggestion.item_name}`);
    dismiss.addEventListener("click", () => {
      state.suggestions = state.suggestions.filter((s) => s !== suggestion);
      renderSuggestions();
    });

    row.append(top, dismiss);

    const actions = document.createElement("div");
    actions.className = "suggestion-actions";

    const add = document.createElement("button");
    add.type = "button";
    add.className = "btn btn-purple";
    add.textContent = "Add to list";

    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = suggestion.category;

    add.addEventListener("click", async () => {
      add.disabled = true;

      try {
        await addItem(suggestion.item_name, suggestion.category);

        card.classList.add("is-added");
        add.textContent = "Added";

        state.suggestions = state.suggestions.filter((s) => s !== suggestion);

        await load();
        renderSuggestions();
        toast(`Added “${suggestion.item_name}”.`);
      } catch (error) {
        add.disabled = false;
        toast(error.message);
      }
    });

    actions.append(add, tag);
    card.append(row, actions);

    return card;
  }

  // ==========================================
  // 9. EVENTS
  // ==========================================

  document.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;

    const d = button.dataset;

    // Navigation tabs
    if (d.tab) {
      if (d.tab === "packing") return;

      if (d.tab === "itinerary") {
        window.location.href = `/itinerary.html?trip=${tripId}`;
        return;
      }

      if (d.tab === "documents") {
        window.location.href = `/document-locker.html?trip=${tripId}`;
        return;
      }


      toast(d.tab + " is not implemented yet.");
      return;
    }

    // All / To pack / Packed
    if (d.filter) {
      state.filter = d.filter;

      document
        .querySelectorAll("#packFilter [data-filter]")
        .forEach((b) => b.classList.toggle("active", b === button));

      render();
    }
  });

  // Smart packing column on the right: shown or hidden with the ☰ button.
  // The list on the left stays usable either way. The choice is remembered.
  const SUGG_OPEN_KEY = "orbit_packing_suggestions_open";

  function setSuggestionsOpen(open) {
    $("#suggPanel").hidden = !open;
    $("#packWorkspace").classList.toggle("is-sugg-open", open);
    $("#suggToggle").setAttribute("aria-expanded", String(open));
    localStorage.setItem(SUGG_OPEN_KEY, open ? "1" : "0");
  }

  const suggestionsOpen = () => !$("#suggPanel").hidden;

  $("#suggToggle").addEventListener("click", () => setSuggestionsOpen(!suggestionsOpen()));

  $("#suggClose").addEventListener("click", () => {
    setSuggestionsOpen(false);
    $("#suggToggle").focus(); // back to the button that can reopen it
  });

  $("#suggRegen").addEventListener("click", generateSuggestions);

  // Restore the user's last choice (closed by default)
  setSuggestionsOpen(localStorage.getItem(SUGG_OPEN_KEY) === "1");

  // ==========================================
  // 9a. USER MENU (name pill + Log out)
  // ==========================================

  function renderUserMenu(user) {
    const name = String(user.name || "").trim();
    $("#userName").textContent = name.split(/\s+/)[0] || "Account";
    $("#userInitials").textContent =
      name
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0] || "")
        .join("")
        .toUpperCase() || "?";
    $("#userMenuBtn").title = name;
  }

  async function logout() {
    $("#logoutBtn").disabled = true;
    try {
      // Revokes the token on the server (token_version bump)
      await api("/api/auth/logout", { method: "POST" });
    } catch {
      // Even if the server cannot be reached, still sign out in this browser
    }
    for (const key of TOKEN_KEYS) {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    }
    window.location.href = "/login.html";
  }

  $("#logoutBtn").addEventListener("click", logout);

  // ==========================================
  // 9b. INVITE FRIENDS (same dialog as the Itinerary page)
  // ==========================================

  function closeModal() {
    $("#modalRoot").replaceChildren();
    document.removeEventListener("keydown", closeOnEscape);
    $("#inviteBtn").focus();
  }

  function closeOnEscape(e) {
    if (e.key === "Escape") closeModal();
  }

  function openInvite() {
    if (!state.trip) return;

    // Static markup only; nothing the user typed goes into innerHTML
    $("#modalRoot").innerHTML = `
      <div class="orbit-dialog-backdrop" id="modalBackdrop">
        <div class="orbit-dialog" role="dialog" aria-modal="true" aria-labelledby="inviteTitle">
          <button class="close" id="closeModal" aria-label="Close" type="button">x</button>

          <h2 id="inviteTitle">Invite Friends</h2>

          <p>
            Enter the email address of someone who already has an Orbit account.
            They will get access to this trip immediately.
          </p>

          <form id="inviteForm" novalidate>
            <label>
              Email address
              <input required type="email" name="email" maxlength="255"
                     placeholder="friend@example.com" autocomplete="off">
            </label>

            <p class="pk-invite-error" id="inviteError" role="alert" hidden></p>

            <div class="modal-actions">
              <button type="button" class="btn" id="cancelModal">Cancel</button>
              <button type="submit" class="btn btn-dark">Add member</button>
            </div>
          </form>

          <small class="text-secondary pk-invite-note">
            An email invitation will not be sent.
            The new member can open this trip from their account.
          </small>
        </div>
      </div>
    `;

    const form = $("#inviteForm");
    const input = form.elements.email;
    const errorBox = $("#inviteError");

    const showError = (message) => {
      errorBox.textContent = message;
      errorBox.hidden = false;
      input.focus();
    };

    $("#closeModal").addEventListener("click", closeModal);
    $("#cancelModal").addEventListener("click", closeModal);
    $("#modalBackdrop").addEventListener("mousedown", (e) => {
      if (e.target.id === "modalBackdrop") closeModal();
    });
    document.addEventListener("keydown", closeOnEscape);
    input.focus();

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      errorBox.hidden = true;

      const email = input.value.trim();
      if (!email || !input.checkValidity()) {
        showError("Enter a valid email address.");
        return;
      }

      const button = form.querySelector("[type=submit]");
      button.disabled = true;

      try {
        // Same endpoint as the Itinerary page (owner only on the server)
        const data = await api(endpoint("/members"), {
          method: "POST",
          body: JSON.stringify({ email }),
        });

        closeModal();

        // Reload the trip so the header is up to date
        const detail = await api(`/api/trips/${tripId}`);
        state.trip = detail.trip;
        state.members = detail.members || [];
        renderHeader();

        toast(`${data.name} added to the trip.`);
      } catch (error) {
        // Shown inside the dialog: the toast would sit behind the backdrop
        showError(error.message);
        button.disabled = false;
      }
    });
  }

  $("#inviteBtn").addEventListener("click", openInvite);

  // Person filter (Jason)
  $("#packWho").addEventListener("change", (e) => {
    state.who = e.target.value;
    render();
  });

  // ==========================================
  // 10. START
  // ==========================================

  async function init() {
    try {
      // Redirect users without a token to Login
      if (!getToken()) {
        window.location.replace("/login.html");
        return;
      }

      // Retrieve logged-in user
      const me = await api("/api/auth/me");

      state.userId = me.user.id;
      $("#currentUserId").value = me.user.id;
      renderUserMenu(me.user);


      // ======================================
      // VALIDATE TRIP ID FROM URL
      // ======================================

      const queryId = new URLSearchParams(window.location.search).get("trip");

      const tripIdNumber = Number(queryId);

      if (
        !queryId ||
        !/^[1-9]\d*$/.test(queryId) ||
        !Number.isSafeInteger(tripIdNumber)
      ) {
        alert("Invalid trip selected. Redirecting to Home.");
        window.location.replace("/home.html");
        return;
      }

      // ======================================
      // LOAD THE TRIP (this is also the access check:
      // requireTripAccess answers 403/404 for outsiders)
      // ======================================

      tripId = tripIdNumber;

      let detail;

      try {
        detail = await api(`/api/trips/${tripIdNumber}`);
      } catch (error) {
        if (error.status === 403 || error.status === 404) {
          alert("Trip not found or you do not have access.");
          window.location.replace("/home.html");
          return;
        }
        throw error;
      }

      state.trip = detail.trip;
      state.members = detail.members || [];

      renderHeader();

      // Only the trip owner can invite (the server checks this too)
      $("#inviteBtn").hidden = Number(state.trip.user_id) !== Number(state.userId);

      await load();
      await loadWeather();
    } catch (error) {
      $("#packLoading").classList.add("hidden");
      showAlert(error.message || "Could not load this page.");
    }
  }

  init();
})();