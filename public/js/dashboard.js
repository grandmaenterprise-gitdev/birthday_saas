// Parent console (`/admin`): a focused version of the admin page for the family
// that owns the site. The server resolves the one site from the phone/account
// session, so the page never names a slug; the legacy password form is still
// used on a slug-scoped page when a one-time link has expired.
import { api, ApiError, getAdminKey, setAdminKey, clearAdminKey } from './api.js';
import { TENANT_SLUG } from './config.js';

const $ = (id) => document.getElementById(id);

// Exactly what the server accepts: a normal share link, with or without ?usp=…
const MEDIA_FOLDER_URL = /^https:\/\/drive\.google\.com\/drive\/folders\/([\w-]+)/i;
const MEDIA_FILE_URL = /^https:\/\/drive\.google\.com\/file\/d\/([\w-]+)/i;

const THEME_IDS = ['little-star', 'happy-cloud', 'confetti-pop', 'once-upon-time', 'mission-space', 'jurassic-party'];

const state = {
  data: null,
  tenant: null,
  tab: 'details',
  selectedTheme: 'happy-cloud',
  globalThemes: [],
  domain: {
    loaded: false,
    enabled: false,
    data: null,
    busy: false,
  },
  ai: {
    loaded: false,
    data: null,
    busy: false,
    orderId: '',
  },
  media: {
    loaded: false,
    loadedFor: '',
    view: null,
    busy: false,
    dirtyFolder: false,
    dirtyIntro: false,
    // The folder/video pair the server last previewed successfully. Save stays
    // disabled until the fields still match this.
    confirmed: { folder: '', intro: '', preview: null },
  },
};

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

function setText(node, value) {
  if (node) node.textContent = value === undefined || value === null ? '' : String(value);
}

function setBusy(button, busy, label) {
  if (!button) return;
  if (busy) {
    if (!button.dataset.label) button.dataset.label = button.textContent;
    button.textContent = label || 'Working…';
    button.disabled = true;
  } else {
    if (button.dataset.label) button.textContent = button.dataset.label;
    button.disabled = false;
  }
}

let toastTimer = 0;
function toast(message, type) {
  const node = $('toast');
  if (!node) return;
  node.textContent = message || '';
  node.classList.toggle('is-error', type === 'error');
  node.hidden = !message;
  window.clearTimeout(toastTimer);
  if (message) toastTimer = window.setTimeout(() => (node.hidden = true), 4200);
}

function errorMessage(err, fallback) {
  if (err instanceof ApiError) return err.message;
  if (err && err.message) return err.message;
  return fallback || 'Something went wrong. Please try again.';
}

/* ---------------------------------- dates --------------------------------- */

function formatDate(value, options) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', options || { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

function formatDateTime(value) {
  return formatDate(value, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** ISO timestamp -> the "YYYY-MM-DDTHH:mm" a datetime-local input understands. */
function toLocalInput(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 16);
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}`;
}

/* ----------------------------------- auth ---------------------------------- */

function siteUrlForSlug() {
  const origin = window.location.origin;
  return TENANT_SLUG ? `${origin}/${TENANT_SLUG}` : origin;
}

function adminUrlForSite(siteUrl) {
  // Party HQ lives at `/admin/party` for the site the session owns. A host with
  // several sites carries the slug so the server resolves the right one.
  return TENANT_SLUG ? `/admin/party?site=${encodeURIComponent(TENANT_SLUG)}` : '/admin/party';
}

/**
 * A number can host several sites; each one has its own console address. The
 * picker only earns its space when there is more than one site, and it is an
 * enhancement - `/admin` stays usable without it.
 */
function renderSiteSwitcher(sites) {
  const box = $('site-switch');
  const select = $('site-switch-select');
  if (!box || !select) return;
  const rows = (Array.isArray(sites) ? sites : []).filter((row) => row && row.slug);
  if (rows.length < 2) {
    box.hidden = true;
    return;
  }

  select.innerHTML = rows
    .map((row) => {
      const name = row.childName || row.slug;
      const draft = String(row.status || '').toLowerCase() === 'active' ? '' : ' (unpublished)';
      return `<option value="${esc(row.slug)}">${esc(name)}${esc(draft)}</option>`;
    })
    .join('');
  if (TENANT_SLUG) select.value = TENANT_SLUG;
  box.hidden = false;

  select.onchange = () => {
    const slug = select.value;
    if (!slug || slug === TENANT_SLUG) return;
    window.location.assign(`/admin?site=${encodeURIComponent(slug)}`);
  };
}

/** Who else does this sign-in host? Failures just leave the picker hidden. */
async function loadSites() {
  try {
    const payload = await api.dashboard.getSites();
    renderSiteSwitcher(payload && payload.tenants);
  } catch {
    /* the switcher is optional */
  }
}

function showLogin(message) {
  $('app-view').hidden = true;
  $('login-view').hidden = false;
  $('login-password').value = '';
  setText($('login-error'), message || '');
  window.setTimeout(() => $('login-password').focus(), 60);
}

function showApp() {
  $('login-view').hidden = true;
  $('app-view').hidden = false;
}

function handleAuthError(err, message) {
  if (err instanceof ApiError && err.status === 401) {
    clearAdminKey();
    showLogin(message === undefined ? 'Your dashboard session expired. Please sign in again.' : message);
    return true;
  }
  return false;
}

async function doLogin(event) {
  event.preventDefault();
  const button = $('login-submit');
  const password = $('login-password').value.trim();
  setText($('login-error'), '');
  if (!password) {
    setText($('login-error'), 'Enter your parent password.');
    return;
  }

  setBusy(button, true, 'Signing in');
  try {
    const result = await api.dashboard.login(password);
    setAdminKey(result.key);
    $('login-password').value = '';
    await loadTenant();
    toast('Welcome back.');
  } catch (err) {
    setText($('login-error'), errorMessage(err, 'Could not sign in. Please try again.'));
  } finally {
    setBusy(button, false);
  }
}

async function logout(message) {
  // The auto-login cookie is httpOnly, so the server has to clear it too.
  // Await it: on `/admin` the page navigates away immediately afterwards and a
  // fire-and-forget request would be cancelled with the cookies still set.
  await api.dashboard.logout().catch(() => {});
  clearAdminKey();
  state.data = null;
  state.tenant = null;
  // `/admin` is the phone-session console: there is no password form to fall
  // back to, so signing out returns to the host sign-in page.
  const path = String(window.location.pathname || '').replace(/\/+$/, '');
  if (path === '/admin' || path === '/admin/party') {
    window.location.assign('/host');
    return;
  }
  showLogin(message || 'Signed out.');
}

async function loadTenant() {
  // A different password may belong to a different site: never reuse the media
  // preview that was confirmed for the previous tenant.
  state.media = {
    loaded: false,
    loadedFor: '',
    view: null,
    busy: false,
    dirtyFolder: false,
    dirtyIntro: false,
    confirmed: { folder: '', intro: '', preview: null },
  };
  const data = await api.dashboard.getTenant();
  applyPayload(data);
  showApp();
  loadSites().catch(() => {});
  setTab(window.location.hash ? window.location.hash.slice(1) : state.tab, { pushHash: false });
}

/* --------------------------------- render ---------------------------------- */

function applyPayload(data) {
  state.data = data || {};
  const tenant = state.data.tenant || {};
  state.tenant = tenant;
  const details = tenant.details || {};
  const media = state.data.media || null;
  const siteUrl = tenant.url || siteUrlForSlug();

  // Header + the links a parent shares.
  setText($('brand-title'), details.childName || 'Birthday dashboard');
  setText($('brand-sub'), `Parent dashboard${TENANT_SLUG ? ` · /${TENANT_SLUG}` : ''}`);
  ['site-link', 'login-site-link'].forEach((id) => {
    const link = $(id);
    if (link) link.href = siteUrl;
  });
  const preview = $('preview-link');
  if (preview) preview.href = tenant.previewUrl || siteUrl;
  const adminLink = $('admin-link');
  if (adminLink) adminLink.href = adminUrlForSite(siteUrl);
  // The shortcut beside the tabs always opens this site's Party HQ on Overview.
  const partyHq = $('party-hq-link');
  if (partyHq) partyHq.href = `${adminUrlForSite(siteUrl)}#overview`;

  renderStatus(tenant);
  fillDetails(details, tenant);
  state.globalThemes = Array.isArray(state.data.globalThemes) ? state.data.globalThemes : [];
  renderGlobalThemes();
  renderTheme(tenant.theme);
  loadAiTheme().catch(() => {});
  loadDomain().catch(() => {});
  if (media) state.media.view = media;
  syncMediaButtons();
  renderGuests(state.data.guests || {});
  renderPlan(tenant, siteUrl);

  setText($('details-saved'), '');
}

const STATUS_LABELS = {
  active: 'Active',
  expired: 'Expired',
  suspended: 'Paused',
  cancelled: 'Cancelled',
  missing: 'Not found',
};

function renderStatus(tenant) {
  const published = tenant.published !== false;
  const status = String(tenant.status || 'active').toLowerCase();
  const live = status === 'active' && published;

  const dot = $('status-dot');
  if (dot) {
    dot.classList.toggle('is-live', live);
    dot.classList.toggle('is-warn', status !== 'active');
    dot.classList.toggle('is-off', status === 'active' && !published);
  }

  let label = 'Your site is live';
  if (status !== 'active') label = `Your plan is ${String(STATUS_LABELS[status] || status).toLowerCase()}`;
  else if (!published) label = 'Your site is hidden';
  setText($('status-text'), label);

  const plan = tenant.plan || {};
  setText($('status-plan'), plan.name || plan.id || 'Birthday site');
  setText($('status-expiry'), tenant.expiryDate ? formatDate(tenant.expiryDate) : 'No expiry');

  const toggle = $('publish-toggle');
  if (toggle) {
    toggle.checked = published;
    toggle.disabled = !tenant.editable;
    toggle.title = tenant.editable ? 'Publish or hide the invitation' : 'The original site is always live';
  }

  let copy = 'Live — anyone with the link can open it and RSVP.';
  if (status !== 'active') copy = 'Renew your plan to make the invitation live again.';
  else if (!published) copy = 'Hidden — only Preview Site works until you publish.';
  setText($('publish-copy'), copy);
}

/* ------------------------- Task 14E: children list ------------------------ */

/**
 * One row per birthday child, so a 2- or 3-child site shows every name and age
 * instead of only the first one the details form edits.
 */
function renderKids(kids) {
  const card = $('kids-card');
  const list = $('kids-list');
  if (!card || !list) return;
  const rows = Array.isArray(kids) ? kids.filter((kid) => kid && kid.name) : [];
  card.hidden = rows.length < 2;
  list.textContent = '';
  if (rows.length < 2) return;
  rows.forEach((kid, index) => {
    const item = document.createElement('li');
    item.className = 'kid-line';
    const age = Number(kid.turningAge || kid.age) || 0;
    item.innerHTML = `<span class="kid-emoji" aria-hidden="true">🎂</span>
      <span class="kid-name">${esc(kid.name)}</span>
      <span class="kid-meta">${age ? `turning ${age}` : 'age to be announced'}</span>
      <span class="kid-index">#${index + 1}</span>`;
    list.append(item);
  });
}

function fillDetails(details, tenant) {
  const editable = tenant.editable !== false;
  renderKids(details.kids || []);
  const values = {
    'details-child-name': details.childName || '',
    'details-turning': details.turningAge || '',
    'details-party-date': toLocalInput(details.partyDate),
    'details-description': details.eventDescription || '',
    'details-venue-name': details.venueName || '',
    'details-venue-address': details.venueAddress || '',
    'details-map-link': details.mapLink || '',
  };
  Object.entries(values).forEach(([id, value]) => {
    const input = $(id);
    if (input) input.value = value;
  });

  const form = $('details-form');
  if (form) {
    form.querySelectorAll('input, textarea, button[type="submit"]').forEach((input) => {
      input.disabled = !editable;
    });
  }
  const locked = $('details-locked');
  if (locked) locked.hidden = editable;
}

/* ---------------------------------- media --------------------------------- */

function mediaFolderId(value) {
  const match = String(value || '').trim().match(MEDIA_FOLDER_URL);
  return match ? match[1] : '';
}

function mediaFileId(value) {
  const match = String(value || '').trim().match(MEDIA_FILE_URL);
  return match ? match[1] : '';
}

function setMediaFieldError(folderMessage, introMessage) {
  setText($('media-folder-error'), folderMessage || '');
  setText($('media-intro-error'), introMessage || '');
}

function setMediaStatus(message, tone) {
  const node = $('media-status');
  if (!node) return;
  node.textContent = message || '';
  node.classList.toggle('is-ok', tone === 'ok');
  node.classList.toggle('is-error', tone === 'error');
}

function syncMediaButtons() {
  const folder = $('drive-url');
  const intro = $('media-intro-video');
  const testButton = $('media-test');
  const saveButton = $('drive-submit');
  const removeButton = $('media-remove');
  if (!folder) return;

  const folderId = mediaFolderId(folder.value);
  const rawIntro = String((intro && intro.value) || '').trim();
  const introId = rawIntro ? mediaFileId(rawIntro) : '';
  const introValid = !rawIntro || Boolean(introId);
  const confirmed = state.media.confirmed;
  const matches = Boolean(
    confirmed.folder && folderId && folderId === confirmed.folder && introId === confirmed.intro
  );
  const busy = state.media.busy === true;

  if (testButton) testButton.disabled = busy || !folderId || !introValid;
  if (saveButton) saveButton.disabled = busy || !matches;
  if (removeButton) removeButton.disabled = busy || !(state.media.view && state.media.view.configured);
}

function renderMediaPreview(preview) {
  const wrap = $('media-preview');
  const thumbs = $('media-thumbnails');
  const counts = $('media-counts');
  const note = $('media-preview-note');
  if (!wrap || !thumbs) return;

  if (!preview) {
    wrap.hidden = true;
    return;
  }

  wrap.hidden = false;
  thumbs.textContent = '';
  const images = Array.isArray(preview.thumbnails) ? preview.thumbnails : [];
  if (images.length) {
    images.forEach((src, index) => {
      const img = document.createElement('img');
      img.src = src;
      img.alt = index === 0 ? 'Preview from the Drive folder' : '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => img.remove(), { once: true });
      thumbs.append(img);
    });
  } else {
    const empty = document.createElement('div');
    empty.className = 'media-thumb-empty';
    empty.textContent = '🖼️';
    thumbs.append(empty);
  }

  const photoCount = Number(preview.photoCount) || 0;
  const videoCount = Number(preview.videoCount) || 0;
  const warning = String(preview.error || '').trim();
  const noteBits = [];
  if (!images.length) noteBits.push('No thumbnails to show yet.');
  else {
    noteBits.push(
      `Showing ${images.length} of the first ${Math.min(Number(preview.shownCount) || images.length, 50)} items.`
    );
  }
  if (preview.truncated) noteBits.push('Very large folder — guests see the first 20 photos and clips.');
  noteBits.push('Guests see these straight from Google Drive, so keep the folder shared with anyone with the link.');
  setText(note, noteBits.join(' '));

  if (counts) {
    counts.classList.remove('is-warning', 'is-error');
    if (warning) {
      counts.textContent = warning;
      counts.classList.add('is-error');
    } else if (!photoCount && !videoCount) {
      counts.textContent = 'No photos or videos found in this folder yet.';
      counts.classList.add('is-warning');
    } else {
      counts.textContent = `${photoCount} photo${photoCount === 1 ? '' : 's'} · ${videoCount} video${
        videoCount === 1 ? '' : 's'
      } found`;
      if (!photoCount && videoCount) {
        counts.textContent += ' — photos will show as placeholders';
        counts.classList.add('is-warning');
      } else if (preview.folderTitle) {
        counts.textContent += ` in “${preview.folderTitle}”`;
      }
    }
  }
}

function renderMedia(media, preview) {
  const view = media && typeof media === 'object' ? media : { configured: false };
  state.media.view = view;
  state.media.loaded = true;
  state.media.loadedFor = state.tenant && state.tenant.slug ? state.tenant.slug : '';

  const folderInput = $('drive-url');
  const introInput = $('media-intro-video');
  if (folderInput && !state.media.dirtyFolder) folderInput.value = view.driveFolder || '';
  if (introInput && !state.media.dirtyIntro) introInput.value = view.introVideo || '';

  const current = $('drive-current');
  if (current) current.hidden = !view.configured;
  const folderTitle = (preview && preview.folderTitle) || 'Linked folder';
  setText($('drive-title'), folderTitle);
  setText($('drive-folder'), view.driveFolderId ? `Folder ID: ${view.driveFolderId}` : '');
  const open = $('drive-open');
  if (open) {
    open.href = view.driveFolder || '#';
    open.hidden = !view.driveFolder;
  }

  renderMediaPreview(preview || null);

  if (!state.media.busy) {
    if (view.legacy) {
      setMediaStatus('This folder came from the old dashboard. Test it once, then save to confirm.', '');
    } else if (view.lastVerified) {
      setMediaStatus(`Last checked ${formatDateTime(view.lastVerified)}`, 'ok');
    } else if (view.configured) {
      setMediaStatus('Linked — test the folder to confirm it is still visible.', '');
    } else {
      setMediaStatus('No media linked yet. Paste a shared Drive folder to begin.', '');
    }
  }

  syncMediaButtons();
}

function applyMediaPreviewResult(preview) {
  const usable = Boolean(preview && (Number(preview.photoCount) || 0) + (Number(preview.videoCount) || 0) > 0);
  state.media.confirmed = {
    folder: usable ? mediaFolderId($('drive-url') && $('drive-url').value) : '',
    intro: usable ? mediaFileId($('media-intro-video') && $('media-intro-video').value) : '',
    preview: preview || null,
  };
  renderMediaPreview(preview || null);
  // A tested-but-unsaved folder is not stored media yet, so Remove stays off.
  syncMediaButtons();
}

/** Load the stored folder (and a live preview) when the Media tab opens. */
async function loadMedia() {
  const slug = state.tenant && state.tenant.slug ? state.tenant.slug : '';
  if (state.media.loaded && state.media.loadedFor === slug) return;
  setMediaStatus('Checking your Google Drive folder…', '');
  setMediaFieldError('', '');
  try {
    const result = await api.dashboard.getMedia();
    renderMedia(result.media, result.preview);
  } catch (err) {
    if (handleAuthError(err)) return;
    const message = errorMessage(err, "We couldn't load your media settings.");
    setMediaStatus(message, 'error');
    // Let reopening the tab retry, but leave the fields usable meanwhile.
    state.media.loaded = false;
    syncMediaButtons();
  }
}

async function testMediaFolder() {
  const folderInput = $('drive-url');
  const introInput = $('media-intro-video');
  const testButton = $('media-test');
  if (!folderInput) return;

  const folder = String(folderInput.value || '').trim();
  const intro = String((introInput && introInput.value) || '').trim();
  setMediaFieldError('', '');

  if (!mediaFolderId(folder)) {
    setMediaFieldError('Paste a Google Drive folder link (drive.google.com/drive/folders/…).');
    syncMediaButtons();
    return;
  }
  if (intro && !mediaFileId(intro)) {
    setMediaFieldError('', "That doesn't look like a Google Drive video link.");
    syncMediaButtons();
    return;
  }

  state.media.busy = true;
  setBusy(testButton, true, 'Testing…');
  syncMediaButtons();
  setMediaStatus('Asking Google Drive for the folder contents…', '');

  try {
    const result = await api.dashboard.testMedia({ driveFolder: folder, introVideo: intro });
    applyMediaPreviewResult(result.preview);
    if (result.warning) {
      setMediaStatus(result.warning, 'error');
    } else {
      setMediaStatus('Looks good — Save Changes is now available.', 'ok');
    }
  } catch (err) {
    // Keep Save locked: a failed test must never let half-checked links through.
    // Hide the previous folder's preview too, so the error cannot sit next to
    // counts that belong to a different link.
    state.media.confirmed = { folder: '', intro: '', preview: null };
    renderMediaPreview(null);
    if (!handleAuthError(err)) {
      setMediaFieldError(errorMessage(err, 'We could not open that folder.'), '');
      setMediaStatus(errorMessage(err, 'We could not open that folder.'), 'error');
    }
  } finally {
    state.media.busy = false;
    if (testButton) setBusy(testButton, false);
    syncMediaButtons();
  }
}

async function saveMedia() {
  const folder = String(($('drive-url') || {}).value || '').trim();
  const intro = String(($('media-intro-video') || {}).value || '').trim();
  const saveButton = $('drive-submit');
  if (!folder) return;

  setMediaFieldError('', '');
  state.media.busy = true;
  setBusy(saveButton, true, 'Saving…');
  syncMediaButtons();
  setMediaStatus('Saving your media…', '');

  try {
    const result = await api.dashboard.saveMedia({ driveFolder: folder, introVideo: intro });
    state.media.confirmed = { folder: mediaFolderId(folder), intro: mediaFileId(intro), preview: result.preview || null };
    state.media.dirtyFolder = false;
    state.media.dirtyIntro = false;
    renderMedia(result.media, result.preview);
    setMediaStatus(
      `${result.message || 'Media saved.'} Guests will see all of it on the invitation.`,
      'ok'
    );
    toast('Media saved');
  } catch (err) {
    if (!handleAuthError(err)) {
      const message = errorMessage(err, 'We could not save that folder.');
      setMediaFieldError(message, '');
      setMediaStatus(message, 'error');
    }
  } finally {
    state.media.busy = false;
    if (saveButton) setBusy(saveButton, false);
    syncMediaButtons();
  }
}

async function removeMedia() {
  const view = state.media.view;
  if (!view || !view.configured) return;
  const confirmed = window.confirm(
    'Remove the Drive folder and intro video from the invitation? Your Google Drive files are not deleted.'
  );
  if (!confirmed) return;

  const removeButton = $('media-remove');
  state.media.busy = true;
  setBusy(removeButton, true, 'Removing…');
  syncMediaButtons();
  setMediaStatus('Removing your media…', '');

  try {
    const result = await api.dashboard.removeMedia();
    state.media.confirmed = { folder: '', intro: '', preview: null };
    state.media.dirtyFolder = false;
    state.media.dirtyIntro = false;
    const folderInput = $('drive-url');
    const introInput = $('media-intro-video');
    if (folderInput) folderInput.value = '';
    if (introInput) introInput.value = '';
    renderMedia(result.media, null);
    setMediaFieldError('', '');
    setMediaStatus(result.message || 'Media removed — the invitation is back to its default photos.', 'ok');
    toast('Media removed');
    syncMediaButtons();
  } catch (err) {
    if (!handleAuthError(err)) {
      const message = errorMessage(err, 'We could not remove the media.');
      setMediaStatus(message, 'error');
    }
  } finally {
    state.media.busy = false;
    if (removeButton) setBusy(removeButton, false);
    syncMediaButtons();
  }
}

/* --------------------------------- themes --------------------------------- */

function renderTheme(theme) {
  const value = String(theme || '');
  const custom = /^ai-[a-z0-9][a-z0-9-]*$/.test(value);
  const knownGlobal = state.globalThemes.some((row) => row.id === value);
  const known = THEME_IDS.includes(value) || knownGlobal;
  const wanted = known ? value : custom ? value : 'happy-cloud';
  state.selectedTheme = wanted;
  if (state.data && state.data.tenant) state.data.tenant.theme = value || wanted;

  document.querySelectorAll('.theme-card[data-theme]').forEach((card) => {
    const selected = card.dataset.theme === wanted;
    card.classList.toggle('is-selected', selected);
    card.setAttribute('aria-pressed', selected ? 'true' : 'false');
  });

  setText($('theme-error'), '');
  setText(
    $('theme-status'),
    knownGlobal
      ? 'This catalogue theme is live. Pick another card to change it.'
      : custom
        ? 'Your approved custom theme is live. Saving another theme below will replace it.'
        : ''
  );
}

function renderGlobalThemes() {
  const grid = $('theme-global-grid');
  if (!grid) return;
  const rows = state.globalThemes || [];
  grid.hidden = rows.length === 0;
  if (!rows.length) {
    grid.innerHTML = '';
    return;
  }
  grid.innerHTML = rows
    .map((theme) => {
      const palette = theme.palette || {};
      const primary = safeHex(palette.primary, '#e9407b');
      const secondary = safeHex(palette.secondary, '#7a5af8');
      const background = safeHex(palette.background, '#fff7fb');
      const text = safeHex(palette.text, '#2b2145');
      return `<button class="theme-card" type="button" data-theme="${esc(theme.id)}" aria-pressed="false">
        <span class="theme-preview" style="background:linear-gradient(135deg,${background} 0%,${primary}2f 100%);color:${text}" aria-hidden="true">
          <small>AI theme</small>
          <strong style="color:${text}">${esc(theme.name || 'Custom theme')}</strong>
          <i style="background:linear-gradient(90deg,${primary},${secondary})"></i>
        </span>
        <span class="theme-card-body">
          <strong>${esc(theme.name || 'Custom theme')}</strong>
          <span>${esc(theme.category || 'AI generated')}${theme.description ? ` · ${esc(theme.description)}` : ''}</span>
        </span>
        <span class="theme-card-check" aria-hidden="true">✓</span>
      </button>`;
    })
    .join('');
}

async function saveTheme() {
  const button = $('theme-submit');
  const theme = state.selectedTheme;
  setText($('theme-error'), '');
  setText($('theme-status'), '');

  if (!THEME_IDS.includes(theme) && !state.globalThemes.some((row) => row.id === theme)) {
    setText($('theme-error'), 'Pick a theme first.');
    return;
  }

  setBusy(button, true, 'Saving');
  try {
    const result = await api.dashboard.saveTheme(theme);
    renderTheme(result.theme || theme);
    setText($('theme-status'), result.message || 'Theme saved.');
    toast('Theme saved.');
  } catch (err) {
    if (!handleAuthError(err)) setText($('theme-error'), errorMessage(err, 'Could not save that theme.'));
  } finally {
    setBusy(button, false);
  }
}

/* ------------------------------- ai themes ------------------------------- */

function safeHex(value, fallback) {
  return /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value) : fallback;
}

function renderAiTheme(data) {
  const box = $('ai-theme-box');
  if (!box) return;
  box.hidden = !data || !data.enabled;
  if (!data || !data.enabled) return;

  const cost = Number(data.cost) || 0;
  const price = $('ai-theme-price');
  if (price) price.textContent = data.included || cost <= 0 ? 'Included in your plan' : `₹${cost} one-time`;
  const button = $('ai-theme-generate');
  if (button) {
    button.textContent = data.included || cost <= 0 ? '✨ Generate theme' : `✨ Generate theme · ₹${cost}`;
    button.disabled = Boolean(data.pending) || state.ai.busy;
  }
  const note = $('ai-theme-note');
  if (note) {
    note.textContent = data.pending
      ? 'You have a theme waiting for review — we will email you when it is live.'
      : data.mock
        ? 'Demo mode: a sample theme is generated until an AI key is configured.'
        : 'Usually ready in under a minute. Review happens before it is published.';
  }

  const list = $('ai-theme-list');
  if (!list) return;
  const rows = Array.isArray(data.themes) ? data.themes : [];
  if (!rows.length) {
    list.innerHTML = '<p class="muted small" style="margin:0">No custom themes yet.</p>';
    return;
  }
  const liveId = state.tenant && state.tenant.theme;
  list.innerHTML = rows
    .map((row) => {
      const status =
        row.status === 'approved'
          ? row.approvedThemeId && row.approvedThemeId === liveId
            ? '✅ Live'
            : '✅ Approved'
          : row.status === 'rejected'
            ? '❌ Rejected'
            : '⏳ Pending review';
      const tone = ['pending', 'approved', 'rejected'].includes(row.status) ? row.status : 'pending';
      const primary = safeHex(row.palette && row.palette.primary, '#e9407b');
      const secondary = safeHex(row.palette && row.palette.secondary, '#7a5af8');
      return `<div class="ai-theme-row">
        <span class="ai-theme-swatch" style="background:linear-gradient(135deg,${primary},${secondary})" aria-hidden="true"></span>
        <span>
          <strong>${esc(row.name || 'Custom theme')}</strong>
          <span class="ai-theme-meta">${esc(formatDate(row.createdAt) || 'Just now')}${
            row.reviewNote ? ` · ${esc(row.reviewNote)}` : ''
          }</span>
        </span>
        <span class="ai-theme-status is-${tone}">${status}</span>
      </div>`;
    })
    .join('');
}

async function loadAiTheme() {
  const box = $('ai-theme-box');
  if (!box) return;
  try {
    const data = await api.dashboard.getAiTheme();
    state.ai.loaded = true;
    state.ai.data = data;
    renderAiTheme(data);
  } catch (err) {
    if (!handleAuthError(err)) box.hidden = true;
  }
}

function aiStatus(message) {
  setText($('ai-theme-status'), message || '');
}

async function generateAiTheme(event) {
  if (event) event.preventDefault();
  const promptInput = $('ai-theme-prompt');
  const prompt = String((promptInput && promptInput.value) || '').trim();
  const button = $('ai-theme-generate');
  setText($('ai-theme-error'), '');
  aiStatus('');
  if (prompt.length < 8) {
    setText($('ai-theme-error'), 'Tell us a little more about the theme you want.');
    if (promptInput) promptInput.focus();
    return;
  }

  state.ai.busy = true;
  setBusy(button, true, 'Creating…');
  try {
    const result = await api.dashboard.generateAiTheme(prompt);
    if (result.paymentRequired) {
      state.ai.orderId = result.orderId || '';
      const confirmButton = $('ai-theme-confirm');
      if (confirmButton) confirmButton.hidden = false;
      const status = $('ai-theme-status');
      if (status) {
        status.textContent = `${result.message || 'Complete the payment to continue.'} ₹${Number(result.amount) || 0}`;
        const link = result.checkoutUrl || '';
        if (link) {
          const anchor = document.createElement('a');
          anchor.href = link;
          anchor.target = '_blank';
          anchor.rel = 'noopener';
          anchor.textContent = ' Open payment page →';
          status.appendChild(anchor);
        }
      }
      return;
    }
    if (promptInput) promptInput.value = '';
    await loadAiTheme();
    aiStatus('⏳ Your theme is pending review. We will email you when it is live.');
    toast('Theme sent for review.');
  } catch (err) {
    if (!handleAuthError(err)) setText($('ai-theme-error'), errorMessage(err, 'Could not create that theme.'));
  } finally {
    state.ai.busy = false;
    setBusy(button, false);
    if (state.ai.data) renderAiTheme(state.ai.data);
  }
}

async function confirmAiTheme() {
  const orderId = state.ai.orderId;
  if (!orderId) return;
  const button = $('ai-theme-confirm');
  setText($('ai-theme-error'), '');
  setBusy(button, true, 'Checking…');
  try {
    const result = await api.dashboard.confirmAiTheme(orderId);
    if (result.pending) {
      aiStatus(result.message || 'The payment has not reached us yet. Please try again in a minute.');
      return;
    }
    state.ai.orderId = '';
    if (button) button.hidden = true;
    await loadAiTheme();
    aiStatus('⏳ Payment received. Your theme is pending review.');
    toast('Payment received — theme sent for review.');
  } catch (err) {
    if (!handleAuthError(err)) setText($('ai-theme-error'), errorMessage(err, 'Could not confirm that payment.'));
  } finally {
    setBusy(button, false);
  }
}


/* ----------------------------- custom domain ----------------------------- */

function domainStatusLabel(status) {
  return (
    {
      none: 'Not connected',
      pending: 'Waiting for DNS',
      verified: 'DNS verified',
      failed: 'DNS check failed',
      active: 'Live',
      removed: 'Removed',
    }[status] || 'Not connected'
  );
}

function renderDomain(data) {
  state.domain.loaded = true;
  state.domain.enabled = Boolean(data && data.enabled);
  state.domain.data = data || null;
  const tab = $('domain-tab');
  if (tab) tab.hidden = !state.domain.enabled;
  if (!state.domain.enabled && state.tab === 'domain') setTab('details');
  const box = $('domain-box');
  if (!box) return;
  if (!state.domain.enabled) {
    box.innerHTML = '<p class="muted small">Custom domains are not included in your current plan.</p>';
    return;
  }

  const domain = (data && data.domain) || {};
  const dns = (data && data.dns) || {};
  const status = domain.status || 'none';
  const showForm = status === 'none' || status === 'failed';
  const target = dns.value || 'littlemunchkins.in';
  const ssl = domain.ssl || {};
  const statusText =
    status === 'active'
      ? 'Your invitation is served from this address over HTTPS.'
      : status === 'verified'
        ? 'The DNS record is correct. We are preparing the secure certificate.'
        : status === 'failed'
          ? 'The CNAME is not visible yet. DNS changes can take up to an hour.'
          : status === 'pending'
            ? 'Add the CNAME record below, then press Verify. We also retry automatically.'
            : 'Use a domain you own, such as party.example.com.';

  const rows = [];
  if (domain.domain) {
    rows.push('<div class="domain-dns-row"><span>Type</span><strong>CNAME</strong></div>');
    rows.push(
      `<div class="domain-dns-row"><span>Name / host</span><strong>${esc(domain.domain)}</strong></div>`
    );
    rows.push(
      `<div class="domain-dns-row"><span>Value / target</span><strong>${esc(target)}</strong></div>`
    );
    rows.push(`<div class="domain-dns-row"><span>TTL</span><strong>${esc(dns.ttl || 'Auto')}</strong></div>`);
  }

  box.innerHTML = `
    <div class="domain-summary">
      <div>
        <span class="domain-pill is-${esc(status)}">${esc(domainStatusLabel(status))}</span>
        <h3>${domain.domain ? esc(domain.domain) : 'Connect a custom domain'}</h3>
        <p>${esc(statusText)}</p>
      </div>
      ${
        status === 'active' && domain.url
          ? `<a class="btn btn-quiet" href="${esc(domain.url)}" target="_blank" rel="noopener">Open live site ↗</a>`
          : ''
      }
    </div>
    ${
      domain.lastError
        ? `<p class="error domain-error" role="alert">${esc(domain.lastError)}</p>`
        : ''
    }
    ${
      rows.length
        ? `<div class="domain-dns">
            <div class="domain-dns-head">
              <strong>DNS record</strong>
              <button class="btn btn-quiet btn-small" type="button" id="domain-copy">Copy target</button>
            </div>
            ${rows.join('')}
            <p class="muted small">Use <strong>${esc(
              target
            )}</strong> as the target. If your provider asks for a root record, leave the name blank.</p>
          </div>`
        : ''
    }
    ${
      status === 'active'
        ? `<div class="domain-live">
            <strong>HTTPS certificate</strong>
            <span>${esc(
              ssl.status === 'active'
                ? `Active${ssl.issuedAt ? ` · issued ${formatDate(ssl.issuedAt)}` : ''}`
                : 'Certificate is being provisioned.'
            )}</span>
          </div>`
        : ''
    }
    ${
      showForm
        ? `<form class="domain-form" id="domain-form" novalidate>
            <label class="field">
              <span>Your domain</span>
              <input id="domain-input" name="domain" type="text" autocomplete="off" spellcheck="false" maxlength="253"
                value="${esc(domain.domain || '')}" placeholder="party.example.com" />
              <span class="help">Enter the hostname only — no https:// and no path.</span>
            </label>
            <div class="form-actions">
              <button class="btn btn-primary" id="domain-submit" type="submit">${
                status === 'failed' ? 'Try this domain again' : 'Connect domain'
              }</button>
              <span class="muted small">The domain stays inactive until the DNS check passes.</span>
            </div>
          </form>`
        : `<div class="form-actions">
            <button class="btn btn-primary" id="domain-verify" type="button"${
              state.domain.busy ? ' disabled' : ''
            }>Check DNS now</button>
            ${
              status === 'pending'
                ? '<span class="muted small">Automatic checks run every 15 minutes.</span>'
                : status === 'verified'
                  ? '<span class="muted small">We will email you when it is live.</span>'
                  : ''
            }
          </div>`
    }
    <p class="error" id="domain-message-error" role="alert" aria-live="polite"></p>
    <p class="success" id="domain-message" role="status" aria-live="polite"></p>`;

  $('domain-form')?.addEventListener('submit', requestDomain);
  $('domain-verify')?.addEventListener('click', verifyDomain);
  $('domain-copy')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(target);
      toast('CNAME target copied.');
    } catch {
      toast(target, 'error');
    }
  });
}

async function loadDomain() {
  const box = $('domain-box');
  if (!box || state.domain.busy) return;
  try {
    const data = await api.dashboard.getDomain();
    renderDomain(data);
  } catch (err) {
    if (!handleAuthError(err)) {
      state.domain.enabled = false;
      const tab = $('domain-tab');
      if (tab) tab.hidden = true;
    }
  }
}

async function requestDomain(event) {
  if (event) event.preventDefault();
  const input = $('domain-input');
  const button = $('domain-submit');
  const value = String((input && input.value) || '').trim();
  setText($('domain-message-error'), '');
  setText($('domain-message'), '');
  if (!value) {
    setText($('domain-message-error'), 'Enter the domain you want to use.');
    if (input) input.focus();
    return;
  }
  state.domain.busy = true;
  setBusy(button, true, 'Saving…');
  try {
    const data = await api.dashboard.requestDomain(value);
    renderDomain(data);
    const message = $('domain-message');
    if (message) message.textContent = data.message || 'Domain saved. Add the CNAME record below.';
    toast('Domain saved — add the DNS record.');
  } catch (err) {
    if (!handleAuthError(err)) {
      setText($('domain-message-error'), errorMessage(err, 'Could not save that domain.'));
    }
  } finally {
    state.domain.busy = false;
    setBusy(button, false);
  }
}

async function verifyDomain() {
  const button = $('domain-verify');
  setText($('domain-message-error'), '');
  setText($('domain-message'), '');
  state.domain.busy = true;
  setBusy(button, true, 'Checking DNS…');
  try {
    const data = await api.dashboard.verifyDomain();
    renderDomain(data);
    const message = $('domain-message');
    if (message) message.textContent = data.message || 'DNS check finished.';
    toast(data.verified ? 'DNS verified.' : 'DNS is not ready yet.', data.verified ? 'success' : 'error');
  } catch (err) {
    if (!handleAuthError(err)) {
      setText($('domain-message-error'), errorMessage(err, 'Could not check DNS.'));
    }
  } finally {
    state.domain.busy = false;
    setBusy(button, false);
  }
}

function renderPlan(tenant, siteUrl) {
  const plan = tenant.plan || {};
  setText($('admin-plan'), plan.name || plan.id || 'Birthday site');
  setText($('admin-status'), STATUS_LABELS[tenant.status] || tenant.status || 'Active');
  setText($('admin-expiry'), tenant.expiryDate ? formatDate(tenant.expiryDate) : 'No expiry');
  const link = $('admin-site-link');
  if (link) {
    link.href = siteUrl;
    link.textContent = siteUrl.replace(/^https?:\/\//, '');
  }
}

/* ---------------------------------- guests --------------------------------- */

function formatPhone(row) {
  const national = String(row.national || '').replace(/\D/g, '');
  if (national.length === 10) {
    return `${row.countryCode || ''} ${national.slice(0, 5)} ${national.slice(5)}`.trim();
  }
  return String(row.phone || row.national || '').trim();
}

function guestRows() {
  const guests = state.data && state.data.guests ? state.data.guests : null;
  return guests && Array.isArray(guests.rows) ? guests.rows : [];
}

function renderGuests(summary) {
  const rows = Array.isArray(summary && summary.rows) ? summary.rows : guestRows();
  const limit = summary && summary.limit !== undefined ? summary.limit : state.data && state.data.guests && state.data.guests.limit;
  const invited = rows.filter((row) => row.status === 'invited').length;
  const pending = rows.length - invited;

  if (state.data) {
    state.data.guests = { ...(state.data.guests || {}), ...(summary || {}), rows, total: rows.length, invited, pending, limit };
  }

  setText($('guests-total'), rows.length);
  setText($('guests-invited'), invited);
  setText($('guests-pending'), pending);
  setText($('guests-limit'), limit ? limit : '∞');
  setText(
    $('guests-note'),
    pending > 0
      ? `${pending} guest${pending === 1 ? '' : 's'} still need their invite link.`
      : 'Everyone on the list has been marked as invited.'
  );

  const body = $('guest-rows');
  if (body) {
    body.innerHTML = rows
      .map((row) => {
        const status = row.status === 'pending' ? 'pending' : 'invited';
        const next = status === 'invited' ? 'pending' : 'invited';
        const extra = Array.isArray(row.numbers) && row.numbers.length > 1 ? `+${row.numbers.length - 1} more` : '';
        const added = row.addedAt ? `Added ${esc(formatDate(row.addedAt))}` : '';
        return `<tr>
          <td>
            <div class="guest-name">${esc(row.name || 'Guest')}</div>
            ${extra ? `<div class="guest-extra">${esc(extra)} number${row.numbers.length > 2 ? 's' : ''}</div>` : ''}
            ${added ? `<div class="guest-extra">${added}</div>` : ''}
          </td>
          <td>${esc(formatPhone(row))}</td>
          <td><span class="badge badge-${status}">${status === 'pending' ? 'Pending' : 'Invited'}</span></td>
          <td>
            <div class="row-actions">
              <button class="btn btn-quiet" type="button" data-action="status" data-phone="${esc(row.phone)}" data-next="${next}">
                ${next === 'invited' ? 'Mark invited' : 'Mark pending'}
              </button>
              <button class="btn btn-danger" type="button" data-action="remove" data-phone="${esc(row.phone)}">
                Remove
              </button>
            </div>
          </td>
        </tr>`;
      })
      .join('');
  }

  const empty = $('guest-empty');
  if (empty) empty.hidden = rows.length > 0;
}

/* --------------------------------- actions --------------------------------- */

async function saveDetails(event) {
  event.preventDefault();
  const button = $('details-submit');
  setText($('details-error'), '');
  setText($('details-saved'), '');

  const childName = $('details-child-name').value.trim();
  const venueName = $('details-venue-name').value.trim();
  const venueAddress = $('details-venue-address').value.trim();
  const turningRaw = $('details-turning').value.trim();
  const dateRaw = $('details-party-date').value;

  if (!childName) return setText($('details-error'), "Enter the birthday child's name.");
  if (!venueName) return setText($('details-error'), 'Enter the venue name.');
  if (!venueAddress) return setText($('details-error'), 'Enter the venue address.');
  if (!dateRaw) return setText($('details-error'), 'Pick the party date and time.');
  const date = new Date(dateRaw);
  if (Number.isNaN(date.getTime())) return setText($('details-error'), 'That party date is not valid.');

  const payload = {
    childName,
    turningAge: turningRaw ? Number(turningRaw) : null,
    partyDate: date.toISOString(),
    eventDescription: $('details-description').value.trim(),
    venueName,
    venueAddress,
    mapLink: $('details-map-link').value.trim(),
  };

  setBusy(button, true, 'Saving');
  try {
    const result = await api.dashboard.saveDetails(payload);
    applyPayload(result);
    setText($('details-saved'), 'Saved — the invitation is updated.');
    toast(result.message || 'Details saved.');
  } catch (err) {
    if (!handleAuthError(err)) setText($('details-error'), errorMessage(err, 'Could not save the details.'));
  } finally {
    setBusy(button, false);
  }
}

async function submitMedia(event) {
  event.preventDefault();
  if ($('drive-submit').disabled) return;
  await saveMedia();
}

async function addGuest(event) {
  event.preventDefault();
  const button = $('guest-submit');
  setText($('guest-error'), '');
  const phone = $('guest-phone').value.trim();
  const name = $('guest-name').value.trim();
  const status = $('guest-status').value;

  if (phone.replace(/\D/g, '').length < 8) {
    return setText($('guest-error'), 'Enter a full mobile number (at least 8 digits).');
  }

  setBusy(button, true, 'Adding');
  try {
    const result = await api.dashboard.addGuest({ name, phone, status });
    const rows = guestRows().filter((row) => row.phone !== result.guest.phone);
    rows.push(result.guest);
    renderGuests({ ...(result.guests || {}), rows });
    $('guest-name').value = '';
    $('guest-phone').value = '';
    $('guest-status').value = 'pending';
    toast(result.created ? `${result.guest.name} added to the guest list.` : `${result.guest.name} updated.`);
  } catch (err) {
    if (!handleAuthError(err)) setText($('guest-error'), errorMessage(err, 'Could not add that guest.'));
  } finally {
    setBusy(button, false);
  }
}

async function changeGuestStatus(phone, status, button) {
  setBusy(button, true, 'Saving');
  try {
    const result = await api.dashboard.setGuestStatus(phone, status);
    const rows = guestRows().map((row) => (row.phone === result.guest.phone ? result.guest : row));
    renderGuests({ ...(state.data && state.data.guests), rows });
    toast(`${result.guest.name} is now marked ${status}.`);
  } catch (err) {
    if (!handleAuthError(err)) toast(errorMessage(err, 'Could not update that guest.'), 'error');
  } finally {
    setBusy(button, false);
  }
}

async function removeGuest(phone, button) {
  const row = guestRows().find((guest) => guest.phone === phone);
  if (!window.confirm(`Remove ${row ? row.name : 'this guest'} from the guest list?`)) return;

  setBusy(button, true, 'Removing');
  try {
    await api.dashboard.removeGuest(phone);
    const rows = guestRows().filter((guest) => guest.phone !== phone);
    renderGuests({ ...(state.data && state.data.guests), rows });
    toast('Guest removed.');
  } catch (err) {
    if (!handleAuthError(err)) toast(errorMessage(err, 'Could not remove that guest.'), 'error');
  } finally {
    setBusy(button, false);
  }
}
/* -------------------------------- publish ---------------------------------- */

async function onPublishChange(event) {
  const toggle = event.target;
  const wanted = toggle.checked;
  const tenant = state.data && state.data.tenant;

  toggle.disabled = true;
  try {
    const result = await api.dashboard.setPublished(wanted);
    if (tenant) {
      tenant.published = result.published;
      if (result.url) tenant.url = result.url;
      if (result.previewUrl) tenant.previewUrl = result.previewUrl;
    }
    const dot = $('status-dot');
    if (dot) {
      dot.classList.toggle('is-live', Boolean(result.published && tenant && tenant.status === 'active'));
      dot.classList.toggle('is-off', !result.published);
      dot.classList.toggle('is-warn', Boolean(tenant && tenant.status !== 'active'));
    }
    setText($('status-text'), result.published ? 'Your site is live' : 'Your site is hidden');
    setText(
      $('publish-copy'),
      result.published
        ? 'Live — anyone with the link can open it and RSVP.'
        : 'Hidden — only Preview Site works until you publish.'
    );
    const preview = $('preview-link');
    if (preview && result.previewUrl) preview.href = result.previewUrl;
    toast(result.message || (result.published ? 'Your invitation is live.' : 'Your invitation is hidden.'));
  } catch (err) {
    toggle.checked = !wanted;
    if (!handleAuthError(err)) toast(errorMessage(err, 'Could not change the publish setting.'), 'error');
  } finally {
    toggle.disabled = Boolean(tenant && tenant.editable === false);
  }
}

async function changePassword(event) {
  event.preventDefault();
  const button = $('password-submit');
  setText($('password-error'), '');
  setText($('password-success'), '');

  const next = $('password-new').value;
  const confirm = $('password-confirm').value;
  if (next.length < 8) return setText($('password-error'), 'Use at least 8 characters.');
  if (next !== confirm) return setText($('password-error'), 'The two passwords do not match.');

  setBusy(button, true, 'Updating');
  try {
    const result = await api.dashboard.changePassword(next);
    $('password-new').value = '';
    $('password-confirm').value = '';
    setText($('password-success'), result.message || 'Password updated. Use it next time you sign in.');
    toast('Password updated.');
  } catch (err) {
    if (!handleAuthError(err)) setText($('password-error'), errorMessage(err, 'Could not change the password.'));
  } finally {
    setBusy(button, false);
  }
}

async function copySiteLink() {
  const tenant = state.data && state.data.tenant;
  const url = (tenant && tenant.url) || siteUrlForSlug();
  let copied = false;
  try {
    await navigator.clipboard.writeText(url);
    copied = true;
  } catch {
    const field = document.createElement('textarea');
    field.value = url;
    field.setAttribute('readonly', '');
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.appendChild(field);
    field.select();
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    field.remove();
  }
  if (copied) toast('Site link copied.');
  else toast(url, 'error');
}

/* ---------------------------------- tabs ----------------------------------- */

function setTab(tab, options) {
  const wanted = ['details', 'theme', 'domain', 'media', 'guests', 'admin', 'partners', 'shop'].includes(tab) ? tab : 'details';
  state.tab = wanted;

  document.querySelectorAll('.tab-btn[data-tab]').forEach((button) => {
    const active = button.dataset.tab === wanted;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('[data-panel]').forEach((panel) => {
    panel.hidden = panel.dataset.panel !== wanted;
  });

  // Fetch the folder preview only when the parent actually opens the tab.
  if (wanted === 'media' && state.data) loadMedia();
  if (wanted === 'domain' && state.data) loadDomain();
  if (wanted === 'partners' && state.data) loadPartners();
  if (wanted === 'shop' && state.data) loadMarketplace();

  if (!options || options.pushHash !== false) {
    const nextHash = `#${wanted}`;
    if (window.location.hash !== nextHash) {
      try {
        window.history.replaceState(null, '', nextHash);
      } catch {
        window.location.hash = wanted;
      }
    }
  }
}

/* -------------------------------- partners --------------------------------- */

async function loadPartners() {
  const body = $('partner-rows');
  const empty = $('partner-empty');
  if (!body) return;
  try {
    const data = await api.dashboard.getPartners();
    const rows = Array.isArray(data.partners) ? data.partners : [];
    body.innerHTML = rows
      .map((row) => {
        const active = row.status === 'active';
        return `<tr>
          <td>${esc(row.businessName || 'Partner')}</td>
          <td>${esc(row.contactName || '—')}</td>
          <td>${active ? 'Active' : 'Removed'}</td>
          <td>${active ? esc(formatDate(row.expiresAt)) : '—'}</td>
          <td style="text-align: right">
            ${
              active
                ? `<button class="btn btn-quiet btn-small" type="button" data-revoke-partner="${esc(
                    row.id
                  )}">Remove access</button>`
                : '—'
            }
          </td>
        </tr>`;
      })
      .join('');
    empty.hidden = rows.length > 0;
  } catch (err) {
    toast(errorMessage(err, 'Could not load partner access.'), 'error');
  }
}

async function revokePartner(partnerId, button) {
  if (!partnerId) return;
  if (!window.confirm('Remove this partner’s access? They will not be able to open your dashboard.')) return;
  setBusy(button, true, 'Removing…');
  try {
    const data = await api.dashboard.revokePartner(partnerId);
    toast(data.message || 'Partner access removed.');
    await loadPartners();
  } catch (err) {
    toast(errorMessage(err, 'Could not remove that partner.'), 'error');
    setBusy(button, false);
  }
}

/* -------------------------------- gift shop -------------------------------- */

async function loadMarketplace() {
  const summary = $('shop-summary');
  const vendorBox = $('shop-vendors');
  const featuredBox = $('shop-featured');
  const empty = $('shop-empty');
  const stateSelect = $('shop-state');
  const pincodeInput = $('shop-pincode');
  const locationNote = $('shop-location-note');
  if (!summary || !vendorBox || !featuredBox) return;
  const rupees = (value) =>
    `₹${Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
  const productCard = (product) => {
    const added = wishlist.has(product.id);
    return `<article class="card" style="padding:12px;display:flex;flex-direction:column;gap:8px">
      ${
        product.images && product.images[0]
          ? `<img src="${esc(product.images[0])}" alt="" loading="lazy" style="width:100%;aspect-ratio:1.2;object-fit:cover;border-radius:10px" />`
          : '<div style="aspect-ratio:1.2;border-radius:10px;background:#faf1e9;display:grid;place-items:center;font-size:2rem">🎁</div>'
      }
      <strong>${esc(product.name)}</strong>
      <span class="card-lede">${esc(product.vendorName || '')} · ${rupees(product.effectivePrice)}</span>
      <span class="budget-tag" style="align-self:flex-start">${esc(product.availabilityLabel || 'All India')}</span>
      ${
        product.returnGiftEligible
          ? '<span class="budget-tag" style="align-self:flex-start;background:#ecfdf5;color:#067647">Return-gift ready</span>'
          : ''
      }
      <button class="btn ${added ? 'btn-quiet' : 'btn-soft'} btn-small" type="button" data-marketplace-add="${esc(
        product.id
      )}" ${added ? 'disabled' : ''}>${added ? 'On the wishlist ✓' : 'Add to invitation wishlist'}</button>
    </article>`;
  };
  try {
    const data = await api.dashboard.getMarketplace({
      state: stateSelect ? stateSelect.value : '',
      pincode: pincodeInput ? pincodeInput.value.replace(/\D/g, '') : '',
    });
    if (stateSelect && stateSelect.options.length <= 1) {
      stateSelect.innerHTML = `<option value="">All states</option>${(data.states || [])
        .map((name) => `<option value="${esc(name)}">${esc(name)}</option>`)
        .join('')}`;
    }
    if (data.filters && data.filters.inferred) {
      if (stateSelect && !stateSelect.value) stateSelect.value = data.host.state || '';
      if (pincodeInput && !pincodeInput.value) pincodeInput.value = data.host.pincode || '';
    }
    const totals = data.totals || {};
    const host = data.host || {};
    const open = $('shop-open');
    if (open && data.storefrontUrl) open.href = data.storefrontUrl;
    if (locationNote) {
      locationNote.textContent = host.state || host.pincode
        ? `Showing gifts that deliver to ${[host.venueName, host.state, host.pincode]
            .filter(Boolean)
            .join(' · ')}. Change the state or PIN above to check another destination.`
        : 'Add a state or PIN code to see only the gifts that can be delivered there.';
    }
    const wishlist = new Set(data.wishlistProductIds || []);
    summary.innerHTML = `
      <span><strong>${Number(totals.vendors) || 0}</strong> vendor${Number(totals.vendors) === 1 ? '' : 's'}</span>
      <span><strong>${Number(totals.products) || 0}</strong> live gift${Number(totals.products) === 1 ? '' : 's'}</span>
      <span>Delivery: <strong>${esc(host.childName ? `${host.childName}'s party` : 'birthday host')}</strong>${
        host.venueName ? ` · ${esc(host.venueName)}` : ''
      }</span>`;
    const vendors = Array.isArray(data.vendors) ? data.vendors : [];
    vendorBox.innerHTML = vendors
      .map(
        (vendor) => `
          <div class="card" style="padding:14px">
            <div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start">
              <div>
                <strong>${esc(vendor.businessName)}</strong>
                <p class="card-lede" style="margin:4px 0 0">${esc(vendor.categoryLabel)} · ${Number(
                  vendor.productCount
                )} live gift${Number(vendor.productCount) === 1 ? '' : 's'}</p>
              </div>
              <a class="btn btn-quiet btn-small" href="${esc(
                data.storefrontUrl || '/gift-shop'
              )}&vendor=${encodeURIComponent(vendor.id)}" target="_blank" rel="noopener">Visit vendor ↗</a>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin-top:12px">
              ${(vendor.products || []).map(productCard).join('')}
            </div>
          </div>`
      )
      .join('');
    const featured = Array.isArray(data.featured) ? data.featured : [];
    featuredBox.innerHTML = featured.length
      ? `<div style="display:flex;justify-content:space-between;gap:12px;align-items:end">
           <div><h3 style="margin:6px 0 0">Marketplace picks</h3>
           <p class="card-lede" style="margin:2px 0 0">Add a product to the invitation wishlist, or open the shop to buy it directly.</p></div>
           <a class="btn btn-quiet btn-small" href="${esc(data.storefrontUrl || '/gift-shop')}" target="_blank" rel="noopener">Browse all ↗</a>
         </div>
         <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px">
           ${featured.map(productCard).join('')}
         </div>`
      : '';
    empty.hidden = vendors.length > 0 || featured.length > 0;
    empty.textContent = stateSelect?.value || pincodeInput?.value
      ? 'No gift can be delivered to that location yet. Try clearing the PIN or widening the state.'
      : 'No vendor has published a gift for the shop yet. Check back soon.';
  } catch (err) {
    summary.innerHTML = '<span>The gift shop could not be loaded.</span>';
    vendorBox.innerHTML = '';
    featuredBox.innerHTML = '';
    empty.hidden = true;
    toast(errorMessage(err, 'Could not load the gift shop.'), 'error');
  }
}

async function addMarketplaceGift(productId, button) {
  if (!productId) return;
  setBusy(button, true, 'Adding…');
  try {
    const result = await api.dashboard.addMarketplaceGift({ productId, totalWanted: 1 });
    toast(result.message || 'Added to the invitation wishlist.');
    await loadMarketplace();
  } catch (err) {
    toast(errorMessage(err, 'Could not add that gift to the wishlist.'), 'error');
    setBusy(button, false);
  }
}

/* -------------------------------- bootstrap -------------------------------- */

function wireEvents() {
  $('login-form').addEventListener('submit', doLogin);
  $('details-form').addEventListener('submit', saveDetails);
  const selectTheme = (event) => {
    const card = event.target.closest('.theme-card[data-theme]');
    if (!card) return;
    state.selectedTheme = card.dataset.theme;
    renderTheme(card.dataset.theme);
  };
  $('theme-grid').addEventListener('click', selectTheme);
  $('theme-global-grid')?.addEventListener('click', selectTheme);
  $('theme-submit').addEventListener('click', saveTheme);
  $('ai-theme-form')?.addEventListener('submit', generateAiTheme);
  $('ai-theme-confirm')?.addEventListener('click', confirmAiTheme);
  $('drive-form').addEventListener('submit', submitMedia);
  $('media-test').addEventListener('click', testMediaFolder);
  $('media-remove').addEventListener('click', removeMedia);
  const folderInput = $('drive-url');
  if (folderInput) {
    folderInput.addEventListener('input', () => {
      // A typed value must survive the slower GET that may still be in flight.
      state.media.dirtyFolder = true;
      setMediaFieldError('', '');
      syncMediaButtons();
    });
  }
  const introInput = $('media-intro-video');
  if (introInput) {
    introInput.addEventListener('input', () => {
      state.media.dirtyIntro = true;
      setMediaFieldError('', '');
      syncMediaButtons();
    });
  }
  $('guest-form').addEventListener('submit', addGuest);
  $('partners-refresh').addEventListener('click', loadPartners);
  $('partner-rows').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-revoke-partner]');
    if (button) revokePartner(button.dataset.revokePartner, button);
  });
  $('shop-refresh')?.addEventListener('click', loadMarketplace);
  $('shop-apply')?.addEventListener('click', () => {
    const pin = $('shop-pincode');
    if (pin) pin.value = pin.value.replace(/\D/g, '').slice(0, 6);
    loadMarketplace();
  });
  $('shop-clear-location')?.addEventListener('click', () => {
    if ($('shop-state')) $('shop-state').value = '';
    if ($('shop-pincode')) $('shop-pincode').value = '';
    loadMarketplace();
  });
  $('shop-pincode')?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    loadMarketplace();
  });
  ['shop-vendors', 'shop-featured'].forEach((id) => {
    $(id)?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-marketplace-add]');
      if (button) addMarketplaceGift(button.dataset.marketplaceAdd, button);
    });
  });
  $('password-form').addEventListener('submit', changePassword);
  $('publish-toggle').addEventListener('change', onPublishChange);

  $('copy-link').addEventListener('click', copySiteLink);
  $('logout').addEventListener('click', () => logout('Signed out.'));
  $('admin-logout').addEventListener('click', () => logout('Signed out of this device.'));

  document.querySelectorAll('.tab-btn[data-tab]').forEach((button) => {
    button.addEventListener('click', () => setTab(button.dataset.tab));
  });

  // Guest rows are rebuilt on every change, so actions are delegated.
  $('guest-rows').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const phone = button.dataset.phone;
    if (button.dataset.action === 'remove') removeGuest(phone, button);
    else if (button.dataset.action === 'status') changeGuestStatus(phone, button.dataset.next, button);
  });

  window.addEventListener('hashchange', () => {
    if (state.data) setTab(window.location.hash.slice(1), { pushHash: false });
  });
}

async function bootstrap() {
  wireEvents();

  // A one-time link is exchanged for an httpOnly cookie by the server before
  // this page runs. `login=expired` is the only clue the page needs.
  const params = new URLSearchParams(window.location.search);
  const loginFlag = params.get('login');
  showLogin(
    loginFlag === 'expired'
      ? 'That sign-in link has expired or was already used. Please sign in with your password.'
      : ''
  );
  if (loginFlag) {
    params.delete('login');
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  }

  const hadKey = Boolean(getAdminKey());
  const expiredMessage = 'That sign-in link has expired or was already used. Please sign in with your password.';
  try {
    // Always try once: the httpOnly cookie can sign us in even when
    // sessionStorage is empty (the checkout/email auto-login path).
    await loadTenant();
  } catch (err) {
    const fallbackMessage = loginFlag === 'expired' ? expiredMessage : hadKey ? undefined : '';
    if (!handleAuthError(err, fallbackMessage)) {
      showLogin(errorMessage(err, 'Could not load your dashboard. Please try again.'));
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
} else {
  bootstrap();
}

