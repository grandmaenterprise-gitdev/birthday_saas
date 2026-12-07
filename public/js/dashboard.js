// Parent console (`/admin`): a focused version of the admin page for the family
// that owns the site. The server resolves the one site from the phone/account
// session, so the page never names a slug; the legacy password form is still
// used on a slug-scoped page when a one-time link has expired.
import { api, ApiError, getAdminKey, setAdminKey, clearAdminKey } from './api.js';
import { COUNTRIES, TENANT_SLUG } from './config.js';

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
  elements: {
    loaded: false,
    loadedFor: '',
    data: null,
    activeId: '',
    busy: false,
    result: null,
    copyBlocks: {},
    cutout: {
      image: null,
      name: '',
      output: false,
    },
  },
  media: {
    loaded: false,
    loadedFor: '',
    view: null,
    busy: false,
    dirtyFolder: false,
    dirtyVideoFolder: false,
    dirtyIntro: false,
    // The folder pair the server last previewed successfully. Save stays
    // disabled until the fields still match this.
    confirmed: { folder: '', videoFolder: '', intro: '', preview: null },
    lastDialogError: '',
  },
  guestCountryTouched: false,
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

/**
 * Turns server/API wording into something a host can act on. Error codes,
 * stack-style text and internal names never reach the page.
 */
function friendlyError(err, fallback, context = '') {
  const raw = String(errorMessage(err, fallback) || '');
  if (/HTTP\s*\d+|request failed|status code|internal server|stack trace|ECONN|ENOTFOUND/i.test(raw)) {
    return fallback || 'Something went wrong on our side. Please try again in a moment.';
  }
  if (/video|play/i.test(`${context} ${raw}`)) {
    return 'We could not play that video. In Google Drive, share the video file with “Anyone with the link” as Viewer, then try again.';
  }
  if (/folder|drive|permission|forbidden|not found|access|unauthori[sz]ed|401|403|404/i.test(`${context} ${raw}`)) {
    return 'We could not open that folder. In Google Drive, right-click the folder → Share → General access → “Anyone with the link” → Viewer. Then paste the copied link and try again.';
  }
  if (/network|cannot reach|timed out|too long|offline|fetch/i.test(raw)) {
    return 'The connection took too long. Please check your internet and try again.';
  }
  return raw || fallback || 'Something went wrong. Please try again.';
}

function showMediaDialog(message, title) {
  const box = $('media-dialog');
  if (!box) {
    toast(message, 'error');
    return;
  }
  setText($('media-dialog-title'), title || 'We could not open that folder');
  setText(
    $('media-dialog-message'),
    message ||
      'In Google Drive, share the folder with “Anyone with the link” as Viewer, then paste the link again.'
  );
  box.hidden = false;
  const close = $('media-dialog-close');
  if (close) close.focus();
}

function closeMediaDialog() {
  const box = $('media-dialog');
  if (box) box.hidden = true;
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
  return TENANT_SLUG ? `${origin}/${encodeURIComponent(TENANT_SLUG)}` : `${origin}/`;
}

/** Keep the signed preview token, but always point at the public origin in the browser. */
function previewUrlForTenant(tenant) {
  const fallback = siteUrlForSlug();
  const raw = tenant && tenant.previewUrl;
  if (!raw) return fallback;
  try {
    const parsed = new URL(raw, window.location.origin);
    return `${window.location.origin}${parsed.pathname}${parsed.search}`;
  } catch {
    return fallback;
  }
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
    dirtyVideoFolder: false,
    dirtyIntro: false,
    confirmed: { folder: '', videoFolder: '', intro: '', preview: null },
    lastDialogError: '',
  };
  state.guestCountryTouched = false;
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
  if (state.elements.loadedFor && state.elements.loadedFor !== tenant.slug) {
    state.elements.activeId = '';
    state.elements.result = null;
    state.elements.copyBlocks = {};
    state.elements.cutout = { image: null, name: '', output: false };
    const workspace = $('ai-element-workspace');
    if (workspace) workspace.hidden = true;
  }
  const details = tenant.details || {};
  const media = state.data.media || null;
  // Always show the address the host is actually using. The API also returns a
  // URL, but that can carry an old PUBLIC_URL from an earlier deployment.
  const siteUrl = siteUrlForSlug();

  // Header + the links a parent shares.
  setText($('brand-title'), details.childName || 'Birthday dashboard');
  setText($('brand-sub'), `Parent dashboard${TENANT_SLUG ? ` · /${TENANT_SLUG}` : ''}`);
  ['site-link', 'login-site-link'].forEach((id) => {
    const link = $(id);
    if (link) link.href = siteUrl;
  });
  const preview = $('preview-link');
  if (preview) preview.href = previewUrlForTenant(tenant);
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
  loadAiElements().catch(() => {});
  loadDomain().catch(() => {});
  if (media) state.media.view = media;
  syncMediaButtons();
  fillGuestCountries();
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
  const videoFolder = $('drive-video-url');
  const intro = $('media-intro-video');
  const testButton = $('media-test');
  const saveButton = $('drive-submit');
  const removeButton = $('media-remove');
  if (!folder) return;

  const photoRaw = String(folder.value || '').trim();
  const videoRaw = String((videoFolder && videoFolder.value) || '').trim();
  const folderId = mediaFolderId(photoRaw);
  const videoFolderId = mediaFolderId(videoRaw);
  const introRaw = String((intro && intro.value) || '').trim();
  const introId = introRaw ? mediaFileId(introRaw) : '';
  const linksValid = (!photoRaw || Boolean(folderId)) && (!videoRaw || Boolean(videoFolderId)) && (!introRaw || Boolean(introId));
  const hasFolder = Boolean(folderId || videoFolderId);
  const confirmed = state.media.confirmed;
  const matches = Boolean(
    hasFolder &&
      confirmed.folder === folderId &&
      confirmed.videoFolder === videoFolderId &&
      confirmed.intro === introId
  );
  const busy = state.media.busy === true;

  if (testButton) testButton.disabled = busy || !hasFolder || !linksValid;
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
  const warning = String(preview.error || '').trim()
    ? friendlyError({ message: preview.error }, 'We could not open that folder.', 'drive folder')
    : '';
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
  const videoFolderInput = $('drive-video-url');
  const introInput = $('media-intro-video');
  const photoFolder = view.photoFolder || view.driveFolder || '';
  const videoFolder = view.videoFolder || '';
  if (folderInput && !state.media.dirtyFolder) folderInput.value = photoFolder;
  if (videoFolderInput && !state.media.dirtyVideoFolder) videoFolderInput.value = videoFolder;
  if (introInput && !state.media.dirtyIntro) introInput.value = view.introVideo || '';

  const current = $('drive-current');
  if (current) current.hidden = !photoFolder;
  const folderTitle = (preview && preview.photoFolderTitle) || 'Photo folder';
  setText($('drive-title'), folderTitle);
  setText(
    $('drive-folder'),
    view.photoFolderId || view.driveFolderId ? `Folder ID: ${view.photoFolderId || view.driveFolderId}` : ''
  );
  const open = $('drive-open');
  if (open) {
    open.href = photoFolder || '#';
    open.hidden = !photoFolder;
  }

  const videoCurrent = $('drive-video-current');
  if (videoCurrent) videoCurrent.hidden = !videoFolder;
  setText($('drive-video-folder'), view.videoFolderId ? `Folder ID: ${view.videoFolderId}` : '');
  const videoOpen = $('drive-video-open');
  if (videoOpen) {
    videoOpen.href = videoFolder || '#';
    videoOpen.hidden = !videoFolder;
  }

  renderMediaPreview(preview || null);
  const previewError = preview && preview.error
    ? friendlyError({ message: preview.error }, 'We could not open that folder.', 'drive folder')
    : '';
  if (previewError && state.media.lastDialogError !== previewError) {
    state.media.lastDialogError = previewError;
    showMediaDialog(previewError, 'We could not open your Drive folder');
  } else if (!previewError) {
    state.media.lastDialogError = '';
  }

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
    videoFolder: usable ? mediaFolderId($('drive-video-url') && $('drive-video-url').value) : '',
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
    const message = friendlyError(err, 'We could not load your media settings.', 'drive folder');
    setMediaStatus(message, 'error');
    showMediaDialog(message, 'We could not check your media');
    // Let reopening the tab retry, but leave the fields usable meanwhile.
    state.media.loaded = false;
    syncMediaButtons();
  }
}

async function testMediaFolder() {
  const folderInput = $('drive-url');
  const videoFolderInput = $('drive-video-url');
  const introInput = $('media-intro-video');
  const testButton = $('media-test');
  if (!folderInput) return;

  const folder = String(folderInput.value || '').trim();
  const videoFolder = String((videoFolderInput && videoFolderInput.value) || '').trim();
  const intro = String((introInput && introInput.value) || '').trim();
  setMediaFieldError('', '');

  if (!mediaFolderId(folder) && !mediaFolderId(videoFolder)) {
    const message = 'Paste at least one Google Drive folder link (drive.google.com/drive/folders/…).';
    setMediaFieldError(message);
    showMediaDialog(message, 'Add a folder link first');
    syncMediaButtons();
    return;
  }
  if (folder && !mediaFolderId(folder)) {
    const message = 'That photo folder link does not look right. In Google Drive, open the folder → Share → Copy link.';
    setMediaFieldError(message);
    showMediaDialog(message);
    syncMediaButtons();
    return;
  }
  if (videoFolder && !mediaFolderId(videoFolder)) {
    const message = 'That video folder link does not look right. In Google Drive, open the folder → Share → Copy link.';
    setMediaFieldError('', message);
    showMediaDialog(message);
    syncMediaButtons();
    return;
  }
  if (intro && !mediaFileId(intro)) {
    const message = 'That intro video link does not look like a Google Drive video. Open the video → Share → Copy link.';
    setMediaFieldError('', message);
    showMediaDialog(message, 'Check the intro video link');
    syncMediaButtons();
    return;
  }

  state.media.busy = true;
  setBusy(testButton, true, 'Checking…');
  syncMediaButtons();
  setMediaStatus('Asking Google Drive for the folder contents…', '');

  try {
    const result = await api.dashboard.testMedia({ photoFolder: folder, videoFolder, introVideo: intro });
    applyMediaPreviewResult(result.preview);
    if (result.warning) {
      const message = friendlyError({ message: result.warning }, 'That folder is not ready yet.', 'drive folder');
      setMediaStatus(message, 'error');
      showMediaDialog(message);
    } else {
      setMediaStatus('Looks good — Save Changes is now available.', 'ok');
    }
  } catch (err) {
    // Keep Save locked: a failed test must never let half-checked links through.
    // Hide the previous folder's preview too, so the error cannot sit next to
    // counts that belong to a different link.
    state.media.confirmed = { folder: '', videoFolder: '', intro: '', preview: null };
    renderMediaPreview(null);
    if (!handleAuthError(err)) {
      const message = friendlyError(err, 'We could not open that folder.', 'drive folder');
      setMediaFieldError(message, '');
      setMediaStatus(message, 'error');
      showMediaDialog(message);
    }
  } finally {
    state.media.busy = false;
    if (testButton) setBusy(testButton, false);
    syncMediaButtons();
  }
}

async function saveMedia() {
  const folder = String(($('drive-url') || {}).value || '').trim();
  const videoFolder = String(($('drive-video-url') || {}).value || '').trim();
  const intro = String(($('media-intro-video') || {}).value || '').trim();
  const saveButton = $('drive-submit');
  if (!folder && !videoFolder) return;

  setMediaFieldError('', '');
  state.media.busy = true;
  setBusy(saveButton, true, 'Saving…');
  syncMediaButtons();
  setMediaStatus('Saving your media…', '');

  try {
    const result = await api.dashboard.saveMedia({ photoFolder: folder, videoFolder, introVideo: intro });
    state.media.confirmed = {
      folder: mediaFolderId(folder),
      videoFolder: mediaFolderId(videoFolder),
      intro: mediaFileId(intro),
      preview: result.preview || null,
    };
    state.media.dirtyFolder = false;
    state.media.dirtyVideoFolder = false;
    state.media.dirtyIntro = false;
    renderMedia(result.media, result.preview);
    setMediaStatus(
      `${result.message || 'Media saved.'} Guests will see all of it on the invitation.`,
      'ok'
    );
    toast('Media saved');
  } catch (err) {
    if (!handleAuthError(err)) {
      const message = friendlyError(err, 'We could not save that folder.', 'drive folder');
      setMediaFieldError(message, '');
      setMediaStatus(message, 'error');
      showMediaDialog(message, 'We could not save your media');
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
    state.media.confirmed = { folder: '', videoFolder: '', intro: '', preview: null };
    state.media.dirtyFolder = false;
    state.media.dirtyVideoFolder = false;
    state.media.dirtyIntro = false;
    const folderInput = $('drive-url');
    const videoFolderInput = $('drive-video-url');
    const introInput = $('media-intro-video');
    if (folderInput) folderInput.value = '';
    if (videoFolderInput) videoFolderInput.value = '';
    if (introInput) introInput.value = '';
    renderMedia(result.media, null);
    setMediaFieldError('', '');
    setMediaStatus(result.message || 'Media removed — the invitation is back to its default photos.', 'ok');
    toast('Media removed');
    syncMediaButtons();
  } catch (err) {
    if (!handleAuthError(err)) {
      const message = friendlyError(err, 'We could not remove the media.', 'drive folder');
      setMediaStatus(message, 'error');
      showMediaDialog(message);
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
  const availablePresets = Array.isArray(state.data && state.data.themes)
    ? state.data.themes
    : THEME_IDS;
  const knownGlobal = state.globalThemes.some((row) => row.id === value);
  const known = availablePresets.includes(value) || knownGlobal;
  const wanted = known ? value : custom ? value : 'happy-cloud';
  state.selectedTheme = wanted;
  if (state.data && state.data.tenant) state.data.tenant.theme = value || wanted;

  document.querySelectorAll('.theme-card[data-theme]').forEach((card) => {
    if (THEME_IDS.includes(card.dataset.theme)) {
      card.hidden = !availablePresets.includes(card.dataset.theme);
    }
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

  const availablePresets = Array.isArray(state.data && state.data.themes)
    ? state.data.themes
    : THEME_IDS;
  if (!availablePresets.includes(theme) && !state.globalThemes.some((row) => row.id === theme)) {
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


/* ------------------------------- ai elements ------------------------------- */

const AI_ELEMENT_PROMPTS = {
  invitation: 'Describe the party vibe, the child and anything guests should know. We will shape it for each channel.',
  cutout: 'Describe the photo and the look you want. The cutout tools work in your browser below.',
  introVideo: 'Describe the story you want the teaser to tell, plus anything that must appear on screen.',
  menu: 'Tell us about the food style, allergies, must-have dishes or budget worries.',
  special: 'Describe the kind of moment you want guests to remember.',
  theme: 'Describe the world, colours and characters you want for the invitation.',
  background: 'Describe the backdrop mood, colours and whether it should feel light, dark or dreamy.',
  song: 'Tell us what the song should say about the birthday child.',
  status: 'Describe the moment you want to share and the tone of the post.',
  image: 'Describe the picture you want: colours, mood, the birthday child, cake, balloons or a favourite character world.',
  video: 'Describe the little movie you want guests to see: the story, mood and anything that must appear on screen.',
};

function aiElementById(id) {
  const data = state.elements.data;
  const rows = data && Array.isArray(data.elements) ? data.elements : [];
  return rows.find((row) => row.id === id) || null;
}

function aiElementsCount() {
  const rows = state.elements.data && Array.isArray(state.elements.data.elements) ? state.elements.data.elements : [];
  return rows.filter((row) => row.included).length;
}

async function loadAiElements(force = false) {
  const grid = $('ai-elements-grid');
  if (!grid) return;
  const slug = (state.tenant && state.tenant.slug) || '';
  if (!force && state.elements.loaded && state.elements.loadedFor === slug) return;
  try {
    const data = await api.dashboard.getAiElements();
    state.elements.loaded = true;
    state.elements.loadedFor = slug;
    state.elements.data = data;
    renderAiElements(data);
  } catch (err) {
    if (handleAuthError(err)) return;
    grid.innerHTML = '<p class="muted small" style="margin:0">AI Elements could not be loaded right now.</p>';
    setText($('ai-elements-note'), errorMessage(err, 'AI Elements could not be loaded right now.'));
  }
}

function renderAiElements(data) {
  state.elements.data = data;
  const grid = $('ai-elements-grid');
  const plan = data.plan;
  const hints = [];
  if (plan) hints.push(`${plan.name} plan`);
  if (data.mock) hints.push('demo mode until an AI key is configured');
  if (data.enabled === false) hints.push('AI is switched off by the platform');
  const rows = Array.isArray(data.elements) ? data.elements : [];
  setText(
    $('ai-elements-plan'),
    plan ? `${plan.name} · ${aiElementsCount()} of ${rows.length} included` : 'No plan selected'
  );
  const budget = data.budget;
  if (budget) {
    hints.push(`${Number(budget.requestsRemaining)} requests left today`);
    if (budget.tokenLimit > 0) hints.push(`${Number(budget.tokensRemaining)} tokens left this month`);
    hints.push(`${Number(budget.imagesRemaining)} pictures left`);
  }
  setText($('ai-elements-note'), hints.join(' · '));
  if (!grid) return;
  grid.innerHTML = rows
    .map((element) => {
      const active = state.elements.activeId === element.id;
      const badge = element.included
        ? element.remaining > 0
          ? 'Included'
          : 'Daily limit reached'
        : element.includedIn
          ? `In ${element.includedIn.name}`
          : 'Not in plan';
      const badgeClass = element.included ? (element.remaining > 0 ? '' : ' is-used') : ' is-locked';
      const lock = element.included ? '' : ' is-locked';
      return `<button class="ai-element-card${lock}${active ? ' is-active' : ''}" type="button" role="listitem" data-ai-element="${esc(
        element.id
      )}" aria-pressed="${active ? 'true' : 'false'}">
        <span class="ai-element-icon" aria-hidden="true">${esc(element.icon)}</span>
        <span>
          <strong>${esc(element.name)}</strong>
          <small>${esc(element.tagline)}</small>
          <span class="ai-element-badge${badgeClass}">${esc(badge)}</span>
        </span>
      </button>`;
    })
    .join('');
}

function elementStatus(message) {
  setText($('ai-element-status'), message || '');
}

function readElementOptions() {
  const options = {};
  document.querySelectorAll('#ai-element-fields [data-ai-field]').forEach((input) => {
    const name = input.dataset.aiField;
    if (!name) return;
    const value = String(input.value === undefined ? '' : input.value).trim();
    if (value) options[name] = value;
  });
  return options;
}

async function generateAiElement(event) {
  if (event) event.preventDefault();
  const id = state.elements.activeId;
  const element = aiElementById(id);
  if (!element || state.elements.busy) return;
  const button = $('ai-element-generate');
  const prompt = $('ai-element-prompt');
  const text = String((prompt && prompt.value) || '').trim();
  setText($('ai-element-error'), '');
  elementStatus('');
  if (!element.included) return;

  state.elements.busy = true;
  setBusy(button, true, 'Creating…');
  try {
    const result = await api.dashboard.generateAiElement(id, {
      prompt: text,
      options: readElementOptions(),
    });
    renderAiElementResult(id, result);
    const current = aiElementById(id);
    if (current) {
      current.latest = { id: result.id, createdAt: result.createdAt, title: result.title };
      current.usedToday = Number(current.usedToday || 0) + 1;
      current.remaining = Number(result.remaining || 0);
    }
    renderAiElements(state.elements.data);
    elementStatus(result.mock ? 'Demo output generated. Connect an AI key for live results.' : 'Generated.');
    toast(`${element.name} ready.`);
  } catch (err) {
    if (!handleAuthError(err)) setText($('ai-element-error'), errorMessage(err, `Could not create ${element.name}.`));
  } finally {
    state.elements.busy = false;
    setBusy(button, false);
    const current = aiElementById(id);
    if (button && current) button.disabled = Number(current.remaining || 0) <= 0;
  }
}

function copyBlock(title, text) {
  if (!text) return '';
  const key = `c${Object.keys(state.elements.copyBlocks).length + 1}`;
  state.elements.copyBlocks[key] = String(text);
  return `<div class="ai-result-block">
    <h5>${esc(title)} <button class="btn btn-quiet" type="button" data-ai-copy="${esc(key)}" style="padding:0.1rem 0.4rem;font-size:0.68rem">Copy</button></h5>
    <p>${esc(text)}</p>
  </div>`;
}

function listBlock(title, items) {
  const rows = Array.isArray(items) ? items.filter(Boolean) : [];
  if (!rows.length) return '';
  return `<div class="ai-result-block"><h5>${esc(title)}</h5><ul>${rows
    .map((item) => `<li>${esc(item)}</li>`)
    .join('')}</ul></div>`;
}

function chipsBlock(title, items) {
  const rows = Array.isArray(items) ? items.filter(Boolean) : [];
  if (!rows.length) return '';
  return `<div class="ai-result-block"><h5>${esc(title)}</h5><div class="ai-chip-row">${rows
    .map((item) => `<span class="ai-chip">${esc(item)}</span>`)
    .join('')}</div></div>`;
}

function renderAiElementResult(elementId, response) {
  const element = aiElementById(elementId);
  const content = response && response.content && typeof response.content === 'object' ? response.content : {};
  state.elements.result = { elementId, response, content };
  state.elements.copyBlocks = {};
  const box = $('ai-element-result');
  if (!box) return;

  const text = resultText(elementId, content);
  state.elements.copyBlocks.all = text;
  const title = response.title || (element && element.outputLabel) || 'AI Element';
  const source = response.mock ? 'Demo output' : response.providerLabel || response.provider || 'AI';
  let body = '';
  let extraAction = '';

  if (elementId === 'invitation') {
    body = [
      copyBlock('Headline', content.headline),
      copyBlock('WhatsApp message', content.whatsapp),
      copyBlock('Instagram caption', content.instagram),
      copyBlock('Facebook post', content.facebook),
      chipsBlock('Hashtags', content.hashtags),
      copyBlock('Visual direction', content.designNotes),
      copyBlock('Image prompt', content.imagePrompt),
    ].join('');
    extraAction = content.whatsapp
      ? `<button class="btn btn-quiet" type="button" data-ai-download-invite>Download invite card</button><a class="btn btn-quiet" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(
          content.whatsapp
        )}">Share on WhatsApp</a>`
      : '';
  } else if (elementId === 'image') {
    body = `<div class="ai-result-block"><h5>Your invitation picture</h5>
      ${
        content.imageUrl
          ? `<img src="${esc(content.imageUrl)}" alt="${esc(content.alt || 'AI invitation picture')}" style="width:100%;max-width:520px;border-radius:14px;border:1px solid var(--line);display:block" />`
          : '<p class="muted small">The picture file is missing.</p>'
      }
      ${copyBlock('Image prompt', content.prompt)}
    </div>`;
    extraAction = content.imageUrl
      ? `<a class="btn btn-quiet" href="${esc(content.imageUrl)}" download="${esc(
          content.downloadName || 'birthday-invitation'
        )}.${esc((content.mime || '').includes('svg') ? 'svg' : 'png')}">Download picture</a>`
      : '';
  } else if (elementId === 'video') {
    const scenes = (content.scenes || [])
      .map(
        (scene) => `<div class="ai-scene"><div class="ai-scene-time">${esc(scene.time || 'Scene')}</div>
          <div><strong>${esc(scene.title || '')}</strong>
          ${scene.caption ? `<p>${esc(scene.caption)}</p>` : ''}
          ${scene.visual ? `<p class="muted small">${esc(scene.visual)}</p>` : ''}</div></div>`
      )
      .join('');
    body = `<div class="ai-result-grid">${copyBlock('Music mood', content.musicMood)}${copyBlock(
      'Format',
      content.aspectRatio
    )}</div><div class="ai-result-block"><h5>Scenes</h5>${
      scenes || '<p class="muted small">No scenes returned.</p>'
    }</div>${copyBlock('Caption', content.caption)}`;
    extraAction = '<button class="btn btn-quiet" type="button" data-ai-download-video>Download reel (.webm)</button>';

  } else if (elementId === 'cutout') {
    body = [
      copyBlock('Art direction', content.artDirection),
      listBlock('Pose ideas', content.poses),
      listBlock('Backdrop ideas', content.backgrounds),
      chipsBlock('Export sizes', content.exportSizes),
      listBlock('Cutout tips', content.tips),
    ].join('');
  } else if (elementId === 'introVideo') {
    const scenes = (content.scenes || [])
      .map(
        (scene) => `<div class="ai-scene">
          <div class="ai-scene-time">${esc(scene.time || 'Scene')}</div>
          <div>
            <strong>${esc(scene.title || '')}</strong>
            ${scene.visual ? `<p>${esc(scene.visual)}</p>` : ''}
            ${scene.voiceover ? `<p><em>Voiceover: ${esc(scene.voiceover)}</em></p>` : ''}
          </div>
        </div>`
      )
      .join('');
    body = `<div class="ai-result-grid">
      ${copyBlock('Logline', content.logline)}
      ${copyBlock('Music mood', content.musicMood)}
      ${copyBlock('Format', content.aspectRatio)}
    </div>
    <div class="ai-result-block"><h5>Scenes</h5>${scenes || '<p class="muted small">No scenes returned.</p>'}</div>
    ${copyBlock('Caption', content.caption)}`;
  } else if (elementId === 'menu') {
    body = `<div class="ai-result-grid">
      ${listBlock('Snacks', content.snacks)}
      ${listBlock('Mains', content.mains)}
      ${listBlock('Desserts', content.desserts)}
      ${listBlock('Drinks', content.drinks)}
    </div>
    ${listBlock('Serving notes', content.notes)}
    ${copyBlock('Budget tip', content.budgetTip)}`;
  } else if (elementId === 'special') {
    body = [
      copyBlock('The idea', content.idea),
      listBlock('How it works', content.howItWorks),
      `<div class="ai-result-grid">${copyBlock('Timing', content.timing)}${copyBlock(
        'Budget',
        content.budget
      )}</div>`,
      copyBlock('Wow factor', content.wowFactor),
    ].join('');
  } else if (elementId === 'background') {
    const colors = content.colors || {};
    body = `<div class="ai-background-preview" id="ai-background-preview"></div>
      <p class="ai-background-caption">${esc(content.description || '')}</p>
      <div class="ai-chip-row">
        ${['primary', 'secondary', 'background', 'text']
          .filter((key) => colors[key])
          .map(
            (key) =>
              `<span class="ai-chip"><span style="display:inline-block;width:0.65rem;height:0.65rem;border-radius:50%;background:${esc(
                colors[key]
              )};margin-right:0.25rem"></span>${esc(key)} ${esc(colors[key])}</span>`
          )
          .join('')}
      </div>
      ${copyBlock('CSS', content.css)}`;
  } else if (elementId === 'song') {
    const verses = (content.lyrics || [])
      .map((verse) => `<div class="ai-result-block"><h5>${esc(verse.section || 'Verse')}</h5><p>${esc(
        (verse.lines || []).join('\n')
      )}</p></div>`)
      .join('');
    body = `<div class="ai-result-grid">${copyBlock('Style', content.style)}${copyBlock(
      'Tempo',
      `${content.tempo} BPM`
    )}</div>${verses}${copyBlock('Sing-along line', content.singAlong)}`;
    extraAction = '<button class="btn btn-quiet" type="button" data-ai-play-tune>▶ Play melody</button><button class="btn btn-quiet" type="button" data-ai-download-song>Download .wav</button>';
  } else if (elementId === 'status') {
    body = [
      copyBlock('WhatsApp status', content.status),
      copyBlock('Story caption', content.caption),
      chipsBlock('Hashtags', content.hashtags),
      copyBlock('Image idea', content.imageIdea),
      copyBlock('Best time to post', content.bestTime),
    ].join('');
    extraAction = content.status
      ? `<a class="btn btn-quiet" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(
          content.status
        )}">Share on WhatsApp</a>`
      : '';
  } else {
    body = [
      copyBlock('Summary', content.summary),
      ...(content.sections || []).map((section) =>
        copyBlock(section.heading || 'Section', section.body)
      ),
      listBlock('Checklist', content.checklist),
    ].join('');
  }

  box.innerHTML = `<div class="ai-result-head">
    <div>
      <h4>${esc(title)}</h4>
      <p>${esc(source)}${response.createdAt ? ` · ${esc(formatDate(response.createdAt) || '')}` : ''}</p>
    </div>
    <div class="ai-result-actions">
      ${extraAction}
      <button class="btn btn-quiet" type="button" data-ai-copy="all">Copy all</button>
      <button class="btn btn-quiet" type="button" data-ai-download>Download .txt</button>
    </div>
  </div>${body}`;
  box.hidden = false;

  const preview = $('ai-background-preview');
  if (preview && content.css) {
    try {
      preview.style.cssText = content.css;
    } catch {
      preview.style.background = '#fff7fb';
    }
  }
}

function resultText(elementId, content) {
  const lines = [];
  const add = (label, value) => {
    if (Array.isArray(value)) {
      if (value.length) lines.push(`${label}:\n- ${value.join('\n- ')}`);
    } else if (value) {
      lines.push(`${label}:\n${value}`);
    }
  };
  if (elementId === 'invitation') {
    add('Headline', content.headline);
    add('WhatsApp', content.whatsapp);
    add('Instagram', content.instagram);
    add('Facebook', content.facebook);
    add('Hashtags', content.hashtags);
    add('Design notes', content.designNotes);
    add('Image prompt', content.imagePrompt);
  } else if (elementId === 'image') {
    add('Title', content.title);
    add('Picture', content.imageUrl);
    add('Prompt', content.prompt);
    add('Alt text', content.alt);
  } else if (elementId === 'video') {
    add('Title', content.title);
    add('Music', content.musicMood);
    add('Aspect ratio', content.aspectRatio);
    (content.scenes || []).forEach((scene) => {
      lines.push(`${scene.time || 'Scene'} — ${scene.title || ''}\n${scene.caption || ''}\n${scene.visual || ''}`);
    });
    add('Caption', content.caption);
  } else if (elementId === 'cutout') {
    add('Subject', content.subject);
    add('Art direction', content.artDirection);
    add('Poses', content.poses);
    add('Backgrounds', content.backgrounds);
    add('Export sizes', content.exportSizes);
    add('Tips', content.tips);
  } else if (elementId === 'introVideo') {
    add('Title', content.title);
    add('Logline', content.logline);
    add('Music', content.musicMood);
    add('Aspect ratio', content.aspectRatio);
    (content.scenes || []).forEach((scene) => {
      lines.push(`${scene.time || 'Scene'} — ${scene.title || ''}\nVisual: ${scene.visual || ''}\nVoiceover: ${scene.voiceover || ''}`);
    });
    add('Caption', content.caption);
  } else if (elementId === 'menu') {
    add('Menu', content.menuName);
    add('Theme', content.theme);
    add('Snacks', content.snacks);
    add('Mains', content.mains);
    add('Desserts', content.desserts);
    add('Drinks', content.drinks);
    add('Notes', content.notes);
    add('Budget tip', content.budgetTip);
  } else if (elementId === 'special') {
    add('Title', content.title);
    add('Idea', content.idea);
    add('How it works', content.howItWorks);
    add('Timing', content.timing);
    add('Budget', content.budget);
    add('Wow factor', content.wowFactor);
  } else if (elementId === 'background') {
    add('Name', content.name);
    add('Description', content.description);
    add('Pattern', content.pattern);
    add('CSS', content.css);
  } else if (elementId === 'song') {
    add('Title', content.title);
    add('Style', content.style);
    add('Tempo', `${content.tempo} BPM`);
    (content.lyrics || []).forEach((verse) => {
      lines.push(`${verse.section || 'Verse'}:\n${(verse.lines || []).join('\n')}`);
    });
    add('Sing-along', content.singAlong);
  } else if (elementId === 'status') {
    add('Status', content.status);
    add('Caption', content.caption);
    add('Hashtags', content.hashtags);
    add('Image idea', content.imageIdea);
    add('Best time', content.bestTime);
  } else {
    add('Title', content.title);
    add('Summary', content.summary);
    (content.sections || []).forEach((section) => add(section.heading || 'Section', section.body));
    add('Checklist', content.checklist);
  }
  return lines.join('\n\n');
}

function resetElementResult() {
  state.elements.result = null;
  state.elements.copyBlocks = {};
  const result = $('ai-element-result');
  if (result) {
    result.hidden = true;
    result.innerHTML = '';
  }
}

function openAiElement(elementId) {
  const element = aiElementById(elementId);
  if (!element) return;
  state.elements.activeId = elementId;
  state.elements.result = null;
  state.elements.copyBlocks = {};
  renderAiElements(state.elements.data);

  const workspace = $('ai-element-workspace');
  if (workspace) workspace.hidden = false;
  setText($('ai-element-icon'), element.icon || '✨');
  setText($('ai-element-title'), element.name);
  setText($('ai-element-subtitle'), element.description);
  setText($('ai-element-error'), '');
  elementStatus('');

  const locked = $('ai-element-locked');
  const form = $('ai-element-form');
  const cutout = $('ai-cutout-panel');
  const result = $('ai-element-result');
  if (result) result.hidden = true;
  if (cutout) cutout.hidden = true;

  if (!element.included) {
    if (locked) locked.hidden = false;
    if (form) form.hidden = true;
    setText($('ai-element-locked-title'), `${element.name} is not included in your plan.`);
    setText(
      $('ai-element-locked-copy'),
      element.includedIn
        ? `Upgrade to ${element.includedIn.name} to unlock it. Everything else on this page stays available.`
        : 'This element is not available on your current plan.'
    );
    const upgrade = $('ai-element-upgrade');
    if (upgrade) upgrade.hidden = false;
    return;
  }

  if (locked) locked.hidden = true;
  if (elementId === 'theme') {
    if (form) form.hidden = true;
    const themeResult = $('ai-element-result');
    if (themeResult) {
      themeResult.hidden = false;
      const planName = (state.elements.data.plan && state.elements.data.plan.name) || 'current';
      themeResult.innerHTML = `<div class="ai-upgrade-box" style="border-color:#e9b9cb;background:#fff7fb">
        <strong>AI Themes is part of your ${esc(planName)} plan.</strong>
        <p>The theme studio asks for one prompt, generates a reviewed theme and keeps your payment history attached.</p>
        <button class="btn btn-primary" type="button" data-ai-open-theme>Open AI theme studio</button>
      </div>`;
    }
    return;
  }

  if (form) form.hidden = false;
  const generateButton = $('ai-element-generate');
  if (generateButton) generateButton.disabled = Number(element.remaining || 0) <= 0 || element.budgetBlocked;
  if (Number(element.remaining || 0) <= 0) {
    elementStatus('Daily limit reached for this element. Please try again tomorrow.');
  } else if (element.budgetBlocked) {
    elementStatus('Your AI budget is used up. Buy a top-up from the Plan tab or ask the platform team.');
  }
  const prompt = $('ai-element-prompt');
  if (prompt) {
    prompt.value = '';
    prompt.placeholder = AI_ELEMENT_PROMPTS[elementId] || 'Tell the AI what you want to create…';
  }
  setText($('ai-element-prompt-label'), `${element.name} details`);
  const themeOpen = $('ai-element-theme-open');
  if (themeOpen) themeOpen.hidden = true;
  renderElementFields(element);
  if (elementId === 'cutout' && cutout) cutout.hidden = false;
  if (workspace && workspace.scrollIntoView) workspace.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function closeAiElement() {
  state.elements.activeId = '';
  state.elements.result = null;
  const workspace = $('ai-element-workspace');
  if (workspace) workspace.hidden = true;
  renderAiElements(state.elements.data || { elements: [] });
}

function renderElementFields(element) {
  const wrap = $('ai-element-fields');
  if (!wrap) return;
  const fields = Array.isArray(element.fields) ? element.fields : [];
  if (!fields.length) {
    wrap.innerHTML = '';
    return;
  }
  wrap.innerHTML = fields
    .map((field) => {
      const id = `ai-field-${String(field.name || '').replace(/[^a-z0-9_-]/gi, '')}`;
      if (field.type === 'select') {
        const options = Array.isArray(field.options) ? field.options : [];
        return `<label class="field" for="${esc(id)}">
          <span>${esc(field.label || field.name)}</span>
          <select id="${esc(id)}" data-ai-field="${esc(field.name)}">
            ${options
              .map(
                (option) =>
                  `<option value="${esc(option)}" ${
                    String(option) === String(field.defaultValue) ? 'selected' : ''
                  }>${esc(option)}</option>`
              )
              .join('')}
          </select>
        </label>`;
      }
      if (field.type === 'number') {
        return `<label class="field" for="${esc(id)}">
          <span>${esc(field.label || field.name)}</span>
          <input id="${esc(id)}" data-ai-field="${esc(field.name)}" type="number"
            ${field.min !== undefined ? `min="${Number(field.min)}"` : ''}
            ${field.max !== undefined ? `max="${Number(field.max)}"` : ''}
            value="${Number(field.defaultValue) || 0}" />
        </label>`;
      }
      return `<label class="field" for="${esc(id)}">
        <span>${esc(field.label || field.name)}</span>
        <input id="${esc(id)}" data-ai-field="${esc(field.name)}" type="text"
          maxlength="${Number(field.maxlength) || 80}"
          ${field.placeholder ? `placeholder="${esc(field.placeholder)}"` : ''} />
      </label>`;
    })
    .join('');
}


async function copyTextToClipboard(text, successMessage) {
  const value = String(text || '');
  try {
    await navigator.clipboard.writeText(value);
    toast(successMessage || 'Copied.');
  } catch {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand('copy');
      toast(successMessage || 'Copied.');
    } catch {
      toast('Could not copy on this browser.', 'error');
    }
    area.remove();
  }
}

function downloadTextFile(name, text) {
  const blob = new Blob([String(text || '')], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function noteFrequency(note) {
  const match = /^([A-G])([#b]?)([0-4])$/i.exec(String(note || ''));
  if (!match) return 0;
  const semitones = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  let value = semitones[match[1].toUpperCase()];
  if (value === undefined) return 0;
  if (match[2] === '#') value += 1;
  if (match[2] === 'b') value -= 1;
  const midi = 12 * (Number(match[3]) + 1) + value;
  return 440 * 2 ** ((midi - 69) / 12);
}

function playTune(melody, tempo) {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) {
    toast('This browser cannot play the melody preview.', 'error');
    return;
  }
  const notes = (Array.isArray(melody) ? melody : []).map(noteFrequency).filter(Boolean).slice(0, 24);
  if (!notes.length) return;
  const ctx = new AudioContextClass();
  const beat = 60 / Math.max(55, Math.min(180, Number(tempo) || 100));
  const now = ctx.currentTime + 0.05;
  notes.forEach((frequency, index) => {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = index % 4 === 0 ? 'triangle' : 'sine';
    oscillator.frequency.value = frequency;
    const start = now + index * beat;
    const end = start + beat * 0.82;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.12, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, end);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(start);
    oscillator.stop(end + 0.02);
  });
  setTimeout(() => ctx.close().catch(() => {}), (notes.length * beat + 1) * 1000);
}

function openAiThemeStudioFromElement() {
  const box = $('ai-theme-box');
  const reveal = () => {
    if (box && !box.hidden) {
      box.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const prompt = $('ai-theme-prompt');
      if (prompt) prompt.focus({ preventScroll: true });
      return true;
    }
    return false;
  };
  if (reveal()) return;
  loadAiTheme()
    .catch(() => {})
    .then(() => {
      if (!reveal()) toast('AI Themes is not included in this plan.', 'error');
    });
}

function loadCutoutFile(file) {
  if (!file) return;
  if (!/^image\//i.test(file.type || '')) {
    setText($('ai-cutout-status'), 'Choose a PNG, JPEG or WebP photo.');
    return;
  }
  if (file.size > 18 * 1024 * 1024) {
    setText($('ai-cutout-status'), 'That image is too large. Please use a file under 18 MB.');
    return;
  }
  const image = new Image();
  const url = URL.createObjectURL(file);
  image.onload = () => {
    state.elements.cutout.image = image;
    state.elements.cutout.name = file.name || 'birthday-cutout';
    state.elements.cutout.output = false;
    const canvas = $('ai-cutout-canvas');
    const empty = $('ai-cutout-empty');
    if (canvas) {
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.hidden = false;
    }
    if (empty) empty.hidden = true;
    drawCutoutSource();
    const download = $('ai-cutout-download');
    if (download) download.hidden = true;
    setText($('ai-cutout-status'), 'Photo loaded. Adjust the tolerance and remove the background.');
    URL.revokeObjectURL(url);
  };
  image.onerror = () => {
    URL.revokeObjectURL(url);
    setText($('ai-cutout-status'), 'That photo could not be opened. Try a different file.');
  };
  image.src = url;
}

function drawCutoutSource() {
  const image = state.elements.cutout.image;
  const canvas = $('ai-cutout-canvas');
  if (!image || !canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0);
}

function removeCutoutBackground() {
  const canvas = $('ai-cutout-canvas');
  const image = state.elements.cutout.image;
  if (!canvas || !image) {
    setText($('ai-cutout-status'), 'Choose a photo first.');
    return;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  const maxSide = 1800;
  const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  let data;
  try {
    data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    setText($('ai-cutout-status'), 'This image is protected. Save it locally and try again.');
    return;
  }
  const pixels = data.data;
  const width = data.width;
  const height = data.height;
  let red = 0;
  let green = 0;
  let blue = 0;
  let samples = 0;
  const sample = (x, y) => {
    const index = (y * width + x) * 4;
    if (pixels[index + 3] < 20) return;
    red += pixels[index];
    green += pixels[index + 1];
    blue += pixels[index + 2];
    samples += 1;
  };
  const step = Math.max(1, Math.round(Math.min(width, height) / 80));
  for (let x = 0; x < width; x += step) {
    for (let y = 0; y < 4; y += 1) {
      sample(x, y);
      sample(x, height - 1 - y);
    }
  }
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < 4; x += 1) {
      sample(x, y);
      sample(width - 1 - x, y);
    }
  }
  if (!samples) {
    setText($('ai-cutout-status'), 'The image looks empty. Try another photo.');
    return;
  }
  const bg = { r: red / samples, g: green / samples, b: blue / samples };
  const tolerance = Number(($('ai-cutout-tolerance') || {}).value) || 42;
  const threshold = Math.max(18, (tolerance / 100) * 230);
  const soft = threshold * 0.7;
  for (let index = 0; index < pixels.length; index += 4) {
    const distance = Math.hypot(pixels[index] - bg.r, pixels[index + 1] - bg.g, pixels[index + 2] - bg.b);
    if (distance <= soft) {
      pixels[index + 3] = 0;
    } else if (distance < threshold) {
      pixels[index + 3] = Math.round(((distance - soft) / (threshold - soft)) * 255);
    }
  }
  ctx.putImageData(data, 0, 0);
  state.elements.cutout.output = true;
  const download = $('ai-cutout-download');
  if (download) download.hidden = false;
  setText($('ai-cutout-status'), 'Background removed. Check the edges, then download the transparent PNG.');
}

function downloadCutout() {
  const canvas = $('ai-cutout-canvas');
  if (!canvas || !state.elements.cutout.output) {
    setText($('ai-cutout-status'), 'Remove the background first.');
    return;
  }
  const raw = String(state.elements.cutout.name || 'birthday-cutout').replace(/\.[a-z0-9]+$/i, '');
  const anchor = document.createElement('a');
  anchor.href = canvas.toDataURL('image/png');
  anchor.download = `${raw || 'birthday-cutout'}-cutout.png`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  toast('Cutout PNG downloaded.');
}

/* ----------------------------- custom domain ----------------------------- */

function safeCanvasHex(value, fallback) {
  const raw = String(value || '');
  return /^#[0-9a-f]{6}$/i.test(raw) ? raw : fallback;
}

function wrapCanvasText(ctx, text, maxWidth) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  words.forEach((word) => {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  });
  if (line) lines.push(line);
  return lines;
}

function downloadInvitationCard(content) {
  const colors = content && content.colors ? content.colors : {};
  const primary = safeCanvasHex(colors.primary, '#ff6b9d');
  const secondary = safeCanvasHex(colors.secondary, '#7a5af8');
  const details = (state.data && state.data.tenant && state.data.tenant.details) || {};
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    toast('This browser cannot render the invitation card.', 'error');
    return;
  }

  const gradient = ctx.createLinearGradient(0, 0, 1080, 1350);
  gradient.addColorStop(0, primary);
  gradient.addColorStop(0.58, secondary);
  gradient.addColorStop(1, '#2a1a30');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const seed = String(content.headline || details.childName || 'birthday')
    .split('')
    .reduce((sum, char) => sum + char.charCodeAt(0), 0);
  for (let index = 0; index < 70; index += 1) {
    const x = (seed * (index + 3) * 37) % 1080;
    const y = (seed * (index + 7) * 61) % 1350;
    const radius = 3 + ((seed + index * 13) % 8);
    ctx.globalAlpha = 0.12 + ((index % 5) * 0.04);
    ctx.fillStyle = index % 2 ? '#ffffff' : '#ffe8a3';
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  const cardX = 100;
  const cardY = 150;
  const cardW = 880;
  const cardH = 1050;
  ctx.save();
  ctx.shadowColor = 'rgba(20, 8, 25, 0.32)';
  ctx.shadowBlur = 36;
  ctx.shadowOffsetY = 18;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(cardX, cardY, cardW, cardH, 42) : ctx.rect(cardX, cardY, cardW, cardH);
  ctx.fill();
  ctx.restore();

  ctx.textAlign = 'center';
  ctx.fillStyle = secondary;
  ctx.font = '700 24px Poppins, Segoe UI, sans-serif';
  ctx.fillText('YOU ARE INVITED', 540, cardY + 92);

  ctx.fillStyle = '#2a1a30';
  ctx.font = '800 58px Poppins, Segoe UI, sans-serif';
  const headlineLines = wrapCanvasText(ctx, content.headline || `${details.childName || 'Our little star'} is celebrating`, 720).slice(0, 3);
  headlineLines.forEach((line, index) => {
    ctx.fillText(line, 540, cardY + 190 + index * 70);
  });

  const message = [content.whatsapp || content.instagram || ''].join(' ').replace(/\s+/g, ' ').trim();
  if (message) {
    ctx.fillStyle = '#5b4a63';
    ctx.font = '400 27px Poppins, Segoe UI, sans-serif';
    wrapCanvasText(ctx, message, 690)
      .slice(0, 6)
      .forEach((line, index) => {
        ctx.fillText(line, 540, cardY + 435 + index * 40);
      });
  }

  const dateValue = details.partyDate ? formatDate(details.partyDate) : '';
  ctx.fillStyle = primary;
  ctx.font = '700 30px Poppins, Segoe UI, sans-serif';
  if (dateValue) ctx.fillText(dateValue, 540, cardY + 760);
  ctx.fillStyle = '#2a1a30';
  ctx.font = '600 28px Poppins, Segoe UI, sans-serif';
  if (details.venueName) ctx.fillText(details.venueName, 540, cardY + 810);
  ctx.fillStyle = '#6b5a75';
  ctx.font = '400 23px Poppins, Segoe UI, sans-serif';
  if (details.venueAddress) {
    wrapCanvasText(ctx, details.venueAddress, 660)
      .slice(0, 2)
      .forEach((line, index) => ctx.fillText(line, 540, cardY + 855 + index * 30));
  }

  ctx.fillStyle = '#2a1a30';
  ctx.font = '800 26px Poppins, Segoe UI, sans-serif';
  const names = (details.kids || []).map((kid) => kid.name).filter(Boolean);
  ctx.fillText(names.length ? names.join(' · ') : details.childName || '', 540, cardY + 955);

  const anchor = document.createElement('a');
  anchor.href = canvas.toDataURL('image/png');
  anchor.download = `${String(details.childName || 'birthday').replace(/[^a-z0-9]+/gi, '-')}-invitation.png`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  toast('Invitation card downloaded.');
}

function writeWav(buffer) {
  const channels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const frames = buffer.length;
  const bytes = 44 + frames * channels * 2;
  const view = new DataView(new ArrayBuffer(bytes));
  const writeString = (offset, text) => {
    for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index));
  };
  writeString(0, 'RIFF');
  view.setUint32(4, bytes - 8, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, frames * channels * 2, true);
  let offset = 44;
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      const sample = Math.max(-1, Math.min(1, buffer.getChannelData(channel)[frame]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([view], { type: 'audio/wav' });
}

async function downloadStoryboardVideo(content) {
  if (typeof MediaRecorder === 'undefined' || typeof HTMLCanvasElement === 'undefined') {
    throw new Error('This browser cannot export a video. Try Chrome or Edge.');
  }
  const ratio = String(content.aspectRatio || '9:16');
  const [width, height] =
    ratio === '16:9'
      ? [1280, 720]
      : ratio === '1:1'
        ? [1000, 1000]
        : ratio === '4:5'
          ? [900, 1125]
          : [720, 1280];
  const scenes = Array.isArray(content.scenes) ? content.scenes.filter(Boolean) : [];
  if (!scenes.length) throw new Error('There are no scenes to render.');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx || typeof canvas.captureStream !== 'function') {
    throw new Error('This browser cannot render a canvas video.');
  }
  const stream = canvas.captureStream(30);
  const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((type) =>
    MediaRecorder.isTypeSupported ? MediaRecorder.isTypeSupported(type) : true
  );
  if (!mime) throw new Error('This browser cannot record WebM video.');
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 2800000 });
  const chunks = [];
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size) chunks.push(event.data);
  };
  const stopped = new Promise((resolve) => {
    recorder.onstop = resolve;
  });
  recorder.start(250);

  const palette = ['#ff6b9d', '#7a5af8', '#0f9d8f', '#f59f00'];
  const sceneMs = 1600;
  const started = performance.now();
  await new Promise((resolve) => {
    const draw = (now) => {
      const elapsed = now - started;
      const index = Math.min(scenes.length - 1, Math.floor(elapsed / sceneMs));
      const scene = scenes[index];
      const local = (elapsed % sceneMs) / sceneMs;
      const gradient = ctx.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, palette[index % palette.length]);
      gradient.addColorStop(1, '#2a1a30');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, width, height);
      ctx.globalAlpha = 0.18 + local * 0.18;
      for (let i = 0; i < 28; i += 1) {
        ctx.beginPath();
        ctx.fillStyle = i % 2 ? '#ffffff' : '#ffd166';
        ctx.arc(((i * 137 + index * 43) % width), ((i * 89 + index * 31) % height), 3 + (i % 5), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#fff7fb';
      ctx.textAlign = 'center';
      ctx.font = `800 ${Math.round(width * 0.07)}px Poppins, Segoe UI, sans-serif`;
      const titleLines = wrapCanvasText(ctx, scene.title || content.title || 'Birthday party', width * 0.78).slice(0, 3);
      titleLines.forEach((line, lineIndex) => {
        ctx.fillText(line, width / 2, height * 0.42 + lineIndex * width * 0.085);
      });
      ctx.font = `500 ${Math.round(width * 0.038)}px Poppins, Segoe UI, sans-serif`;
      const caption = scene.caption || scene.visual || '';
      wrapCanvasText(ctx, caption, width * 0.74)
        .slice(0, 4)
        .forEach((line, lineIndex) => {
          ctx.fillText(line, width / 2, height * 0.57 + lineIndex * width * 0.052);
        });
      ctx.font = `700 ${Math.round(width * 0.03)}px Poppins, Segoe UI, sans-serif`;
      ctx.fillStyle = '#ffd166';
      ctx.fillText(scene.time || `Scene ${index + 1}`, width / 2, height * 0.24);
      if (elapsed < scenes.length * sceneMs) requestAnimationFrame(draw);
      else resolve();
    };
    requestAnimationFrame(draw);
  });
  recorder.stop();
  await stopped;
  stream.getTracks().forEach((track) => track.stop());
  const blob = new Blob(chunks, { type: 'video/webm' });
  if (!blob.size) throw new Error('The video came back empty.');
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const name = String(content.title || 'birthday-reel')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  anchor.href = url;
  anchor.download = `${name || 'birthday-reel'}.webm`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
  toast('Party reel downloaded.');
}


async function downloadSongWav(content) {
  const OfflineContext = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineContext) {
    toast('This browser cannot render the song preview.', 'error');
    return;
  }
  const notes = (content && Array.isArray(content.melody) ? content.melody : [])
    .map(noteFrequency)
    .filter(Boolean)
    .slice(0, 24);
  if (!notes.length) return;
  const tempo = Math.max(55, Math.min(180, Number(content.tempo) || 100));
  const beat = 60 / tempo;
  const sampleRate = 22050;
  const duration = notes.length * beat + 1;
  const ctx = new OfflineContext(1, Math.ceil(sampleRate * duration), sampleRate);
  notes.forEach((frequency, index) => {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = index % 4 === 0 ? 'triangle' : 'sine';
    oscillator.frequency.value = frequency;
    const start = index * beat;
    const end = start + beat * 0.82;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.14, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, end);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(start);
    oscillator.stop(end + 0.02);
  });
  const rendered = await ctx.startRendering();
  const blob = writeWav(rendered);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${String(content.title || 'birthday-song').replace(/[^a-z0-9]+/gi, '-')}.wav`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Song melody downloaded.');
}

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
  const rupees = (value) =>
    `₹${Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
  const currentPrice = Number(plan.price) || 0;
  const currentCompareAt = Number(plan.compareAtPrice) > currentPrice ? Number(plan.compareAtPrice) : 0;
  setText($('admin-plan'), plan.name || plan.id || 'Birthday site');
  setText($('admin-plan-price-now'), currentPrice > 0 ? rupees(currentPrice) : 'Free');
  const wasNode = $('admin-plan-price-was');
  if (wasNode) {
    wasNode.hidden = !currentCompareAt;
    wasNode.textContent = currentCompareAt ? rupees(currentCompareAt) : '';
  }
  const offerNode = $('admin-plan-offer');
  if (offerNode) {
    const discountPercent = currentCompareAt
      ? Math.max(1, Math.round(((currentCompareAt - currentPrice) / currentCompareAt) * 100))
      : 0;
    offerNode.hidden = !currentCompareAt;
    offerNode.textContent = currentCompareAt
      ? plan.offerLabel || `${discountPercent}% off · save ${rupees(currentCompareAt - currentPrice)}`
      : '';
  }
  setText($('admin-status'), STATUS_LABELS[tenant.status] || tenant.status || 'Active');
  setText($('admin-expiry'), tenant.expiryDate ? formatDate(tenant.expiryDate) : 'No expiry');
  const link = $('admin-site-link');
  if (link) {
    link.href = siteUrl;
    link.textContent = siteUrl.replace(/^https?:\/\//, '');
  }

  const plans = Array.isArray(state.data && state.data.plans) ? state.data.plans : [];
  const select = $('plan-request-plan');
  if (select) {
    const options = plans.length
      ? plans
      : [{ id: plan.id || '', name: plan.name || 'Current plan', durationDays: 30 }];
    select.innerHTML = options
      .map((row) => {
        const current = String(row.id || '') === String(plan.id || '');
        const days = Number(row.durationDays) > 0 ? ` · ${Number(row.durationDays)} days` : '';
        const price = Number(row.price) || 0;
        const compareAt = Number(row.compareAtPrice) > price ? Number(row.compareAtPrice) : 0;
        const pricing = price > 0 ? ` · ${rupees(price)}${compareAt ? ` (was ${rupees(compareAt)})` : ''}` : '';
        return `<option value="${esc(row.id || '')}" ${current ? 'selected' : ''}>${esc(
          row.name || row.id || 'Plan'
        )}${esc(days)}${esc(pricing)}</option>`;
      })
      .join('');
  }
  syncPlanRequestFields();
  loadAddons().catch(() => {});
}

function addonKindLabel(kind) {
  return (
    {
      days: 'extra days',
      ai_tokens: 'AI tokens',
      ai_requests: 'AI daily requests',
      ai_images: 'AI picture credits',
      ai_element: 'AI Element access',
    }[kind] || kind
  );
}

async function loadAddons() {
  const list = $('addon-list');
  if (!list) return;
  setText($('addon-error'), '');
  try {
    const data = await api.dashboard.getAddons();
    const rows = Array.isArray(data.addons) ? data.addons : [];
    const credits = data.credits || {};
    const creditLine =
      credits.tokens || credits.requests || credits.images
        ? `<div class="alert blue">Active top-up credits: ${Number(credits.tokens) || 0} tokens · ${
            Number(credits.requests) || 0
          } requests · ${Number(credits.images) || 0} pictures.</div>`
        : '';
    list.innerHTML =
      creditLine +
      (rows.length
        ? rows
            .map(
              (addon) => `<div class="theme-card-body" style="border:1px solid var(--line);border-radius:14px;padding:0.8rem 0.9rem;background:var(--card)">
                <div class="flex flex-wrap" style="gap:8px;align-items:center;justify-content:space-between">
                  <div>
                    <strong>${esc(addon.name)}</strong>
                    <div class="small muted">${esc(addon.description || '')}</div>
                    <div class="small">${esc(addonKindLabel(addon.kind))} · ${Number(addon.amount) || 0}${
                      addon.price > 0 ? ` · ₹${Number(addon.price).toLocaleString('en-IN')}` : ' · Free'
                    }</div>
                  </div>
                  <button class="btn btn-primary btn-small" type="button" data-addon-buy="${esc(addon.id)}">${
                    addon.price > 0 ? 'Buy top-up' : 'Add top-up'
                  }</button>
                </div>
              </div>`
            )
            .join('')
        : '<p class="muted small" style="margin:0">No top-ups are available on this plan right now.</p>');
  } catch (err) {
    if (handleAuthError(err)) return;
    list.innerHTML = '<p class="muted small" style="margin:0">Top-ups could not be loaded.</p>';
  }
}

async function buyAddon(id, button) {
  setText($('addon-error'), '');
  setText($('addon-result'), '');
  setBusy(button, true, 'Starting…');
  try {
    const result = await api.dashboard.purchaseAddon(id);
    if (result.paymentRequired) {
      if (result.checkoutUrl) window.open(result.checkoutUrl, '_blank', 'noopener');
      setText(
        $('addon-result'),
        result.checkoutUrl
          ? `Complete the payment in the new tab, then press “Check payment” below.`
          : result.message || 'Complete the payment, then check it again.'
      );
      const list = $('addon-list');
      if (list && result.orderId) {
        list.insertAdjacentHTML(
          'beforeend',
          `<div class="form-actions"><button class="btn btn-quiet btn-small" type="button" data-addon-confirm="${esc(
            result.orderId
          )}">Check payment</button></div>`
        );
      }
      return;
    }
    setText($('addon-result'), result.message || 'Top-up added.');
    toast('Top-up added.', 'success');
    await loadAddons();
    await loadAiElements(true).catch(() => {});
  } catch (err) {
    if (!handleAuthError(err)) {
      setText($('addon-error'), friendlyError(err, 'Could not start that top-up.'));
    }
  } finally {
    setBusy(button, false);
  }
}

async function confirmAddon(orderId, button) {
  setText($('addon-error'), '');
  setBusy(button, true, 'Checking…');
  try {
    const result = await api.dashboard.confirmAddon(orderId);
    if (result.pending) {
      setText($('addon-result'), result.message || 'The payment has not reached us yet.');
      return;
    }
    setText($('addon-result'), result.message || 'Top-up active.');
    toast('Top-up active.', 'success');
    await loadAddons();
    await loadAiElements(true).catch(() => {});
  } catch (err) {
    if (!handleAuthError(err)) {
      setText($('addon-error'), friendlyError(err, 'Could not check that payment.'));
    }
  } finally {
    setBusy(button, false);
  }
}

function syncPlanRequestFields() {
  const type = ($('plan-request-type') || {}).value || 'change';
  const field = $('plan-request-periods-field');
  if (field) field.hidden = type !== 'extend';
}

async function submitPlanRequest(event) {
  event.preventDefault();
  const button = $('plan-request-submit');
  setText($('plan-request-error'), '');
  setText($('plan-request-result'), '');
  const requestType = ($('plan-request-type') || {}).value || 'change';
  const planId = ($('plan-request-plan') || {}).value || '';
  const periods = Number(($('plan-request-periods') || {}).value || 1);
  const note = String(($('plan-request-note') || {}).value || '').trim();

  if (!planId) {
    setText($('plan-request-error'), 'Choose the plan you would like.');
    return;
  }

  setBusy(button, true, 'Sending…');
  try {
    const result = await api.dashboard.requestPlan({
      requestType,
      planId,
      periods: requestType === 'extend' ? periods : 1,
      note,
    });
    setText(
      $('plan-request-result'),
      result.message ||
        `Request sent${result.reference ? ` (reference ${result.reference})` : ''}. The team will contact you.`
    );
    toast('Plan request sent.');
  } catch (err) {
    if (!handleAuthError(err)) {
      setText($('plan-request-error'), friendlyError(err, 'Could not send the plan request.'));
    }
  } finally {
    setBusy(button, false);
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

function fillGuestCountries() {
  const select = $('guest-cc');
  if (!select) return;
  if (!select.options.length) {
    select.innerHTML = COUNTRIES.map(
      (country) =>
        `<option value="${esc(country.dial)}">${esc(`${country.flag} ${country.name} (${country.dial})`)}</option>`
    ).join('');
  }
  select.value = '+91';
}

/** Best dial code for what the host typed: full international or a 10-digit local number. */
function detectedDialCode(value) {
  const raw = String(value || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '+91';
  if (/^\+/.test(raw) || digits.length > 10) {
    const candidates = COUNTRIES.map((country) => country.dial.replace(/\D/g, '')).sort(
      (a, b) => b.length - a.length
    );
    const match = candidates.find((code) => digits.startsWith(code) && digits.length - code.length >= 4);
    if (match) return `+${match}`;
  }
  if (digits.length === 10 || (digits.length === 11 && digits.startsWith('0'))) return '+91';
  return '';
}

function syncDetectedCountryCode() {
  if (state.guestCountryTouched) return;
  const select = $('guest-cc');
  const phone = $('guest-phone');
  if (!select || !phone) return;
  const code = detectedDialCode(phone.value);
  if (code) select.value = code;
}

async function addGuest(event) {
  event.preventDefault();
  const button = $('guest-submit');
  setText($('guest-error'), '');
  const phone = $('guest-phone').value.trim();
  const countryCode = ($('guest-cc') || {}).value || '';
  const name = $('guest-name').value.trim();
  const status = $('guest-status').value;

  if (phone.replace(/\D/g, '').length < 8) {
    return setText($('guest-error'), 'Enter a full mobile number (at least 8 digits).');
  }

  setBusy(button, true, 'Adding');
  try {
    const result = await api.dashboard.addGuest({ name, phone, countryCode, status });
    const rows = guestRows().filter((row) => row.phone !== result.guest.phone);
    rows.push(result.guest);
    renderGuests({ ...(result.guests || {}), rows });
    $('guest-name').value = '';
    $('guest-phone').value = '';
    $('guest-status').value = 'pending';
    state.guestCountryTouched = false;
    fillGuestCountries();
    toast(result.created ? `${result.guest.name} added to the guest list.` : `${result.guest.name} updated.`);
  } catch (err) {
    if (!handleAuthError(err)) {
      setText($('guest-error'), friendlyError(err, 'Could not add that guest.', 'phone number'));
    }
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
  const url = siteUrlForSlug();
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
  if (wanted === 'theme' && state.data) loadAiElements();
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
      purpose: 'return-gift',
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
      <span><strong>${Number(totals.products) || 0}</strong> return-gift option${
        Number(totals.products) === 1 ? '' : 's'
      }</span>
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
                )} return-gift option${Number(vendor.productCount) === 1 ? '' : 's'}</p>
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
           <div><h3 style="margin:6px 0 0">Return-gift picks</h3>
           <p class="card-lede" style="margin:2px 0 0">Bulk-friendly gifts for school packs and party giveaways, delivered to the host.</p></div>
           <a class="btn btn-quiet btn-small" href="${esc(data.storefrontUrl || '/gift-shop')}" target="_blank" rel="noopener">Browse all ↗</a>
         </div>
         <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px">
           ${featured.map(productCard).join('')}
         </div>`
      : '';
    empty.hidden = vendors.length > 0 || featured.length > 0;
    empty.textContent = stateSelect?.value || pincodeInput?.value
      ? 'No return gift can be delivered to that location yet. Try clearing the PIN or widening the state.'
      : 'No vendor has published a return gift yet. Check back soon.';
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
  const videoFolderInput = $('drive-video-url');
  if (videoFolderInput) {
    videoFolderInput.addEventListener('input', () => {
      state.media.dirtyVideoFolder = true;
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
  $('media-dialog-close')?.addEventListener('click', closeMediaDialog);
  $('media-dialog')?.addEventListener('click', (event) => {
    if (event.target === $('media-dialog')) closeMediaDialog();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && $('media-dialog') && !$('media-dialog').hidden) closeMediaDialog();
  });

  $('guest-phone')?.addEventListener('input', syncDetectedCountryCode);
  $('guest-cc')?.addEventListener('change', () => {
    state.guestCountryTouched = true;
  });
  $('guest-form').addEventListener('submit', addGuest);
  $('plan-request-form')?.addEventListener('submit', submitPlanRequest);
  $('plan-request-type')?.addEventListener('change', syncPlanRequestFields);
  $('addon-list')?.addEventListener('click', (event) => {
    const buy = event.target.closest('[data-addon-buy]');
    if (buy) {
      buyAddon(buy.dataset.addonBuy, buy);
      return;
    }
    const confirm = event.target.closest('[data-addon-confirm]');
    if (confirm) confirmAddon(confirm.dataset.addonConfirm, confirm);
  });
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

  $('ai-elements-grid')?.addEventListener('click', (event) => {
    const card = event.target.closest('[data-ai-element]');
    if (card) openAiElement(card.dataset.aiElement);
  });
  $('ai-element-close')?.addEventListener('click', closeAiElement);
  $('ai-element-form')?.addEventListener('submit', generateAiElement);
  $('ai-element-result')?.addEventListener('click', (event) => {
    const copy = event.target.closest('[data-ai-copy]');
    if (copy) {
      const key = copy.dataset.aiCopy;
      copyTextToClipboard(state.elements.copyBlocks[key] || '', 'Copied.');
      return;
    }
    if (event.target.closest('[data-ai-download]')) {
      const active = state.elements.activeId || 'ai-element';
      downloadTextFile(`${active}-${new Date().toISOString().slice(0, 10)}.txt`, state.elements.copyBlocks.all || '');
      return;
    }
    if (event.target.closest('[data-ai-download-invite]')) {
      const result = state.elements.result;
      if (result && result.content) downloadInvitationCard(result.content);
      return;
    }
    if (event.target.closest('[data-ai-play-tune]')) {
      const result = state.elements.result;
      if (result && result.content) playTune(result.content.melody, result.content.tempo);
      return;
    }
    if (event.target.closest('[data-ai-download-song]')) {
      const result = state.elements.result;
      if (result && result.content) {
        downloadSongWav(result.content).catch(() => toast('Could not render the song file.', 'error'));
      }
      return;
    }
    if (event.target.closest('[data-ai-download-video]')) {
      const result = state.elements.result;
      if (result && result.content) {
        downloadStoryboardVideo(result.content).catch((err) =>
          toast(err.message || 'Could not render the video.', 'error')
        );
      }
      return;
    }
    if (event.target.closest('[data-ai-open-theme]')) openAiThemeStudioFromElement();
  });
  $('ai-element-theme-open')?.addEventListener('click', openAiThemeStudioFromElement);
  $('ai-cutout-file')?.addEventListener('change', (event) => {
    const file = event.target.files && event.target.files[0];
    loadCutoutFile(file);
  });
  $('ai-cutout-run')?.addEventListener('click', removeCutoutBackground);
  $('ai-cutout-download')?.addEventListener('click', downloadCutout);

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

