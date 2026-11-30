// public/js/shared/place-picker.js  (Jason)
// Turns a text input into a destination picker: as the user types, it shows
// real places from GET /api/places?q=<text> and only a picked suggestion counts.
//
// Server response: { places: [{ id, label, name, kind, country, country_code, lat, lon }] }
//   id    'R123456' (OSM type + id), sent to POST /api/trips as destination_place_id
//   label 'Kyoto, Kyoto Prefecture, Japan', shown in the input
//
// Usage:
//   const picker = attachPlacePicker(input, { onChange: (place) => {} });
//   picker.getPlace()   -> the picked place, or null
//   picker.selectById(id, label)  -> re-picks a place handed over in the URL
//   picker.preset({ id, label })  -> shows a trip's saved place (Edit trip)
//
// Accessibility: ARIA 1.2 combobox pattern (input + listbox), arrow keys,
// Enter to pick, Escape to close. Typing after a pick clears the pick.
import { api } from './api.js';

const MIN_CHARS = 2;
const DEBOUNCE_MS = 300;
let pickerCount = 0;

export function attachPlacePicker(input, { onChange = () => {} } = {}) {
  const listId = `${input.id || 'place'}-list-${++pickerCount}`;

  // The list sits right after the input, inside a positioned wrapper
  const wrapper = document.createElement('div');
  wrapper.className = 'place-picker';
  input.parentNode.insertBefore(wrapper, input);
  wrapper.append(input);

  const list = document.createElement('ul');
  list.id = listId;
  list.className = 'place-list list-unstyled';
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  wrapper.append(list);

  // Status line read by screen readers ("5 suggestions", "No places found")
  const status = document.createElement('div');
  status.className = 'visually-hidden';
  status.setAttribute('role', 'status');
  wrapper.append(status);

  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', listId);
  input.setAttribute('autocomplete', 'off');

  let place = null;      // the picked place
  let results = [];      // suggestions currently shown
  let active = -1;       // highlighted suggestion
  let timer = null;
  let requestNo = 0;     // ignores answers to older searches that arrive late

  function setPlace(next) {
    place = next;
    onChange(place);
  }

  function close() {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  }

  function highlight(index) {
    active = index;
    [...list.children].forEach((li, i) => {
      const on = i === index;
      li.classList.toggle('active', on);
      li.setAttribute('aria-selected', String(on));
      if (on) {
        input.setAttribute('aria-activedescendant', li.id);
        li.scrollIntoView({ block: 'nearest' });
      }
    });
    if (index < 0) input.removeAttribute('aria-activedescendant');
  }

  function choose(index) {
    const picked = results[index];
    if (!picked) return;
    input.value = picked.label;
    close();
    setPlace(picked);
  }

  // A one-line message in the list (no options), e.g. "No places found"
  function showMessage(text) {
    results = [];
    const li = document.createElement('li');
    li.className = 'place-list__message';
    li.textContent = text;
    list.replaceChildren(li);
    list.hidden = false;
    input.setAttribute('aria-expanded', 'false');
    status.textContent = text;
  }

  function render() {
    if (!results.length) return showMessage('No places found. Try a city or country name.');
    list.replaceChildren(
      ...results.map((p, i) => {
        const li = document.createElement('li');
        li.id = `${listId}-${i}`;
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', 'false');

        const name = document.createElement('span');
        name.className = 'place-list__name';
        name.textContent = p.name || p.label;
        const rest = document.createElement('span');
        rest.className = 'place-list__rest';
        // 'Île-de-France, France · city' tells apart places with the same label (Paris city vs department)
        const where = p.label.startsWith(`${p.name}, `) ? p.label.slice(p.name.length + 2) : '';
        rest.textContent = [where, p.kind].filter(Boolean).join(' · ');
        li.append(name, rest);

        // mousedown, not click: picks before the input's blur closes the list
        li.addEventListener('mousedown', (e) => {
          e.preventDefault();
          choose(i);
        });
        return li;
      }),
    );
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    status.textContent = `${results.length} ${results.length === 1 ? 'suggestion' : 'suggestions'}`;
    highlight(-1);
  }

  // Searches the server. Returns the places, or null when the search failed.
  async function search(text) {
    const q = text.trim();
    const myRequest = ++requestNo;
    if (q.length < MIN_CHARS) {
      results = [];
      close();
      return [];
    }
    try {
      const data = await api(`/places?q=${encodeURIComponent(q)}`);
      if (!data || myRequest !== requestNo) return null; // redirecting, or a newer search started
      results = Array.isArray(data.places) ? data.places : [];
      if (document.activeElement === input) render();
      return results;
    } catch (err) {
      if (myRequest !== requestNo) return null;
      if (err.status === 429) showMessage('Too many searches. Wait a moment and keep typing.');
      else if (err.status === 0) showMessage(err.message);
      else showMessage('Destination search is unavailable right now. Please try again shortly.');
      return null;
    }
  }

  input.addEventListener('input', () => {
    // Any edit means the text no longer matches the picked place
    if (place) setPlace(null);
    clearTimeout(timer);
    timer = setTimeout(() => search(input.value), DEBOUNCE_MS);
  });

  input.addEventListener('keydown', (e) => {
    const open = !list.hidden && results.length > 0;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (open) highlight((active + 1) % results.length);
      else if (results.length) render();
    } else if (e.key === 'ArrowUp') {
      if (!open) return;
      e.preventDefault();
      highlight(active <= 0 ? results.length - 1 : active - 1);
    } else if (e.key === 'Enter') {
      // Enter picks the highlighted suggestion instead of submitting the form
      if (open && active >= 0) {
        e.preventDefault();
        choose(active);
      }
    } else if (e.key === 'Escape') {
      if (!list.hidden) {
        e.preventDefault();
        close();
      }
    }
  });

  input.addEventListener('blur', close);
  input.addEventListener('focus', () => {
    if (!place && results.length) render();
  });

  return {
    getPlace: () => place,
    search,

    // Re-picks a place whose id and label came from the URL (Home quick form -> trip form).
    // Searches by the label and keeps the result with the same id, so a made-up id is never trusted.
    async selectById(id, label) {
      if (!id || !label) return null;
      input.value = label;
      const found = await search(label);
      close();
      const match = found && found.find((p) => p.id === id);
      if (match) {
        input.value = match.label;
        setPlace(match);
      }
      return match || null;
    },

    // Shows a place that is already saved on a trip (Edit trip), without searching again.
    // The server keeps the saved place only if the id and label come back unchanged.
    preset(saved) {
      if (!saved || !saved.label) return;
      input.value = saved.label;
      setPlace(saved);
    },

    setDisabled(disabled) {
      input.disabled = disabled;
      if (disabled) close();
    },
  };
}
