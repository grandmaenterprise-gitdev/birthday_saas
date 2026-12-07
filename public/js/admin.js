// Admin dashboard logic: sign in with the admin password, then manage guests,
// RSVPs, gifts, invitation content and media. Shares api.js with the guest page.

import { api, ApiError, getAdminKey, setAdminKey, clearAdminKey } from './api.js';
import {
  KIDS,
  KID_ORDER,
  siteKidSlots,
  TENANT,
  EXTRA_PLACEMENTS,
  RSVP_DEFAULTS,
  FONT_CHOICES,
  THEME_DEFAULTS,
  HEADING_WEIGHTS,
  BODY_WEIGHTS,
  themeVars,
  themeFontLink,
  normalizeChoiceOptions,
  isDriveFolderLink,
  parseDriveFolderId,
  driveFolderLink,
  applyKidProfiles,
  driveImageUrl,
  driveVideoPoster,
  driveAudioSrc,
  driveFileLink,
  isVideoItem,
  backgroundVideoSrc,
  COUNTRIES,
  MAX_GUEST_NUMBERS,
  splitGuestPhone,
} from './config.js';
import {
  GUEST_TEMPLATE_ROWS,
  MAX_IMPORT_ROWS,
  guestRowsFromFile,
  guestRowsFromTable,
  parseDelimitedRows,
  rowsToXlsx,
} from './spreadsheet.js';

/* --------------------------------- helpers -------------------------------- */

/* Slide types the dashboard can store. Video clips are also spotted from the URL,
   so a pasted .mp4 becomes a clip even when the type is left on "Photo". */
const BACKGROUND_KINDS = ['photo', 'gif', 'video'];

/* How many Drive folders one section may read. Every folder is one request to Drive
   per cache window, so a handful is plenty. */
const FOLDER_LIMIT = 5;

const $ = (id) => document.getElementById(id);

function esc(value) {
  return String(value === undefined || value === null ? '' : value).replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function toast(message, kind = 'info') {
  const host = $('toasts');
  if (!host) return;
  const node = document.createElement('div');
  node.className = `toast${kind === 'success' ? ' is-success' : kind === 'error' ? ' is-error' : ''}`;
  node.innerHTML = `<span aria-hidden="true">${kind === 'success' ? '✅' : kind === 'error' ? '⚠️' : '💬'}</span><span>${esc(
    message
  )}</span>`;
  host.appendChild(node);
  setTimeout(() => {
    node.classList.add('is-leaving');
    setTimeout(() => node.remove(), 240);
  }, kind === 'error' ? 5200 : 3200);
}

function setBusy(button, busy, label) {
  if (!button) return;
  if (busy) {
    button.dataset.label = button.textContent;
    button.innerHTML = `<span class="spinner" aria-hidden="true"></span> ${esc(label || 'Working')}`;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.label || button.textContent;
    delete button.dataset.label;
    button.disabled = false;
  }
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function shortDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString(undefined, { day: '2-digit', month: 'short' });
}

/** ISO string -> value usable in <input type="datetime-local"> (local time). */
function toLocalInput(value) {
  const date = new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) return '';
  const pad = (num) => String(num).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}`;
}

/** <input type="datetime-local"> value -> ISO string. */
function fromLocalInput(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

/**
 * "Aarav" / "Aarav & Anaya" - only the children this site actually celebrates.
 * A legacy 3-child site still lists all three.
 */
function inviteLabel(invitedBy) {
  const slots = siteKidSlots();
  const valid = new Set(slots.map((slot) => slot.id));
  let ids;

  if (Array.isArray(invitedBy)) ids = invitedBy.filter((id) => valid.has(id));
  else if (invitedBy && invitedBy !== 'all' && valid.has(invitedBy)) ids = [invitedBy];
  else ids = [...valid];

  if (!ids.length) ids = [...valid];

  const names = ids.map((id) => (slots.find((slot) => slot.id === id) || {}).name || kidName(id));
  if (!names.length) return 'Everyone';
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;
}

function kidName(kidId) {
  return KIDS[kidId] ? KIDS[kidId].name : kidId;
}

/** `/aarav-birthday` for a real site; `/` for the legacy reference site. */
function siteGuestPath() {
  const slug = TENANT && TENANT.slug ? String(TENANT.slug) : '';
  return slug && slug !== 'default' ? `/${slug}` : '/';
}

/** "Open invite" and the guest link must name this site, not the marketing home. */
function applySiteLinks() {
  const path = siteGuestPath();
  ['open-invite', 'overview-invite'].forEach((id) => {
    const openInvite = $(id);
    if (openInvite) openInvite.href = path;
  });
  const link = $('settings-link');
  if (link) link.textContent = `${window.location.origin}${path}`;
  const overviewLink = $('overview-guest-link');
  if (overviewLink) overviewLink.textContent = `${window.location.origin}${path}`;

  const slug = TENANT && TENANT.slug ? String(TENANT.slug) : '';
  const legacy = !slug || slug === 'default';

  // The site dashboard (`/admin`) is the parent console; Party HQ is the deep
  // editor. A multi-site host needs the slug so `/admin` does not open the hub.
  const openDashboard = $('open-dashboard');
  if (openDashboard) {
    openDashboard.href = legacy ? '/admin' : `/admin?site=${encodeURIComponent(slug)}`;
  }

  // Only the legacy site falls back to `ADMIN_PASSWORD` (`change_me`). A paid
  // site is provisioned with its own generated password, so the card must not
  // promise the platform default: its owner signs in with the mobile number that
  // bought the site and can then set a password in Settings.
  const defaultHint = $('login-default-hint');
  if (defaultHint) defaultHint.hidden = !legacy;
  const siteHint = $('login-site-hint');
  if (siteHint) siteHint.hidden = legacy;
  const phoneLink = $('login-phone');
  if (phoneLink) {
    phoneLink.hidden = legacy;
    if (!legacy) {
      const here = `${window.location.pathname}${window.location.search}`;
      phoneLink.href = `/host?next=${encodeURIComponent(here)}`;
    }
  }
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadFile(filename, text) {
  downloadBlob(filename, new Blob([text], { type: 'text/csv;charset=utf-8;' }));
}

function toCsv(rows) {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const text = String(cell === undefined || cell === null ? '' : cell);
          return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
        })
        .join(',')
    )
    .join('\r\n');
}

/* ---------------------------------- state --------------------------------- */

const state = {
  tab: 'overview',
  config: null,
  panels: null,
  panelItems: null,
  features: null,
  guests: [],
  guestFilter: '',
  rsvps: { rows: [], summary: null },
  rsvpSettings: { ...RSVP_DEFAULTS, preferenceOptions: [], menuOptions: [] },
  theme: { ...THEME_DEFAULTS },
  themePolicy: null,
  gifts: [],
  media: [],
  otp: { otp: null, budget: null, requests: [], sends: [], meta: null },
  shares: [],
  shareSettings: null,
  store: '',
};

/* ---------------------------------- auth ---------------------------------- */

function showLogin(message) {
  $('dashboard').hidden = true;
  $('login-view').hidden = false;
  $('login-password').value = '';
  $('login-error').textContent = message || '';
  setTimeout(() => $('login-password').focus(), 60);
}

function showDashboard() {
  $('login-view').hidden = true;
  $('dashboard').hidden = false;
}

function handleAuthError(err) {
  if (err instanceof ApiError && err.status === 401) {
    clearAdminKey();
    showLogin('Your admin session expired. Sign in again.');
    return true;
  }
  return false;
}

async function doLogin(event) {
  event.preventDefault();
  const button = $('login-submit');
  const password = $('login-password').value.trim();
  $('login-error').textContent = '';

  if (!password) {
    $('login-error').textContent = 'Enter the admin password.';
    return;
  }

  setBusy(button, true, 'Signing in');
  try {
    const result = await api.admin.login(password);
    setAdminKey(result.key);
    showDashboard();
    await loadDashboard();
    toast('Welcome back. The party spreadsheet awaits.', 'success');
  } catch (err) {
    $('login-error').textContent =
      err instanceof ApiError ? err.message : 'Could not sign in. Please try again.';
  } finally {
    setBusy(button, false);
  }
}

function logout() {
  // Clear the httpOnly dashboard cookie as well as the local admin key.
  api.admin.logout().catch(() => {});
  clearAdminKey();
  showLogin('Signed out.');
}

/* -------------------------------- overview -------------------------------- */

function setStoreLabel(mode) {
  if (mode) state.store = mode;
  const label = state.store || 'unknown';
  ['store-chip', 'ov-store', 'settings-store'].forEach((id) => {
    const node = $(id);
    if (node) node.textContent = id === 'store-chip' ? `store: ${label}` : label;
  });
}

async function loadOverview() {
  const button = $('overview-refresh');
  setBusy(button, true, 'Refreshing');
  try {
    const data = await api.admin.getOverview();
    const summary = data.summary || {};
    $('ov-invited').textContent = summary.invited || 0;
    $('ov-responses').textContent = summary.responses || 0;
    const attending = $('ov-attending');
    if (attending) attending.textContent = summary.attending || 0;
    $('ov-headcount').textContent = summary.headcount || 0;
    const notAttending = $('ov-notattending');
    if (notAttending) notAttending.textContent = summary.notAttending || 0;
    $('ov-veg').textContent = summary.veg || 0;
    $('ov-nonveg').textContent = summary.nonVeg || 0;
    const giftSummary = $('ov-gifts');
    if (giftSummary) giftSummary.innerHTML = `${summary.giftsClaimed || 0}<small> / ${summary.giftsWanted || 0}</small>`;
    const invited = Number(summary.invited) || 0;
    const responses = Number(summary.responses) || 0;
    const waiting = Math.max(0, invited - responses);
    const rate = invited ? Math.min(100, Math.round((responses / invited) * 100)) : 0;
    $('ov-awaiting').textContent = waiting;
    $('ov-response-rate').textContent = `${rate}%`;
    const progress = $('ov-response-progress');
    if (progress) {
      progress.style.width = `${rate}%`;
      progress.parentElement?.setAttribute('aria-valuenow', String(rate));
    }
    $('ov-attention-rsvp').textContent = waiting
      ? `${waiting} guest${waiting === 1 ? '' : 's'} have not replied yet.`
      : invited
        ? 'Everyone on your guest list has replied.'
        : 'Add guests, then share your invitation link.';
    const giftsClaimed = Number(summary.giftsClaimed) || 0;
    const giftsWanted = Number(summary.giftsWanted) || 0;
    $('ov-attention-gifts').textContent = giftsWanted
      ? `${giftsClaimed} of ${giftsWanted} gift${giftsWanted === 1 ? '' : 's'} claimed.`
      : 'Add gift ideas if you would like guests to choose something helpful.';
    setStoreLabel(data.store);
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not load the overview.', 'error');
  } finally {
    setBusy(button, false);
  }
}

/* ---------------------------------- tabs ---------------------------------- */

const TAB_LOADERS = {
  overview: loadOverview,
  guests: loadGuests,
  rsvps: loadRsvps,
  gifts: loadGifts,
  content: loadContent,
  media: loadMedia,
  ambience: loadAmbience,
  fonts: loadTheme,
  otp: loadOtpBudget,
  settings: loadSettings,
};

/* ---------------------------- panel visibility ---------------------------- */
/*
 * The Super Admin decides which Party HQ sections a site may open - and, inside
 * each section, which cards and blocks are visible. The resolved maps are
 * stamped into the page by the server (`window.__ADMIN_PANELS__` and
 * `window.__ADMIN_PANEL_ITEMS__`) and are also available from
 * `/api/admin/panels`, so a hidden tab or element is removed from the screen and
 * can never become the active tab.
 */
const PANEL_IDS = ['overview', 'guests', 'rsvps', 'gifts', 'content', 'media', 'ambience', 'fonts', 'otp', 'settings'];

function normalisePanels(source) {
  const map = {};
  PANEL_IDS.forEach((id) => {
    map[id] = true;
  });
  if (source && typeof source === 'object') {
    PANEL_IDS.forEach((id) => {
      if (typeof source[id] === 'boolean') map[id] = source[id];
    });
  }
  return map;
}

/** Element ids are `section.item`; anything not listed stays visible. */
function normalisePanelItems(source) {
  const map = {};
  if (source && typeof source === 'object') {
    Object.entries(source).forEach(([key, value]) => {
      if (typeof value === 'boolean') map[key] = value;
    });
  }
  return map;
}

function firstVisiblePanel(map = state.panels) {
  const panels = map || normalisePanels(null);
  return PANEL_IDS.find((id) => panels[id] !== false) || null;
}

function applyPanelVisibility(source, itemSource) {
  state.panels = normalisePanels(source);
  state.panelItems = normalisePanelItems(
    itemSource === undefined && typeof window !== 'undefined' ? window.__ADMIN_PANEL_ITEMS__ : itemSource
  );

  document.querySelectorAll('.tab-btn[data-tab]').forEach((button) => {
    button.hidden = state.panels[button.dataset.tab] === false;
  });
  document.querySelectorAll('[data-goto]').forEach((button) => {
    button.hidden = state.panels[button.dataset.goto] === false;
  });
  document.querySelectorAll('[data-panel]').forEach((panel) => {
    if (state.panels[panel.dataset.panel] === false) panel.hidden = true;
  });
  // Elements inside a section: the server's per-site rule decides each card.
  document.querySelectorAll('[data-panel-item]').forEach((element) => {
    element.hidden = state.panelItems[element.dataset.panelItem] === false;
  });

  if (!state.panels[state.tab]) {
    const next = firstVisiblePanel();
    if (next) setTab(next, { pushHash: false });
  }
  return state.panels;
}

/** Uses the server-stamped maps, or asks for them once on the legacy page. */
async function loadAdminPanels() {
  if (typeof window !== 'undefined' && window.__ADMIN_PANELS__) {
    return applyPanelVisibility(window.__ADMIN_PANELS__, window.__ADMIN_PANEL_ITEMS__);
  }
  try {
    const data = await api.admin.getPanels();
    applyPanelVisibility(data.panels, data.items);
  } catch {
    // A dashboard opened without the map keeps every section; the server still
    // owns the data, so nothing is exposed that the owner could not already edit.
    applyPanelVisibility(null, null);
  }
  return state.panels;
}

function setTab(tab, options = {}) {
  const panels = state.panels || normalisePanels(null);
  let name = Object.prototype.hasOwnProperty.call(TAB_LOADERS, tab) ? tab : firstVisiblePanel(panels);
  if (!name || panels[name] === false) name = firstVisiblePanel(panels) || '';
  state.tab = name;

  document.querySelectorAll('.tab-btn').forEach((button) => {
    button.classList.toggle('is-active', Boolean(name) && button.dataset.tab === name);
    if (panels[button.dataset.tab] === false) button.hidden = true;
  });
  document.querySelectorAll('[data-panel]').forEach((panel) => {
    panel.hidden = panel.dataset.panel !== name;
  });

  if (name && options.pushHash !== false && window.location.hash !== `#${name}`) {
    window.history.replaceState(null, '', `#${name}`);
  }

  const loader = name ? TAB_LOADERS[name] : null;
  if (loader) loader();
}

async function loadDashboard() {
  showDashboard();
  await loadGuests(); // also fills the "invited by" selects
  const wanted = window.location.hash ? window.location.hash.slice(1) : 'overview';
  setTab(wanted, { pushHash: false });
}

/* --------------------------------- guests --------------------------------- */

const GUEST_CC_FALLBACK = '+91';

/* Rows read from a spreadsheet / pasted block, held between "Read rows" and
   "Import guests" so the host can see what will land before it is saved. */
const guestImport = { rows: [], columns: null, hasHeader: true, source: '' };

/** Subscription switch stamped into the page for this site. */
function multipleGuestPhonesEnabled() {
  const features = state.features || (TENANT && TENANT.features) || {};
  return features.multipleGuestPhones !== false;
}

/** Mirror the plan entitlement in the guest form; the server enforces it on save. */
function applyGuestPlanFeature() {
  const allowed = multipleGuestPhonesEnabled();
  const add = $('guest-add-phone');
  if (add) add.hidden = !allowed || guestPhoneRows.length >= MAX_GUEST_NUMBERS - 1;
  const note = $('guest-multiple-note');
  if (note) note.hidden = allowed;
}

/**
 * Fills the "invited by" and media selects with this site's children. The legacy
 * reference site keeps its three sisters; a provisioned site only ever offers its
 * own child (or children), so a one-child party never shows the old names.
 */
function fillKidSelects(force = false) {
  const slots = siteKidSlots();

  const inviteSelect = $('guest-invited');
  if (inviteSelect && (force || !inviteSelect.options.length)) {
    const previous = inviteSelect.value;
    const allLabel = slots.length === 1 ? slots[0].name : 'All children';
    inviteSelect.innerHTML =
      `<option value="all">${esc(allLabel)}</option>` +
      slots.map((slot) => `<option value="${esc(slot.id)}">${esc(slot.name)}</option>`).join('');
    if (previous && Array.from(inviteSelect.options).some((option) => option.value === previous)) {
      inviteSelect.value = previous;
    }
  }

  const mediaSelect = $('media-kid');
  if (mediaSelect && (force || !mediaSelect.options.length)) {
    const previous = mediaSelect.value;
    mediaSelect.innerHTML = slots
      .map((slot) => `<option value="${esc(slot.id)}">${esc(slot.name)}</option>`)
      .join('');
    if (previous && Array.from(mediaSelect.options).some((option) => option.value === previous)) {
      mediaSelect.value = previous;
    }
  }
}

/** Dial codes for the manual form - same list (and order) as the guest gate. */
function fillGuestDialCodes() {
  const select = $('guest-cc');
  if (!select || select.options.length) return;

  select.innerHTML = COUNTRIES.map(
    (country) => `<option value="${country.dial}">${country.flag} ${country.dial} · ${esc(country.name)}</option>`
  ).join('');
  select.value = GUEST_CC_FALLBACK;
}

/* ---------------------- extra numbers on one invite ----------------------- */
/*
 * One invite can answer to several numbers: a partner's phone, a parent's, a
 * work number. The first number stays in the #guest-cc / #guest-phone pair and
 * everything else is a row kept in `guestPhoneRows`, sent to the server as
 * `phones: [{ countryCode, phone }]`. Any of them signs in as the same guest -
 * same RSVP, same gift claims, same share links.
 */
const guestPhoneRows = [];

function guestPhoneRowLabel(index) {
  return index === 0 ? 'Second number' : `Number ${index + 2}`;
}

function renderGuestPhoneRows() {
  const host = $('guest-phones');
  if (!host) return;

  const options = (selected) => {
    const list = COUNTRIES.slice();
    // A code outside the usual list (old row, odd country) still has to be editable.
    if (selected && !list.some((country) => country.dial === selected)) {
      list.push({ dial: selected, flag: '', name: selected });
    }
    return list
      .map((country) => {
        const label = `${country.flag || ''} ${country.dial}`.trim();
        return `<option value="${esc(country.dial)}"${country.dial === selected ? ' selected' : ''}>${esc(label)}</option>`;
      })
      .join('');
  };

  host.hidden = !guestPhoneRows.length;
  host.innerHTML = guestPhoneRows
    .map(
      (row, index) => `
      <div class="row" data-phone-row="${index}">
        <label class="field" style="flex: 0 1 130px">
          <span>Code</span>
          <select data-phone-cc="${index}">${options(row.countryCode || GUEST_CC_FALLBACK)}</select>
        </label>
        <label class="field" style="flex: 1 1 150px">
          <span>${esc(guestPhoneRowLabel(index))}</span>
          <input
            data-phone-input="${index}"
            type="tel"
            inputmode="numeric"
            maxlength="15"
            placeholder="9876543210"
            value="${esc(row.phone || '')}"
          />
        </label>
        <button class="btn btn-ghost btn-small" type="button" data-phone-remove="${index}">Remove</button>
      </div>`
    )
    .join('');

  applyGuestPlanFeature();
}

function addGuestPhoneRow(values) {
  if (!multipleGuestPhonesEnabled()) {
    toast('Your plan includes one mobile number per invitation. Upgrade to add another.', 'error');
    return;
  }
  if (guestPhoneRows.length >= MAX_GUEST_NUMBERS - 1) {
    toast(`One invite can hold ${MAX_GUEST_NUMBERS} numbers - that is the lot.`, 'error');
    return;
  }
  const seeded = values || {};
  const dial = $('guest-cc');
  guestPhoneRows.push({
    countryCode: seeded.countryCode || (dial && dial.value) || GUEST_CC_FALLBACK,
    phone: seeded.phone || '',
  });
  renderGuestPhoneRows();
  const input = document.querySelector(`[data-phone-input="${guestPhoneRows.length - 1}"]`);
  if (input) input.focus();
}

function removeGuestPhoneRow(index) {
  if (!Number.isInteger(index) || index < 0 || index >= guestPhoneRows.length) return;
  guestPhoneRows.splice(index, 1);
  renderGuestPhoneRows();
}

/** Clear the extra rows - after a save, and when the form is reset. */
function resetGuestPhoneRows() {
  guestPhoneRows.length = 0;
  renderGuestPhoneRows();
}

/** What the form holds right now, in the shape the server expects. */
function readGuestPhoneRows() {
  return guestPhoneRows
    .map((row) => ({
      countryCode: row.countryCode || GUEST_CC_FALLBACK,
      phone: String(row.phone || '').trim(),
    }))
    .filter((row) => row.phone.replace(/\D/g, ''));
}

/** "Also on this invite" numbers, rendered under the main one (nothing when none). */
function guestExtraNumbersCell(guest) {
  const extras = guest && Array.isArray(guest.phones) ? guest.phones : [];
  if (!extras.length) return '';
  return extras
    .map(
      (row) =>
        `<span class="hint" style="display: block">${esc(`${row.countryCode || ''} ${row.national || row.phone || ''}`.trim())}</span>`
    )
    .join('');
}

/** Guest row -> { countryCode, national }, derived when an old row has no code. */
function guestPhoneParts(guest) {
  if (guest && guest.countryCode && guest.national) {
    return { countryCode: guest.countryCode, national: guest.national };
  }
  return splitGuestPhone(guest && guest.phone, guest && guest.countryCode);
}

/** A count from either a stored guest or a spreadsheet row (-1 / '' / null = blank). */
const guestCount = (value) => {
  if (value === '' || value === null || value === undefined) return null;
  const num = Number.parseInt(value, 10);
  return Number.isFinite(num) && num >= 0 ? num : null;
};

/** "4 · 3 veg / 1 non-veg" for the import preview, or an em dash when blank. */
function guestCountsLabel(row) {
  const seats = guestCount(row && row.seats);
  const veg = guestCount(row && row.veg);
  const nonVeg = guestCount(row && row.nonVeg);
  const bits = [];

  if (seats !== null) bits.push(`${seats} ${seats === 1 ? 'person' : 'people'}`);
  if (veg !== null || nonVeg !== null) bits.push(`${veg === null ? 0 : veg} veg / ${nonVeg === null ? 0 : nonVeg} non-veg`);

  return bits.length ? bits.join(' · ') : '—';
}

/**
 * Keeps the three invite numbers adding up while the host types - the same rule the
 * RSVP form uses, so the table shows exactly what the guest will be offered: the
 * head count is the boss, non-veg plates come next, veg is the rest, and the field
 * being typed in always wins.
 */
function syncGuestCounts(source) {
  const seatsInput = $('guest-seats');
  const vegInput = $('guest-veg');
  const nonVegInput = $('guest-nonveg');
  if (!seatsInput || !vegInput || !nonVegInput) return;

  const read = (input) => {
    const raw = String(input.value || '').trim();
    if (!raw) return null;
    const value = Number.parseInt(raw, 10);
    return Number.isFinite(value) ? Math.max(0, value) : null;
  };

  const seats = read(seatsInput);
  const veg = read(vegInput);
  const nonVeg = read(nonVegInput);
  if (seats === null && veg === null && nonVeg === null) return;

  const people = Math.max(1, seats === null ? (veg || 0) + (nonVeg || 0) : seats);
  // The box being typed in decides: typing veg turns the rest into non-veg, everything
  // else keeps the non-veg plates and lets veg be the remainder.
  const meatFromVeg = source === 'veg' && veg !== null ? Math.max(0, people - veg) : null;
  const meat = Math.min(
    meatFromVeg === null ? (nonVeg === null ? (veg === null ? 0 : people - veg) : nonVeg) : meatFromVeg,
    people
  );

  if (String(seatsInput.value || '').trim()) seatsInput.value = String(people);
  nonVegInput.value = String(Math.max(0, meat));
  vegInput.value = String(Math.max(0, people - Math.max(0, meat)));
}

/** Preview-only E.164 guess, so a row can say "updates Aunty Kavita". */
function composeGuestPhone(row) {
  const code = String((row && row.countryCode) || '').replace(/\D/g, '');
  let digits = String((row && row.phone) || '').replace(/\D/g, '');
  if (!digits) return '';
  if (code) {
    if (digits.length > 10 && digits.startsWith(code)) digits = digits.slice(code.length);
    return `+${code}${digits}`;
  }
  if (digits.length === 10) return `+91${digits}`;
  return `+${digits}`;
}

function renderGuests() {
  const body = $('guest-rows');
  const empty = $('guest-empty');
  const term = state.guestFilter.trim().toLowerCase();
  const rows = state.guests.filter((guest) => {
    if (!term) return true;
    const parts = guestPhoneParts(guest);
    // Every number of the invite is searchable, not just the first one.
    const extras = (guest.phones || []).map((row) => `${row.countryCode || ''} ${row.national || row.phone || ''}`);
    return `${guest.name} ${guest.phone} ${parts.countryCode} ${parts.national} ${extras.join(' ')}`
      .toLowerCase()
      .includes(term);
  });

  $('guest-count').textContent = state.guests.length;

  if (!rows.length) {
    body.innerHTML = '';
    empty.hidden = false;
    empty.textContent = state.guests.length
      ? 'No guest matches that search.'
      : 'No guests yet — add the first one above, or import a spreadsheet.';
    return;
  }

  empty.hidden = true;
  body.innerHTML = rows
    .map((guest) => {
      const parts = guestPhoneParts(guest);
      const seats = guestCount(guest.seats);
      const veg = guestCount(guest.veg);
      const nonVeg = guestCount(guest.nonVeg);
      return `
        <tr>
          <td>${esc(guest.name)}</td>
          <td class="mono">${esc(parts.countryCode || '—')}</td>
          <td class="mono">${esc(parts.national || guest.phone)}${guestExtraNumbersCell(guest)}</td>
          <td class="mono">${seats === null ? '—' : seats}</td>
          <td class="mono">${veg === null ? '—' : veg}</td>
          <td class="mono">${nonVeg === null ? '—' : nonVeg}</td>
          <td><span class="pill">${esc(inviteLabel(guest.invitedBy))}</span></td>
          <td>${esc(shortDate(guest.addedAt))}</td>
          <td>
            <div class="actions">
              <button class="btn btn-small" type="button" data-guest-edit="${esc(guest.phone)}">Edit</button>
              <button class="btn btn-small btn-danger" type="button" data-guest-del="${esc(guest.phone)}">Remove</button>
            </div>
          </td>
        </tr>`;
    })
    .join('');
}

async function loadGuests() {
  fillKidSelects();
  fillGuestDialCodes();
  applyGuestPlanFeature();
  try {
    const data = await api.admin.getGuests();
    state.guests = data.guests || [];
    renderGuests();
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not load guests.', 'error');
  }
  // The share links live on the same tab, so they refresh together.
  await loadShares();
}

/* ------------------------------ shared invites ----------------------------- */

const SHARE_STATUS_LABEL = { active: 'Active', revoked: 'Revoked', expired: 'Expired', missing: '—' };

function renderShareSettings() {
  const settings = state.shareSettings || {};
  const enabled = $('share-enabled');
  const max = $('share-max');
  const ttl = $('share-ttl');
  if (enabled) enabled.value = settings.enabled === false ? '0' : '1';
  if (max) max.value = String(Number.isFinite(Number(settings.maxReshares)) ? Number(settings.maxReshares) : 2);
  if (ttl) ttl.value = String(Number.isFinite(Number(settings.ttlDays)) ? Number(settings.ttlDays) : 14);
}

function renderShares() {
  const body = $('share-link-rows');
  const empty = $('share-link-empty');
  if (!body) return;

  const rows = Array.isArray(state.shares) ? state.shares : [];
  body.innerHTML = rows
    .map((row) => {
      const parts = guestPhoneParts(row);
      const depth = Number(row.depth) || 0;
      return `
        <tr>
          <td>${esc(row.name)}</td>
          <td class="mono">${esc(parts.national || row.phone)}</td>
          <td class="mono">${depth === 0 ? 'direct' : `${depth}×`}</td>
          <td class="mono">${Number(row.views) || 0}</td>
          <td>${esc(shortDate(row.createdAt))}</td>
          <td>${esc(shortDate(row.expiresAt))}</td>
          <td><span class="pill">${esc(SHARE_STATUS_LABEL[row.status] || row.status)}</span></td>
          <td>
            <div class="actions">
              <button class="btn btn-small" type="button" data-share-copy="${esc(row.url)}">Copy link</button>
              ${
                row.status === 'active'
                  ? `<button class="btn btn-small btn-danger" type="button" data-share-revoke="${esc(row.token)}">Revoke</button>`
                  : ''
              }
            </div>
          </td>
        </tr>`;
    })
    .join('');

  if (empty) empty.hidden = rows.length > 0;
}

async function loadShares() {
  try {
    const data = await api.admin.getShares();
    state.shares = Array.isArray(data.links) ? data.links : [];
    state.shareSettings = data.settings || null;
    renderShareSettings();
    renderShares();
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not load the share links.', 'error');
  }
}

async function saveShareSettings() {
  const button = $('share-save');
  setBusy(button, true, 'Saving');
  try {
    const data = await api.admin.saveShareSettings({
      enabled: $('share-enabled').value === '1',
      maxReshares: Number($('share-max').value) || 0,
      ttlDays: Number($('share-ttl').value) || 14,
    });
    state.shareSettings = data.settings || null;
    renderShareSettings();
    toast('Share link settings saved.', 'success');
    await loadShares();
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not save those settings.', 'error');
  } finally {
    setBusy(button, false);
  }
}

async function revokeShareLink(token) {
  if (!window.confirm('Revoke this link? Everyone holding it loses access - including links passed on from it.')) return;
  try {
    const result = await api.admin.revokeShare(token);
    toast(`Revoked ${result.revoked || 1} link${result.revoked === 1 ? '' : 's'}.`, 'success');
    await loadShares();
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not revoke that link.', 'error');
  }
}

async function revokeAllShares() {
  if (!window.confirm('Revoke every share link? Guests can create a new one afterwards.')) return;
  try {
    const result = await api.admin.revokeAllShares();
    toast(result.revoked ? `Revoked ${result.revoked} link${result.revoked === 1 ? '' : 's'}.` : 'No live links to revoke.', 'info');
    await loadShares();
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not revoke the links.', 'error');
  }
}

async function copyShareLink(url) {
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    toast('Share link copied.', 'success');
  } catch {
    window.prompt('Copy the share link:', url);
  }
}


async function saveGuest(event) {
  event.preventDefault();
  const button = $('guest-submit');
  const payload = {
    name: $('guest-name').value.trim(),
    countryCode: $('guest-cc').value || GUEST_CC_FALLBACK,
    phone: $('guest-phone').value.trim(),
    invitedBy: $('guest-invited').value,
    // Any more numbers this one invite answers to (partner, parent, work...).
    phones: readGuestPhoneRows(),
    // Blank means "nothing suggested" - the server drops the field entirely.
    seats: $('guest-seats').value,
    veg: $('guest-veg').value,
    nonVeg: $('guest-nonveg').value,
  };

  if (!payload.name) {
    toast('Give the guest a name so you know who is coming.', 'error');
    $('guest-name').focus();
    return;
  }
  if (payload.phone.replace(/\D/g, '').length < 6) {
    toast('That mobile number looks too short.', 'error');
    $('guest-phone').focus();
    return;
  }

  setBusy(button, true, 'Saving');
  try {
    const result = await api.admin.addGuest(payload);
    const extra = payload.phones.length ? ` (${payload.phones.length + 1} numbers)` : '';
    toast(
      result.created ? `${payload.name} added to the guest list${extra}.` : `${payload.name} updated${extra}.`,
      'success'
    );
    $('guest-form').reset();
    $('guest-cc').value = GUEST_CC_FALLBACK;
    $('guest-invited').value = 'all';
    resetGuestPhoneRows();
    await loadGuests();
    await loadOverview();
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not save that guest.', 'error');
  } finally {
    setBusy(button, false);
  }
}

function editGuest(phone) {
  const guest = state.guests.find((row) => row.phone === phone);
  if (!guest) return;

  const parts = guestPhoneParts(guest);
  const select = $('guest-cc');
  const code = parts.countryCode || GUEST_CC_FALLBACK;
  if (select && !Array.from(select.options).some((option) => option.value === code)) {
    // A code outside the usual list (old row, odd country) still has to be editable.
    select.insertAdjacentHTML('beforeend', `<option value="${esc(code)}">${esc(code)}</option>`);
  }

  const value = (count) => (count === null ? '' : String(count));

  $('guest-name').value = guest.name || '';
  if (select) select.value = code;
  $('guest-phone').value = parts.national || '';
  $('guest-invited').value = Array.isArray(guest.invitedBy) ? guest.invitedBy[0] || 'all' : guest.invitedBy || 'all';
  $('guest-seats').value = value(guestCount(guest.seats));
  $('guest-veg').value = value(guestCount(guest.veg));
  $('guest-nonveg').value = value(guestCount(guest.nonVeg));

  // The invite's other numbers, ready to edit (or remove) right here.
  guestPhoneRows.length = 0;
  (guest.phones || []).forEach((row) => {
    guestPhoneRows.push({
      countryCode: row.countryCode || GUEST_CC_FALLBACK,
      phone: row.national || row.phone || '',
    });
  });
  renderGuestPhoneRows();

  $('guest-name').focus();
  toast('Loaded into the form. Save to update, or change the number to move them.', 'info');
}

async function removeGuest(phone) {
  const guest = state.guests.find((row) => row.phone === phone);
  const label = guest ? `${guest.name} (${guest.phone})` : phone;
  if (!window.confirm(`Remove ${label} from the guest list? They will not be able to open the invitation.`)) return;

  try {
    await api.admin.removeGuest(phone);
    toast(`${label} removed.`, 'success');
    await loadGuests();
    await loadOverview();
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not remove that guest.', 'error');
  }
}

function exportGuests() {
  const rows = [
    ['Name', 'Country code', 'Phone number', 'Invited by', 'People', 'Veg', 'Non-veg', 'Other numbers', 'Added'],
  ];
  state.guests.forEach((guest) => {
    const parts = guestPhoneParts(guest);
    const blank = (count) => (count === null ? '' : count);
    const others = (guest.phones || [])
      .map((row) => `${row.countryCode || ''} ${row.national || row.phone || ''}`.trim())
      .join(' | ');
    rows.push([
      guest.name,
      parts.countryCode,
      parts.national || guest.phone,
      inviteLabel(guest.invitedBy),
      blank(guestCount(guest.seats)),
      blank(guestCount(guest.veg)),
      blank(guestCount(guest.nonVeg)),
      others,
      formatDate(guest.addedAt),
    ]);
  });
  downloadFile('guests.csv', toCsv(rows));
  toast('Guest list exported - the same file can be imported again.', 'success');
}

function downloadGuestTemplate() {
  downloadFile('guests-template.csv', toCsv(GUEST_TEMPLATE_ROWS));
  toast('Template downloaded - fill it in Excel, then upload it here.', 'success');
}



/* ------------------------------ guest import ------------------------------ */

/** "All three" when the cell is blank, otherwise exactly what the sheet said. */
function importInviteLabel(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  return raw || 'All three';
}

function renderGuestImport() {
  const host = $('guest-import-rows');
  const panel = $('guest-import-panel');
  const status = $('guest-import-status');
  const run = $('guest-import-run');
  const rows = guestImport.rows;
  const ready = rows.filter((row) => !row.problem);
  const broken = rows.length - ready.length;

  if (!rows.length) {
    host.innerHTML = '';
    panel.hidden = true;
    status.hidden = true;
    if (run) {
      run.disabled = false;
      run.textContent = 'Import guests';
    }
    return;
  }

  const byPhone = new Map(state.guests.map((guest) => [guest.phone, guest]));
  panel.hidden = false;
  status.hidden = false;
  status.textContent = `${rows.length} row${rows.length === 1 ? '' : 's'} read${
    guestImport.source ? ` from ${guestImport.source}` : ''
  } - ${ready.length} ready to import${broken ? `, ${broken} need a fix` : ''}. Up to ${MAX_IMPORT_ROWS} rows per import.${
    guestImport.hasHeader
      ? ''
      : ' No headings found, so the order Name / Country code / Phone number / Invited by / People / Veg / Non-veg was assumed.'
  }`;

  host.innerHTML = rows
    .map((row) => {
      const known = byPhone.get(composeGuestPhone(row));
      const label = row.problem
        ? `<span class="pill pill-no">${esc(row.problem)}</span>`
        : known
          ? `<span class="pill pill-mine">Updates ${esc(known.name)}</span>`
          : '<span class="pill pill-ok">New</span>';
      return `
        <tr>
          <td class="mono">${esc(row.line)}</td>
          <td>${esc(row.name || '—')}</td>
          <td class="mono">${esc(row.countryCode || '—')}</td>
          <td class="mono">
            ${esc(row.phone || '—')}
            ${row.phones && row.phones.length ? `<span class="hint" style="display: block">+${row.phones.length} more</span>` : ''}
          </td>
          <td>${esc(importInviteLabel(row.invitedBy))}</td>
          <td class="mono">${esc(guestCountsLabel(row))}</td>
          <td>${label}</td>
        </tr>`;
    })
    .join('');

  if (run) {
    run.disabled = !ready.length;
    run.textContent = ready.length ? `Import ${ready.length} guest${ready.length === 1 ? '' : 's'}` : 'Import guests';
  }
}

function resetGuestImport(clearFields) {
  guestImport.rows = [];
  guestImport.columns = null;
  guestImport.hasHeader = true;
  guestImport.source = '';
  if (clearFields) {
    const file = $('guest-file');
    const paste = $('guest-paste');
    if (file) file.value = '';
    if (paste) paste.value = '';
  }
  renderGuestImport();
}

/** Shared by the file picker and the paste box. */
function stageGuestRows(result, source) {
  const rows = (result && result.rows) || [];
  guestImport.columns = (result && result.columns) || null;
  guestImport.hasHeader = Boolean(result && result.hasHeader);
  guestImport.source = source || '';
  guestImport.rows = rows.slice(0, MAX_IMPORT_ROWS);

  renderGuestImport();

  if (!rows.length) {
    const status = $('guest-import-status');
    status.hidden = false;
    status.textContent = 'No guest rows found - each row needs at least a name and a phone number.';
    return;
  }
  if (rows.length > MAX_IMPORT_ROWS) {
    toast(`Only the first ${MAX_IMPORT_ROWS} rows were read - split the file to import the rest.`, 'error');
  }
}

async function readGuestSpreadsheet(event) {
  const file = event && event.target && event.target.files ? event.target.files[0] : null;
  if (!file) return;

  const button = $('guest-preview');
  setBusy(button, true, 'Reading');
  try {
    stageGuestRows(await guestRowsFromFile(file), file.name);
  } catch (err) {
    resetGuestImport();
    toast(err.message || 'That file could not be read.', 'error');
  } finally {
    setBusy(button, false);
  }
}

function readGuestPaste() {
  const paste = $('guest-paste');
  const text = paste ? paste.value : '';
  if (!text.trim()) {
    toast('Paste the rows first (Ctrl+V from Excel), or pick a file.', 'error');
    if (paste) paste.focus();
    return;
  }
  stageGuestRows(guestRowsFromTable(parseDelimitedRows(text)), 'the pasted rows');
}

async function runGuestImport() {
  const ready = guestImport.rows.filter((row) => !row.problem);
  if (!ready.length) {
    toast('Nothing to import yet - read a file or paste the rows first.', 'error');
    return;
  }

  const button = $('guest-import-run');
  setBusy(button, true, 'Importing');
  try {
    const result = await api.admin.importGuests(
      ready.map((row) => ({
        line: row.line,
        name: row.name,
        countryCode: row.countryCode,
        phone: row.phone,
        invitedBy: row.invitedBy,
        seats: row.seats,
        veg: row.veg,
        nonVeg: row.nonVeg,
      }))
    );

    const parts = [];
    if (result.added) parts.push(`${result.added} new`);
    if (result.updated) parts.push(`${result.updated} updated`);
    const skipped = Array.isArray(result.skipped) ? result.skipped : [];
    if (skipped.length) parts.push(`${skipped.length} skipped`);
    toast(`Guest list saved: ${parts.join(', ') || 'nothing changed'}.`, skipped.length ? 'info' : 'success');

    resetGuestImport(true);
    if (skipped.length) {
      const status = $('guest-import-status');
      status.hidden = false;
      status.textContent = `Skipped: ${skipped.map((row) => `row ${row.line} (${row.reason})`).join('; ')}`;
    }

    await loadGuests();
    await loadOverview();
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not import those guests.', 'error');
  } finally {
    setBusy(button, false);
    renderGuestImport();
  }
}


/* ---------------------------------- RSVPs --------------------------------- */

/** Options list -> "🥗 Veg thali" labels keyed by value. */
function rsvpOptionLabels(key) {
  const options = state.rsvpSettings && Array.isArray(state.rsvpSettings[key]) ? state.rsvpSettings[key] : [];
  const map = new Map();
  options.forEach((option) => map.set(option.value, option.emoji ? `${option.emoji} ${option.label}` : option.label));
  return map;
}

function renderRsvps() {
  const { rows, summary } = state.rsvps;
  const body = $('rsvp-rows');
  const empty = $('rsvp-empty');
  const stats = summary || {};
  const prefLabels = rsvpOptionLabels('preferenceOptions');
  const menuLabels = rsvpOptionLabels('menuOptions');

  $('rs-responses').textContent = stats.responses || 0;
  $('rs-attending').textContent = stats.attending || 0;
  $('rs-people').textContent = stats.totalGuests || 0;
  $('rs-plates').textContent = `${stats.veg || 0} / ${stats.nonVeg || 0}`;
  $('rs-prefs').textContent = `${stats.prefChicken || 0} / ${stats.prefMutton || 0} / ${stats.prefBoth || 0}`;

  const menuCounts = stats.menuCounts || {};
  const menuPicks = Object.keys(menuCounts)
    .map((value) => `${menuLabels.get(value) || value}: ${menuCounts[value]}`)
    .join(' · ');
  const menuStat = $('rs-menu');
  if (menuStat) menuStat.textContent = menuPicks || '—';

  if (!rows.length) {
    body.innerHTML = '';
    empty.hidden = false;
    return;
  }

  empty.hidden = true;
  body.innerHTML = rows
    .map((row) => {
      const pref = row.nonVegPreference && row.nonVegPreference !== 'none' ? row.nonVegPreference : '';
      const prefLabel = pref ? prefLabels.get(pref) || pref : '—';
      const menu = (row.menuChoices || []).map((value) => menuLabels.get(value) || value);
      const note = row.note || '';
      return `
        <tr>
          <td>
            ${esc(row.name)}
            <div class="hint mono">${esc(row.phone)}</div>
          </td>
          <td>
            <span class="pill ${row.attending ? 'pill-ok' : 'pill-no'}">${row.attending ? 'Coming' : 'Not coming'}</span>
          </td>
          <td>${row.attending ? row.guests : '—'}</td>
          <td>${row.attending ? row.veg : '—'}</td>
          <td>${row.attending ? row.nonVeg : '—'}</td>
          <td>${esc(prefLabel)}</td>
          <td>${menu.length ? esc(menu.join(', ')) : '—'}</td>
          <td title="${esc(note)}">${note ? esc(note.length > 60 ? `${note.slice(0, 57)}…` : note) : '—'}</td>
          <td><span class="pill">${esc(inviteLabel(row.invitedBy))}</span></td>
          <td>${esc(formatDate(row.updatedAt))}</td>
        </tr>`;
    })
    .join('');
}

async function loadRsvps() {
  const button = $('rsvps-refresh');
  setBusy(button, true, 'Refreshing');
  try {
    const data = await api.admin.getRsvps();
    state.rsvps = { rows: data.rows || [], summary: data.summary || null };
    if (data.rsvp) {
      state.rsvpSettings = {
        ...RSVP_DEFAULTS,
        ...data.rsvp,
        preferenceOptions: normalizeChoiceOptions(data.rsvp.preferenceOptions),
        menuOptions: normalizeChoiceOptions(data.rsvp.menuOptions, { withMeta: true }),
      };
    }
    await ensureConfig(); // the card also edits three copy fields
    fillRsvpConfigForm();
    renderRsvps();
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not load RSVPs.', 'error');
  } finally {
    setBusy(button, false);
  }
}

/** Loads the invitation config once - several tabs read labels/copy from it. */
async function ensureConfig() {
  if (state.config) return state.config;
  try {
    const data = await api.admin.getConfig();
    state.config = data.config || null;
    if (data.features && typeof data.features === 'object') {
      state.features = data.features;
      applyGuestPlanFeature();
    }
    applyKidProfiles(state.config && state.config.kids);
    if (data.meta && data.meta.store) setStoreLabel(data.meta.store);
    fillKidSelects();
  } catch (err) {
    handleAuthError(err);
  }
  return state.config;
}

function rsvpExportRows() {
  const prefLabels = rsvpOptionLabels('preferenceOptions');
  const menuLabels = rsvpOptionLabels('menuOptions');
  const rows = [
    ['Name', 'Phone', 'Answer', 'People', 'Veg', 'Non-veg', 'Preference', 'Menu', 'Note', 'Invited by', 'Updated'],
  ];
  state.rsvps.rows.forEach((row) => {
    rows.push([
      row.name,
      row.phone,
      row.attending ? 'Coming' : 'Not coming',
      row.attending ? row.guests : 0,
      row.attending ? row.veg : 0,
      row.attending ? row.nonVeg : 0,
      row.attending && row.nonVegPreference !== 'none'
        ? prefLabels.get(row.nonVegPreference) || row.nonVegPreference
        : '—',
      (row.menuChoices || []).map((value) => menuLabels.get(value) || value).join('; '),
      row.note || '',
      inviteLabel(row.invitedBy),
      formatDate(row.updatedAt),
    ]);
  });
  return rows;
}

function exportRsvps() {
  const rows = rsvpExportRows();
  downloadFile('rsvps.csv', toCsv(rows));
  toast('RSVPs exported.', 'success');
}

function exportRsvpsXlsx() {
  const rows = rsvpExportRows();
  if (rows.length <= 1) {
    toast('There are no RSVP answers to export yet.', 'error');
    return;
  }
  downloadBlob(
    'rsvps.xlsx',
    new Blob([rowsToXlsx(rows, { sheetName: 'RSVPs' })], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
  );
  toast('RSVPs exported as an Excel workbook.', 'success');
}

/** Build a clean printable page; the browser's "Save as PDF" finishes the job. */
function exportRsvpsPdf() {
  const rows = rsvpExportRows();
  if (rows.length <= 1) {
    toast('There are no RSVP answers to export yet.', 'error');
    return;
  }
  const summary = state.rsvps.summary || {};
  const childName =
    (TENANT && TENANT.child && TENANT.child.name) ||
    (TENANT && TENANT.kids && TENANT.kids[0] && TENANT.kids[0].name) ||
    'Birthday party';
  const head = rows[0].map((cell) => `<th>${esc(cell)}</th>`).join('');
  const body = rows
    .slice(1)
    .map(
      (row) =>
        `<tr>${row
          .map((cell) => `<td>${esc(cell === undefined || cell === null ? '' : cell)}</td>`)
          .join('')}</tr>`
    )
    .join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(
    childName
  )} RSVPs</title><style>
    @page { size: A4 landscape; margin: 12mm; }
    body { font-family: 'Segoe UI', Arial, sans-serif; color: #2a1a30; margin: 0; }
    h1 { font-size: 22px; margin: 0 0 4px; }
    p { color: #6b5673; margin: 0 0 14px; font-size: 12px; }
    .summary { display: flex; flex-wrap: wrap; gap: 12px; margin: 0 0 16px; }
    .summary span { border: 1px solid #eadceb; border-radius: 8px; padding: 6px 9px; font-size: 11px; }
    table { border-collapse: collapse; width: 100%; font-size: 10px; }
    th { background: #fff0f6; text-align: left; }
    th, td { border: 1px solid #dccfdd; padding: 5px 6px; vertical-align: top; }
    tr:nth-child(even) td { background: #fcf9fd; }
  </style></head><body>
    <h1>${esc(childName)} — RSVP list</h1>
    <p>Generated ${esc(formatDate(new Date().toISOString()))}. Use your browser's print dialog to save this page as a PDF.</p>
    <div class="summary">
      <span><strong>${Number(summary.responses) || 0}</strong> responses</span>
      <span><strong>${Number(summary.attending) || 0}</strong> coming</span>
      <span><strong>${Number(summary.totalGuests) || 0}</strong> people</span>
      <span><strong>${Number(summary.veg) || 0} veg / ${Number(summary.nonVeg) || 0} non-veg</strong></span>
    </div>
    <table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
  </body></html>`;

  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  let printed = false;
  const print = () => {
    if (printed) return;
    printed = true;
    try {
      frame.contentWindow.focus();
      frame.contentWindow.print();
    } finally {
      setTimeout(() => frame.remove(), 1500);
    }
  };
  frame.addEventListener('load', print, { once: true });
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(print, 350);
}

/* ---------------------------- RSVP settings form --------------------------- */

// Emoji at the start of a menu line, e.g. "🥗 Veg thali".
const LEADING_EMOJI =
  /^((?:[\u203C-\u3299\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F\u200D]|\p{Extended_Pictographic})+\s*)(.*)$/u;

const slug = (value) =>
  String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');

function choiceLines(options, { withType = false } = {}) {
  return (options || [])
    .map((option) => {
      const label = option.emoji ? `${option.emoji} ${option.label}` : option.label;
      return withType ? `${label} | ${option.type === 'nonveg' ? 'nonveg' : 'veg'}` : label;
    })
    .join('\n');
}

/** "🍗 Chicken" per line -> [{ value: 'chicken', label: '🍗 Chicken' }] */
function parsePreferenceOptions(text, previous) {
  const out = [];
  String(text || '')
    .split(/\r?\n/)
    .forEach((line) => {
      const label = line.trim();
      if (!label) return;
      const bare = LEADING_EMOJI.test(label) ? label.replace(LEADING_EMOJI, '$2').trim() : label;
      const value = slug(bare) || `opt-${out.length + 1}`;
      if (out.some((option) => option.value === value)) return;
      out.push({ value, label });
    });
  return out.length ? out : (previous || []).slice();
}

/** "🍗 Chicken biryani | nonveg" per line -> menu option objects. */
function parseMenuOptions(text, previous) {
  const byValue = new Map((previous || []).map((option) => [option.value, option]));
  const out = [];

  String(text || '')
    .split(/\r?\n/)
    .forEach((line) => {
      let raw = line.trim();
      if (!raw) return;

      let type = '';
      if (raw.includes('|')) {
        const [left, right] = raw.split('|');
        raw = left.trim();
        type = right.trim().toLowerCase();
      }

      let emoji = '';
      if (LEADING_EMOJI.test(raw)) {
        emoji = raw.replace(LEADING_EMOJI, '$1').trim();
        raw = raw.replace(LEADING_EMOJI, '$2').trim();
      }

      const label = raw;
      if (!label) return;
      const value = slug(label) || `item-${out.length + 1}`;
      if (out.some((option) => option.value === value)) return;

      const before = byValue.get(value);
      const resolved =
        type === 'nonveg' || type === 'non-veg'
          ? 'nonveg'
          : type === 'veg'
            ? 'veg'
            : (before && before.type) || 'veg';
      out.push({ value, label, emoji: emoji || (before && before.emoji) || '', type: resolved });
    });

  return out;
}


function fillRsvpConfigForm() {
  const settings = state.rsvpSettings || RSVP_DEFAULTS;
  const copy = (state.config && state.config.copy) || {};
  const set = (id, value) => {
    const node = $(id);
    if (node) node.value = value === undefined || value === null ? '' : String(value);
  };
  const check = (id, value) => {
    const node = $(id);
    if (node) node.checked = Boolean(value);
  };

  set('rsvp-cfg-eyebrow', copy.rsvpEyebrow);
  set('rsvp-cfg-title', copy.rsvpTitle);
  set('rsvp-cfg-hint', copy.rsvpHint);

  check('rsvp-cfg-ask-guests', settings.askGuests !== false);
  set('rsvp-cfg-max-guests', settings.maxGuests || 20);
  check('rsvp-cfg-ask-split', settings.askMealSplit !== false);
  set('rsvp-cfg-veg-label', settings.vegLabel);
  set('rsvp-cfg-nonveg-label', settings.nonVegLabel);
  check('rsvp-cfg-ask-pref', settings.askPreference !== false);
  set('rsvp-cfg-pref-label', settings.preferenceLabel);
  set('rsvp-cfg-pref-options', (settings.preferenceOptions || []).map((option) => option.label).join('\n'));
  check('rsvp-cfg-ask-menu', settings.askMenu !== false);
  set('rsvp-cfg-menu-label', settings.menuLabel);
  set('rsvp-cfg-menu-hint', settings.menuHint);
  set('rsvp-cfg-menu-options', choiceLines(settings.menuOptions, { withType: true }));
  check('rsvp-cfg-ask-note', settings.askNote !== false);
  set('rsvp-cfg-note-max', settings.noteMax);
  set('rsvp-cfg-note-label', settings.noteLabel);
  set('rsvp-cfg-note-hint', settings.noteHint);
  set('rsvp-cfg-thanks-title', settings.thanksTitle);
  set('rsvp-cfg-thanks-body', settings.thanksBody);
  set('rsvp-cfg-decline-title', settings.declineTitle);
  set('rsvp-cfg-decline-body', settings.declineBody);

  const error = $('rsvp-config-error');
  if (error) error.textContent = '';
}

async function saveRsvpConfig(event) {
  event.preventDefault();
  const button = $('rsvp-config-submit');
  const error = $('rsvp-config-error');
  if (error) error.textContent = '';

  const payload = {
    askGuests: $('rsvp-cfg-ask-guests').checked,
    maxGuests: Number.parseInt($('rsvp-cfg-max-guests').value, 10) || 20,
    askMealSplit: $('rsvp-cfg-ask-split').checked,
    vegLabel: $('rsvp-cfg-veg-label').value.trim(),
    nonVegLabel: $('rsvp-cfg-nonveg-label').value.trim(),
    askPreference: $('rsvp-cfg-ask-pref').checked,
    preferenceLabel: $('rsvp-cfg-pref-label').value.trim(),
    preferenceOptions: parsePreferenceOptions($('rsvp-cfg-pref-options').value, state.rsvpSettings.preferenceOptions),
    askMenu: $('rsvp-cfg-ask-menu').checked,
    menuLabel: $('rsvp-cfg-menu-label').value.trim(),
    menuHint: $('rsvp-cfg-menu-hint').value.trim(),
    menuOptions: parseMenuOptions($('rsvp-cfg-menu-options').value, state.rsvpSettings.menuOptions),
    askNote: $('rsvp-cfg-ask-note').checked,
    noteMax: Number.parseInt($('rsvp-cfg-note-max').value, 10) || 0,
    noteLabel: $('rsvp-cfg-note-label').value.trim(),
    noteHint: $('rsvp-cfg-note-hint').value.trim(),
    thanksTitle: $('rsvp-cfg-thanks-title').value.trim(),
    thanksBody: $('rsvp-cfg-thanks-body').value.trim(),
    declineTitle: $('rsvp-cfg-decline-title').value.trim(),
    declineBody: $('rsvp-cfg-decline-body').value.trim(),
  };

  if (payload.maxGuests < 1) {
    if (error) error.textContent = 'Max guests must be at least 1.';
    return;
  }
  if (payload.askMenu && !payload.menuOptions.length) {
    if (error) error.textContent = 'Add at least one menu item, or switch the menu question off.';
    return;
  }

  setBusy(button, true, 'Saving');
  try {
    const copy = {
      rsvpEyebrow: $('rsvp-cfg-eyebrow').value.trim(),
      rsvpTitle: $('rsvp-cfg-title').value.trim(),
      rsvpHint: $('rsvp-cfg-hint').value.trim(),
    };
    const result = await api.admin.saveConfig({ rsvp: payload, copy });
    const saved = (result.config && result.config.rsvp) || payload;
    state.config = result.config;
    state.rsvpSettings = {
      ...RSVP_DEFAULTS,
      ...saved,
      preferenceOptions: normalizeChoiceOptions(saved.preferenceOptions),
      menuOptions: normalizeChoiceOptions(saved.menuOptions, { withMeta: true }),
    };
    fillRsvpConfigForm();
    // Keep the Invitation tab in sync with these three fields.
    $('cfg-rsvp-eyebrow').value = (result.config.copy && result.config.copy.rsvpEyebrow) || '';
    $('cfg-rsvp-title').value = (result.config.copy && result.config.copy.rsvpTitle) || '';
    $('cfg-rsvp-hint').value = (result.config.copy && result.config.copy.rsvpHint) || '';
    renderRsvps();
    toast('RSVP form updated - guests see it on their next refresh.', 'success');
  } catch (err) {
    if (handleAuthError(err)) return;
    if (error) error.textContent = err.message || 'Could not save the RSVP settings.';
  } finally {
    setBusy(button, false);
  }
}

/* ---------------------------------- gifts --------------------------------- */

/* ----------------------------- gift emoji picker -------------------------- */

// Curated gift emojis, grouped the way people shop for kids. The gift form's
// ▾ button opens these as a drop-down; any emoji can still be typed by hand.
const GIFT_EMOJI_GROUPS = [
  {
    label: 'Toys & play',
    items: ['🧸', '🪆', '🦄', '🩺', '🎠', '🎡', '🪀', '🪁', '🎲', '🧩', '🎯', '🎳', '🤖', '🚂', '🚗', '🚁', '🚀', '📱', '🛴', '🚲', '🛹', '🧱', '🏰'],
  },
  {
    label: 'Art & music',
    items: ['🎨', '🖌️', '🖍️', '✏️', '📝', '🧵', '🪡', '🎭', '🎹', '🎸', '🎻', '🥁', '🎺', '🪘', '🎤', '🎧', '🎬', '🎼'],
  },
  {
    label: 'Books & learning',
    items: ['📚', '📖', '📕', '📗', '📘', '📙', '🧮', '🔬', '🔭', '🌍', '🧠', '🗺️', '🖼️'],
  },
  {
    label: 'Dress up',
    items: ['👗', '👑', '💄', '💅', '🎀', '👜', '👠', '🧦', '🧣', '🧤', '🕶️', '💍', '⌚'],
  },
  {
    label: 'Outdoors & sport',
    items: ['⚽', '🏀', '🏏', '🏸', '🎾', '🏓', '🥇', '🚴', '🏊', '🤸', '🛼', '⛺'],
  },
  {
    label: 'Treats',
    items: ['🎂', '🧁', '🍫', '🍬', '🍭', '🍪', '🍦', '🍩', '🍿', '🥤', '🍓', '🍕'],
  },
  {
    label: 'Keepsakes & party',
    items: ['🧧', '🪙', '💐', '🎁', '💌', '🪴', '🕯️', '✨', '🌟', '🎉', '🎈', '🎟️', '🛍️'],
  },
];

// Gift title keyword -> emoji. The list is ordered: the first match wins, so
// specific phrases sit above the generic ones (dollhouse before doll, etc.).
const GIFT_EMOJI_KEYWORDS = [
  { emoji: '🧱', words: ['lego', 'duplo', 'brick', 'block', 'building', 'construction', 'magnetic tile', 'magnet tile'] },
  { emoji: '🏰', words: ['dollhouse', 'doll house', 'castle', 'mansion', 'palace'] },
  { emoji: '🦄', words: ['unicorn'] },
  { emoji: '🪆', words: ['doll', 'barbie', 'figurine', 'nesting'] },
  { emoji: '🧩', words: ['puzzle', 'jigsaw', 'rubik', 'brain teaser'] },
  { emoji: '🎲', words: ['board game', 'ludo', 'carrom', 'chess', 'monopoly', 'uno', 'card game', 'scrabble'] },
  { emoji: '🧸', words: ['teddy', 'plush', 'soft toy', 'stuffed', 'cuddle'] },
  { emoji: '🪀', words: ['yo-yo', 'yoyo', 'spinning top'] },
  { emoji: '🪁', words: ['kite'] },
  { emoji: '🎯', words: ['dart', 'target'] },
  { emoji: '🎳', words: ['bowling'] },
  { emoji: '🤖', words: ['robot', 'coding', 'programming'] },
  { emoji: '🚂', words: ['train', 'railway', 'thomas'] },
  { emoji: '🚗', words: ['car', 'jeep', 'vehicle', 'remote control', 'rc car', 'rc truck'] },
  { emoji: '🚁', words: ['drone', 'helicopter'] },
  { emoji: '🚀', words: ['rocket', 'spaceship', 'space ship'] },
  { emoji: '🛴', words: ['scooter'] },
  { emoji: '🚲', words: ['cycle', 'bicycle', 'bike', 'tricycle'] },
  { emoji: '🛹', words: ['skateboard', 'hoverboard'] },
  { emoji: '⛺', words: ['tent', 'camping', 'teepee', 'playhouse', 'treehouse'] },
  { emoji: '🖌️', words: ['watercolour', 'watercolor', 'brush', 'canvas', 'easel'] },
  { emoji: '🎨', words: ['art', 'craft', 'paint', 'colour', 'color', 'drawing', 'sketch', 'slime', 'diy'] },
  { emoji: '🖍️', words: ['crayon', 'chalk'] },
  { emoji: '✏️', words: ['pencil', 'stationery', 'eraser', 'sharpener', 'pencil box'] },
  { emoji: '📝', words: ['notebook', 'journal', 'diary', 'writing'] },
  { emoji: '🧵', words: ['sewing', 'knitting', 'crochet'] },
  { emoji: '🪡', words: ['embroidery', 'stitch'] },
  { emoji: '🩺', words: ['doctor', 'medical', 'nurse', 'hospital'] },
  { emoji: '🎭', words: ['costume', 'pretend', 'role play', 'mask', 'fancy dress', 'dress up'] },
  { emoji: '🎹', words: ['piano', 'keyboard'] },
  { emoji: '🎸', words: ['guitar', 'ukulele'] },
  { emoji: '🎻', words: ['violin', 'cello'] },
  { emoji: '🥁', words: ['musical', 'instrument', 'drum', 'xylophone', 'music', 'band'] },
  { emoji: '🎤', words: ['karaoke', 'microphone', 'sing'] },
  { emoji: '🎼', words: ['song', 'rhyme', 'melody'] },
  { emoji: '🎟️', words: ['ticket', 'amusement', 'theme park', 'water park', 'zoo', 'circus', 'museum', 'experience'] },
  { emoji: '🎬', words: ['movie', 'cinema'] },
  { emoji: '🎧', words: ['headphone', 'earphone', 'speaker', 'audio'] },
  { emoji: '📱', words: ['phone', 'tablet', 'ipad', 'gadget'] },
  { emoji: '📚', words: ['book', 'story', 'reading', 'encyclopedia', 'atlas', 'comic', 'novel'] },
  { emoji: '🧮', words: ['abacus', 'math', 'counting', 'number'] },
  { emoji: '🔬', words: ['science', 'microscope', 'experiment', 'stem', 'chemistry', 'lab'] },
  { emoji: '🔭', words: ['telescope', 'astronomy', 'planet', 'star', 'space'] },
  { emoji: '🌍', words: ['globe', 'map', 'world'] },
  { emoji: '🧠', words: ['brain', 'logic', 'memory'] },
  { emoji: '🖼️', words: ['frame', 'photo', 'poster', 'painting', 'print'] },
  { emoji: '👗', words: ['dress', 'frock', 'gown', 'lehenga', 'saree', 'clothes', 'clothing', 'outfit', 'uniform'] },
  { emoji: '👑', words: ['crown', 'tiara', 'princess', 'fairy'] },
  { emoji: '💄', words: ['makeup', 'lipstick', 'cosmetic'] },
  { emoji: '💅', words: ['nail', 'manicure', 'pedicure'] },
  { emoji: '🎀', words: ['hair', 'clip', 'bow', 'ribbon', 'accessory', 'scrunchie'] },
  { emoji: '👠', words: ['shoe', 'heel', 'footwear', 'sandal', 'sneaker'] },
  { emoji: '🧦', words: ['sock'] },
  { emoji: '👜', words: ['bag', 'purse', 'backpack', 'school bag', 'wallet'] },
  { emoji: '🕶️', words: ['sunglass', 'goggle'] },
  { emoji: '⌚', words: ['watch', 'smartwatch', 'fitness band'] },
  { emoji: '💍', words: ['jewellery', 'jewelry', 'ring', 'necklace', 'bracelet', 'earring'] },
  { emoji: '⚽', words: ['football', 'soccer', 'ball'] },
  { emoji: '🎈', words: ['balloon'] },
  { emoji: '🏏', words: ['cricket', 'wicket', 'bat'] },
  { emoji: '🏸', words: ['badminton', 'racket', 'racquet'] },
  { emoji: '🎾', words: ['tennis'] },
  { emoji: '🏓', words: ['table tennis', 'ping pong'] },
  { emoji: '🏀', words: ['basketball'] },
  { emoji: '🥇', words: ['medal', 'trophy', 'award'] },
  { emoji: '🏊', words: ['swim', 'pool'] },
  { emoji: '🤸', words: ['gymnastic', 'yoga', 'dance'] },
  { emoji: '🛼', words: ['roller skate', 'skates'] },
  { emoji: '🎂', words: ['cake'] },
  { emoji: '🧁', words: ['cupcake', 'bake'] },
  { emoji: '🍫', words: ['chocolate', 'cocoa'] },
  { emoji: '🍭', words: ['lollipop'] },
  { emoji: '🍬', words: ['candy', 'sweet', 'toffee'] },
  { emoji: '🍪', words: ['cookie', 'biscuit'] },
  { emoji: '🍦', words: ['ice cream', 'gelato', 'kulfi'] },
  { emoji: '🍩', words: ['donut', 'doughnut'] },
  { emoji: '🍿', words: ['popcorn'] },
  { emoji: '🥤', words: ['juice', 'milkshake', 'drink'] },
  { emoji: '🍓', words: ['strawberry', 'fruit'] },
  { emoji: '🍕', words: ['pizza'] },
  { emoji: '🧧', words: ['money', 'cash', 'shagun', 'envelope', 'gift card', 'voucher', 'red packet'] },
  { emoji: '🪙', words: ['coin', 'piggy bank', 'saving'] },
  { emoji: '💐', words: ['flower', 'bouquet', 'rose'] },
  { emoji: '🪴', words: ['plant', 'garden', 'bonsai'] },
  { emoji: '🕯️', words: ['candle', 'diya'] },
  { emoji: '✨', words: ['sticker', 'glitter', 'sparkle', 'tattoo', 'sequin'] },
  { emoji: '🎉', words: ['party', 'decoration', 'decor', 'banner'] },
  { emoji: '🛍️', words: ['shopping', 'mall', 'shop'] },
  { emoji: '💌', words: ['letter', 'greeting', 'card'] },
  { emoji: '🎁', words: ['gift', 'present', 'surprise'] },
];

// Pre-compile the keyword matches once. A hit needs a whole-word match, so
// "ball" no longer fires on "balloons", while plurals still work.
const GIFT_EMOJI_MATCHERS = GIFT_EMOJI_KEYWORDS.map((entry) => ({
  emoji: entry.emoji,
  tests: entry.words.map((word) => {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp(`(^|[^a-z0-9])${escaped}(s|es)?([^a-z0-9]|$)`);
  }),
}));

let emojiAuto = null; // the emoji we last filled in from the gift title

function suggestGiftEmoji(title) {
  const text = String(title || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  const hit = GIFT_EMOJI_MATCHERS.find((entry) => entry.tests.some((test) => test.test(text)));
  return hit ? hit.emoji : '';
}

function setGiftEmoji(value, { manual = false } = {}) {
  const input = $('gift-emoji');
  if (!input) return;
  input.value = value || '';
  emojiAuto = manual || !value ? null : value;
  $('gift-error').textContent = '';
  refreshEmojiSuggestion();
}

// Keeps the hint under the form in sync with the title. While typing a title it
// also fills the box, but only when the box is empty or still holds our guess.
function refreshEmojiSuggestion({ fill = false } = {}) {
  const input = $('gift-emoji');
  const hint = $('gift-emoji-hint');
  const use = $('gift-emoji-use');
  if (!input || !hint || !use) return;

  const title = $('gift-name').value.trim();
  const suggestion = suggestGiftEmoji(title);

  if (fill && suggestion && (!input.value.trim() || input.value.trim() === emojiAuto)) {
    input.value = suggestion;
    emojiAuto = suggestion;
  }

  const current = input.value.trim();
  if (suggestion && suggestion !== current) {
    hint.textContent = title ? `Suggested for “${title}”:` : 'Suggested:';
    use.textContent = suggestion;
    use.dataset.emoji = suggestion;
    use.title = `Use ${suggestion}`;
    use.hidden = false;
  } else if (current) {
    hint.textContent = emojiAuto ? 'Auto-picked from the title.' : 'Your own emoji.';
    use.hidden = true;
  } else {
    hint.textContent = title
      ? 'No match for this title — open the list to pick one.'
      : 'Pick one from the list or type your own emoji.';
    use.hidden = true;
  }
}


function emojiOptionHtml(emoji, current) {
  const active = emoji === current ? ' is-active' : '';
  return `<button type="button" class="emoji-option${active}" data-emoji="${esc(emoji)}" aria-label="${esc(
    emoji
  )}" title="${esc(emoji)}">${esc(emoji)}</button>`;
}

// Rebuilt each time the drop-down opens so the current emoji is highlighted and
// the suggestion follows whatever is typed in the title box.
function renderEmojiMenu() {
  const menu = $('gift-emoji-menu');
  if (!menu) return;
  const title = $('gift-name').value.trim();
  const suggestion = suggestGiftEmoji(title);
  const current = $('gift-emoji').value.trim();

  const groups = GIFT_EMOJI_GROUPS.map(
    (group) => `
      <p class="emoji-group-title">${esc(group.label)}</p>
      <div class="emoji-grid">${group.items.map((emoji) => emojiOptionHtml(emoji, current)).join('')}</div>`
  ).join('');

  const suggestRow = suggestion
    ? `<div class="emoji-suggest-row"><span>Suggested for “${esc(title)}”</span>${emojiOptionHtml(suggestion, current)}</div>`
    : '';

  menu.innerHTML = `
    <div class="emoji-menu-head">
      <span>Gift emoji</span>
      <button type="button" class="emoji-clear" data-emoji-clear>Clear</button>
    </div>
    ${suggestRow}
    ${groups}
    <p class="hint">Tap one, or type any other emoji in the box.</p>`;
}

function openEmojiMenu() {
  renderEmojiMenu();
  $('gift-emoji-menu').hidden = false;
  $('gift-emoji-toggle').setAttribute('aria-expanded', 'true');
}

function closeEmojiMenu() {
  const menu = $('gift-emoji-menu');
  if (!menu) return;
  menu.hidden = true;
  $('gift-emoji-toggle').setAttribute('aria-expanded', 'false');
}

function toggleEmojiMenu() {
  if ($('gift-emoji-menu').hidden) openEmojiMenu();
  else closeEmojiMenu();
}


function initEmojiPicker() {
  const input = $('gift-emoji');
  const toggle = $('gift-emoji-toggle');
  const menu = $('gift-emoji-menu');
  const use = $('gift-emoji-use');
  if (!input || !toggle || !menu || !use) return;

  toggle.addEventListener('click', toggleEmojiMenu);

  input.addEventListener('focus', () => {
    if (!input.value.trim()) refreshEmojiSuggestion({ fill: true });
  });

  input.addEventListener('input', () => {
    emojiAuto = null; // typing means the admin picked it by hand
    $('gift-error').textContent = '';
    refreshEmojiSuggestion();
    if (!menu.hidden) renderEmojiMenu();
  });

  $('gift-name').addEventListener('input', () => {
    refreshEmojiSuggestion({ fill: true });
    if (!menu.hidden) renderEmojiMenu();
  });

  use.addEventListener('click', () => {
    setGiftEmoji(use.dataset.emoji || '', { manual: true });
    input.focus();
  });

  menu.addEventListener('click', (event) => {
    if (event.target.closest('[data-emoji-clear]')) {
      setGiftEmoji('', { manual: true });
      closeEmojiMenu();
      input.focus();
      return;
    }
    const pick = event.target.closest('[data-emoji]');
    if (!pick) return;
    setGiftEmoji(pick.dataset.emoji, { manual: true });
    closeEmojiMenu();
    input.focus();
  });

  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeEmojiMenu();
      toggle.focus();
      event.stopPropagation();
      return;
    }
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;

    const options = Array.from(menu.querySelectorAll('.emoji-option'));
    if (!options.length) return;
    event.preventDefault();
    const index = options.indexOf(document.activeElement);
    let next = 0;
    if (event.key === 'ArrowRight') next = index < 0 ? 0 : Math.min(options.length - 1, index + 1);
    else if (event.key === 'ArrowLeft') next = index < 0 ? 0 : Math.max(0, index - 1);
    else if (event.key === 'ArrowDown') next = index < 0 ? 0 : Math.min(options.length - 1, index + 8);
    else next = index < 0 ? 0 : Math.max(0, index - 8);
    options[next].focus();
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' && menu.hidden) {
      event.preventDefault();
      openEmojiMenu();
      const first = menu.querySelector('.emoji-option');
      if (first) first.focus();
    } else if (event.key === 'Escape') {
      closeEmojiMenu();
    }
  });

  document.addEventListener('click', (event) => {
    if (menu.hidden) return;
    if (event.target.closest('.emoji-field')) return;
    closeEmojiMenu();
  });

  refreshEmojiSuggestion();
}

/* The gift form offers this site's children only - never the legacy sisters. */
function renderGiftKidChoices(selected = []) {
  const host = $('gift-kids');
  if (!host) return;

  const chosen = new Set(Array.isArray(selected) ? selected : []);
  host.innerHTML = siteKidSlots()
    .map(
      (slot) =>
        `<label class="check"><input type="checkbox" value="${esc(slot.id)}"${
          chosen.has(slot.id) ? ' checked' : ''
        } /> ${esc(slot.name)}</label>`
    )
    .join('');
}

/** A one-child site starts with that child ticked; a multi-child site starts blank. */
function defaultGiftKidSelection() {
  const slots = siteKidSlots();
  return slots.length === 1 ? [slots[0].id] : [];
}

function giftFormReset() {
  $('gift-id').value = '';
  $('gift-emoji').value = '';
  emojiAuto = null;
  $('gift-name').value = '';
  $('gift-total').value = '1';
  $('gift-desc').value = '';
  renderGiftKidChoices(defaultGiftKidSelection());
  $('gift-form-title').textContent = 'Add a gift idea';
  $('gift-submit').textContent = 'Save gift';
  $('gift-cancel').hidden = true;
  $('gift-error').textContent = '';
  closeEmojiMenu();
  refreshEmojiSuggestion();
}

function renderGiftMarketplace(products, wishlistIds, storefrontUrl) {
  const box = $('gift-marketplace-products');
  const empty = $('gift-marketplace-empty');
  const status = $('gift-marketplace-status');
  if (!box) return;
  const onWishlist = new Set(wishlistIds || []);
  const open = $('gift-marketplace-open');
  if (open) open.href = storefrontUrl || '/gift-shop';
  if (status) {
    status.textContent = products.length
      ? `${products.length} marketplace gift${products.length === 1 ? '' : 's'} ready to add.`
      : 'No marketplace gifts match this site yet.';
  }
  box.innerHTML = products
    .map((product) => {
      const price = Number(product.effectivePrice || product.price) || 0;
      const image =
        Array.isArray(product.images) && product.images[0]
          ? `<img src="${esc(product.images[0])}" alt="" loading="lazy" style="width:100%;aspect-ratio:1.25;object-fit:cover;border-radius:10px" />`
          : '<div style="aspect-ratio:1.25;border-radius:10px;background:#faf1e9;display:grid;place-items:center;font-size:2rem">🎁</div>';
      const added = onWishlist.has(product.id);
      return `<article style="display:flex;flex-direction:column;gap:7px;padding:10px;border:1px solid var(--line);border-radius:12px">
        ${image}
        <strong>${esc(product.name)}</strong>
        <span class="hint">${esc(product.vendorName || 'Vendor')} · ₹${price.toLocaleString('en-IN')}</span>
        <button class="btn ${added ? 'btn-ghost' : 'btn-small'} btn-small" type="button" data-gift-marketplace-add="${esc(
          product.id
        )}" ${added ? 'disabled' : ''}>${added ? 'On the wishlist ✓' : 'Add to gift registry'}</button>
      </article>`;
    })
    .join('');
  if (empty) empty.hidden = products.length > 0;
}

async function loadGiftMarketplace() {
  const box = $('gift-marketplace-products');
  if (!box) return;
  const status = $('gift-marketplace-status');
  if (status) status.textContent = 'Loading the marketplace…';
  try {
    const data = await api.admin.getMarketplace({ purpose: 'gift' });
    const products = Array.isArray(data.featured) ? data.featured : [];
    renderGiftMarketplace(products, data.wishlistProductIds || [], data.storefrontUrl || '/gift-shop');
  } catch (err) {
    if (handleAuthError(err)) return;
    if (status) status.textContent = err.message || 'Could not load the marketplace.';
    const empty = $('gift-marketplace-empty');
    if (empty) empty.hidden = false;
  }
}

async function addMarketplaceGift(productId, button) {
  if (!productId) return;
  setBusy(button, true, 'Adding…');
  try {
    const result = await api.admin.addMarketplaceGift({ productId, totalWanted: 1 });
    toast(result.message || 'Added to the gift registry.', 'success');
    await loadGifts();
  } catch (err) {
    if (handleAuthError(err)) return;
    toast(err.message || 'Could not add that marketplace gift.', 'error');
    setBusy(button, false);
  }
}

function renderGifts() {
  const body = $('gift-rows');
  const empty = $('gift-empty');
  const claimed = state.gifts.reduce((total, gift) => total + (gift.claimed || 0), 0);
  const wanted = state.gifts.reduce((total, gift) => total + (gift.totalWanted || 0), 0);
  $('gift-summary').textContent = `${state.gifts.length} ideas · ${claimed} of ${wanted} claimed`;

  if (!state.gifts.length) {
    body.innerHTML = '';
    empty.hidden = false;
    return;
  }

  empty.hidden = true;
  body.innerHTML = state.gifts
    .map((gift) => {
      const remaining =
        gift.remaining === undefined ? Math.max(0, (gift.totalWanted || 1) - (gift.claimed || 0)) : gift.remaining;
      const kids = Array.isArray(gift.forKids) ? gift.forKids : [];
      return `
        <tr>
          <td>
            <strong>${esc(gift.emoji || '🎁')} ${esc(gift.name)}</strong>
            ${gift.desc ? `<div class="hint">${esc(gift.desc)}</div>` : ''}
          </td>
          <td><span class="pill">${esc(inviteLabel(kids))}</span></td>
          <td>
            ${gift.claimed || 0} / ${gift.totalWanted || 1}
            <div class="hint">${remaining > 0 ? `${remaining} left` : 'all claimed'}</div>
          </td>
          <td>${gift.claimCount || 0}</td>
          <td>
            <div class="actions">
              <button class="btn btn-small" type="button" data-gift-edit="${esc(gift.id)}">Edit</button>
              <button class="btn btn-small btn-danger" type="button" data-gift-del="${esc(gift.id)}">Delete</button>
            </div>
          </td>
        </tr>`;
    })
    .join('');
}

async function loadGifts() {
  const button = $('gifts-refresh');
  setBusy(button, true, 'Refreshing');
  try {
    const data = await api.admin.getGifts();
    state.gifts = data.gifts || [];
    // The chooser is built from this site's children, not the legacy markup.
    if ($('gift-kids') && !$('gift-kids').children.length) {
      renderGiftKidChoices(defaultGiftKidSelection());
    }
    renderGifts();
    // The marketplace card is part of the same tab; refresh it alongside the
    // manual registry so an item added in another tab never looks missing.
    loadGiftMarketplace().catch(() => {});
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not load gifts.', 'error');
  } finally {
    setBusy(button, false);
  }
}

async function saveGift(event) {
  event.preventDefault();
  const button = $('gift-submit');
  const forKids = Array.from(document.querySelectorAll('#gift-kids input:checked')).map((box) => box.value);

  const payload = {
    name: $('gift-name').value.trim(),
    emoji: $('gift-emoji').value.trim() || '🎁',
    desc: $('gift-desc').value.trim(),
    totalWanted: Number($('gift-total').value) || 1,
    forKids,
  };
  const id = $('gift-id').value.trim();
  if (id) payload.id = id;

  if (!payload.name) {
    $('gift-error').textContent = 'Gift name is required.';
    $('gift-name').focus();
    return;
  }
  if (!forKids.length) {
    $('gift-error').textContent = 'Pick at least one child.';
    return;
  }

  $('gift-error').textContent = '';
  setBusy(button, true, 'Saving');
  try {
    await api.admin.saveGift(payload);
    toast(id ? 'Gift updated.' : 'Gift added to the registry.', 'success');
    giftFormReset();
    await loadGifts();
  } catch (err) {
    if (handleAuthError(err)) return;
    $('gift-error').textContent = err.message || 'Could not save that gift.';
  } finally {
    setBusy(button, false);
  }
}

function editGift(id) {
  const gift = state.gifts.find((row) => row.id === id);
  if (!gift) return;
  $('gift-id').value = gift.id;
  $('gift-emoji').value = gift.emoji || '';
  $('gift-name').value = gift.name || '';
  $('gift-total').value = String(gift.totalWanted || 1);
  $('gift-desc').value = gift.desc || '';
  const kids = Array.isArray(gift.forKids) ? gift.forKids : [];
  renderGiftKidChoices(kids);
  $('gift-form-title').textContent = `Edit “${gift.name}”`;
  $('gift-submit').textContent = 'Update gift';
  $('gift-cancel').hidden = false;
  $('gift-error').textContent = '';
  emojiAuto = null;
  closeEmojiMenu();
  refreshEmojiSuggestion();
  $('gift-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function removeGift(id) {
  const gift = state.gifts.find((row) => row.id === id);
  const label = gift ? gift.name : id;
  if (!window.confirm(`Delete “${label}”? Any guest claims for it will be removed too.`)) return;

  try {
    await api.admin.deleteGift(id);
    toast(`“${label}” deleted.`, 'success');
    if ($('gift-id').value === id) giftFormReset();
    await loadGifts();
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not delete that gift.', 'error');
  }
}


/* -------------------------------- content --------------------------------- */

function fillKidFields(config) {
  const host = $('kid-fields');
  if (!host) return;

  const profiles = (config && config.kids) || {};
  // Only this site's children. A one-child party should not be asked to fill in
  // profiles for two children it never had.
  host.innerHTML = siteKidSlots()
    .map((slot) => {
      const id = slot.id;
      const merged = { ...KIDS[id], ...(profiles[id] || {}) };
      return `
      <div class="card" style="flex: 1 1 220px; padding: 0.9rem 1rem">
        <h3 style="margin: 0 0 0.5rem">${esc(merged.emoji || '🎈')} ${esc(merged.name)}</h3>
        <label class="field">
          <span>Emoji</span>
          <input data-kid-emoji="${id}" type="text" maxlength="8" value="${esc(merged.emoji || '')}" />
        </label>
        <label class="field">
          <span>Name</span>
          <input data-kid-name="${id}" type="text" maxlength="40" value="${esc(merged.name || '')}" />
        </label>
        <label class="field">
          <span>Turning</span>
          <input data-kid-turning="${id}" type="number" min="0" max="99" value="${esc(merged.turning || '')}" />
        </label>
        <label class="field">
          <span>Tagline</span>
          <input data-kid-tagline="${id}" type="text" maxlength="120" value="${esc(merged.tagline || '')}" />
        </label>
        <label class="field">
          <span>Wish</span>
          <input data-kid-wish="${id}" type="text" maxlength="160" value="${esc(merged.wish || '')}" />
        </label>
      </div>`;
    })
    .join('');
}

/** Fill the visible content form from an AI response, leaving empty answers alone. */
function applyGeneratedContent(content) {
  if (!content || typeof content !== 'object') return 0;
  const set = (id, value) => {
    const node = $(id);
    if (!node || value === undefined || value === null || value === '') return false;
    node.value = String(value);
    return true;
  };
  let filled = 0;
  const fields = {
    'cfg-brand': content.brandName,
    'cfg-eyebrow': content.heroEyebrow,
    'cfg-hero-title': content.heroTitle,
    'cfg-hero-sub': content.heroSubtitle,
    'cfg-intro': content.introNotes,
    'cfg-footer': content.footerNote,
    'cfg-dress': content.dressCode,
    'cfg-parking': content.parking,
    'cfg-notes-title': content.notesTitle,
    'cfg-journey-eyebrow': content.journeyEyebrow,
    'cfg-journey-title': content.journeyTitle,
    'cfg-journey-lede': content.journeyLede,
    'cfg-venue-eyebrow': content.venueEyebrow,
    'cfg-venue-title': content.venueTitle,
    'cfg-gifts-eyebrow': content.giftsEyebrow,
    'cfg-gifts-title': content.giftsTitle,
    'cfg-gifts-lede': content.giftsLede,
    'cfg-clips-eyebrow': content.clipsEyebrow,
    'cfg-clips-title': content.clipsTitle,
    'cfg-clips-lede': content.clipsLede,
    'cfg-photos-eyebrow': content.photosEyebrow,
    'cfg-photos-title': content.photosTitle,
    'cfg-photos-lede': content.photosLede,
    'cfg-rsvp-eyebrow': content.rsvpEyebrow,
    'cfg-rsvp-title': content.rsvpTitle,
    'cfg-rsvp-hint': content.rsvpHint,
    'cfg-gate-intro': content.gateIntro,
    'cfg-gate-notfound': content.gateNotFound,
  };
  Object.entries(fields).forEach(([id, value]) => {
    if (set(id, value)) filled += 1;
  });
  if (Array.isArray(content.notesBullets) && content.notesBullets.length) {
    $('cfg-bullets').value = content.notesBullets.join('\n');
    filled += 1;
  }
  (Array.isArray(content.kids) ? content.kids : []).forEach((kid) => {
    if (!kid || !kid.id) return;
    const tagline = document.querySelector(`[data-kid-tagline="${kid.id}"]`);
    const wish = document.querySelector(`[data-kid-wish="${kid.id}"]`);
    if (tagline && kid.tagline) {
      tagline.value = kid.tagline;
      filled += 1;
    }
    if (wish && kid.wish) {
      wish.value = kid.wish;
      filled += 1;
    }
  });
  return filled;
}

async function generateContentCopy() {
  const button = $('content-ai-generate');
  const status = $('content-ai-status');
  const prompt = $('content-ai-prompt');
  const tone = $('content-ai-tone');
  if (status) status.textContent = 'Writing the invitation page…';
  setBusy(button, true, 'Writing');
  try {
    const result = await api.admin.generateContent({
      prompt: prompt ? prompt.value.trim() : '',
      tone: tone ? tone.value : 'warm',
      facts: {
        partyDate: $('cfg-date') ? $('cfg-date').value : '',
        venueName: $('cfg-venue-name') ? $('cfg-venue-name').value.trim() : '',
        venueAddress: $('cfg-venue-address') ? $('cfg-venue-address').value.trim() : '',
      },
    });
    const filled = applyGeneratedContent(result.content);
    if (!filled) {
      if (status) status.textContent = 'The AI returned no usable wording. Your current copy was left untouched.';
      return;
    }
    if (status) {
      status.textContent = `${
        result.mock ? 'Demo preview' : 'AI copy'
      } filled ${filled} field${filled === 1 ? '' : 's'}. Review it, make any edits, then press Save invitation.`;
    }
    toast('Page copy filled — review and save when ready.', 'success');
  } catch (err) {
    if (handleAuthError(err)) return;
    if (status) status.textContent = err.message || 'Could not write the invitation copy.';
  } finally {
    setBusy(button, false);
  }
}

function fillContentForm(config) {
  const venue = config.venue || {};
  const copy = config.copy || {};
  const sections = config.sections || {};

  $('cfg-brand').value = config.brandName || '';
  $('cfg-eyebrow').value = config.heroEyebrow || '';
  $('cfg-footer').value = config.footerNote || '';
  $('cfg-hero-title').value = config.heroTitle || '';
  $('cfg-hero-sub').value = config.heroSubtitle || '';
  $('cfg-date').value = toLocalInput(config.partyDate);
  $('cfg-venue-name').value = venue.name || '';
  $('cfg-venue-address').value = venue.address || '';
  $('cfg-map-query').value = venue.mapQuery || '';
  $('cfg-dress').value = config.dressCode || '';
  $('cfg-parking').value = config.parking || '';
  $('cfg-video').value = config.introVideoUrl || '';
  $('cfg-intro').value = config.introNotes || '';
  $('cfg-notes-title').value = copy.notesTitle || '';
  $('cfg-bullets').value = (Array.isArray(copy.notesBullets) ? copy.notesBullets : []).join('\n');
  $('cfg-journey-eyebrow').value = copy.journeyEyebrow || '';
  $('cfg-journey-title').value = copy.journeyTitle || '';
  $('cfg-journey-lede').value = copy.journeyLede || '';
  $('cfg-venue-eyebrow').value = copy.venueEyebrow || '';
  $('cfg-venue-title').value = copy.venueTitle || '';
  $('cfg-gifts-eyebrow').value = copy.giftsEyebrow || '';
  $('cfg-gifts-title').value = copy.giftsTitle || '';
  $('cfg-gifts-lede').value = copy.giftsLede || '';
  $('cfg-clips-eyebrow').value = copy.clipsEyebrow || '';
  $('cfg-clips-title').value = copy.clipsTitle || '';
  $('cfg-clips-lede').value = copy.clipsLede || '';
  $('cfg-photos-eyebrow').value = copy.photosEyebrow || '';
  $('cfg-photos-title').value = copy.photosTitle || '';
  $('cfg-photos-lede').value = copy.photosLede || '';
  $('cfg-rsvp-eyebrow').value = copy.rsvpEyebrow || '';
  $('cfg-rsvp-title').value = copy.rsvpTitle || '';
  $('cfg-rsvp-hint').value = copy.rsvpHint || '';
  $('cfg-gate-intro').value = copy.gateIntro || '';
  $('cfg-gate-notfound').value = copy.gateNotFound || '';

  document.querySelectorAll('#section-toggles input[data-section]').forEach((input) => {
    input.checked = sections[input.dataset.section] !== false;
  });

  fillKidFields(config);

  $('content-error').textContent = '';
}

async function loadContent() {
  const button = $('content-reload');
  setBusy(button, true, 'Loading');
  try {
    const data = await api.admin.getConfig();
    state.config = data.config;
    applyKidProfiles(data.config && data.config.kids);
    fillContentForm(data.config || {});
    // The admin may have renamed a child in the legacy three-child editor: keep
    // every "which child?" control in step with the saved profiles.
    fillKidSelects(true);
    if ($('gift-id') && !$('gift-id').value) renderGiftKidChoices(defaultGiftKidSelection());
    state.rsvpSettings = {
      ...RSVP_DEFAULTS,
      ...((data.config && data.config.rsvp) || {}),
      preferenceOptions: normalizeChoiceOptions(data.config && data.config.rsvp && data.config.rsvp.preferenceOptions),
      menuOptions: normalizeChoiceOptions(data.config && data.config.rsvp && data.config.rsvp.menuOptions, {
        withMeta: true,
      }),
    };
    fillRsvpConfigForm();
    renderExtras();
    fillKidSelects();
    if (data.meta && data.meta.store) setStoreLabel(data.meta.store);
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not load the invitation.', 'error');
  } finally {
    setBusy(button, false);
  }
}

async function saveContent(event) {
  event.preventDefault();
  const button = $('content-submit');

  const bulletLines = $('cfg-bullets')
    .value.split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const sections = {};
  document.querySelectorAll('#section-toggles input[data-section]').forEach((input) => {
    sections[input.dataset.section] = input.checked;
  });

  // Start from what is stored so profiles for children that are not on screen
  // (a one-child site only renders one card) are never wiped by a save.
  const kids = { ...((state.config && state.config.kids) || {}) };
  KID_ORDER.forEach((id) => {
    const nameInput = document.querySelector(`[data-kid-name="${id}"]`);
    if (!nameInput) return;
    const read = (attr) => {
      const node = document.querySelector(`[data-kid-${attr}="${id}"]`);
      return node ? node.value.trim() : '';
    };
    kids[id] = {
      name: nameInput.value.trim(),
      emoji: read('emoji'),
      turning: Number(read('turning')) || 0,
      tagline: read('tagline'),
      wish: read('wish'),
    };
  });

  const config = {
    brandName: $('cfg-brand').value.trim(),
    heroEyebrow: $('cfg-eyebrow').value.trim(),
    footerNote: $('cfg-footer').value.trim(),
    heroTitle: $('cfg-hero-title').value.trim(),
    heroSubtitle: $('cfg-hero-sub').value.trim(),
    partyDate: fromLocalInput($('cfg-date').value),
    venue: {
      name: $('cfg-venue-name').value.trim(),
      address: $('cfg-venue-address').value.trim(),
      mapQuery: $('cfg-map-query').value.trim() || $('cfg-venue-address').value.trim(),
    },
    dressCode: $('cfg-dress').value.trim(),
    parking: $('cfg-parking').value.trim(),
    introVideoUrl: $('cfg-video').value.trim(),
    introNotes: $('cfg-intro').value.trim(),
    copy: {
      notesTitle: $('cfg-notes-title').value.trim(),
      notesBullets: bulletLines,
      journeyEyebrow: $('cfg-journey-eyebrow').value.trim(),
      journeyTitle: $('cfg-journey-title').value.trim(),
      journeyLede: $('cfg-journey-lede').value.trim(),
      venueEyebrow: $('cfg-venue-eyebrow').value.trim(),
      venueTitle: $('cfg-venue-title').value.trim(),
      giftsEyebrow: $('cfg-gifts-eyebrow').value.trim(),
      giftsTitle: $('cfg-gifts-title').value.trim(),
      giftsLede: $('cfg-gifts-lede').value.trim(),
      clipsEyebrow: $('cfg-clips-eyebrow').value.trim(),
      clipsTitle: $('cfg-clips-title').value.trim(),
      clipsLede: $('cfg-clips-lede').value.trim(),
      photosEyebrow: $('cfg-photos-eyebrow').value.trim(),
      photosTitle: $('cfg-photos-title').value.trim(),
      photosLede: $('cfg-photos-lede').value.trim(),
      rsvpEyebrow: $('cfg-rsvp-eyebrow').value.trim(),
      rsvpTitle: $('cfg-rsvp-title').value.trim(),
      rsvpHint: $('cfg-rsvp-hint').value.trim(),
      gateIntro: $('cfg-gate-intro').value.trim(),
      gateNotFound: $('cfg-gate-notfound').value.trim(),
    },
    sections,
    kids,
  };

  if (!config.heroTitle) {
    $('content-error').textContent = 'The hero title cannot be empty.';
    $('cfg-hero-title').focus();
    return;
  }
  if (!config.partyDate) {
    $('content-error').textContent = 'Pick the party date and time (it drives the countdown).';
    $('cfg-date').focus();
    return;
  }

  $('content-error').textContent = '';
  setBusy(button, true, 'Saving');
  try {
    const result = await api.admin.saveConfig(config);
    state.config = result.config;
    applyKidProfiles(result.config && result.config.kids);
    fillContentForm(result.config || config);
    renderExtras();
    fillKidSelects();
    toast('Invitation saved. Guests see it on their next load.', 'success');
  } catch (err) {
    if (handleAuthError(err)) return;
    $('content-error').textContent = err.message || 'Could not save the invitation.';
  } finally {
    setBusy(button, false);
  }
}


/* ----------------------------- fonts & colours ---------------------------- */

/* The colours the card can change, in the order it shows them. `follow` marks the one
   field that may be left empty ("use the text colour"). */
const THEME_COLOURS = [
  { key: 'textColor', label: 'Text colour', hint: 'Body copy and headings' },
  { key: 'mutedColor', label: 'Muted text', hint: 'Ledes, hints and small print' },
  { key: 'headingColor', label: 'Heading colour', hint: 'Optional — untick to reuse the text colour', follow: true },
  { key: 'accentColor', label: 'Accent 1', hint: 'Eyebrows, links and the RSVP button' },
  { key: 'accentAltColor', label: 'Accent 2', hint: 'Gradients and focus rings' },
  { key: 'accentThirdColor', label: 'Accent 3', hint: 'The third birthday girl’s card' },
  { key: 'paperColor', label: 'Page background', hint: 'The tint behind every card' },
];

/** `#abc` / `abc` / `#aabbcc` -> `#aabbcc`, anything else -> '' */
function normaliseHex(value) {
  const raw = String(value || '')
    .trim()
    .replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(raw)) {
    return `#${raw
      .split('')
      .map((ch) => ch + ch)
      .join('')}`.toLowerCase();
  }
  if (/^[0-9a-f]{6}$/i.test(raw)) return `#${raw}`.toLowerCase();
  return '';
}

const themeSwatch = (key) => document.querySelector(`[data-theme-colour="${key}"]`);
const themeHex = (key) => document.querySelector(`[data-theme-hex="${key}"]`);

/** Fonts and weights never change, so the selects are filled once at boot. */
function fillThemeFonts() {
  const fontOptions = Object.entries(FONT_CHOICES)
    .map(([key, font]) => `<option value="${esc(key)}">${esc(font.label)}</option>`)
    .join('');
  const weightOptions = (weights) => weights.map((weight) => `<option value="${weight}">${weight}</option>`).join('');

  if ($('theme-heading-font')) $('theme-heading-font').innerHTML = fontOptions;
  if ($('theme-body-font')) $('theme-body-font').innerHTML = fontOptions;
  if ($('theme-heading-weight')) $('theme-heading-weight').innerHTML = weightOptions(HEADING_WEIGHTS);
  if ($('theme-body-weight')) $('theme-body-weight').innerHTML = weightOptions(BODY_WEIGHTS);
}

/** One swatch + hex box per colour, built from THEME_COLOURS. */
function renderThemeColours() {
  const host = $('theme-colours');
  if (!host) return;

  host.innerHTML = THEME_COLOURS.map((field) => {
    const follow = field.follow
      ? `<label class="check" style="margin-top: 0.4rem">
           <input type="checkbox" id="theme-heading-follow" />
           <span>Same as the text colour</span>
         </label>`
      : '';
    return `
      <div class="field">
        <span>${esc(field.label)}</span>
        <div class="colour-pair">
          <input type="color" data-theme-colour="${esc(field.key)}" aria-label="${esc(field.label)}" />
          <input
            type="text"
            class="hex"
            data-theme-hex="${esc(field.key)}"
            maxlength="7"
            spellcheck="false"
            aria-label="${esc(field.label)} hex code"
          />
        </div>
        <p class="hint" style="margin: 0">${esc(field.hint)}</p>
        ${follow}
      </div>`;
  }).join('');
}

/** Enables / disables the heading pair when "same as the text colour" is ticked. */
function syncHeadingFollow() {
  const follow = $('theme-heading-follow');
  const same = Boolean(follow && follow.checked);
  const swatch = themeSwatch('headingColor');
  const hex = themeHex('headingColor');
  if (swatch) swatch.disabled = same;
  if (hex) hex.disabled = same;
}

/**
 * A theme can be locked by the Super Admin when it is chosen. The server rejects
 * appearance writes, and this mirrors the rule in the form so a host is not
 * presented with controls that cannot be saved.
 */
function applyThemeLock() {
  const policy = state.themePolicy && typeof state.themePolicy === 'object' ? state.themePolicy : {};
  const locked = policy.lockAppearance === true;
  const note = $('theme-lock-note');
  const copy = $('theme-lock-copy');
  if (note) note.hidden = !locked;
  if (copy && locked) {
    copy.textContent = `“${policy.name || 'This theme'}” has a fixed look set by the platform team. Your content, guests and photos can still be edited.`;
  }
  const form = $('theme-form');
  if (form) {
    form.querySelectorAll('input, select, textarea').forEach((input) => {
      input.disabled = locked;
    });
  }
  if ($('theme-submit')) $('theme-submit').disabled = locked;
  if ($('theme-reset')) $('theme-reset').disabled = locked;
  const ambienceNote = $('ambience-lock-note');
  if (ambienceNote) ambienceNote.hidden = !locked;
  ['bg-form', 'music-form'].forEach((id) => {
    const form = $(id);
    if (!form) return;
    form.querySelectorAll('input, select, textarea, button').forEach((input) => {
      input.disabled = locked;
    });
  });
}

function fillThemeForm(rawTheme) {
  const theme = { ...THEME_DEFAULTS, ...(rawTheme && typeof rawTheme === 'object' ? rawTheme : {}) };
  state.theme = theme;

  if ($('theme-heading-font')) $('theme-heading-font').value = theme.headingFont;
  if ($('theme-body-font')) $('theme-body-font').value = theme.bodyFont;
  if ($('theme-heading-weight')) $('theme-heading-weight').value = String(theme.headingWeight);
  if ($('theme-body-weight')) $('theme-body-weight').value = String(theme.bodyWeight);
  if ($('theme-scale')) $('theme-scale').value = String(Math.round(theme.scale * 100));
  if ($('theme-line-height')) $('theme-line-height').value = String(theme.lineHeight);
  if ($('theme-letter-spacing')) $('theme-letter-spacing').value = String(theme.letterSpacing);
  if ($('theme-motion')) $('theme-motion').value = ['full', 'subtle', 'off'].includes(theme.motion) ? theme.motion : 'full';

  THEME_COLOURS.forEach((field) => {
    const value = theme[field.key] || '';
    const hex = themeHex(field.key);
    const swatch = themeSwatch(field.key);
    if (hex) hex.value = value;
    // A colour input cannot be empty, so an unset heading colour shows the text one.
    if (swatch) swatch.value = value || theme.textColor || THEME_DEFAULTS.textColor;
  });

  const follow = $('theme-heading-follow');
  if (follow) follow.checked = !theme.headingColor;
  syncHeadingFollow();

  previewTheme(theme);
  applyThemeLock();
  const error = $('theme-error');
  if (error) error.textContent = '';
}

function readThemeForm() {
  const colourOf = (key) => {
    const hex = themeHex(key);
    const swatch = themeSwatch(key);
    const typed = normaliseHex(hex && hex.value ? hex.value : '');
    if (typed) return typed;
    return swatch && swatch.value ? swatch.value : THEME_DEFAULTS[key] || '';
  };

  const follow = $('theme-heading-follow');
  return {
    headingFont: $('theme-heading-font') ? $('theme-heading-font').value : THEME_DEFAULTS.headingFont,
    bodyFont: $('theme-body-font') ? $('theme-body-font').value : THEME_DEFAULTS.bodyFont,
    scale: (Number($('theme-scale') && $('theme-scale').value) || 100) / 100,
    headingWeight: Number($('theme-heading-weight') && $('theme-heading-weight').value) || THEME_DEFAULTS.headingWeight,
    bodyWeight: Number($('theme-body-weight') && $('theme-body-weight').value) || THEME_DEFAULTS.bodyWeight,
    lineHeight: Number($('theme-line-height') && $('theme-line-height').value) || THEME_DEFAULTS.lineHeight,
    letterSpacing: Number($('theme-letter-spacing') && $('theme-letter-spacing').value) || 0,
    textColor: colourOf('textColor'),
    mutedColor: colourOf('mutedColor'),
    headingColor: follow && follow.checked ? '' : colourOf('headingColor'),
    accentColor: colourOf('accentColor'),
    accentAltColor: colourOf('accentAltColor'),
    accentThirdColor: colourOf('accentThirdColor'),
    paperColor: colourOf('paperColor'),
    motion: $('theme-motion') && ['full', 'subtle', 'off'].includes($('theme-motion').value)
      ? $('theme-motion').value
      : THEME_DEFAULTS.motion,
  };
}

/**
 * Paints the preview card with the same variables the invitation uses. The Google
 * Fonts link is only fetched once the tab is open, so the rest of the dashboard does
 * not pay for it.
 */
function previewTheme(theme) {
  const box = $('theme-preview');
  const motion = ['full', 'subtle', 'off'].includes(theme.motion) ? theme.motion : 'full';
  document.documentElement.dataset.motion = motion;
  if (box) {
    Object.entries(themeVars(theme)).forEach(([name, value]) => {
      if (value !== undefined && value !== null && value !== '') box.style.setProperty(name, value);
    });
  }

  if (state.tab === 'fonts') {
    const href = themeFontLink(theme);
    const link = $('theme-font-link');
    if (link && href && link.getAttribute('href') !== href) link.setAttribute('href', href);
  }

  if ($('theme-scale-value')) $('theme-scale-value').textContent = `${Math.round(theme.scale * 100)}%`;
  if ($('theme-line-value')) $('theme-line-value').textContent = Number(theme.lineHeight).toFixed(2);
  if ($('theme-tracking-value')) {
    const tracking = Number(theme.letterSpacing) || 0;
    $('theme-tracking-value').textContent = `${tracking > 0 ? '+' : ''}${tracking.toFixed(2)} em`;
  }
}

/** Every input on the card repaints the preview; the hex box and swatch stay in step. */
function onThemeInput(event) {
  const swatch = event.target.closest('[data-theme-colour]');
  const hex = event.target.closest('[data-theme-hex]');

  if (swatch) {
    const box = themeHex(swatch.dataset.themeColour);
    if (box) box.value = swatch.value;
  }
  if (hex) {
    const typed = normaliseHex(hex.value);
    const picker = themeSwatch(hex.dataset.themeHex);
    if (typed && picker) picker.value = typed;
  }
  if (event.target.id === 'theme-heading-follow') syncHeadingFollow();

  previewTheme(readThemeForm());
}

async function loadTheme() {
  const button = $('theme-reload');
  setBusy(button, true, 'Loading');
  try {
    const data = await api.admin.getConfig();
    state.config = data.config || null;
    state.themePolicy = data.themePolicy || null;
    fillThemeForm(data.config && data.config.theme);
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not load the fonts.', 'error');
  } finally {
    setBusy(button, false);
  }
}

async function saveTheme(event) {
  event.preventDefault();
  const button = $('theme-submit');
  const error = $('theme-error');
  if (error) error.textContent = '';

  const theme = readThemeForm();
  setBusy(button, true, 'Saving');
  try {
    const result = await api.admin.saveConfig({ theme });
    state.config = result.config || state.config;
    // Show what the server actually stored - it clamps and cleans every value.
    fillThemeForm((result.config && result.config.theme) || theme);
    toast('Fonts and colours saved. Guests see them on their next load.', 'success');
  } catch (err) {
    if (handleAuthError(err)) return;
    if (error) error.textContent = err.message || 'Could not save the fonts.';
  } finally {
    setBusy(button, false);
  }
}

function resetTheme() {
  fillThemeForm(THEME_DEFAULTS);
  toast('Party defaults loaded - press Save to apply them.', 'info');
}

/* ----------------------------- extra sections ----------------------------- */

function extraSections() {
  const config = state.config || {};
  return Array.isArray(config.customSections) ? config.customSections : [];
}

function extraFormReset() {
  $('extra-id').value = '';
  $('extra-emoji').value = '';
  $('extra-title').value = '';
  $('extra-body').value = '';
  $('extra-placement').value = 'end';
  $('extra-visible').checked = true;
  $('extra-submit').textContent = 'Add section';
  $('extra-cancel').hidden = true;
  $('extra-error').textContent = '';
}

function fillExtraPlacements() {
  const select = $('extra-placement');
  if (!select) return;
  select.innerHTML = Object.entries(EXTRA_PLACEMENTS)
    .map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`)
    .join('');
  select.value = 'end';
}

function renderExtras() {
  const body = $('extra-rows');
  const empty = $('extra-empty');
  const rows = extraSections();
  if (!body) return;

  empty.hidden = rows.length > 0;
  body.innerHTML = rows
    .map((item, index) => {
      const preview = String(item.body || '');
      const short = preview.length > 90 ? `${preview.slice(0, 90)}…` : preview;
      return `
        <tr>
          <td>
            <strong>${esc(item.emoji ? `${item.emoji} ` : '')}${esc(item.title || '(no heading)')}</strong>
            <div class="hint">${esc(short)}</div>
          </td>
          <td><span class="pill">${esc(EXTRA_PLACEMENTS[item.placement] || item.placement || 'end')}</span></td>
          <td><span class="pill ${item.visible === false ? 'pill-no' : 'pill-ok'}">${item.visible === false ? 'hidden' : 'live'}</span></td>
          <td>
            <div class="actions">
              <button class="btn btn-small" type="button" data-extra-up="${esc(item.id)}" ${index === 0 ? 'disabled' : ''}>↑</button>
              <button class="btn btn-small" type="button" data-extra-down="${esc(item.id)}" ${index === rows.length - 1 ? 'disabled' : ''}>↓</button>
              <button class="btn btn-small" type="button" data-extra-edit="${esc(item.id)}">Edit</button>
              <button class="btn btn-small btn-danger" type="button" data-extra-del="${esc(item.id)}">Delete</button>
            </div>
          </td>
        </tr>`;
    })
    .join('');
}

async function persistExtras(next, message) {
  try {
    const result = await api.admin.saveConfig({ customSections: next });
    state.config = result.config || { ...(state.config || {}), customSections: next };
    renderExtras();
    if (message) toast(message, 'success');
    return true;
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not save that section.', 'error');
    return false;
  }
}

async function saveExtra(event) {
  event.preventDefault();
  const button = $('extra-submit');
  const id = $('extra-id').value.trim();
  const payload = {
    id: id || undefined,
    emoji: $('extra-emoji').value.trim(),
    title: $('extra-title').value.trim(),
    body: $('extra-body').value.trim(),
    placement: $('extra-placement').value || 'end',
    visible: $('extra-visible').checked,
  };

  if (!payload.title && !payload.body) {
    $('extra-error').textContent = 'Give the section a heading or some body text.';
    $('extra-title').focus();
    return;
  }

  const rows = extraSections().slice();
  if (id) {
    const index = rows.findIndex((item) => item.id === id);
    if (index >= 0) rows[index] = { ...rows[index], ...payload, id };
    else rows.push(payload);
  } else {
    rows.push(payload);
  }

  $('extra-error').textContent = '';
  setBusy(button, true, 'Saving');
  const saved = await persistExtras(rows, id ? 'Section updated.' : 'Section added.');
  setBusy(button, false);
  if (saved) extraFormReset();
}

function editExtra(id) {
  const item = extraSections().find((row) => row.id === id);
  if (!item) return;
  $('extra-id').value = item.id;
  $('extra-emoji').value = item.emoji || '';
  $('extra-title').value = item.title || '';
  $('extra-body').value = item.body || '';
  $('extra-placement').value = item.placement || 'end';
  $('extra-visible').checked = item.visible !== false;
  $('extra-submit').textContent = 'Update section';
  $('extra-cancel').hidden = false;
  $('extra-error').textContent = '';
  $('extra-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function removeExtra(id) {
  if (!window.confirm('Delete this extra section from the page?')) return;
  await persistExtras(
    extraSections().filter((item) => item.id !== id),
    'Section deleted.'
  );
  if ($('extra-id').value === id) extraFormReset();
}

async function moveExtra(id, delta) {
  const rows = extraSections().slice();
  const index = rows.findIndex((item) => item.id === id);
  const next = index + delta;
  if (index < 0 || next < 0 || next >= rows.length) return;
  const [item] = rows.splice(index, 1);
  rows.splice(next, 0, item);
  await persistExtras(rows);
}

/* ---------------------------------- media --------------------------------- */

function mediaFormReset() {
  $('media-id').value = '';
  $('media-url').value = '';
  $('media-caption').value = '';
  $('media-order').value = '0';
  $('media-form-title').textContent = 'Add media';
  $('media-submit').textContent = 'Save media';
  $('media-cancel').hidden = true;
  $('media-error').textContent = '';
}

/** The URL field expects a folder link when the type is "Drive folder". */
function syncMediaUrlHint() {
  const isFolder = $('media-type').value === 'folder';
  const hint = $('media-url-hint');
  const input = $('media-url');
  if (hint) {
    hint.textContent = isFolder
      ? '(Drive folder link that anyone with the link can open)'
      : '(file link, site path or Drive folder link)';
  }
  if (input) {
    input.placeholder = isFolder ? 'https://drive.google.com/drive/folders/...' : '/assets/photos/photo.jpg';
  }
}

function renderMedia() {
  const body = $('media-rows');
  const empty = $('media-empty');

  if (!state.media.length) {
    body.innerHTML = '';
    empty.hidden = false;
    return;
  }

  // A folder row is followed by the files it produced, so count them per source.
  const pickedUp = new Map();
  state.media.forEach((item) => {
    if (item.fromFolder) pickedUp.set(item.fromFolder, (pickedUp.get(item.fromFolder) || 0) + 1);
  });

  empty.hidden = true;
  body.innerHTML = state.media
    .map((item) => {
      const isFolder = item.type === 'folder';
      const count = pickedUp.get(item.id) || 0;
      const preview = isFolder
        ? '<span class="pill">📁 folder</span>'
        : item.type === 'photo'
          ? `<img src="${esc(driveImageUrl(item, 160))}" alt="" style="width: 64px; height: 48px; object-fit: cover; border-radius: 8px" loading="lazy" />`
          : '<span class="pill">🎬 video</span>';

      const actions = item.fromFolder
        ? '<span class="hint">📁 from folder</span>'
        : `<div class="actions">
              ${
                isFolder
                  ? `<button class="btn btn-small" type="button" data-folder-check="media" data-folder-id="${esc(parseDriveFolderId(item.driveId || item.url))}">Re-read</button>`
                  : ''
              }
              <button class="btn btn-small" type="button" data-media-edit="${esc(item.id)}">Edit</button>
              <button class="btn btn-small btn-danger" type="button" data-media-del="${esc(item.id)}">Delete</button>
            </div>`;

      return `
        <tr>
          <td>${preview}</td>
          <td>${esc(kidName(item.kidId))}</td>
          <td><span class="pill">${esc(item.type)}</span>${isFolder ? ` <span class="hint">${count} file${count === 1 ? '' : 's'}</span>` : ''}</td>
          <td>${esc(item.caption || '—')}<div class="hint mono">${esc(item.url || '')}</div></td>
          <td>${esc(item.order === undefined ? 0 : item.order)}</td>
          <td>${actions}</td>
        </tr>`;
    })
    .join('');
}

async function loadMedia() {
  fillKidSelects();
  const button = $('media-refresh');
  setBusy(button, true, 'Refreshing');
  try {
    const data = await api.admin.getMedia();
    // Folder sources sort before the files they produced so the table reads top-down.
    const rank = (item) => (item.type === 'folder' ? 0 : item.fromFolder ? 1 : 0);
    state.media = (data.media || []).slice().sort((a, b) => {
      const kidDiff = KID_ORDER.indexOf(a.kidId) - KID_ORDER.indexOf(b.kidId);
      if (kidDiff !== 0) return kidDiff;
      const orderDiff = (a.order || 0) - (b.order || 0);
      if (orderDiff !== 0) return orderDiff;
      return rank(a) - rank(b);
    });
    renderMedia();
    reportFolderErrors(data);
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not load media.', 'error');
  } finally {
    setBusy(button, false);
  }
}

async function saveMedia(event) {
  event.preventDefault();
  const button = $('media-submit');
  const payload = {
    kidId: $('media-kid').value,
    type: $('media-type').value,
    url: $('media-url').value.trim(),
    caption: $('media-caption').value.trim(),
    order: Number($('media-order').value) || 0,
  };
  const id = $('media-id').value.trim();
  if (id) payload.id = id;

  if (!payload.url) {
    $('media-error').textContent = 'Add a URL or file path for the media.';
    $('media-url').focus();
    return;
  }

  if (payload.type === 'folder' && !parseDriveFolderId(payload.url)) {
    $('media-error').textContent = 'That is not a Drive folder link — it looks like …/drive/folders/<id>.';
    $('media-url').focus();
    return;
  }

  $('media-error').textContent = '';
  setBusy(button, true, 'Saving');
  try {
    await api.admin.saveMedia(payload);
    toast(
      payload.type === 'folder'
        ? 'Folder saved — every photo and clip inside it joins that card.'
        : id
          ? 'Media updated.'
          : 'Media added.',
      'success'
    );
    mediaFormReset();
    await loadMedia();
  } catch (err) {
    if (handleAuthError(err)) return;
    $('media-error').textContent = err.message || 'Could not save that media item.';
  } finally {
    setBusy(button, false);
  }
}

function editMedia(id) {
  const item = state.media.find((row) => row.id === id);
  if (!item) return;
  $('media-id').value = item.id;
  $('media-kid').value = item.kidId;
  $('media-type').value = ['photo', 'video', 'folder'].includes(item.type) ? item.type : 'photo';
  $('media-url').value = item.url || '';
  $('media-caption').value = item.caption || '';
  $('media-order').value = String(item.order || 0);
  syncMediaUrlHint();
  $('media-form-title').textContent = 'Edit media';
  $('media-submit').textContent = 'Update media';
  $('media-cancel').hidden = false;
  $('media-error').textContent = '';
  $('media-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function removeMedia(id) {
  if (!window.confirm('Delete this media item from the invitation?')) return;
  try {
    await api.admin.deleteMedia(id);
    toast('Media deleted.', 'success');
    if ($('media-id').value === id) mediaFormReset();
    await loadMedia();
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not delete that media.', 'error');
  }
}


/* -------------------------------- ambience -------------------------------- */

/** "Title | link" or a bare link, one per line. */
function parseLinkLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split('|');
      if (parts.length > 1) {
        return { title: parts[0].trim(), url: parts.slice(1).join('|').trim() };
      }
      return { title: '', url: line };
    });
}

function movedList(list, id, delta) {
  const index = list.findIndex((item) => item.id === id);
  const next = index + delta;
  if (index < 0 || next < 0 || next >= list.length) return list;
  const copy = list.slice();
  const [item] = copy.splice(index, 1);
  copy.splice(next, 0, item);
  return copy;
}

/* ------------------------------ drive folders ----------------------------- */

/** "Title | link" lines, split into Drive folders and single files. */
function splitLinkLines(text) {
  const folders = [];
  const items = [];
  parseLinkLines(text).forEach((line) => {
    if (!line.url) return;
    if (isDriveFolderLink(line.url)) folders.push({ url: line.url, title: line.title });
    else items.push(line);
  });
  return { folders, items };
}

/** Only the rows added by hand — files that came out of a folder are read-only. */
function manualItems(list) {
  return (Array.isArray(list) ? list : []).filter((item) => item && !item.fromFolder);
}

/** The folder sources of a section ('background' | 'music' | 'videos' | 'photos'). */
function folderSourcesOf(section) {
  const config = state.config || {};
  const key = section === 'videos' ? 'videoFolders' : section === 'photos' ? 'photoFolders' : null;
  const group = key ? { folders: config[key] } : config[section] || {};
  return Array.isArray(group.folders) ? group.folders.slice() : [];
}

/** Adds pasted folder links, skipping folders that are already linked. */
function mergeFolderLines(folders, lines) {
  const seen = new Set(folders.map((folder) => parseDriveFolderId(folder.folderId || folder.url)));
  let added = 0;
  (Array.isArray(lines) ? lines : []).forEach((line) => {
    const folderId = parseDriveFolderId(line.url);
    if (!folderId || seen.has(folderId)) return;
    seen.add(folderId);
    folders.push({ url: line.url, title: line.title || '' });
    added += 1;
  });
  return added;
}

function reportFolderErrors(config) {
  const errors = config && Array.isArray(config.folderErrors) ? config.folderErrors : [];
  const first = errors.find((error) => error && error.message);
  if (first) toast(first.message, 'error');
}

/** "2 slides added · 1 folder linked", or the plain "saved" message. */
function addedSummary(count, unit, folders = 0, fallback = 'Settings saved.') {
  const parts = [];
  if (count) parts.push(`${count} ${unit}${count === 1 ? '' : 's'} added`);
  if (folders) parts.push(`${folders} folder${folders === 1 ? '' : 's'} linked`);
  return parts.length ? `${parts.join(' · ')}.` : fallback;
}

/** Rows under a table listing the Drive folders that section reads. */
function renderFolders(hostId, section, folders, files) {
  const host = $(hostId);
  if (!host) return;

  const list = Array.isArray(folders) ? folders : [];
  host.hidden = list.length === 0;
  host.innerHTML = list
    .map((folder) => {
      const folderId = parseDriveFolderId(folder.folderId || folder.url);
      const count = (Array.isArray(files) ? files : []).filter((item) => item && item.fromFolder === folderId).length;
      return `
        <div class="folder-row">
          <span aria-hidden="true">📁</span>
          <strong>${esc(folder.title || 'Drive folder')}</strong>
          <a class="source mono" href="${esc(driveFolderLink(folder))}" target="_blank" rel="noopener">${esc(folderId)}</a>
          <span class="pill pill-ok">${count} file${count === 1 ? '' : 's'} picked up</span>
          <div class="actions">
            <button class="btn btn-small" type="button" data-folder-check="${esc(section)}" data-folder-id="${esc(folderId)}">Re-read</button>
            <button class="btn btn-small btn-danger" type="button" data-folder-del="${esc(section)}" data-folder-id="${esc(folderId)}">Remove</button>
          </div>
        </div>`;
    })
    .join('');
}

async function saveFolders(section, folders, message) {
  const config = state.config || {};
  let payload;

  if (section === 'videos') {
    payload = { videoFolders: folders };
  } else if (section === 'photos') {
    payload = { photoFolders: folders };
  } else if (section === 'background') {
    payload = {
      background: {
        ...(config.background || {}),
        items: manualItems(config.background && config.background.items),
        folders,
      },
    };
  } else {
    payload = {
      music: {
        ...(config.music || {}),
        tracks: manualItems(config.music && config.music.tracks),
        folders,
      },
    };
  }

  try {
    const result = await api.admin.saveConfig(payload);
    state.config = result.config;
    renderBackground();
    renderMusic();
    renderVideos();
    renderPhotos();
    if (message) toast(message, 'success');
    reportFolderErrors(result.config);
    return true;
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not update the folders.', 'error');
    return false;
  }
}

async function removeFolder(section, folderId) {
  if (!window.confirm('Stop reading this Drive folder? Files you pasted one by one are kept.')) return;
  const folders = folderSourcesOf(section).filter(
    (folder) => parseDriveFolderId(folder.folderId || folder.url) !== folderId
  );
  await saveFolders(section, folders, 'Folder removed.');
}

async function checkFolder(section, folderId) {
  try {
    const data = await api.admin.checkFolder({ folderId, refresh: true });
    const counts = data.counts || {};
    const name = (data.folder && data.folder.name) || 'Folder';
    toast(
      `${name}: ${counts.photo || 0} photos, ${counts.video || 0} clips, ${counts.audio || 0} tracks.`,
      'success'
    );
    if (section === 'media') await loadMedia();
    else await loadAmbience();
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not read that folder.', 'error');
  }
}

function fillAmbienceForm(config) {
  const bg = (config && config.background) || {};
  const music = (config && config.music) || {};
  $('bg-interval').value = String(Math.round((Number(bg.intervalMs) || 9000) / 1000));
  $('bg-overlay').value = String(bg.overlay === undefined ? 0.45 : bg.overlay);
  $('bg-fit').value = bg.fit === 'contain' ? 'contain' : 'cover';
  $('bg-enabled').checked = bg.enabled !== false;
  $('music-volume').value = String(music.volume === undefined ? 0.5 : music.volume);
  $('music-loop').checked = music.loop !== false;
  $('music-enabled').checked = music.enabled !== false;
}

async function loadAmbience() {
  const button = $('ambience-reload');
  setBusy(button, true, 'Loading');
  try {
    const data = await api.admin.getConfig();
    state.config = data.config;
    state.themePolicy = data.themePolicy || null;
    applyThemeLock();
    applyKidProfiles(data.config && data.config.kids);
    fillKidSelects();
    fillAmbienceForm(data.config || {});
    renderBackground();
    renderMusic();
    renderVideos();
    renderPhotos();
    if (data.meta && data.meta.store) setStoreLabel(data.meta.store);
    reportFolderErrors(data.config);
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not load the background settings.', 'error');
  } finally {
    setBusy(button, false);
  }
}

/* ----------------------------- background slides --------------------------- */

function renderBackground() {
  const bg = (state.config && state.config.background) || {};
  const items = Array.isArray(bg.items) ? bg.items : [];
  const body = $('bg-rows');
  if (!body) return;

  $('bg-empty').hidden = items.length > 0;
  // Folder rows are appended after the hand-pasted ones, so the last movable slide
  // is the last one that has no folder behind it.
  const manual = manualItems(items);
  const lastMovable = manual.length ? manual[manual.length - 1].id : '';
  body.innerHTML = items
    .map((item, index) => {
      const clip = backgroundVideoSrc(item);
      const src = clip ? '' : driveImageUrl(item, 320);
      const preview = clip
        ? `<video class="thumb" src="${esc(clip)}" muted playsinline preload="metadata"></video>`
        : src
          ? `<img class="thumb" src="${esc(src)}" alt="" loading="lazy" />`
          : '<span class="thumb-fallback">🖼️</span>';
      // Slides that came out of a Drive folder follow the folder: they cannot be
      // reordered or deleted one by one, so the row says where it came from.
      const actions = item.fromFolder
        ? '<span class="hint">📁 from folder</span>'
        : `<div class="actions">
              <button class="btn btn-small" type="button" data-bg-up="${esc(item.id)}" ${index === 0 ? 'disabled' : ''}>↑</button>
              <button class="btn btn-small" type="button" data-bg-down="${esc(item.id)}" ${item.id === lastMovable ? 'disabled' : ''}>↓</button>
              <button class="btn btn-small btn-danger" type="button" data-bg-del="${esc(item.id)}">Delete</button>
            </div>`;
      return `
        <tr>
          <td>${preview}</td>
          <td>
            <a class="source mono" href="${esc(driveFileLink(item))}" target="_blank" rel="noopener">${esc(item.title || item.driveId || item.url)}</a>
            ${item.note ? `<div class="hint">${esc(item.note)}</div>` : ''}
          </td>
          <td><span class="pill">${esc(item.kind || 'photo')}</span></td>
          <td>${index + 1}</td>
          <td>${actions}</td>
        </tr>`;
    })
    .join('');

  renderFolders('bg-folders', 'background', bg.folders, items);
}

async function saveBackgroundItems(items, message) {
  const current = (state.config && state.config.background) || {};
  try {
    const result = await api.admin.saveConfig({ background: { ...current, items: manualItems(items) } });
    state.config = result.config;
    renderBackground();
    if (message) toast(message, 'success');
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not update the slides.', 'error');
  }
}

async function saveBackground(event) {
  event.preventDefault();
  const button = $('bg-submit');
  const current = (state.config && state.config.background) || {};
  const items = manualItems(current.items);
  const folders = folderSourcesOf('background');
  const { folders: folderLines, items: lines } = splitLinkLines($('bg-links').value);
  const picked = $('bg-kind').value;
  const kind = BACKGROUND_KINDS.includes(picked) ? picked : 'photo';

  if (folders.length + folderLines.length > FOLDER_LIMIT) {
    $('bg-error').textContent = `Keep it to ${FOLDER_LIMIT} Drive folders — each one is read on every page load.`;
    return;
  }

  const seen = new Set(items.map((item) => item.driveId || item.url));
  let added = 0;
  lines.forEach((line) => {
    if (!line.url || seen.has(line.url)) return;
    seen.add(line.url);
    items.push({ url: line.url, kind: isVideoItem({ url: line.url, kind }) ? 'video' : kind, title: line.title, note: line.title });
    added += 1;
  });
  const foldersAdded = mergeFolderLines(folders, folderLines);

  const background = {
    enabled: $('bg-enabled').checked,
    intervalMs: Math.min(60, Math.max(4, Number($('bg-interval').value) || 9)) * 1000,
    overlay: Math.min(0.9, Math.max(0, Number($('bg-overlay').value) || 0)),
    fit: $('bg-fit').value === 'contain' ? 'contain' : 'cover',
    items,
    folders,
  };

  $('bg-error').textContent = '';
  setBusy(button, true, 'Saving');
  try {
    const result = await api.admin.saveConfig({ background });
    state.config = result.config;
    $('bg-links').value = '';
    fillAmbienceForm(result.config || {});
    renderBackground();
    toast(addedSummary(added, 'slide', foldersAdded, 'Background settings saved.'), 'success');
    reportFolderErrors(result.config);
  } catch (err) {
    if (handleAuthError(err)) return;
    $('bg-error').textContent = err.message || 'Could not save the background.';
  } finally {
    setBusy(button, false);
  }
}

function removeBackground(id) {
  const bg = (state.config && state.config.background) || {};
  const items = Array.isArray(bg.items) ? bg.items.filter((item) => item.id !== id) : [];
  return saveBackgroundItems(items, 'Slide removed.');
}

function moveBackground(id, delta) {
  const bg = (state.config && state.config.background) || {};
  const items = Array.isArray(bg.items) ? movedList(bg.items, id, delta) : [];
  return saveBackgroundItems(items);
}

/* ---------------------------------- music --------------------------------- */

function renderMusic() {
  const music = (state.config && state.config.music) || {};
  const tracks = Array.isArray(music.tracks) ? music.tracks : [];
  const body = $('music-rows');
  if (!body) return;

  $('music-empty').hidden = tracks.length > 0;
  body.innerHTML = tracks
    .map((track, index) => {
      const actions = track.fromFolder
        ? '<span class="hint">📁 from folder</span>'
        : `<div class="actions">
            <button class="btn btn-small btn-danger" type="button" data-music-del="${esc(track.id)}">Delete</button>
          </div>`;
      return `
      <tr>
        <td>${esc(track.title || `Track ${index + 1}`)}</td>
        <td><a class="source mono" href="${esc(driveFileLink(track))}" target="_blank" rel="noopener">${esc(track.title || track.driveId || track.url)}</a></td>
        <td><audio controls preload="none" style="width: 170px; height: 32px" src="${esc(driveAudioSrc(track))}"></audio></td>
        <td>${actions}</td>
      </tr>`;
    })
    .join('');

  renderFolders('music-folders', 'music', music.folders, tracks);
}

async function saveMusicTracks(tracks, message) {
  const current = (state.config && state.config.music) || {};
  try {
    const result = await api.admin.saveConfig({ music: { ...current, tracks: manualItems(tracks) } });
    state.config = result.config;
    renderMusic();
    if (message) toast(message, 'success');
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not update the music.', 'error');
  }
}

async function saveMusic(event) {
  event.preventDefault();
  const button = $('music-submit');
  const current = (state.config && state.config.music) || {};
  const tracks = manualItems(current.tracks);
  const folders = folderSourcesOf('music');
  const { folders: folderLines, items: lines } = splitLinkLines($('music-links').value);

  if (folders.length + folderLines.length > FOLDER_LIMIT) {
    $('music-error').textContent = `Keep it to ${FOLDER_LIMIT} Drive folders — each one is read on every page load.`;
    return;
  }

  const seen = new Set(tracks.map((track) => track.driveId || track.url));
  let added = 0;
  lines.forEach((line) => {
    if (!line.url || seen.has(line.url)) return;
    seen.add(line.url);
    tracks.push({ url: line.url, title: line.title });
    added += 1;
  });
  const foldersAdded = mergeFolderLines(folders, folderLines);

  const music = {
    enabled: $('music-enabled').checked,
    volume: Math.min(1, Math.max(0, Number($('music-volume').value) || 0)),
    loop: $('music-loop').checked,
    tracks,
    folders,
  };

  $('music-error').textContent = '';
  setBusy(button, true, 'Saving');
  try {
    const result = await api.admin.saveConfig({ music });
    state.config = result.config;
    $('music-links').value = '';
    fillAmbienceForm(result.config || {});
    renderMusic();
    toast(addedSummary(added, 'track', foldersAdded, 'Music settings saved.'), 'success');
    reportFolderErrors(result.config);
  } catch (err) {
    if (handleAuthError(err)) return;
    $('music-error').textContent = err.message || 'Could not save the music.';
  } finally {
    setBusy(button, false);
  }
}

function removeMusicTrack(id) {
  const music = (state.config && state.config.music) || {};
  const tracks = Array.isArray(music.tracks) ? music.tracks.filter((track) => track.id !== id) : [];
  return saveMusicTracks(tracks, 'Track removed.');
}

/* ------------------------------ video carousel ----------------------------- */

function videoFormReset() {
  $('video-id').value = '';
  $('video-title-input').value = '';
  $('video-link-input').value = '';
  $('video-note').value = '';
  $('video-submit').textContent = 'Add clip';
  $('video-cancel').hidden = true;
  $('video-error').textContent = '';
}

function renderVideos() {
  const videos = state.config && Array.isArray(state.config.videos) ? state.config.videos : [];
  const videoFolders = folderSourcesOf('videos');
  const body = $('video-rows');
  if (!body) return;

  $('video-empty').hidden = videos.length > 0;
  const manualClips = manualItems(videos);
  const lastMovable = manualClips.length ? manualClips[manualClips.length - 1].id : '';
  body.innerHTML = videos
    .map((video, index) => {
      const poster = driveVideoPoster(video, 320);
      const preview = poster
        ? `<img class="thumb" src="${esc(poster)}" alt="" loading="lazy" />`
        : '<span class="thumb-fallback">🎬</span>';
      const actions = video.fromFolder
        ? '<span class="hint">📁 from folder</span>'
        : `<div class="actions">
              <button class="btn btn-small" type="button" data-video-up="${esc(video.id)}" ${index === 0 ? 'disabled' : ''}>↑</button>
              <button class="btn btn-small" type="button" data-video-down="${esc(video.id)}" ${video.id === lastMovable ? 'disabled' : ''}>↓</button>
              <button class="btn btn-small" type="button" data-video-edit="${esc(video.id)}">Edit</button>
              <button class="btn btn-small btn-danger" type="button" data-video-del="${esc(video.id)}">Delete</button>
            </div>`;
      return `
        <tr>
          <td>${preview}</td>
          <td>
            <strong>${esc(video.title || `Clip ${index + 1}`)}</strong>
            ${video.note ? `<div class="hint">${esc(video.note)}</div>` : ''}
            <a class="source mono" href="${esc(driveFileLink(video))}" target="_blank" rel="noopener">${esc(video.title || video.driveId || video.url)}</a>
          </td>
          <td>${index + 1}</td>
          <td>${actions}</td>
        </tr>`;
    })
    .join('');

  renderFolders('video-folders', 'videos', videoFolders, videos);
}

async function persistVideos(next, message, folders) {
  try {
    const payload = { videos: manualItems(next) };
    if (folders) payload.videoFolders = folders;
    const result = await api.admin.saveConfig(payload);
    state.config = result.config || { ...(state.config || {}), videos: next };
    renderVideos();
    if (message) toast(message, 'success');
    reportFolderErrors(result.config);
    return true;
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not save the clip.', 'error');
    return false;
  }
}

async function saveVideo(event) {
  event.preventDefault();
  const button = $('video-submit');
  const id = $('video-id').value.trim();
  const url = $('video-link-input').value.trim();
  const title = $('video-title-input').value.trim();
  const note = $('video-note').value.trim();

  if (!url) {
    $('video-error').textContent = 'Paste the Google Drive link for this clip.';
    $('video-link-input').focus();
    return;
  }

  // A folder link is a *source*: every video inside it joins the carousel.
  if (isDriveFolderLink(url)) {
    if (id) {
      $('video-error').textContent = 'A folder cannot replace a single clip — clear this form and paste the folder link again.';
      return;
    }
    const folders = folderSourcesOf('videos');
    if (folders.length >= FOLDER_LIMIT) {
      $('video-error').textContent = `Keep it to ${FOLDER_LIMIT} Drive folders in the carousel.`;
      return;
    }
    const added = mergeFolderLines(folders, [{ url, title }]);
    if (!added) {
      $('video-error').textContent = 'That folder is already linked to the carousel.';
      return;
    }

    $('video-error').textContent = '';
    setBusy(button, true, 'Saving');
    const rows = state.config && Array.isArray(state.config.videos) ? state.config.videos : [];
    const saved = await persistVideos(rows, 'Folder linked — its clips join the carousel.', folders);
    setBusy(button, false);
    if (saved) videoFormReset();
    return;
  }

  const rows = manualItems(state.config && state.config.videos);
  if (id) {
    const index = rows.findIndex((item) => item.id === id);
    if (index >= 0) rows[index] = { ...rows[index], title, note, url };
    else rows.push({ url, title, note });
  } else {
    rows.push({ url, title, note });
  }

  $('video-error').textContent = '';
  setBusy(button, true, 'Saving');
  const saved = await persistVideos(rows, id ? 'Clip updated.' : 'Clip added.');
  setBusy(button, false);
  if (saved) videoFormReset();
}

function editVideo(id) {
  const videos = state.config && Array.isArray(state.config.videos) ? state.config.videos : [];
  const video = videos.find((row) => row.id === id);
  if (!video) return;
  $('video-id').value = video.id;
  $('video-title-input').value = video.title || '';
  $('video-link-input').value = video.url || driveFileLink(video);
  $('video-note').value = video.note || '';
  $('video-submit').textContent = 'Update clip';
  $('video-cancel').hidden = false;
  $('video-error').textContent = '';
  $('video-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function removeVideo(id) {
  if (!window.confirm('Delete this clip from the carousel?')) return;
  const videos = state.config && Array.isArray(state.config.videos) ? state.config.videos : [];
  await persistVideos(
    videos.filter((row) => row.id !== id),
    'Clip deleted.'
  );
  if ($('video-id').value === id) videoFormReset();
}

async function moveVideo(id, delta) {
  const videos = state.config && Array.isArray(state.config.videos) ? state.config.videos : [];
  await persistVideos(movedList(videos, id, delta));
}


/* ------------------------------ photo gallery ------------------------------ */

function photoFormReset() {
  $('photo-id').value = '';
  $('photo-title-input').value = '';
  $('photo-link-input').value = '';
  $('photo-note').value = '';
  $('photo-submit').textContent = 'Add photo';
  $('photo-cancel').hidden = true;
  $('photo-error').textContent = '';
}

function renderPhotos() {
  const photos = state.config && Array.isArray(state.config.photos) ? state.config.photos : [];
  const photoFolders = folderSourcesOf('photos');
  const body = $('photo-rows');
  if (!body) return;

  $('photo-empty').hidden = photos.length > 0;
  const manualPhotos = manualItems(photos);
  const lastMovable = manualPhotos.length ? manualPhotos[manualPhotos.length - 1].id : '';
  body.innerHTML = photos
    .map((photo, index) => {
      const thumb = driveImageUrl(photo, 320);
      const preview = thumb
        ? `<img class="thumb" src="${esc(thumb)}" alt="" loading="lazy" />`
        : '<span class="thumb-fallback">🖼️</span>';
      const actions = photo.fromFolder
        ? '<span class="hint">📁 from folder</span>'
        : `<div class="actions">
              <button class="btn btn-small" type="button" data-photo-up="${esc(photo.id)}" ${index === 0 ? 'disabled' : ''}>↑</button>
              <button class="btn btn-small" type="button" data-photo-down="${esc(photo.id)}" ${photo.id === lastMovable ? 'disabled' : ''}>↓</button>
              <button class="btn btn-small" type="button" data-photo-edit="${esc(photo.id)}">Edit</button>
              <button class="btn btn-small btn-danger" type="button" data-photo-del="${esc(photo.id)}">Delete</button>
            </div>`;
      return `
        <tr>
          <td>${preview}</td>
          <td>
            <strong>${esc(photo.title || `Photo ${index + 1}`)}</strong>
            ${photo.note ? `<div class="hint">${esc(photo.note)}</div>` : ''}
            <a class="source mono" href="${esc(driveFileLink(photo))}" target="_blank" rel="noopener">${esc(photo.title || photo.driveId || photo.url)}</a>
          </td>
          <td>${index + 1}</td>
          <td>${actions}</td>
        </tr>`;
    })
    .join('');

  renderFolders('photo-folders', 'photos', photoFolders, photos);
}

async function persistPhotos(next, message, folders) {
  try {
    const payload = { photos: manualItems(next) };
    if (folders) payload.photoFolders = folders;
    const result = await api.admin.saveConfig(payload);
    state.config = result.config || { ...(state.config || {}), photos: next };
    renderPhotos();
    if (message) toast(message, 'success');
    reportFolderErrors(result.config);
    return true;
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not save the photo.', 'error');
    return false;
  }
}


async function savePhoto(event) {
  event.preventDefault();
  const button = $('photo-submit');
  const id = $('photo-id').value.trim();
  const url = $('photo-link-input').value.trim();
  const title = $('photo-title-input').value.trim();
  const note = $('photo-note').value.trim();

  if (!url) {
    $('photo-error').textContent = 'Paste the Google Drive link for this photo.';
    $('photo-link-input').focus();
    return;
  }

  // A folder link is a *source*: every photo inside it joins the album.
  if (isDriveFolderLink(url)) {
    if (id) {
      $('photo-error').textContent =
        'A folder cannot replace a single photo — clear this form and paste the folder link again.';
      return;
    }
    const folders = folderSourcesOf('photos');
    if (folders.length >= FOLDER_LIMIT) {
      $('photo-error').textContent = `Keep it to ${FOLDER_LIMIT} Drive folders in the gallery.`;
      return;
    }
    const added = mergeFolderLines(folders, [{ url, title }]);
    if (!added) {
      $('photo-error').textContent = 'That folder is already linked to the gallery.';
      return;
    }

    $('photo-error').textContent = '';
    setBusy(button, true, 'Saving');
    const rows = state.config && Array.isArray(state.config.photos) ? state.config.photos : [];
    const saved = await persistPhotos(rows, 'Folder linked — its photos join the gallery.', folders);
    setBusy(button, false);
    if (saved) photoFormReset();
    return;
  }

  const rows = manualItems(state.config && state.config.photos);
  if (id) {
    const index = rows.findIndex((item) => item.id === id);
    if (index >= 0) rows[index] = { ...rows[index], title, note, url };
    else rows.push({ url, title, note });
  } else {
    rows.push({ url, title, note });
  }

  $('photo-error').textContent = '';
  setBusy(button, true, 'Saving');
  const saved = await persistPhotos(rows, id ? 'Photo updated.' : 'Photo added.');
  setBusy(button, false);
  if (saved) photoFormReset();
}

function editPhoto(id) {
  const photos = state.config && Array.isArray(state.config.photos) ? state.config.photos : [];
  const photo = photos.find((row) => row.id === id);
  if (!photo) return;
  $('photo-id').value = photo.id;
  $('photo-title-input').value = photo.title || '';
  $('photo-link-input').value = photo.url || driveFileLink(photo);
  $('photo-note').value = photo.note || '';
  $('photo-submit').textContent = 'Update photo';
  $('photo-cancel').hidden = false;
  $('photo-error').textContent = '';
  $('photo-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function removePhoto(id) {
  if (!window.confirm('Delete this photo from the gallery?')) return;
  const photos = state.config && Array.isArray(state.config.photos) ? state.config.photos : [];
  await persistPhotos(
    photos.filter((row) => row.id !== id),
    'Photo deleted.'
  );
  if ($('photo-id').value === id) photoFormReset();
}

async function movePhoto(id, delta) {
  const photos = state.config && Array.isArray(state.config.photos) ? state.config.photos : [];
  await persistPhotos(movedList(photos, id, delta));
}


/* -------------------------------- settings -------------------------------- */

function renderLogs(logs) {
  const body = $('log-rows');
  const empty = $('log-empty');

  if (!logs.length) {
    body.innerHTML = '';
    empty.hidden = false;
    return;
  }

  empty.hidden = true;
  body.innerHTML = logs
    .map(
      (log) => `
        <tr>
          <td>${esc(formatDate(log.at))}</td>
          <td><span class="pill">${esc(log.scope || 'event')}</span></td>
          <td>${esc(log.message || '')}</td>
        </tr>`
    )
    .join('');
}

async function loadLogs() {
  const button = $('logs-refresh');
  setBusy(button, true, 'Refreshing');
  try {
    const data = await api.admin.getLogs();
    renderLogs(data.logs || []);
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not load the activity log.', 'error');
  } finally {
    setBusy(button, false);
  }
}

/* -------------------------------- sms budget ------------------------------ */

const OTP_REASON_LABELS = {
  exhausted: 'Bucket empty',
  daily: 'Daily cap',
  paused: 'Codes paused',
  phone: 'Too many for this number',
  ip: 'Too many from a device',
  cooldown: 'Resend cooldown',
};

/** Mirrors LOGIN_MODES on the server: how a guest is allowed to sign in. */
const OTP_LOGIN_LABELS = {
  both: 'text + screen code',
  sms: 'text only',
  screen: 'screen code only',
};

function applyOtpPayload(data) {
  state.otp = {
    otp: data.otp || {},
    budget: data.budget || {},
    requests: data.requests || [],
    sends: data.sends || [],
    meta: data.meta || {},
  };
  renderOtpBudget();
}

function renderOtpBudget() {
  const { otp, budget, requests, sends, meta } = state.otp;
  const setText = (id, value) => {
    const node = $(id);
    if (node) node.textContent = value;
  };
  const limit = Number(otp.maxSends) || 0;

  setText('otp-stat-used', limit > 0 ? `${budget.used} / ${limit}` : String(budget.used));
  setText('otp-stat-remaining', budget.remaining === null || budget.remaining === undefined ? '∞' : String(budget.remaining));
  setText('otp-stat-today', Number(otp.dailyMax) > 0 ? `${budget.usedToday} / ${otp.dailyMax}` : String(budget.usedToday));
  setText('otp-stat-requests', String(requests.length));

  const parts = [
    otp.enabled ? 'Codes are going out' : 'Codes are PAUSED',
    limit > 0 ? `limit ${limit}` : 'no total limit',
    Number(otp.dailyMax) > 0 ? `${otp.dailyMax} per day` : 'no daily cap',
    `${otp.perPhoneDaily} per number / day`,
    `${otp.perIpHourly} per device / hour`,
    `${otp.cooldownSeconds}s resend cooldown`,
    `${budget.lastHour} sent in the last hour`,
  ];
  if (otp.resetAt) parts.push(`counters reset ${formatDate(otp.resetAt)}`);
  if (budget.bypass) parts.push('DEV_OTP is active, so test codes are free');
  if (otp.fallbackEnabled === false) parts.push('screen-code fallback off');
  else if (otp.failedToday) parts.push(`${otp.failedToday} number${otp.failedToday === 1 ? '' : 's'} waiting on a text`);
  setText('otp-budget-line', parts.join(' · '));

  const provider = (meta && meta.mode) || 'fast2sms';
  const login = (otp.login && OTP_LOGIN_LABELS[otp.login]) || OTP_LOGIN_LABELS.both;
  setText(
    'otp-mode-note',
    `Provider: ${provider}${meta && meta.devOtp ? ' (DEV_OTP overrides real SMS)' : ''} · sign-in: ${login}. The table shows the latest ${
      sends.length
    } code${sends.length === 1 ? '' : 's'}; the store keeps the last 200.`
  );

  const check = (id, value) => {
    const node = $(id);
    if (node) node.checked = Boolean(value);
  };
  const fill = (id, value) => {
    const node = $(id);
    if (node) node.value = value === undefined || value === null ? '' : String(value);
  };
  check('otp-enabled', otp.enabled);
  check('otp-count-dev', otp.countDev);
  check('otp-fallback-enabled', otp.fallbackEnabled !== false);
  fill('otp-fallback-after', otp.fallbackAfter || 1);
  fill('otp-login', otp.login || 'both');
  fill('otp-max', otp.maxSends);
  fill('otp-daily', otp.dailyMax);
  fill('otp-per-phone', otp.perPhoneDaily);
  fill('otp-per-ip', otp.perIpHourly);
  fill('otp-cooldown', otp.cooldownSeconds);

  syncOtpLoginControls();
  renderOtpRequests();
  renderOtpLog();
}

/**
 * The failed-text settings only make sense while a text is still part of the
 * flow, so grey them out and explain what the chosen mode does.
 */
function syncOtpLoginControls() {
  const select = $('otp-login');
  const login = (select && select.value) || 'both';

  const box = $('otp-fallback-enabled');
  const after = $('otp-fallback-after');
  if (box) box.disabled = login === 'sms';
  if (after) after.disabled = login !== 'both';

  const note = $('otp-fallback-note');
  if (note) {
    note.textContent =
      login === 'screen'
        ? 'Every guest, host sign-in and business verification is handed a one-time code on their own screen - no text is sent, no credit is spent and Firebase is never called. The failed-text settings above do not apply.'
        : login === 'sms'
          ? 'A text is the only way in: the gate never offers a code on the screen, and no screen code can be issued.'
          : 'If a text cannot be sent, the guest may ask for a one-time code printed on their own screen instead.';
  }
}

function renderOtpRequests() {
  const body = $('otp-request-rows');
  const empty = $('otp-request-empty');
  if (!body) return;

  const rows = state.otp.requests || [];
  if (!rows.length) {
    body.innerHTML = '';
    if (empty) empty.hidden = false;
    return;
  }

  if (empty) empty.hidden = true;
  body.innerHTML = rows
    .map(
      (row) => `
        <tr>
          <td>${esc(formatDate(row.at))}</td>
          <td>
            <strong>${esc(row.name || 'Guest')}</strong>
            <span class="hint mono" style="display: block">${esc(row.phone || '')}</span>
            ${row.message ? `<span class="hint" style="display: block">${esc(row.message)}</span>` : ''}
          </td>
          <td><span class="pill">${esc(OTP_REASON_LABELS[row.reason] || row.reason || 'codes used up')}</span></td>
          <td class="actions">
            <button class="btn btn-primary btn-small" type="button" data-otp-approve="${esc(row.id)}">Allow +5</button>
            <button class="btn btn-ghost btn-small" type="button" data-otp-dismiss="${esc(row.id)}">Dismiss</button>
          </td>
        </tr>`
    )
    .join('');
}

function renderOtpLog() {
  const body = $('otp-log-rows');
  const empty = $('otp-log-empty');
  if (!body) return;

  const rows = state.otp.sends || [];
  if (!rows.length) {
    body.innerHTML = '';
    if (empty) empty.hidden = false;
    return;
  }

  if (empty) empty.hidden = true;
  body.innerHTML = rows
    .map(
      (row) => `
        <tr>
          <td>${esc(formatDate(row.at))}</td>
          <td><strong>${esc(row.name || '—')}</strong> <span class="hint mono">${esc(row.phone || '')}</span></td>
          <td><span class="pill">${esc(row.mode || 'fast2sms')}</span></td>
          <td>${row.counted ? 'yes' : '<span class="hint">free (dev)</span>'}</td>
        </tr>`
    )
    .join('');
}

async function loadOtpBudget() {
  const button = $('otp-refresh');
  setBusy(button, true, 'Refreshing');
  try {
    applyOtpPayload(await api.admin.getOtp());
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not load the SMS budget.', 'error');
  } finally {
    setBusy(button, false);
  }
}

async function saveOtpBudget(payload, successMessage) {
  const error = $('otp-error');
  if (error) error.textContent = '';
  const button = $('otp-save');
  setBusy(button, true, 'Saving');
  try {
    applyOtpPayload(await api.admin.saveOtp(payload));
    toast(successMessage || 'SMS budget saved.', 'success');
  } catch (err) {
    if (handleAuthError(err)) return;
    if (error) error.textContent = err.message || 'Could not save the SMS budget.';
  } finally {
    setBusy(button, false);
  }
}

function readOtpForm() {
  const num = (id, fallback) => {
    const node = $(id);
    const value = node ? Number(node.value) : NaN;
    return Number.isFinite(value) ? Math.trunc(value) : fallback;
  };
  return {
    enabled: Boolean($('otp-enabled') && $('otp-enabled').checked),
    countDev: Boolean($('otp-count-dev') && $('otp-count-dev').checked),
    login: ($('otp-login') && $('otp-login').value) || 'both',
    fallbackEnabled: Boolean($('otp-fallback-enabled') && $('otp-fallback-enabled').checked),
    fallbackAfter: num('otp-fallback-after', 1),
    maxSends: num('otp-max', 0),
    dailyMax: num('otp-daily', 0),
    perPhoneDaily: num('otp-per-phone', 3),
    perIpHourly: num('otp-per-ip', 6),
    cooldownSeconds: num('otp-cooldown', 60),
  };
}

function saveOtpForm(event) {
  if (event) event.preventDefault();
  saveOtpBudget(readOtpForm(), 'SMS budget saved.');
}

function addOtpCodes() {
  saveOtpBudget({ addSends: 25 }, 'Added 25 codes to the budget.');
}

function resetOtpCounters(kind) {
  const what = kind === 'all' ? 'every counter (total, today and per-guest)' : "today's counters";
  if (!window.confirm(`Reset ${what}? Codes will start counting from zero again.`)) return;
  saveOtpBudget({ reset: kind }, kind === 'all' ? 'Counters reset.' : "Today's counters reset.");
}

async function resolveOtpRequest(id, action) {
  if (action === 'dismiss' && !window.confirm('Dismiss this request without adding codes?')) return;
  try {
    applyOtpPayload(await api.admin.resolveOtpRequest(id, action, 5));
    toast(
      action === 'dismiss' ? 'Request dismissed.' : 'Approved - that guest can ask for a code again.',
      'success'
    );
  } catch (err) {
    if (!handleAuthError(err)) toast(err.message || 'Could not update that request.', 'error');
  }
}

function clearOtpLog() {
  if (!window.confirm('Clear the list of sent codes? The counters stay as they are.')) return;
  saveOtpBudget({ clearLog: true }, 'Registry cleared.');
}

/*
 * Demo mode, the SMS provider and the Firebase web config are platform
 * settings, not party settings: they live in the Super Admin control centre
 * (Sign-in & demo) and are no longer rendered here.
 */

async function loadSettings() {
  applySiteLinks();
  if (!state.store) {
    try {
      const data = await api.admin.getConfig();
      setStoreLabel(data.meta && data.meta.store);
    } catch (err) {
      handleAuthError(err);
    }
  } else {
    setStoreLabel();
  }

  await loadLogs();
}



async function changePassword(event) {
  event.preventDefault();
  const button = $('password-submit');
  const next = $('new-password').value;
  const again = $('confirm-password').value;
  $('password-error').textContent = '';

  if (next.length < 6) {
    $('password-error').textContent = 'Use at least 6 characters.';
    $('new-password').focus();
    return;
  }
  if (next !== again) {
    $('password-error').textContent = 'The two passwords do not match.';
    $('confirm-password').focus();
    return;
  }

  setBusy(button, true, 'Updating');
  try {
    const result = await api.admin.changePassword(next);
    $('password-form').reset();
    toast(result.message || 'Password updated.', 'success');
    loadLogs();
  } catch (err) {
    if (handleAuthError(err)) return;
    $('password-error').textContent = err.message || 'Could not change the password.';
  } finally {
    setBusy(button, false);
  }
}

async function copyGuestLink() {
  const link = $('settings-link').textContent || `${window.location.origin}/`;
  try {
    await navigator.clipboard.writeText(link);
    toast('Guest link copied.', 'success');
  } catch {
    window.prompt('Copy the guest link:', link);
  }
}

/* ------------------------------- event wiring ----------------------------- */

function wireEvents() {
  $('login-form').addEventListener('submit', doLogin);
  $('logout-btn').addEventListener('click', logout);
  $('settings-logout').addEventListener('click', logout);

  $('overview-refresh').addEventListener('click', loadOverview);
  ['overview-copy-link', 'overview-copy-link-card', 'overview-share-guests'].forEach((id) => {
    $(id).addEventListener('click', copyGuestLink);
  });
  $('guests-refresh').addEventListener('click', loadGuests);
  $('rsvps-refresh').addEventListener('click', loadRsvps);
  $('gifts-refresh').addEventListener('click', loadGifts);
  $('gift-marketplace-refresh')?.addEventListener('click', loadGiftMarketplace);
  $('gift-marketplace-products')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-gift-marketplace-add]');
    if (button) addMarketplaceGift(button.dataset.giftMarketplaceAdd, button);
  });
  $('content-reload').addEventListener('click', loadContent);
  $('content-ai-generate').addEventListener('click', generateContentCopy);
  $('media-refresh').addEventListener('click', loadMedia);
  $('ambience-reload').addEventListener('click', loadAmbience);
  $('theme-reload').addEventListener('click', loadTheme);
  $('theme-reset').addEventListener('click', resetTheme);
  $('logs-refresh').addEventListener('click', loadLogs);

  $('guest-form').addEventListener('submit', saveGuest);
  $('gift-form').addEventListener('submit', saveGift);
  $('content-form').addEventListener('submit', saveContent);
  $('media-form').addEventListener('submit', saveMedia);
  $('password-form').addEventListener('submit', changePassword);
  $('extra-form').addEventListener('submit', saveExtra);
  $('bg-form').addEventListener('submit', saveBackground);
  $('music-form').addEventListener('submit', saveMusic);
  $('video-form').addEventListener('submit', saveVideo);
  $('photo-form').addEventListener('submit', savePhoto);
  $('rsvp-config-form').addEventListener('submit', saveRsvpConfig);
  $('theme-form').addEventListener('submit', saveTheme);
  $('theme-form').addEventListener('input', onThemeInput);
  $('theme-form').addEventListener('change', onThemeInput);

  $('rsvp-config-reload').addEventListener('click', loadRsvps);

  $('otp-refresh').addEventListener('click', loadOtpBudget);
  $('otp-requests-refresh').addEventListener('click', loadOtpBudget);
  $('otp-budget-form').addEventListener('submit', saveOtpForm);
  $('otp-login').addEventListener('change', syncOtpLoginControls);
  $('otp-add').addEventListener('click', addOtpCodes);
  $('otp-reset-today').addEventListener('click', () => resetOtpCounters('today'));
  $('otp-reset-all').addEventListener('click', () => resetOtpCounters('all'));
  $('otp-clear-log').addEventListener('click', clearOtpLog);

  $('gift-cancel').addEventListener('click', giftFormReset);
  $('media-cancel').addEventListener('click', mediaFormReset);
  $('extra-cancel').addEventListener('click', extraFormReset);
  $('video-cancel').addEventListener('click', videoFormReset);
  $('photo-cancel').addEventListener('click', photoFormReset);

  $('media-type').addEventListener('change', syncMediaUrlHint);

  $('guest-search').addEventListener('input', (event) => {
    state.guestFilter = event.target.value || '';
    renderGuests();
  });
  $('guest-add-phone').addEventListener('click', () => addGuestPhoneRow());
  $('guest-phones').addEventListener('input', (event) => {
    const input = event.target.closest('[data-phone-input]');
    if (!input) return;
    const row = guestPhoneRows[Number(input.dataset.phoneInput)];
    if (row) row.phone = input.value;
  });
  $('guest-phones').addEventListener('change', (event) => {
    const selectEl = event.target.closest('[data-phone-cc]');
    if (!selectEl) return;
    const row = guestPhoneRows[Number(selectEl.dataset.phoneCc)];
    if (row) row.countryCode = selectEl.value;
  });
  $('guest-seats').addEventListener('input', () => syncGuestCounts('seats'));
  $('guest-veg').addEventListener('input', () => syncGuestCounts('veg'));
  $('guest-nonveg').addEventListener('input', () => syncGuestCounts('nonveg'));
  $('guests-csv').addEventListener('click', exportGuests);
  $('guest-template').addEventListener('click', downloadGuestTemplate);
  $('guest-file').addEventListener('change', readGuestSpreadsheet);
  $('guest-preview').addEventListener('click', readGuestPaste);
  $('guest-import-run').addEventListener('click', runGuestImport);
  $('guest-import-reset').addEventListener('click', () => {
    resetGuestImport(true);
    toast('Cleared - pick a file or paste the rows again.', 'info');
  });
  $('rsvps-csv').addEventListener('click', exportRsvps);
  $('rsvps-xlsx').addEventListener('click', exportRsvpsXlsx);
  $('rsvps-pdf').addEventListener('click', exportRsvpsPdf);
  $('copy-link').addEventListener('click', copyGuestLink);

  $('share-save').addEventListener('click', saveShareSettings);
  $('share-link-refresh').addEventListener('click', loadShares);
  $('share-revoke-all').addEventListener('click', revokeAllShares);

  document.addEventListener('click', (event) => {
    const tabButton = event.target.closest('.tab-btn');
    if (tabButton) {
      setTab(tabButton.dataset.tab);
      return;
    }

    const goTo = event.target.closest('[data-goto]');
    if (goTo) {
      setTab(goTo.dataset.goto);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    const guestEdit = event.target.closest('[data-guest-edit]');
    if (guestEdit) {
      editGuest(guestEdit.dataset.guestEdit);
      return;
    }

    const phoneRemove = event.target.closest('[data-phone-remove]');
    if (phoneRemove) {
      removeGuestPhoneRow(Number(phoneRemove.dataset.phoneRemove));
      return;
    }

    const otpApprove = event.target.closest('[data-otp-approve]');
    if (otpApprove) {
      resolveOtpRequest(otpApprove.dataset.otpApprove, 'approve');
      return;
    }

    const otpDismiss = event.target.closest('[data-otp-dismiss]');
    if (otpDismiss) {
      resolveOtpRequest(otpDismiss.dataset.otpDismiss, 'dismiss');
      return;
    }

    const guestDel = event.target.closest('[data-guest-del]');
    if (guestDel) {
      removeGuest(guestDel.dataset.guestDel);
      return;
    }

    const shareRevoke = event.target.closest('[data-share-revoke]');
    if (shareRevoke) {
      revokeShareLink(shareRevoke.dataset.shareRevoke);
      return;
    }

    const shareCopy = event.target.closest('[data-share-copy]');
    if (shareCopy) {
      copyShareLink(shareCopy.dataset.shareCopy);
      return;
    }

    const giftEdit = event.target.closest('[data-gift-edit]');
    if (giftEdit) {
      editGift(giftEdit.dataset.giftEdit);
      return;
    }

    const giftDel = event.target.closest('[data-gift-del]');
    if (giftDel) {
      removeGift(giftDel.dataset.giftDel);
      return;
    }

    const mediaEdit = event.target.closest('[data-media-edit]');
    if (mediaEdit) {
      editMedia(mediaEdit.dataset.mediaEdit);
      return;
    }

    const mediaDel = event.target.closest('[data-media-del]');
    if (mediaDel) {
      removeMedia(mediaDel.dataset.mediaDel);
      return;
    }

    const extraEdit = event.target.closest('[data-extra-edit]');
    if (extraEdit) {
      editExtra(extraEdit.dataset.extraEdit);
      return;
    }

    const extraDel = event.target.closest('[data-extra-del]');
    if (extraDel) {
      removeExtra(extraDel.dataset.extraDel);
      return;
    }

    const extraUp = event.target.closest('[data-extra-up]');
    if (extraUp) {
      moveExtra(extraUp.dataset.extraUp, -1);
      return;
    }

    const extraDown = event.target.closest('[data-extra-down]');
    if (extraDown) {
      moveExtra(extraDown.dataset.extraDown, 1);
      return;
    }

    const bgDel = event.target.closest('[data-bg-del]');
    if (bgDel) {
      removeBackground(bgDel.dataset.bgDel);
      return;
    }

    const bgUp = event.target.closest('[data-bg-up]');
    if (bgUp) {
      moveBackground(bgUp.dataset.bgUp, -1);
      return;
    }

    const bgDown = event.target.closest('[data-bg-down]');
    if (bgDown) {
      moveBackground(bgDown.dataset.bgDown, 1);
      return;
    }

    const musicDel = event.target.closest('[data-music-del]');
    if (musicDel) {
      removeMusicTrack(musicDel.dataset.musicDel);
      return;
    }

    const videoEdit = event.target.closest('[data-video-edit]');
    if (videoEdit) {
      editVideo(videoEdit.dataset.videoEdit);
      return;
    }

    const videoDel = event.target.closest('[data-video-del]');
    if (videoDel) {
      removeVideo(videoDel.dataset.videoDel);
      return;
    }

    const videoUp = event.target.closest('[data-video-up]');
    if (videoUp) {
      moveVideo(videoUp.dataset.videoUp, -1);
      return;
    }

    const videoDown = event.target.closest('[data-video-down]');
    if (videoDown) {
      moveVideo(videoDown.dataset.videoDown, 1);
      return;
    }

    const photoEdit = event.target.closest('[data-photo-edit]');
    if (photoEdit) {
      editPhoto(photoEdit.dataset.photoEdit);
      return;
    }

    const photoDel = event.target.closest('[data-photo-del]');
    if (photoDel) {
      removePhoto(photoDel.dataset.photoDel);
      return;
    }

    const photoUp = event.target.closest('[data-photo-up]');
    if (photoUp) {
      movePhoto(photoUp.dataset.photoUp, -1);
      return;
    }

    const photoDown = event.target.closest('[data-photo-down]');
    if (photoDown) {
      movePhoto(photoDown.dataset.photoDown, 1);
      return;
    }

    const folderCheck = event.target.closest('[data-folder-check]');
    if (folderCheck) {
      checkFolder(folderCheck.dataset.folderCheck, folderCheck.dataset.folderId);
      return;
    }

    const folderDel = event.target.closest('[data-folder-del]');
    if (folderDel) {
      removeFolder(folderDel.dataset.folderDel, folderDel.dataset.folderId);
    }
  });

  window.addEventListener('hashchange', () => {
    const tab = window.location.hash ? window.location.hash.slice(1) : 'overview';
    setTab(tab, { pushHash: false });
  });
}

/* ----------------------------------- boot --------------------------------- */

async function boot() {
  wireEvents();
  applySiteLinks();
  applyPanelVisibility(window.__ADMIN_PANELS__, window.__ADMIN_PANEL_ITEMS__);
  applyGuestPlanFeature();
  fillKidSelects();
  renderGiftKidChoices(defaultGiftKidSelection());
  fillGuestDialCodes();
  fillExtraPlacements();
  extraFormReset();
  videoFormReset();
  photoFormReset();
  fillRsvpConfigForm();
  fillThemeFonts();
  renderThemeColours();
  fillThemeForm(THEME_DEFAULTS);
  initEmojiPicker();

  if (getAdminKey()) {
    showDashboard();
    await loadAdminPanels();
    loadDashboard().catch(() => showLogin('Sign in to continue.'));
  } else {
    // Task 16: `/admin/party` is served to a parent who is already signed in, so
    // the phone/account session may be the only credential. Try the dashboard
    // first; a 401 falls back to the password form (legacy `/default` site).
    showDashboard();
    await loadAdminPanels();
    loadDashboard().catch((err) => {
      if (!handleAuthError(err)) {
        showLogin(err instanceof ApiError ? err.message : 'Sign in to continue.');
      }
    });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}

