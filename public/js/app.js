// Controller for the public invitation page.
import {
  api,
  ApiError,
  setDemoMode,
  getToken,
  setToken,
  clearToken,
  getStoredGuest,
  storeGuest,
  clearGuest,
  getShareToken,
  setShareToken,
  clearShareToken,
  getStoredShare,
  storeShare,
  clearShare,
} from './api.js';
import {
  KIDS,
  KID_ORDER,
  DEFAULT_CONFIG,
  THEME_DEFAULTS,
  themeVars,
  themeFontLink,
  RSVP_DEFAULTS,
  kidsForInvite,
  listKidNames,
  kidEmojis,
  DEMO_GUEST,
  SECTION_KEYS,
  SHARE_PARAM,
  TENANT,
  applyKidProfiles,
  normalizeChoiceOptions,
  fillTemplate,
  parseDriveId,
  driveImageUrl,
  driveImageFallback,
  isVideoItem,
  driveVideoSrc,
  backgroundVideoSrc,
  driveVideoEmbed,
  driveVideoPoster,
  driveAudioSrc,
  driveFileLink,
  splitGuestPhone,
  COUNTRIES,
} from './config.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const on = (target, type, handler, options) => {
  if (target) target.addEventListener(type, handler, options);
};

const prefersReducedMotion = () =>
  Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

const state = {
  config: { ...DEFAULT_CONFIG, venue: { ...DEFAULT_CONFIG.venue } },
  media: [],
  injectedMedia: { configured: false, photos: [], videos: [], introVideo: '', error: '' },
  guest: null,
  kids: KID_ORDER.slice(),
  // Task 14E: which persona slots this tenant's children occupy, plus any names
  // beyond the three cards the design ships with.
  visibleKids: KID_ORDER.slice(),
  extraKidNames: [],
  gifts: [],
  rsvp: null,
  rsvpSettings: { ...RSVP_DEFAULTS },
  // Head count / plate split the host put on this invite (RSVP form starting values).
  rsvpDefaults: null,
  // A relative can open the invitation through a share link: same page, read-only,
  // always "as the guest the link belongs to".
  readOnly: false,
  // The owner's signed preview (draft publishing flow or "Preview site") shows the
  // real page without an OTP, but never pretends to be a guest who can reply.
  preview: false,
  share: {
    active: false, // this browser session came from a share link
    token: '', // the link token the session was opened with
    depth: 0, // how many times that link was passed on
    maxReshares: 0, // the host's limit
    canReshare: false,
    link: null, // a link this browser can hand out (own link / a pass-on link)
    links: [],
    views: 0,
    hops: 0,
    settings: null, // filled from /api/config or the share payload
  },
  demo: false,
  demoEnabled: false,
  sms: {
    mode: 'fast2sms',
    firebase: null,
    otp: { paused: false, exhausted: false, requestable: false, fallback: true, fallbackAfter: 1, login: 'both' },
  },
  // The "texts are not arriving" fallback: a one-time code shown on this screen.
  screen: { code: '', ready: false, failed: 0, after: 1 },
  firebase: { auth: null, sdk: null, confirmation: null, verifier: null, sendId: '' },
  clips: [],
  clipIndex: 0,
  clipScrollTimer: 0,
  photos: [],
  // The album lightbox: `items` is what the arrows walk through right now.
  gallery: { items: [], index: 0 },
  bg: { items: [], index: 0, timer: 0 },
};

/* --------------------------------- helpers -------------------------------- */

function text(node, value) {
  if (node) node.textContent = value === undefined || value === null ? '' : String(value);
}

function show(node) {
  if (node) node.hidden = false;
}

function hide(node) {
  if (node) node.hidden = true;
}

function el(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined && content !== null) node.textContent = content;
  return node;
}

function failMessage(err) {
  if (err instanceof ApiError) return err.message;
  return (err && err.message) || 'Something went wrong. Please try again.';
}

let toastSeq = 0;

function showToast(message, type = 'info', timeout = 4600) {
  const host = $('#toasts');
  if (!host) return;
  toastSeq += 1;
  const toast = el('div', `toast${type === 'error' ? ' is-error' : type === 'success' ? ' is-success' : ''}`);
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
  toast.dataset.id = String(toastSeq);
  const icon = type === 'error' ? '⚠️' : type === 'success' ? '✅' : '🎈';
  toast.append(el('span', '', icon), el('span', '', message));
  host.append(toast);
  window.setTimeout(() => {
    toast.classList.add('is-leaving');
    window.setTimeout(() => toast.remove(), 260);
  }, timeout);
}

function setBusy(button, busy, busyLabel) {
  if (!button) return;
  if (busy) {
    if (!button.dataset.label) button.dataset.label = button.textContent.trim();
    button.disabled = true;
    button.textContent = '';
    button.append(el('span', 'spinner'), document.createTextNode(` ${busyLabel || 'Working…'}`));
  } else {
    button.disabled = false;
    button.textContent = button.dataset.label || 'Continue';
  }
}

function showBootError(message) {
  const box = $('#boot-error');
  if (!box) return;
  box.textContent = message;
  box.hidden = false;
}

/* -------------------------------- countdown -------------------------------- */

let countdownTimer = 0;

function startCountdown(partyIso) {
  const target = new Date(partyIso).getTime();
  const days = $('#cd-days');
  const hours = $('#cd-hours');
  const minutes = $('#cd-minutes');
  const seconds = $('#cd-seconds');
  const label = $('#countdown-label');
  const pad = (value) => String(value).padStart(2, '0');

  if (countdownTimer) window.clearInterval(countdownTimer);

  const tick = () => {
    const diff = target - Date.now();
    if (!Number.isFinite(target)) {
      text(label, 'The date will be announced soon.');
      return;
    }
    if (diff <= 0) {
      text(days, '00');
      text(hours, '00');
      text(minutes, '00');
      text(seconds, '00');
      text(label, 'The party is happening — see you there! 🎉');
      window.clearInterval(countdownTimer);
      countdownTimer = 0;
      return;
    }
    const total = Math.floor(diff / 1000);
    text(days, String(Math.floor(total / 86400)));
    text(hours, pad(Math.floor((total % 86400) / 3600)));
    text(minutes, pad(Math.floor((total % 3600) / 60)));
    text(seconds, pad(total % 60));
  };

  tick();
  countdownTimer = window.setInterval(tick, 1000);
}

/* ---------------------------------- reveal -------------------------------- */

let revealObserver = null;

function observeReveal(node) {
  if (!node) return;
  if (!revealObserver) {
    node.classList.add('is-visible');
    return;
  }
  revealObserver.observe(node);
}

function initReveal() {
  const items = $$('.reveal');
  if (!('IntersectionObserver' in window)) {
    items.forEach((node) => node.classList.add('is-visible'));
    return;
  }
  revealObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        revealObserver.unobserve(entry.target);
      });
    },
    { rootMargin: '0px 0px -8% 0px', threshold: 0.12 }
  );
  items.forEach((node) => revealObserver.observe(node));
}

/* --------------------------------- confetti -------------------------------- */

const confetti = { canvas: null, ctx: null, pieces: [], frame: 0, reduced: false };

function initConfetti() {
  confetti.canvas = $('#confetti');
  if (!confetti.canvas) return;
  confetti.ctx = confetti.canvas.getContext('2d');
  confetti.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const resize = () => {
    if (!confetti.canvas) return;
    confetti.canvas.width = window.innerWidth;
    confetti.canvas.height = window.innerHeight;
  };
  resize();
  on(window, 'resize', resize);
}

function burstConfetti(count = 90) {
  if (!confetti.ctx || confetti.reduced) return;
  const { canvas } = confetti;
  const colours = ['#e9407b', '#7a5af8', '#0f9d8f', '#ffc93c', '#ff9dc0'];
  for (let i = 0; i < count; i += 1) {
    confetti.pieces.push({
      x: canvas.width / 2 + (Math.random() - 0.5) * canvas.width * 0.6,
      y: canvas.height * 0.3 + (Math.random() - 0.5) * 80,
      vx: (Math.random() - 0.5) * 9,
      vy: -Math.random() * 9 - 3,
      size: 5 + Math.random() * 7,
      colour: colours[i % colours.length],
      spin: (Math.random() - 0.5) * 0.3,
      angle: Math.random() * Math.PI,
      life: 1,
    });
  }
  if (!confetti.frame) confetti.frame = window.requestAnimationFrame(drawConfetti);
}

function drawConfetti() {
  const { ctx, canvas } = confetti;
  if (!ctx || !canvas) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  confetti.pieces = confetti.pieces.filter((piece) => piece.life > 0 && piece.y < canvas.height + 40);
  confetti.pieces.forEach((piece) => {
    piece.vy += 0.22;
    piece.x += piece.vx;
    piece.y += piece.vy;
    piece.angle += piece.spin;
    piece.life -= 0.004;
    ctx.save();
    ctx.globalAlpha = Math.max(0, piece.life);
    ctx.translate(piece.x, piece.y);
    ctx.rotate(piece.angle);
    ctx.fillStyle = piece.colour;
    ctx.fillRect(-piece.size / 2, -piece.size / 2, piece.size, piece.size * 0.6);
    ctx.restore();
  });

  if (confetti.pieces.length) {
    confetti.frame = window.requestAnimationFrame(drawConfetti);
  } else {
    confetti.frame = 0;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
}
/* ----------------------------------- music --------------------------------- */

const NOTE_FREQ = {
  G4: 392.0,
  A4: 440.0,
  B4: 493.88,
  C5: 523.25,
  D5: 587.33,
  E5: 659.25,
  F5: 698.46,
  G5: 783.99,
};

// "Happy Birthday to You" — [note, beats]; null is a rest.
const MELODY = [
  ['G4', 0.5], ['G4', 0.25], ['A4', 0.75], ['G4', 0.75], ['C5', 0.75], ['B4', 1.5],
  ['G4', 0.5], ['G4', 0.25], ['A4', 0.75], ['G4', 0.75], ['D5', 0.75], ['C5', 1.5],
  ['G4', 0.5], ['G4', 0.25], ['G5', 0.75], ['E5', 0.75], ['C5', 0.75], ['B4', 0.75], ['A4', 1.5],
  ['F5', 0.5], ['F5', 0.25], ['E5', 0.75], ['C5', 0.75], ['D5', 0.75], ['C5', 1.75],
  [null, 1],
];

const music = {
  ctx: null,
  gain: null,
  timer: 0,
  playing: false,
  audio: null,
  tracks: [],
  index: 0,
  volume: 0.5,
  loop: true,
};

/** Plays the admin-uploaded track (Drive or direct URL). */
function startTrack(index, { silent = false, advance = false } = {}) {
  const audio = music.audio || $('#music-audio');
  if (!audio || !music.tracks.length) return false;
  if (advance && music.tracks.length <= 1) {
    stopMusic();
    syncMusicButton();
    return false;
  }

  music.audio = audio;
  const total = music.tracks.length;
  const next = ((index % total) + total) % total;
  const track = music.tracks[next];
  music.index = next;

  const src = driveAudioSrc(track);
  if (audio.dataset.src !== src) {
    audio.dataset.src = src;
    audio.src = src;
  }
  audio.loop = music.loop;
  audio.volume = music.volume;
  music.playing = true;

  const played = audio.play();
  if (played && typeof played.catch === 'function') {
    played.catch(() => {
      music.playing = false;
      syncMusicButton();
      if (!silent) showToast('Tap 🎵 to start the music - the browser blocked autoplay.', 'info');
    });
  }
  syncMusicButton();
  return true;
}

function startMusic(options = {}) {
  if (music.tracks.length) return startTrack(music.index, options);

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    if (!options.silent) showToast('This browser cannot play the birthday tune.', 'error');
    return false;
  }
  if (!music.ctx) {
    music.ctx = new AudioCtx();
    music.gain = music.ctx.createGain();
    music.gain.gain.value = 0.17;
    music.gain.connect(music.ctx.destination);
  }
  if (music.ctx.state === 'suspended') music.ctx.resume();
  music.playing = true;
  scheduleMelody();
  return true;
}

function stopMusic() {
  music.playing = false;
  if (music.timer) {
    window.clearTimeout(music.timer);
    music.timer = 0;
  }
  if (music.audio) music.audio.pause();
  if (music.ctx) {
    const ctx = music.ctx;
    music.ctx = null;
    music.gain = null;
    ctx.close().catch(() => {});
  }
}

function syncMusicButton() {
  const button = $('#music-toggle');
  if (!button) return;
  const current = music.tracks[music.index];
  const name = current ? current.title || 'background music' : '';
  const label = `${music.playing ? 'Pause' : 'Play'} ${name || 'birthday music'}`;
  button.classList.toggle('is-playing', music.playing);
  button.setAttribute('aria-pressed', music.playing ? 'true' : 'false');
  button.setAttribute('aria-label', label);
  button.title = label;
  button.textContent = music.playing ? '🔊' : '🎵';
}

function toggleMusic() {
  if (music.playing) stopMusic();
  else startMusic();
  syncMusicButton();
}

/** Applies the admin's music settings (tracks, volume, loop, on/off). */
function applyMusicSettings(config) {
  const conf = config || {};
  music.tracks = Array.isArray(conf.tracks)
    ? conf.tracks.filter((track) => track && (track.driveId || driveAudioSrc(track)))
    : [];
  music.volume = typeof conf.volume === 'number' ? Math.min(1, Math.max(0, conf.volume)) : 0.5;
  music.loop = conf.loop !== false;
  music.index = 0;

  const button = $('#music-toggle');
  if (button) button.hidden = conf.enabled === false;

  const audio = $('#music-audio');
  if (audio) {
    audio.loop = music.loop;
    audio.volume = music.volume;
  }
  syncMusicButton();
}

function scheduleMelody() {
  const ctx = music.ctx;
  if (!ctx) return;
  const beat = 0.42;
  let at = ctx.currentTime + 0.12;

  MELODY.forEach(([note, beats]) => {
    const duration = beats * beat;
    if (note && NOTE_FREQ[note]) {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = NOTE_FREQ[note];
      env.gain.setValueAtTime(0.0001, at);
      env.gain.exponentialRampToValueAtTime(0.85, at + 0.03);
      env.gain.exponentialRampToValueAtTime(0.0001, at + Math.max(0.14, duration * 0.92));
      osc.connect(env);
      env.connect(music.gain);
      osc.start(at);
      osc.stop(at + duration);
    }
    at += duration;
  });

  const totalMs = Math.max(1, (at - ctx.currentTime) * 1000);
  music.timer = window.setTimeout(() => {
    if (music.playing) scheduleMelody();
  }, totalMs);
}

/* -------------------------------- media modal ------------------------------ */

const mediaModal = { lastFocus: null, closeTimer: 0, item: null, usedFrame: false };

/** Empties the Drive iframe slot (it keeps streaming until its content is dropped). */
function hideFrame() {
  const frame = $('#video-frame');
  if (!frame) return;
  frame.textContent = '';
  hide(frame);
}

function showMediaModal() {
  const modal = $('#video-modal');
  if (!modal) return;
  modal.hidden = false;
  document.body.classList.add('is-locked');
  const closeButton = $('#video-close');
  if (closeButton && typeof closeButton.focus === 'function') closeButton.focus();
}

/**
 * Plays a clip in the native <video> element.
 *
 * Drive's own preview iframe is what used to break on phones: iOS refuses the
 * third-party cookies it needs, nothing plays inline and the controls are
 * microscopic. So a Drive file is streamed through `/api/media/:id` instead - same
 * origin, Range requests, `Content-Disposition: inline` - which every mobile browser
 * plays inline with thumb-sized controls and a real fullscreen button. If Drive still
 * refuses the file, the error handler falls back to Drive's player once.
 */
function openVideoClip(item) {
  const modal = $('#video-modal');
  const video = $('#video-player');
  if (!modal || !video) return;

  mediaModal.lastFocus = document.activeElement;
  mediaModal.item = item;
  mediaModal.usedFrame = false;
  resetGalleryChrome();

  text($('#video-title'), item.title || item.caption || 'A little clip');
  hide($('#video-missing'));
  hide($('#media-image'));
  hideFrame();

  const poster = driveVideoPoster(item, 960);
  if (poster) video.setAttribute('poster', poster);
  else video.removeAttribute('poster');

  const src = driveVideoSrc(item);
  if (!src) {
    openDriveFrame(item);
    return;
  }

  show(video);
  video.src = src;
  video.load();
  const played = video.play();
  // A refused autoplay is harmless: the controls are right there.
  if (played && typeof played.catch === 'function') played.catch(() => {});

  const link = $('#video-link');
  if (link) link.href = driveFileLink(item) || src;
  show($('#video-link-wrap'));

  const fallback = $('#video-fallback-wrap');
  if (fallback) fallback.hidden = !parseDriveId(item.driveId || item.url);

  showMediaModal();
}

/** Last resort: Google Drive's own preview player (for files the proxy cannot fetch). */
function openDriveFrame(item) {
  const modal = $('#video-modal');
  if (!modal) return;

  mediaModal.usedFrame = true;
  text($('#video-title'), item.title || item.caption || 'A little clip');
  hide($('#video-missing'));
  hide($('#media-image'));
  hide($('#video-fallback-wrap'));

  const video = $('#video-player');
  if (video) {
    video.pause();
    video.removeAttribute('src');
    hide(video);
  }

  const frame = $('#video-frame');
  if (frame) {
    frame.textContent = '';
    const iframe = document.createElement('iframe');
    iframe.src = driveVideoEmbed(item);
    iframe.title = item.title || item.caption || 'Video clip';
    iframe.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture';
    iframe.allowFullscreen = true;
    iframe.loading = 'lazy';
    iframe.referrerPolicy = 'no-referrer-when-downgrade';
    frame.append(iframe);
    show(frame);
  }

  const link = $('#video-link');
  if (link) link.href = driveFileLink(item);
  show($('#video-link-wrap'));

  showMediaModal();
}

function openClip(index) {
  const clip = state.clips[index];
  if (!clip) return;
  openVideoClip({ ...clip, title: clip.title || `Clip ${index + 1}` });
}

/* ---------------------------------- photos -------------------------------- */

/** The album: a mosaic of thumbnails; tapping one opens the lightbox. */
function renderPhotoGallery(photos) {
  const grid = $('#photo-grid');
  if (!grid) return;

  const list = (Array.isArray(photos) ? photos : []).filter(
    (item) => item && (item.placeholder || item.driveId || item.url)
  );
  state.photos = list.filter((item) => !item.placeholder);
  grid.textContent = '';

  const empty = $('#photo-empty');
  if (empty) empty.hidden = list.length > 0;
  if (!list.length) return;

  list.forEach((photo, index) => {
    if (photo.placeholder) {
      const tile = el('div', 'photo-tile is-placeholder');
      tile.append(el('span', 'photo-placeholder-icon', '📸'));
      const label = el('span', 'photo-placeholder-label', photo.title || 'Photos coming soon');
      tile.append(label);
      grid.append(tile);
      return;
    }

    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'photo-tile';
    tile.setAttribute('aria-label', `Open photo ${index + 1}${photo.title ? `: ${photo.title}` : ''}`);

    const img = document.createElement('img');
    img.src = driveImageUrl(photo, 640);
    const fallback = driveImageFallback(photo, 640);
    if (fallback) img.dataset.fallback = fallback;
    img.alt = photo.note || photo.title || `Photo ${index + 1}`;
    img.loading = 'lazy';
    img.decoding = 'async';
    on(img, 'error', () => {
      if (img.dataset && img.dataset.fallback) {
        const retry = img.dataset.fallback;
        delete img.dataset.fallback;
        img.src = retry;
        return;
      }
      tile.classList.add('is-broken'); // a dead link should not leave a grey hole
    });

    tile.append(img);
    const caption = photo.note || photo.title;
    if (caption) tile.append(el('span', 'photo-caption', caption));
    on(tile, 'click', () => openGallery(index));
    grid.append(tile);
  });
}

/** Hides the album chrome (arrows + counter) when the lightbox shows something else. */
function resetGalleryChrome() {
  state.gallery.items = [];
  state.gallery.index = 0;
  const count = $('#media-count');
  if (count) {
    count.hidden = true;
    count.textContent = '';
  }
  ['#media-prev', '#media-next'].forEach((selector) => {
    const arrow = $(selector);
    if (!arrow) return;
    arrow.hidden = true;
    arrow.disabled = true;
  });
}

/** Fills the lightbox with one photo and nothing else. */
function paintPhoto(item) {
  const video = $('#video-player');
  if (video) {
    video.pause();
    video.removeAttribute('src');
    hide(video);
  }
  hideFrame();
  hide($('#video-missing'));
  hide($('#video-fallback-wrap'));
  hide($('#video-link-wrap'));

  const image = $('#media-image');
  if (!image) return;
  image.src = driveImageUrl(item, 1920);
  if (driveImageFallback(item, 1920)) image.dataset.fallback = driveImageFallback(item, 1920);
  else image.removeAttribute('data-fallback');
  image.alt = item.note || item.title || 'Photo';
  show(image);

  text($('#video-title'), item.title || item.note || 'A photo');
}

/** Opens the album lightbox at `index`: arrows, swipe and ← → move through it. */
function openGallery(index) {
  const items = state.photos || [];
  if (!items.length) return;
  state.gallery.items = items;
  state.gallery.index = Math.min(items.length - 1, Math.max(0, index));
  mediaModal.lastFocus = document.activeElement;
  mediaModal.item = null;
  hideFrame();
  showMediaModal();
  showGalleryItem();
}

function showGalleryItem() {
  const gallery = state.gallery;
  const item = (gallery.items || [])[gallery.index];
  if (!item) return;

  paintPhoto(item);

  const total = gallery.items.length;
  const many = total > 1;
  const count = $('#media-count');
  if (count) {
    count.hidden = !many;
    count.textContent = many ? `${gallery.index + 1} of ${total}` : '';
  }

  const prev = $('#media-prev');
  if (prev) {
    prev.hidden = !many;
    prev.disabled = gallery.index <= 0;
  }
  const next = $('#media-next');
  if (next) {
    next.hidden = !many;
    next.disabled = gallery.index >= total - 1;
  }
}

function stepGallery(delta) {
  const gallery = state.gallery;
  const total = (gallery.items || []).length;
  if (total < 2) return;
  const next = gallery.index + delta;
  if (next < 0 || next >= total) return;
  gallery.index = next;
  showGalleryItem();
}

/** One still picture with no album around it (kid cards, media rows). */
function openPhoto(item) {
  mediaModal.lastFocus = document.activeElement;
  mediaModal.item = null;
  resetGalleryChrome();
  paintPhoto(item);
  showMediaModal();
}

function openMedia(item) {
  if (!item) return;
  if (item.type === 'video' || item.kind === 'video' || isVideoItem(item)) {
    openVideoClip(item);
    return;
  }
  openPhoto(item);
}

function closeMedia() {
  const modal = $('#video-modal');
  if (!modal || modal.hidden) return;
  const video = $('#video-player');
  if (video) {
    video.pause();
    video.removeAttribute('src');
    video.removeAttribute('poster');
    video.load();
  }
  hideFrame();
  hide($('#video-link-wrap'));
  hide($('#video-fallback-wrap'));
  hide($('#media-count'));
  // A big photo would otherwise stay decoded in the DOM for the rest of the visit.
  const image = $('#media-image');
  if (image) {
    image.removeAttribute('src');
    image.removeAttribute('data-fallback');
    hide(image);
  }
  resetGalleryChrome();
  mediaModal.item = null;
  mediaModal.usedFrame = false;
  modal.hidden = true;
  if (!state.guest) return; // keep the gate lock in place
  document.body.classList.remove('is-locked');
  if (mediaModal.lastFocus && typeof mediaModal.lastFocus.focus === 'function') {
    mediaModal.lastFocus.focus();
  }
  mediaModal.lastFocus = null;
}


/* ------------------------------ fonts & colours ---------------------------- */

/**
 * Applies the host's font and colour choices (admin → "Fonts & colours") to the whole
 * page by writing the CSS custom properties declared in index.html.
 *
 * Everything is a variable, so nothing here has to know which rules are involved: the
 * font stacks swap in place, the odd weights and sizes follow, and the palette moves
 * with them. The Google Fonts <link> is rewritten rather than added to, so switching
 * fonts never stacks up requests.
 */
function applyTheme(theme) {
  const root = document.documentElement;
  const policy =
    window.__THEME_META__ && window.__THEME_META__.appearance
      ? window.__THEME_META__.appearance
      : null;
  const policyTheme = {};
  if (policy) {
    ['headingFont', 'bodyFont', 'accentColor', 'accentAltColor', 'paperColor', 'motion'].forEach((key) => {
      if (policy[key]) policyTheme[key] = policy[key];
    });
  }
  const hostTheme = theme && typeof theme === 'object' ? theme : {};
  const explicit = { ...hostTheme, ...policyTheme };
  const settings = { ...THEME_DEFAULTS, ...explicit };

  // A preset theme (public/themes/<id>.css) already supplies the fonts and
  // palette through :root. Only write per-tenant overrides when the host has
  // actually changed something in the admin's "Fonts & colours" panel or the
  // Super Admin attached appearance overrides to the theme. Comparing with the
  // stored host theme keeps a one-colour policy from resetting every other
  // font and colour the preset stylesheet supplies.
  const hostCustomised = Object.keys(THEME_DEFAULTS).some(
    (key) => Object.prototype.hasOwnProperty.call(hostTheme, key) && hostTheme[key] !== THEME_DEFAULTS[key]
  );
  const policyCustomised = Object.keys(THEME_DEFAULTS).some(
    (key) => Object.prototype.hasOwnProperty.call(policyTheme, key) && policyTheme[key] !== THEME_DEFAULTS[key]
  );
  const hasPreset = Boolean(TENANT && TENANT.theme);

  root.dataset.motion = ['full', 'subtle', 'off'].includes(settings.motion) ? settings.motion : 'full';
  if (!hasPreset || hostCustomised || policyCustomised) {
    const vars = themeVars(settings);
    const baseVars = themeVars({ ...THEME_DEFAULTS, ...hostTheme });
    Object.entries(vars).forEach(([name, value]) => {
      // With a preset, inline only the values this site or the policy actually
      // changed; the stylesheet owns the rest of the palette.
      if (hasPreset && value === baseVars[name]) return;
      if (value !== undefined && value !== null && value !== '') root.style.setProperty(name, value);
    });

    const href = themeFontLink(settings);
    const link = $('#font-link');
    if (link && href && link.href !== href) link.href = href;

    // The browser paints the address bar / status bar with this on mobile.
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta && settings.paperColor) meta.setAttribute('content', settings.paperColor);
  }
}

/* ------------------------------ content binding ---------------------------- */

function formatParty(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Date to be announced';
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

/**
 * Task 14E: the children a site celebrates, mapped onto the three persona slots
 * the design ships with. One child keeps the classic single-star hero; two or
 * three show the journey cards; extra children still appear in the hero line.
 */
function tenantKidSlots() {
  const kids = Array.isArray(TENANT && TENANT.kids)
    ? TENANT.kids.filter((kid) => kid && String(kid.name || '').trim())
    : [];
  if (kids.length) {
    return kids.map((kid, index) => ({
      id: KID_ORDER[index] || `kid-${index + 1}`,
      name: String(kid.name).trim(),
      turning: Number(kid.turningAge || kid.age) || null,
      card: index < KID_ORDER.length,
    }));
  }
  const child = (TENANT && TENANT.child) || {};
  const name = String(child.name || '').trim();
  if (!name) return [];
  return [{ id: 'shivani', name, turning: Number(child.turning) || null, card: true }];
}

/**
 * The guest page is the Little Munchkins design for every tenant. Only the data
 * changes: this site's child (or children) replace the legacy sisters, and the
 * journey section (one card per child) is switched on when there is more than
 * one. The legacy site has no `TENANT` and is left untouched.
 */
function applyTenantOverrides(c) {
  if (!TENANT || !TENANT.slug) return;
  const slots = tenantKidSlots();
  if (!slots.length) return;
  // The legacy `/default` demo (singleChild:false, no kids) keeps its three sisters.
  if (!Array.isArray(TENANT.kids) || !TENANT.kids.length) {
    if (TENANT.singleChild !== true) return;
  }

  const event = TENANT.event || {};
  const cardSlots = slots.filter((slot) => slot.card);
  const extraSlots = slots.filter((slot) => !slot.card);

  c.kids = { ...(c.kids || {}) };
  cardSlots.forEach((slot) => {
    c.kids[slot.id] = {
      ...((c.kids && c.kids[slot.id]) || {}),
      name: slot.name,
      ...(slot.turning ? { turning: slot.turning } : {}),
    };
  });

  const first = slots[0];
  const oneChild = slots.length === 1;
  c.brandName = oneChild ? first.name : slots.map((slot) => slot.name).join(' & ');
  c.heroTitle = oneChild
    ? first.turning
      ? `${first.name} is turning ${first.turning}!`
      : `${first.name}'s birthday`
    : slots
        .map((slot) => (slot.turning ? `${slot.name} turns ${slot.turning}` : slot.name))
        .join(' & ');
  c.copy = {
    ...(c.copy || {}),
    notesTitle: oneChild ? `${first.name}'s birthday 🎉` : 'One party, all the birthday stars 🎉',
    journeyTitle: oneChild ? first.name : 'The birthday stars',
    ...(oneChild ? {} : { journeyEyebrow: 'Our birthday stars' }),
  };
  // A provisioned site says "With love, <parent>"; only replace the legacy note.
  if (!c.footerNote || /Shivani|Shivangi|Shivanshi/i.test(c.footerNote)) {
    c.footerNote = oneChild ? `With love, ${first.name}'s family` : `With love, ${first.name} & family`;
  }

  if (event.description) c.heroSubtitle = event.description;
  if (event.partyDate) c.partyDate = event.partyDate;
  if (event.venueName) c.venue.name = event.venueName;
  if (event.venueAddress) c.venue.address = event.venueAddress;
  if (event.mapLink && /^https?:\/\//i.test(event.mapLink)) c.venue.mapLink = event.mapLink;

  c.sections = { ...(c.sections || {}), journey: cardSlots.length > 1 };
  state.kids = cardSlots.map((slot) => slot.id);
  state.visibleKids = cardSlots.map((slot) => slot.id);
  state.extraKidNames = extraSlots.map((slot) => slot.name);
}

/** Embed a normal Google Maps link when possible; otherwise search the venue. */
function mapEmbedSrc(mapLink, query) {
  const link = String(mapLink || '').trim();
  if (link) {
    try {
      const url = new URL(link);
      if (url.hostname.toLowerCase() === 'maps.google.com' || /(^|\.)google\.[a-z.]{2,}$/i.test(url.hostname)) {
        if (/\/maps\/embed/i.test(url.pathname) || url.searchParams.has('output')) return url.toString();
        if (/^\/maps\/?$/i.test(url.pathname)) {
          url.searchParams.set('output', 'embed');
          return url.toString();
        }
      }
    } catch {
      /* not a URL - fall through to the venue search */
    }
  }
  return `https://www.google.com/maps?q=${encodeURIComponent(query)}&output=embed`;
}

/**
 * The three built-in profiles carry the sisters' emoji, wishes and photos. A
 * one-child site must not show those under another child's name (for example a
 * bow emoji and Shivani's Lego wish on a boy's invitation), so clear the
 * persona and use a neutral cake emoji. The journey section is off for tenant
 * sites, but the hero line and welcome overlay still read this profile.
 */
function applyTenantKidProfile() {
  if (!TENANT || !TENANT.slug) return;
  // Only a site with its own children gets neutral persona slots; the legacy
  // `/default` demo keeps the sisters' emoji and wishes.
  if (!tenantKidSlots().length) return;

  const child = TENANT.child || {};
  const emoji = String(child.emoji || '').trim();
  const ids = Array.isArray(state.visibleKids) && state.visibleKids.length ? state.visibleKids : ['shivani'];

  // Every visible slot gets a neutral cake emoji: the legacy personas carry a
  // bow emoji and their own wishes, which must never show under another child.
  ids.forEach((id) => {
    const kid = KIDS[id];
    if (!kid) return;
    kid.emoji = emoji || '🎂';
    kid.tagline = '';
    kid.wish = '';
    kid.photo = '';
    kid.video = '';
  });
}

/**
 * Task 17: "Add to calendar" on the guest page.
 *
 * Two routes are offered because guests use both kinds of calendar: a Google
 * Calendar template link (no download) and a real `.ics` file for Apple
 * Calendar, Outlook and everything else. The buttons only render when the
 * site's plan includes the feature (Super Admin -> Plans & pricing) and the
 * host has set a party date.
 */
function calendarStamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/** The party window in UTC; `null` when the host has not picked a date yet. */
function calendarWindow(partyIso) {
  const raw = String(partyIso || '').trim();
  if (!raw) return null;
  // A date-only value means "the whole day" (the countdown behaves the same way).
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  const start = new Date(dateOnly ? `${raw}T10:00:00` : raw);
  if (Number.isNaN(start.getTime())) return null;
  const end = dateOnly
    ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1, 10, 0, 0)
    : new Date(start.getTime() + 3 * 60 * 60 * 1000);
  return { start, end };
}

/** RFC 5545 text escaping: backslash, semicolon, comma and newlines. */
function icsText(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function icsDocument(data) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Little Munchkins//Birthday invitation//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${calendarStamp(data.start)}-${data.uid}@littlemunchkins.in`,
    `DTSTAMP:${calendarStamp(new Date())}`,
    `DTSTART:${calendarStamp(data.start)}`,
    `DTEND:${calendarStamp(data.end)}`,
    `SUMMARY:${icsText(data.title)}`,
    `DESCRIPTION:${icsText(data.description)}`,
    `LOCATION:${icsText(data.location)}`,
    `URL:${icsText(data.url)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.join('\r\n')}\r\n`;
}

function downloadCalendarIcs(data) {
  try {
    const blob = new Blob([icsDocument(data)], { type: 'text/calendar;charset=utf-8' });
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = `${data.uid}-birthday.ics`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(href), 4000);
    showToast('Calendar file downloaded — open it to add the party.', 'success');
  } catch (err) {
    showToast(failMessage(err), 'error');
  }
}

function applyAddToCalendar(c) {
  const host = $('#calendar-actions');
  if (!host) return;
  const features = (TENANT && TENANT.features) || {};
  const enabled = features.addToCalendar !== false;
  const range = calendarWindow(c.partyDate);
  if (!enabled || !range) {
    hide(host);
    return;
  }

  const uid = String((TENANT && TENANT.slug) || 'birthday').replace(/[^a-z0-9-]+/gi, '-').toLowerCase();
  // "Aarav is turning 7!" reads better in a calendar than the full page title.
  const title = String(c.heroTitle || document.title || 'Birthday party').trim();
  const location = [c.venue.name, c.venue.address].filter(Boolean).join(', ');
  const pageUrl = window.location.href;
  const description = [c.heroSubtitle, pageUrl].filter(Boolean).join('\n\n');
  const data = { uid, title, description, location, url: pageUrl, start: range.start, end: range.end };

  const google = $('#calendar-google');
  if (google) {
    const url = new URL('https://calendar.google.com/calendar/render');
    url.searchParams.set('action', 'TEMPLATE');
    url.searchParams.set('text', title);
    url.searchParams.set('dates', `${calendarStamp(data.start)}/${calendarStamp(data.end)}`);
    if (location) url.searchParams.set('location', location);
    if (description) url.searchParams.set('details', description);
    google.href = url.toString();
  }

  const ics = $('#calendar-ics');
  if (ics) {
    // Assigned (not added) so a config refresh never stacks handlers.
    ics.onclick = () => downloadCalendarIcs(data);
  }

  show(host);
}

function readInjectedMedia() {
  const raw = window.__TENANT_MEDIA__ && typeof window.__TENANT_MEDIA__ === 'object' ? window.__TENANT_MEDIA__ : {};
  return {
    configured: Boolean(raw.configured),
    photos: Array.isArray(raw.photos) ? raw.photos : [],
    videos: Array.isArray(raw.videos) ? raw.videos : [],
    introVideo: typeof window.__TENANT_INTRO_VIDEO__ === 'string' ? window.__TENANT_INTRO_VIDEO__ : raw.introVideo || '',
    error: String(raw.error || ''),
  };
}

/** Honest placeholders when the parent's folder has clips but no photos yet. */
function placeholderPhotos(videoCount) {
  const count = Math.max(2, Math.min(3, Number(videoCount) || 2));
  return Array.from({ length: count }, (_, index) => ({
    placeholder: true,
    title: index === 0 ? 'Photos coming soon' : '',
  }));
}

function showMediaSkeletons() {
  const injected = readInjectedMedia();
  const grid = $('#photo-grid');
  if (grid && injected.photos.length) {
    const section = $('#photos');
    if (section) section.hidden = false;
    grid.textContent = '';
    for (let index = 0; index < Math.min(6, injected.photos.length); index += 1) {
      grid.append(el('div', 'photo-tile is-skeleton'));
    }
    const empty = $('#photo-empty');
    if (empty) empty.hidden = true;
  }

  const track = $('#clip-track');
  if (track && injected.videos.length) {
    const section = $('#clips');
    if (section) section.hidden = false;
    track.textContent = '';
    for (let index = 0; index < Math.min(3, injected.videos.length); index += 1) {
      track.append(el('div', 'clip-card is-skeleton'));
    }
  }
}

function applyMediaWarning() {
  const message = String(window.__TENANT_MEDIA_WARNING__ || '').trim();
  const banner = $('#media-warning');
  if (banner) {
    banner.textContent = message;
    banner.hidden = !message;
  }
  if (message) showToast(message, 'error', 10000);
}

function applyConfig(config, media) {
  state.config = {
    ...DEFAULT_CONFIG,
    ...(config || {}),
    venue: { ...DEFAULT_CONFIG.venue, ...((config && config.venue) || {}) },
    copy: { ...DEFAULT_CONFIG.copy, ...((config && config.copy) || {}) },
    sections: { ...DEFAULT_CONFIG.sections, ...((config && config.sections) || {}) },
    background: { ...DEFAULT_CONFIG.background, ...((config && config.background) || {}) },
    music: { ...DEFAULT_CONFIG.music, ...((config && config.music) || {}) },
    theme: { ...THEME_DEFAULTS, ...((config && config.theme) || {}) },
    rsvp: { ...RSVP_DEFAULTS, ...((config && config.rsvp) || {}) },
    share: { ...DEFAULT_CONFIG.share, ...((config && config.share) || {}) },
    customSections: Array.isArray(config && config.customSections) ? config.customSections : [],
    videos: Array.isArray(config && config.videos) ? config.videos : [],
    photos: Array.isArray(config && config.photos) ? config.photos : [],
  };
  state.media = Array.isArray(media) ? media.filter((item) => item && item.url) : [];

  const c = state.config;
  const injected = readInjectedMedia();
  state.injectedMedia = injected;

  // The tenant's Drive folder wins. Empty injected arrays deliberately leave the
  // config alone, so an old site (or an inaccessible folder) keeps its photos.
  if (injected.videos.length) c.videos = injected.videos;
  if (injected.photos.length) {
    c.photos = injected.photos;
  } else if (injected.configured && !injected.error && injected.videos.length) {
    c.photos = placeholderPhotos(injected.videos.length);
  }
  if (injected.introVideo) c.introVideoUrl = injected.introVideo;

  applyMediaWarning();
  applyTenantOverrides(c);
  applyKidProfiles(c.kids);
  applyTenantKidProfile();
  const visibleKids =
    Array.isArray(state.visibleKids) && state.visibleKids.length
      ? state.visibleKids
      : TENANT && TENANT.singleChild
        ? ['shivani']
        : KID_ORDER;

  applyTheme(c.theme);

  text($('#hero-title'), c.heroTitle);
  text($('#hero-subtitle'), c.heroSubtitle);
  text($('#intro-notes'), c.introNotes || 'Please RSVP so we can plan the food properly.');
  text($('#venue-name'), c.venue.name);
  text($('#venue-address'), c.venue.address);
  text($('#dress-code'), c.dressCode || 'Comfortable party clothes');
  text($('#parking'), c.parking || 'Street parking nearby');

  const when = formatParty(c.partyDate);
  text($('#party-when'), when);
  text($('#footer-date'), `${when} · ${c.venue.name}`);

  const query = c.venue.mapQuery || c.venue.address || c.venue.name;
  const frame = $('#map-frame');
  if (frame) {
    frame.textContent = '';
    const iframe = document.createElement('iframe');
    iframe.src = mapEmbedSrc(c.venue.mapLink, query);
    iframe.title = `Map to ${c.venue.name}`;
    iframe.loading = 'lazy';
    iframe.referrerPolicy = 'no-referrer-when-downgrade';
    iframe.allowFullscreen = true;
    frame.append(iframe);
  }

  const directions = $('#directions');
  if (directions) {
    directions.href =
      c.venue.mapLink && /^https?:\/\//i.test(c.venue.mapLink)
        ? c.venue.mapLink
        : `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(query)}`;
  }

  const heroAges = visibleKids.map((id) => {
    const kid = KIDS[id];
    const age = Number(kid && kid.turning) || 0;
    return `${kid.emoji} ${kid.name}${age ? ` (${age})` : ''}`;
  });
  // Task 14E: a 4th/5th child still gets named in the hero line.
  const extras = Array.isArray(state.extraKidNames) ? state.extraKidNames : [];
  const heroLine = extras.length
    ? `${heroAges.join('  ·  ')}${heroAges.length ? '  ·  ' : ''}also celebrating ${extras.join(', ')}`
    : heroAges.join('  ·  ');
  text($('#hero-kid-line'), heroLine);
  document.title = `${c.heroTitle} · ${[...listKidNames(visibleKids), ...extras].join(' & ')}`;

  applyCopy(c);
  applySectionVisibility(c);
  applyAddToCalendar(c);
  renderExtras(c.customSections);
  applyBackground(c.background);
  applyMusicSettings(c.music);
  renderClips(c.videos);
  renderPhotoGallery(c.photos);
  const sneak = $('#photos-sneak');
  if (sneak) {
    sneak.hidden = !(TENANT && TENANT.singleChild && c.photos.length > 0 && !injected.configured);
  }
  applyRsvpSettings(c.rsvp);
  if (state.rsvp) fillRsvpForm(state.rsvp);

  startCountdown(c.partyDate);
}

/* ------------------------------ page copy/sections ------------------------- */

function applyCopy(c) {
  const copy = c.copy || {};
  text($('#brand-name'), c.brandName || 'Three Little Stars');
  text($('#hero-eyebrow'), c.heroEyebrow);
  const heroEyebrow = $('#hero-eyebrow');
  if (heroEyebrow) heroEyebrow.hidden = !c.heroEyebrow;
  text($('#notes-title'), copy.notesTitle);
  text($('#journey-eyebrow'), copy.journeyEyebrow);
  text($('#journey-title'), copy.journeyTitle);
  text($('#journey-lede'), copy.journeyLede);
  text($('#venue-eyebrow'), copy.venueEyebrow);
  text($('#venue-title'), copy.venueTitle);
  text($('#gifts-eyebrow'), copy.giftsEyebrow);
  text($('#gifts-title'), copy.giftsTitle);
  text($('#gifts-lede'), copy.giftsLede);
  text($('#clips-eyebrow'), copy.clipsEyebrow);
  text($('#clips-title'), copy.clipsTitle);
  text($('#clips-lede'), copy.clipsLede);
  text($('#photos-eyebrow'), copy.photosEyebrow);
  text($('#photos-title'), copy.photosTitle);
  text($('#photos-lede'), copy.photosLede);
  text($('#rsvp-eyebrow'), copy.rsvpEyebrow);
  text($('#rsvp-title'), copy.rsvpTitle);
  text($('#rsvp-hint'), copy.rsvpHint);
  text($('#gate-intro'), copy.gateIntro || DEFAULT_CONFIG.copy.gateIntro);
  text($('#gate-soft-body'), copy.gateNotFound || DEFAULT_CONFIG.copy.gateNotFound);

  const footer = $('#footer-note');
  if (footer) {
    footer.textContent = c.footerNote || '';
    if (c.footerNote) footer.append(el('span', 'heart', ' ♥'));
  }

  const bullets = Array.isArray(copy.notesBullets) ? copy.notesBullets.filter(Boolean) : [];
  const list = $('#notes-list');
  if (list) {
    list.textContent = '';
    bullets.forEach((line) => list.append(el('li', '', line)));
    list.hidden = bullets.length === 0;
  }

  const intro = $('#intro-notes');
  if (intro) intro.hidden = !c.introNotes;
}

function applySectionVisibility(c) {
  const sections = { ...DEFAULT_CONFIG.sections, ...(c.sections || {}) };
  const hidden = {};

  SECTION_KEYS.forEach((key) => {
    // A media section also needs something in it: an empty carousel or album is a
    // sad gap on the page, so it hides itself.
    const items = key === 'clips' ? c.videos : key === 'photos' ? c.photos : null;
    const off =
      items !== null ? !(sections[key] && Array.isArray(items) && items.length > 0) : !sections[key];

    hidden[key] = off;

    const node = $(`#${key}`);
    if (node) node.hidden = off;
  });

  // Header links (and any other shortcut marked `data-nav="<section>"`) follow
  // their section, so switching an area off never leaves a dead menu entry.
  document.querySelectorAll('[data-nav]').forEach((link) => {
    const key = link.dataset.nav;
    if (key in hidden) link.hidden = hidden[key];
  });
}

/** Turns a "body" textarea into paragraphs + `-` bullets. */
function bodyBlocks(body) {
  const nodes = [];
  let list = null;
  const flush = () => {
    if (list) {
      nodes.push(list);
      list = null;
    }
  };

  String(body || '')
    .split(/\r?\n/)
    .forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed) {
        flush();
        return;
      }
      if (/^[-*•]\s+/.test(trimmed)) {
        if (!list) list = el('ul');
        list.append(el('li', '', trimmed.replace(/^[-*•]\s+/, '')));
        return;
      }
      flush();
      nodes.push(el('p', 'muted', trimmed));
    });
  flush();
  return nodes;
}

const EXTRA_SLOTS = { top: '#extra-top', middle: '#extra-middle', end: '#extra-end' };

/** Admin-added blocks ("extra sections") dropped into the three page slots. */
function renderExtras(sections) {
  Object.values(EXTRA_SLOTS).forEach((selector) => {
    const slot = $(selector);
    if (!slot) return;
    slot.textContent = '';
    slot.hidden = true;
  });

  const visible = (Array.isArray(sections) ? sections : []).filter((item) => item && item.visible !== false);
  visible.forEach((item) => {
    const slot = $(EXTRA_SLOTS[item.placement] || EXTRA_SLOTS.end);
    if (!slot) return;

    const section = el('section', 'section extra-section');
    const wrap = el('div', 'wrap');
    const card = el('div', 'card extra-card reveal');
    if (item.emoji) card.append(el('span', 'eyebrow', item.emoji));
    if (item.title) card.append(el('h2', '', item.title));
    bodyBlocks(item.body).forEach((node) => card.append(node));

    wrap.append(card);
    section.append(wrap);
    slot.append(section);
    slot.hidden = false;
    observeReveal(card);
  });
}


/* ------------------------------- background -------------------------------- */

function applyBackground(bg) {
  const stage = $('#bg-stage');
  if (!stage) return;

  window.clearInterval(state.bg.timer);
  state.bg.timer = 0;
  $$('.bg-layer', stage).forEach((layer) => layer.remove());

  const config = bg || {};
  const veil = $('.bg-veil', stage);
  const themeMeta = window.__THEME_META__ && typeof window.__THEME_META__ === 'object' ? window.__THEME_META__ : {};
  const themeVideo = String(themeMeta.backgroundVideo || '').trim();
  let items = (Array.isArray(config.items) ? config.items : []).filter(
    (item) => item && (item.driveId || item.url)
  );
  let overlay = Number(config.overlay) || 0;
  let fit = config.fit === 'contain' ? 'contain' : 'cover';

  // A theme backdrop video is the baseline look. A host's own background slides
  // still take precedence, so unlocking the theme keeps the existing media.
  if (!items.length && themeVideo) {
    items = [{ url: themeVideo, kind: 'video', themeVideo: true }];
    overlay = Number(themeMeta.backgroundVideoOverlay);
    if (!Number.isFinite(overlay)) overlay = 0.35;
    fit = themeMeta.backgroundVideoFit === 'contain' ? 'contain' : 'cover';
  }

  if ((config.enabled === false && !items.some((item) => item.themeVideo)) || !items.length) {
    stage.hidden = true;
    document.body.classList.remove('has-bg');
    return;
  }

  stage.hidden = false;
  document.body.classList.add('has-bg');
  stage.style.setProperty('--bg-veil', String(Math.min(0.9, Math.max(0, overlay))));
  stage.style.setProperty('--bg-fit', fit);

  state.bg.items = items;
  state.bg.index = 0;

  items.forEach((item, index) => {
    const layer = el('div', 'bg-layer');
    layer.style.setProperty('--bg-fit', fit);

    const videoSrc = backgroundVideoSrc(item);
    if (videoSrc) {
      const video = el('video', 'bg-video');
      video.src = videoSrc;
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.autoplay = !prefersReducedMotion();
      video.setAttribute('muted', '');
      video.setAttribute('playsinline', '');
      video.setAttribute('disablepictureinpicture', '');
      video.setAttribute('aria-hidden', 'true');
      // A dead clip link must not leave a black rectangle behind the page.
      video.addEventListener('error', () => {
        video.remove();
        layer.style.backgroundImage = `url("${driveImageUrl(item)}")`;
      });
      layer.append(video);
    } else {
      const src = driveImageUrl(item);
      layer.style.backgroundImage = `url("${src}")`;

      const probe = new Image();
      probe.onerror = () => {
        const fallback = driveImageFallback(item);
        if (fallback) layer.style.backgroundImage = `url("${fallback}")`;
      };
      probe.src = src;
    }

    if (index === 0) layer.classList.add('is-active');
    stage.insertBefore(layer, veil || null);
  });

  syncBackgroundVideos();

  const intervalMs = Math.min(60000, Math.max(4000, Number(config.intervalMs) || 9000));
  if (items.length > 1 && !prefersReducedMotion()) {
    state.bg.timer = window.setInterval(advanceBackground, intervalMs);
  }
}

/** Only the visible slide keeps decoding, so clips do not burn the battery. */
function syncBackgroundVideos() {
  const calm = prefersReducedMotion();
  $$('#bg-stage .bg-layer').forEach((layer) => {
    const video = layer.querySelector('video.bg-video');
    if (!video) return;
    if (layer.classList.contains('is-active') && !calm) {
      const started = video.play();
      if (started && typeof started.catch === 'function') started.catch(() => {});
    } else if (!video.paused) {
      video.pause();
    }
  });
}

function advanceBackground() {
  if (document.hidden) return;
  const layers = $$('#bg-stage .bg-layer');
  if (layers.length < 2) return;
  state.bg.index = (state.bg.index + 1) % layers.length;
  layers.forEach((layer, index) => layer.classList.toggle('is-active', index === state.bg.index));
  syncBackgroundVideos();
}

/* ------------------------------ video carousel ----------------------------- */

function renderClips(videos) {
  const track = $('#clip-track');
  if (!track) return;

  const list = (Array.isArray(videos) ? videos : []).filter((item) => item && (item.driveId || item.url));
  state.clips = list;
  state.clipIndex = 0;
  track.textContent = '';

  const dots = $('#clip-dots');
  if (dots) dots.textContent = '';
  if (!list.length) {
    syncClipNav();
    return;
  }

  list.forEach((video, index) => {
    const card = el('article', 'clip-card');
    const poster = document.createElement('button');
    poster.type = 'button';
    poster.className = 'clip-poster';
    poster.setAttribute('aria-label', `Play ${video.title || `clip ${index + 1}`}`);
    const posterUrl = driveVideoPoster(video);
    if (posterUrl) poster.style.backgroundImage = `url("${posterUrl}")`;
    poster.append(el('span', 'clip-play', '▶'));
    on(poster, 'click', () => openClip(index));

    const body = el('div', 'clip-body');
    body.append(el('h3', '', video.title || `Clip ${index + 1}`));
    if (video.note) body.append(el('p', '', video.note));

    card.append(poster, body);
    track.append(card);

    if (dots) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'clip-dot';
      dot.setAttribute('aria-label', `Go to clip ${index + 1}`);
      on(dot, 'click', () => scrollToClip(index));
      dots.append(dot);
    }
  });

  syncClipNav();
}

function clipCards() {
  return $$('#clip-track .clip-card');
}

function scrollToClip(index) {
  const cards = clipCards();
  if (!cards.length) return;
  const next = Math.min(cards.length - 1, Math.max(0, index));
  cards[next].scrollIntoView({
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    inline: 'start',
    block: 'nearest',
  });
  state.clipIndex = next;
  syncClipNav();
}

function syncClipNav() {
  const cards = clipCards();
  const track = $('#clip-track');
  const prev = $('#clip-prev');
  const next = $('#clip-next');

  if (!cards.length) {
    if (prev) prev.disabled = true;
    if (next) next.disabled = true;
    return;
  }

  let index = state.clipIndex;
  if (track) {
    const step = cards[0].offsetWidth + 16 || 1;
    index = Math.round(track.scrollLeft / step);
  }
  index = Math.min(cards.length - 1, Math.max(0, index));
  state.clipIndex = index;

  $$('#clip-dots .clip-dot').forEach((dot, i) => {
    dot.classList.toggle('is-active', i === index);
    dot.setAttribute('aria-current', i === index ? 'true' : 'false');
  });

  if (prev) prev.disabled = index <= 0;
  if (next) next.disabled = index >= cards.length - 1;
}


/* -------------------------------- kid cards -------------------------------- */

function buildKidCard(kid) {
  const isMine = state.kids.includes(kid.id);
  const card = el('article', `kid-card reveal${isMine ? ' is-mine' : ''}`);
  card.style.setProperty('--kid-colour', kid.colour);
  card.style.setProperty('--kid-soft', kid.soft);

  const media = mediaForKid(kid.id);
  const videos = media.filter((item) => item.type === 'video');
  const photos = media.filter((item) => item.type === 'photo');

  const photoWrap = el('div', 'kid-photo');
  const fallback = el('span', 'photo-fallback', kid.emoji);
  const img = document.createElement('img');
  img.src = photos[0] ? driveImageUrl(photos[0]) || kid.photo : kid.photo;
  if (photos[0] && driveImageFallback(photos[0])) img.dataset.fallback = driveImageFallback(photos[0]);
  img.alt = `${kid.name}, turning ${kid.turning}`;
  img.loading = 'lazy';
  img.decoding = 'async';
  on(img, 'error', () => {
    if (img.dataset && img.dataset.fallback) {
      const fallback = img.dataset.fallback;
      delete img.dataset.fallback;
      img.src = fallback;
      return;
    }
    img.classList.add('is-broken');
  });
  photoWrap.append(fallback, img);

  if (videos.length) {
    const play = el('button', 'play-btn', '▶ Watch clip');
    play.type = 'button';
    play.setAttribute('aria-label', `Play a clip of ${kid.name}`);
    on(play, 'click', () => openMedia(videos[0]));
    photoWrap.append(play);
  }
  card.append(photoWrap);

  const body = el('div', 'kid-body');
  const name = el('h3', 'kid-name');
  name.append(el('span', 'kid-emoji', kid.emoji), document.createTextNode(kid.name));
  body.append(name);
  body.append(el('p', 'kid-age', `Turning ${kid.turning} · ${kid.age} today`));
  body.append(el('p', 'kid-tagline', kid.tagline));
  body.append(el('p', 'kid-wish', `💝 ${kid.wish}`));

  if (media.length > 1) {
    const gallery = el('div', 'kid-gallery');
    media.slice(0, 4).forEach((item) => {
      const thumb = el('button', 'kid-thumb');
      thumb.type = 'button';
      thumb.setAttribute('aria-label', item.caption || (item.type === 'video' ? 'Play clip' : 'Open photo'));
      if (item.type === 'photo') {
        const thumbImg = document.createElement('img');
        thumbImg.src = driveImageUrl(item);
        thumbImg.alt = item.caption || kid.name;
        thumbImg.loading = 'lazy';
        on(thumbImg, 'error', () => thumbImg.remove());
        thumb.append(thumbImg);
      } else {
        thumb.append(el('span', '', '▶'));
      }
      on(thumb, 'click', () => openMedia(item));
      gallery.append(thumb);
    });
    body.append(gallery);
  }

  card.append(body);
  return card;
}

function renderKidCards() {
  const host = $('#kid-cards');
  if (!host) return;
  host.textContent = '';
  const ids =
    Array.isArray(state.visibleKids) && state.visibleKids.length ? state.visibleKids : KID_ORDER;
  ids.forEach((id) => {
    const card = buildKidCard(KIDS[id]);
    host.append(card);
    observeReveal(card);
  });
  const count = ids.length;
  text(
    $('#journey-lede'),
    count > 1
      ? `${count === 2 ? 'Two little parties' : 'Three little parties'} in one — here is what each birthday star is wishing for.`
      : "Here is what the birthday star is wishing for."
  );
}

function mediaForKid(kidId) {
  return state.media.filter((item) => item.kidId === kidId);
}

/* ---------------------------------- gating -------------------------------- */

let pendingPhone = '';

const COUNTRY_KEY = 'birthday_country';
const FIREBASE_VERSION = '10.12.5';

const isAuthError = (err) => err instanceof ApiError && (err.status === 401 || err.status === 403);

function setGateError(message) {
  text($('#gate-error'), message || '');
}

function fillCountrySelect() {
  const select = $('#phone-country');
  if (!select || select.options.length) return;

  select.innerHTML = COUNTRIES.map(
    (country) =>
      `<option value="${country.dial}" data-code="${country.code}">${country.flag} ${country.name} ${country.dial}</option>`
  ).join('');

  let saved = '';
  try {
    saved = localStorage.getItem(COUNTRY_KEY) || '';
  } catch {
    saved = '';
  }
  select.value = COUNTRIES.some((country) => country.dial === saved) ? saved : '+91';
}

function currentDial() {
  const select = $('#phone-country');
  return (select && select.value) || '+91';
}

/**
 * Country code + typed digits -> one E.164 string.
 * A number typed with a leading "+" is left alone; a local trunk 0 is dropped.
 */
function composePhone(dial, raw) {
  const dialDigits = String(dial || '+91').replace(/\D/g, '');
  const trimmed = String(raw || '').trim();
  let digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  if (trimmed.startsWith('+')) return `+${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.startsWith(dialDigits) && digits.length >= dialDigits.length + 9 && digits.length <= 15) {
    return `+${digits}`;
  }
  return `+${dialDigits}${digits}`;
}

function setGateStep(step) {
  const isOtp = step === 'otp';
  hideGateBudget();
  if (!isOtp) hideScreenCodePanel();
  const phoneForm = $('#phone-form');
  const otpForm = $('#otp-form');
  if (phoneForm) phoneForm.hidden = isOtp;
  if (otpForm) otpForm.hidden = !isOtp;
  text($('#gate-title'), isOtp ? 'Enter the code we sent' : 'Welcome to the party');
  setGateError('');
  const focusTarget = isOtp ? $('#otp-input') : $('#phone-input');
  if (isOtp) {
    const otpInput = $('#otp-input');
    if (otpInput) otpInput.value = '';
  }
  if (focusTarget) focusTarget.focus();
}

function openGate(message) {
  const gate = $('#gate');
  if (gate) gate.hidden = false;
  hide($('#app'));
  hide($('#welcome'));
  document.body.classList.add('is-locked');
  hideGateNotFound();
  hideGateBudget();
  hideGateShare();
  hideScreenFallback();
  setGateStep('phone');
  if (message) setGateError(message);
}

function prettyPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  const country = COUNTRIES.find((item) => {
    const code = item.dial.replace(/\D/g, '');
    return digits.startsWith(code) && digits.length > code.length + 3;
  });
  if (country) {
    const rest = digits.slice(country.dial.replace(/\D/g, '').length);
    return `${country.dial} ${rest}`;
  }
  return String(phone || '');
}

/** Warm "not on the list" card - shown instead of spending an SMS. */
function showGateNotFound(message) {
  const card = $('#gate-soft');
  const copy = state.config.copy || {};
  text($('#gate-soft-body'), copy.gateNotFound || message || DEFAULT_CONFIG.copy.gateNotFound);
  hideGateBudget();
  // No number on the list means no screen code either - keep the offer out of sight.
  hide($('#phone-fallback'));
  show(card);
  setGateError('');
  hide($('#otp-form'));
  show($('#phone-form'));
  const input = $('#phone-input');
  if (input) {
    input.focus();
    input.select();
  }
}

function hideGateNotFound() {
  hide($('#gate-soft'));
}

/**
 * The hosts ran out of SMS credits (or switched codes off). The guest gets a
 * friendly card and a button that drops a top-up request in the dashboard.
 */
function showGateBudget(details) {
  const budget = (details && details.budget) || {};
  const card = $('#gate-budget');
  const ask = $('#gate-budget-ask');
  const title = $('#gate-budget-title');
  const body = $('#gate-budget-body');
  const note = $('#gate-budget-note');
  const reason = String(budget.reason || 'exhausted');

  const copy = {
    paused: ['Codes are on hold', 'The hosts have paused text codes for a little while. Ask them to switch them back on.'],
    daily: ['That is plenty of codes for today', "The hosts cap how many texts go out each day so nobody burns the whole budget. Ask them for one more."],
    phone: ['A few codes already', 'This number has asked for several codes today. Ask the hosts for one more.'],
    ip: ['Too many tries from this device', 'Please wait a little and try again.'],
    exhausted: [
      'The text codes are used up',
      'Every code the hosts budgeted for this party has gone out. Ask them for more and you can try again.',
    ],
  }[reason] || ['Codes are on hold', 'Text codes are not going out right now. Ask the hosts for one more.'];

  if (title) title.textContent = copy[0];
  if (body) body.textContent = copy[1];
  if (note) note.textContent = '';
  if (ask) {
    ask.hidden = budget.requestable === false;
    ask.disabled = false;
    ask.textContent = 'Ask the hosts for more';
  }

  hideGateNotFound();
  show(card);
  setGateError('');
  hide($('#otp-form'));
  show($('#phone-form'));
}

function hideGateBudget() {
  hide($('#gate-budget'));
}

/** The guest tapped "Ask the hosts for more". */
async function askForOtpTopUp() {
  const ask = $('#gate-budget-ask');
  const note = $('#gate-budget-note');
  const phone = pendingPhone || composePhone(currentDial(), ($('#phone-input') || {}).value || '');

  if (!phone) {
    if (note) note.textContent = 'Type your number first so the hosts know who is asking.';
    return;
  }

  setBusy(ask, true, 'Asking…');
  try {
    const result = await api.requestOtp(phone, 'Ran out of codes while signing in.');
    if (note) note.textContent = `💌 ${result.message || 'We let the hosts know.'}`;
    if (ask) {
      ask.hidden = true;
      ask.disabled = false;
    }
    showToast(result.message || 'We let the hosts know.', 'success', 7000);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      showGateNotFound(err.message);
      return;
    }
    if (note) note.textContent = failMessage(err);
    if (ask) ask.disabled = false;
  } finally {
    setBusy(ask, false);
  }
}

/* ----------------------- the code on the screen (fallback) ----------------- */
/*
 * The texts can fail for reasons nobody can fix from here: the hosts' credits ran
 * out, the SMS provider is down, the carrier dropped the message. Once the server
 * has seen that happen for this number, it will swap the text for a one-time code
 * shown right here - `/api/otp/fallback`. Only numbers on the guest list get one,
 * it is single-use, and the hosts can switch it off in the dashboard.
 */

/** "Text not arriving?" - only ever offered after a send went wrong. */
function showScreenFallback() {
  const button = $('#phone-fallback');
  if (!button) return;
  // The button belongs to 'both': in 'screen' the code arrives by itself, and in
  // 'sms' the text is the only way in.
  const otp = state.sms.otp || {};
  if (otp.login !== 'both' || otp.fallback === false) {
    button.hidden = true;
    return;
  }
  button.hidden = false;
  button.disabled = false;
}

/** Back to a clean gate: no button, no printed code. */
function hideScreenFallback() {
  const button = $('#phone-fallback');
  if (button) button.hidden = true;
  hideScreenCodePanel();
  state.screen.ready = false;
  state.screen.failed = 0;
}

function hideScreenCodePanel() {
  hide($('#otp-screen'));
  state.screen.code = '';
}

/** Remembers what the server said about this number's failed texts. */
function noteFallbackState(fallback) {
  if (!fallback) return;
  state.screen.failed = Number(fallback.failed) || 0;
  state.screen.after = Number(fallback.after) || 1;
  state.screen.ready = Boolean(fallback.ready);
  if (fallback.enabled !== false) showScreenFallback();
}

/** The guest tapped "Text not arriving? Show a one-time code on this screen". */
async function useScreenCode() {
  const button = $('#phone-fallback');
  const phone = pendingPhone || composePhone(currentDial(), ($('#phone-input') || {}).value || '');

  if (!phone) {
    setGateError('Type your mobile number first, then ask for the code on this screen.');
    return;
  }

  setGateError('');
  hideGateNotFound();
  setBusy(button, true, 'Getting your code…');

  try {
    const result = await api.screenCode(phone);
    pendingPhone = result.phone || phone;

    const minutes = Math.max(1, Math.round((result.expiresIn || 600) / 60));
    text(
      $('#otp-screen-note'),
      state.sms.otp && state.sms.otp.login === 'screen'
        ? `Here is your one-time code for this screen. It works once, for ${minutes} minutes.`
        : `Your text did not go through, so here is a code for this screen instead. It works once, for ${minutes} minutes.`
    );

    setGateStep('otp'); // bring the code box up, then fill it in
    text($('#gate-title'), 'Your code is on this screen');
    state.screen.code = String(result.code || '').replace(/\D/g, '');
    const codeNode = $('#otp-screen-code');
    if (codeNode) codeNode.textContent = state.screen.code || '—';
    show($('#otp-screen'));

    const input = $('#otp-input');
    if (input && state.screen.code) input.value = state.screen.code;
    text($('#otp-hint'), 'The code above is already filled in - tap “Verify” to open your invitation.');
    if (button) button.hidden = true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      showGateNotFound(err.message);
      return;
    }
    noteFallbackState(err instanceof ApiError && err.details ? err.details.fallback : null);
    setGateError(failMessage(err));
  } finally {
    setBusy(button, false);
  }
}

function handleGateError(err) {
  if (err instanceof ApiError && err.status === 404) {
    showGateNotFound(err.message);
    return;
  }

  // Did the server tell us a code on the screen is possible? Remember it, and
  // keep the budget card's own copy for "the credits ran out" (where the guest
  // can either ask the hosts or take the screen code).
  noteFallbackState(err instanceof ApiError && err.details ? err.details.fallback : null);

  const budget = err instanceof ApiError && err.details ? err.details.budget : null;
  if (budget && (err.status === 429 || err.status === 403)) {
    if (budget.reason === 'cooldown') {
      setGateError(failMessage(err));
      return;
    }
    showGateBudget({ budget });
    return;
  }
  setGateError(failMessage(err));
}

/* --------------------------- firebase phone sign-in ------------------------ */

async function loadFirebaseSdk() {
  if (state.firebase.sdk) return state.firebase.sdk;
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;
  const [appMod, authMod] = await Promise.all([import(`${base}/firebase-app.js`), import(`${base}/firebase-auth.js`)]);
  state.firebase.sdk = { appMod, authMod };
  return state.firebase.sdk;
}

function firebaseMessage(err) {
  const code = String((err && err.code) || '');
  switch (code) {
    case 'auth/invalid-phone-number':
      return 'That number does not look right for the country code you picked.';
    case 'auth/invalid-verification-code':
      return 'That code is not right. Please check and try again.';
    case 'auth/code-expired':
      return 'That code expired. Please request a new one.';
    case 'auth/too-many-requests':
      return 'Firebase blocked further codes to this device for now. Use the code on this screen, or try again in a few minutes.';
    case 'auth/quota-exceeded':
      return 'Firebase has used up its SMS quota for today.';
    case 'auth/captcha-check-failed':
      return 'The browser check failed. Reload the page and try again.';
    case 'auth/unauthorized-domain':
      return 'This site is not authorised in Firebase (Authentication -> Settings -> Authorized domains).';
    case 'auth/operation-not-allowed':
      return 'Phone sign-in is switched off in the Firebase project. Turn on Authentication -> Sign-in method -> Phone.';
    case 'auth/billing-not-enabled':
      return 'The Firebase project needs the Blaze (pay as you go) plan before it will send SMS.';
    case 'auth/invalid-app-credential':
      // Firebase rejected the browser check for this attempt. If another number
      // still gets a text from the same browser, the web config is fine and this
      // number (or the number of tries on it) is what Firebase objected to.
      return 'Firebase would not send the text to this number. Wait a few minutes and try again, or use the code on this screen.';
    case 'auth/network-request-failed':
      return 'The browser could not reach Firebase. Check the connection, or use the code on this screen.';
    default:
      return code ? `Firebase could not send the code (${code}).` : (err && err.message) || 'Firebase could not send the code.';
  }
}

/** Firebase Auth sends the SMS; the browser then hands the ID token to our server. */
async function startFirebaseLogin(phone, known) {
  const firebase = state.sms.firebase;
  const web = firebase && firebase.webConfig;
  if (!web || !web.apiKey || !web.projectId) {
    throw new ApiError(400, 'The host has not finished the Firebase setup yet. Please try again later.');
  }
  if (!firebase.ready) {
    throw new ApiError(503, 'The host still needs to add the Firebase server key. Please try again later.');
  }

  let sdk;
  try {
    sdk = await loadFirebaseSdk();
  } catch {
    throw new ApiError(
      0,
      'Could not load Firebase. Check your internet connection (or the Firebase web config in the dashboard).'
    );
  }

  const { appMod, authMod } = sdk;
  const app = appMod.getApps().find((candidate) => candidate.name === 'invite') || appMod.initializeApp(web, 'invite');
  const auth = state.firebase.auth || authMod.getAuth(app);
  state.firebase.auth = auth;
  auth.languageCode = 'en';

  if (!state.firebase.verifier) {
    state.firebase.verifier = new authMod.RecaptchaVerifier(auth, 'recaptcha-container', { size: 'invisible' });
  }

  // Ask the server for permission before Firebase spends a credit. This is the
  // only place the budget is charged for the Firebase path, so a hacker poking
  // the page cannot text numbers the host never approved.
  const reserved = await api.startOtp(phone);
  state.firebase.sendId = reserved.sendId || '';

  try {
    state.firebase.confirmation = await authMod.signInWithPhoneNumber(auth, phone, state.firebase.verifier);
  } catch (err) {
    state.firebase.verifier = null; // a failed challenge cannot be reused
    // The error code (auth/...) is the only way to tell why no SMS left Firebase:
    // the dashboard log keeps it, and the console shows the whole thing.
    const reason = String((err && err.code) || '').slice(0, 60);
    console.warn(`[firebase] phone sign-in failed: ${reason || (err && err.message) || 'unknown'}`);
    // No SMS went out, so hand the credit back. The browser is the only witness
    // of a Firebase failure, so it reports it - that counts towards the screen
    // code the guest can then ask for. The call is awaited because the very next
    // thing the guest sees is the "code on this screen" offer, and the server only
    // hands one out once this failure is on record.
    if (state.firebase.sendId) {
      try {
        const result = await api.cancelOtp(phone, state.firebase.sendId, true, reason);
        noteFallbackState(result && result.fallback);
      } catch {
        /* the credit is gone either way - the reason already reached the console */
      }
      state.firebase.sendId = '';
    }
    throw new ApiError(502, firebaseMessage(err));
  }

  pendingPhone = phone;
  const name = known && known.name ? `, ${firstName(known.name)}` : '';
  text($('#otp-hint'), `We texted a 6 digit code to ${prettyPhone(phone)}${name}. It is valid for 10 minutes.`);
  setGateStep('otp');
  showToast('Code sent. Check your messages.', 'success');
}

async function completeFirebaseLogin(code) {
  const { confirmation } = state.firebase;
  const authMod = state.firebase.sdk && state.firebase.sdk.authMod;
  if (!confirmation || !authMod) throw new ApiError(400, 'Please request a new code.');

  let credential;
  try {
    credential = await confirmation.confirm(code);
  } catch (err) {
    throw new ApiError(401, firebaseMessage(err));
  }

  const idToken = await credential.user.getIdToken(true);
  const session = await api.firebaseSession(idToken, state.firebase.sendId);

  state.firebase.confirmation = null;
  state.firebase.sendId = '';
  try {
    await authMod.signOut(state.firebase.auth);
  } catch {
    /* signing out of Firebase is a nicety - the invitation token is what matters */
  }
  return session;
}

/* ------------------------------ gate handlers ----------------------------- */

async function submitPhone(event) {
  if (event) event.preventDefault();
  const input = $('#phone-input');
  const dial = currentDial();
  const phone = composePhone(dial, (input && input.value) || '');
  const digits = phone.replace(/\D/g, '');

  if (!phone || digits.length < 8 || digits.length > 15) {
    setGateError('Please enter a valid mobile number.');
    if (input) input.focus();
    return;
  }

  try {
    localStorage.setItem(COUNTRY_KEY, dial);
  } catch {
    /* private mode - no problem */
  }

  const button = $('#phone-submit');
  setGateError('');
  hideGateNotFound();
  hideGateBudget();
  setBusy(button, true, state.sms.otp && state.sms.otp.login === 'screen' ? 'Getting your code…' : 'Sending…');
  pendingPhone = phone;

  try {
    // Only numbers already on the guest list get a code - the check comes first.
    const known = await api.checkGuest(phone);

    // The hosts may be running the party on screen codes alone: no text, no
    // Firebase, no credit - the code is handed out right here and now.
    const otpState = state.sms.otp || {};
    if (otpState.login === 'screen') {
      await useScreenCode();
      return;
    }

    // Codes are switched off for everyone right now - no point asking the
    // server for one, just offer the "ask the hosts" card.
    if (otpState.paused && !otpState.bypass) {
      showGateBudget({ budget: { reason: 'paused', requestable: true } });
      return;
    }

    if (state.sms.mode === 'firebase') {
      await startFirebaseLogin(phone, known);
      return;
    }

    const sent = await api.sendOtp(phone);
    pendingPhone = sent.phone || phone;
    const minutes = Math.max(1, Math.round((sent.expiresIn || 600) / 60));
    text(
      $('#otp-hint'),
      sent.devHint
        ? `🔧 ${sent.devHint}`
        : `We texted a 6 digit code to ${prettyPhone(pendingPhone)}. It is valid for ${minutes} minutes.`
    );
    setGateStep('otp');
    showToast('Code sent. Check your messages.', 'success');
  } catch (err) {
    handleGateError(err);
    // A refusal or a provider hiccup both mean "no text arrived" - offer the
    // screen code. The server still decides whether this number may have one.
    showScreenFallback();
  } finally {
    setBusy(button, false);
  }
}

async function submitOtp(event) {
  if (event) event.preventDefault();
  const input = $('#otp-input');
  const code = ((input && input.value) || '').replace(/\D/g, '');
  
  // 1. Clear any previous error message right under the box
  text($('#otp-error'), '');
  hide($('#otp-error'));

  if (code.length < 4) {
    // 2. Show the error right under the box if they typed too few digits
    text($('#otp-error'), 'Enter the full 6-digit code.');
    show($('#otp-error'));
    if (input) input.focus();
    return;
  }

  const button = $('#otp-submit');
  setGateError(''); // Clear the bottom error (just in case)
  setBusy(button, true, 'Verifying…');

  try {
    // The code printed on the screen came from our own server (the Firebase text
    // never went out), so it is checked by /api/verify-otp. A Firebase
    // confirmation only exists when Firebase itself sent the SMS.
    const screenCode = Boolean(state.screen.code);
    const result =
      state.sms.mode === 'firebase' && !screenCode
        ? await completeFirebaseLogin(code)
        : await api.verifyOtp(pendingPhone, code);

    if (screenCode) hideScreenCodePanel();
    // The Super Admin decides whether this device remembers the sign-in and for
    // how many days; the server mints the token with that lifetime.
    setToken(result.token, { remember: result.remember !== false });
    const guest = { name: result.name, phone: result.phone, invitedBy: result.invitedBy, kids: result.kids };
    storeGuest(guest);
    await enter(guest, { welcome: true });
    if (result.remember === false) {
      showToast('You will stay signed in until this tab closes.', 'info', 5200);
    } else if (Number(result.sessionDays) > 1) {
      showToast(`This device stays signed in for ${result.sessionDays} days.`, 'info', 5200);
    }
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      setGateStep('phone');
      showGateNotFound(err.message);
      return;
    }
    
    // 3. Show the error right under the box if the code was wrong
    text($('#otp-error'), failMessage(err));
    show($('#otp-error'));
    
    if (isAuthError(err) || err.status === 410 || err.status === 423 || err.status === 502) {
      text($('#otp-hint'), 'Need a new code? Use “Use a different number” and send again.');
    }
  } finally {
    setBusy(button, false);
  }
}

/* ------------------------- guest session and welcome ----------------------- */

const firstName = (fullName) => String(fullName || 'friend').trim().split(/\s+/)[0] || 'friend';

function applyGuest(guest) {
  const chip = $('#guest-chip');
  if (!chip) return;
  // A preview is not a sign-in: there is no guest identity to show or switch.
  if (state.preview) {
    chip.hidden = true;
    return;
  }
  chip.textContent = '';
  chip.append(el('span', '', `${kidEmojis(state.kids)}`));
  chip.append(el('span', '', `${firstName(guest.name)} · invited by ${listKidNames(state.kids)}`));

  if (state.readOnly) {
    // A relative: this is somebody else's invite, so there is nothing to sign "as"
    // and the only action worth offering is passing the link on.
    chip.append(el('span', '', '· view only'));
    const share = el('button', 'chip-share', 'Share');
    share.type = 'button';
    on(share, 'click', openSharePanel);
    chip.append(share);

    const out = el('button', '', 'sign out');
    out.type = 'button';
    on(out, 'click', signOutOfShare);
    chip.append(out);
    chip.hidden = false;
    return;
  }

  const share = el('button', 'chip-share', 'Share');
  share.type = 'button';
  share.title = 'Send this invitation to a relative';
  on(share, 'click', openSharePanel);
  chip.append(share);

  if (shareConfig().enabled === false) share.hidden = true;

  const switchLink = el('a', '', 'not you?');
  switchLink.href = '#';
  switchLink.setAttribute('role', 'button');
  on(switchLink, 'click', (event) => {
    event.preventDefault();
    switchGuest();
  });
  chip.append(switchLink);
  chip.hidden = false;
}

/**
 * Guest-only shop shortcuts in the invitation header. The links stay hidden
 * until a verified invitee enters, so a signed-out visitor cannot mistake the
 * public marketplace CTA for a private action.
 */
function syncGuestShopLinks() {
  const slug = (TENANT && TENANT.slug) || '';
  document.querySelectorAll('[data-guest-shop]').forEach((anchor) => {
    // Guest-only shortcuts have no meaning before the site is published.
    if (state.preview) {
      anchor.hidden = true;
      return;
    }
    // Invitees shop for a normal gift. Return-gift bundles are a host-only tool.
    const params = new URLSearchParams({ purpose: 'gift', delivery: 'invitee' });
    if (slug) params.set('site', slug);
    anchor.href = `/gift-shop?${params.toString()}`;
    anchor.hidden = false;
  });
}

function switchGuest() {
  if (state.preview) return;
  if (state.demo) {
    showToast('Demo mode starts fresh on reload.', 'info');
    return;
  }
  if (state.readOnly) {
    signOutOfShare();
    return;
  }
  const sure = window.confirm('Switch to a different guest? You will need your phone number again.');
  if (!sure) return;
  stopMusic();
  syncMusicButton();
  clearToken();
  clearGuest();
  state.guest = null;
  window.location.assign(window.location.pathname);
}

function showWelcome(guest) {
  const overlay = $('#welcome');
  if (!overlay) {
    document.body.classList.remove('is-locked');
    return;
  }
  text($('#welcome-name'), state.readOnly ? `You're seeing ${firstName(guest.name)}'s invite` : `Hey ${firstName(guest.name)}!`);
  const turning = state.kids.map((id) => KIDS[id].turning).join(' & ');
  text($('#welcome-kid'), `${listKidNames(state.kids)} — turning ${turning}`);
  text($('#welcome-sub'), `${formatParty(state.config.partyDate)} · ${state.config.venue.name}`);
  overlay.hidden = false;
  document.body.classList.add('is-locked');
  const go = $('#welcome-go');
  if (go) go.focus();
}

function dismissWelcome() {
  hide($('#welcome'));
  document.body.classList.remove('is-locked');
  burstConfetti(90);
  if (state.config.music && state.config.music.enabled !== false && !music.playing) {
    startMusic({ silent: true });
    syncMusicButton();
  }
}

function handleSessionExpired(message) {
  // Preview mode has no session to expire. Keep the page visible instead of
  // replacing the owner's preview with the guest phone gate.
  if (state.preview) return;
  const wasShared = Boolean(state.readOnly);

  clearToken();
  clearGuest();
  if (wasShared) {
    const share = { token: state.share.token, name: (state.guest && state.guest.name) || '', phone: (state.guest && state.guest.phone) || '' };
    clearShareToken();
    clearShare();
    state.readOnly = false;
    state.guest = null;
    openGate(message || 'This share link stopped working. Ask for a fresh one.');
    lockGateToSharedInvite(share);
    return;
  }

  state.guest = null;
  openGate(message || 'Your sign-in expired. Please verify your number again.');
}

async function enter(guest, options = {}) {
  state.guest = guest;
  state.preview = Boolean(options.preview);
  state.readOnly = Boolean(options.readOnly);
  state.kids = Array.isArray(guest.kids) && guest.kids.length
    ? guest.kids.filter((id) => KID_ORDER.includes(id))
    : kidsForInvite(guest.invitedBy);

  // A real sign-in wins over a shared session left behind on this browser.
  if (!state.readOnly) {
    clearShareToken();
    clearShare();
    state.share.active = false;
  }

  applyGuest(guest);
  applyReadOnly();
  syncGuestShopLinks();
  const gate = $('#gate');
  if (gate) gate.hidden = true;
  show($('#app'));

  if (!revealObserver) initReveal();
  renderKidCards();

  // There is no guest session behind a preview, so /api/rsvp/me and /api/gifts
  // would 401. Show the page shell with safe empty RSVP/wishlist states instead.
  if (state.preview) {
    applyPreviewState();
    return;
  }

  if (state.config.music && state.config.music.enabled !== false && !music.playing) {
    startMusic({ silent: true });
    syncMusicButton();
  }

  if (options.welcome) {
    showWelcome(guest);
  } else {
    document.body.classList.remove('is-locked');
  }

  await Promise.all([loadGifts(), loadRsvp()]);
}

/* ---------------------------------- gifts --------------------------------- */

function giftKidLabel(gift) {
  return gift.shared ? 'All three girls' : listKidNames(gift.forKids || []);
}

function giftPurchaseUrl(gift) {
  // Invitees buy a normal gift. Return-gift bundles belong to the host console.
  const params = new URLSearchParams({
    purpose: 'gift',
    delivery: 'invitee',
  });
  const slug = (TENANT && TENANT.slug) || '';
  if (slug) params.set('site', slug);
  if (gift.productId) params.set('product', gift.productId);
  return `/gift-shop?${params.toString()}`;
}

function giftPriceLabel(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return '';
  return `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}

function buildGiftCard(gift) {
  const card = el('article', 'gift-card reveal');
  if (gift.myQty > 0) card.classList.add('is-claimed');

  if (gift.image) {
    const photo = el('img', 'gift-photo');
    photo.src = gift.image;
    photo.alt = gift.name;
    photo.loading = 'lazy';
    photo.style.cssText = 'width:100%;aspect-ratio:1.4;object-fit:cover;border-radius:16px;margin-bottom:10px';
    card.append(photo);
  }

  const top = el('div', 'gift-top');
  top.append(el('span', 'gift-emoji', gift.emoji || '🎁'));

  const tags = el('div', 'gift-tags');
  const who = el('span', `tag${gift.shared ? ' tag-shared' : ''}`, giftKidLabel(gift));
  tags.append(who);
  if (gift.myQty > 0) tags.append(el('span', 'tag tag-mine', 'Yours'));
  top.append(tags);
  card.append(top);

  card.append(el('h3', 'gift-name', gift.name));
  if (gift.desc) card.append(el('p', 'gift-desc', gift.desc));
  const price = giftPriceLabel(gift.price);
  if (price || gift.vendorName) {
    card.append(
      el(
        'p',
        'gift-meta',
        [price ? `${price}` : '', gift.vendorName ? `from ${gift.vendorName}` : ''].filter(Boolean).join(' · ')
      )
    );
  }
  if (gift.productId) {
    const badge = el('span', 'tag tag-shared', 'Gift to purchase');
    card.append(badge);
  }

  const progress = el('div', 'progress');
  progress.setAttribute('role', 'img');
  progress.setAttribute('aria-label', `${gift.claimed} of ${gift.totalWanted} claimed`);
  const bar = el('div', 'progress-bar');
  bar.style.width = `${Math.round((gift.claimed / gift.totalWanted) * 100)}%`;
  progress.append(bar);
  card.append(progress);

  const meta = el('p', 'gift-meta');
  meta.append(el('span', '', `${gift.claimed} of ${gift.totalWanted} claimed`));
  meta.append(el('span', '', gift.remaining > 0 ? `${gift.remaining} still needed` : 'All claimed'));
  card.append(meta);

  if (gift.myQty > 0) {
    card.append(el('p', 'gift-claimed-note', `You are bringing ${gift.myQty} of these 🎀`));
  }

  const actions = el('div', 'gift-actions');
  if (gift.productId) {
    const buy = el('a', 'btn btn-soft', 'Buy this gift ↗');
    buy.href = giftPurchaseUrl(gift);
    buy.target = '_blank';
    buy.rel = 'noopener';
    actions.append(buy);
  }
  if (state.readOnly) {
    // A shared invite looks at the wishlist, it never claims from it.
    const note = el('p', 'gift-meta', 'View only - claim gifts from your own invitation.');
    actions.append(note);
    card.append(actions);
    return card;
  }
  if (gift.myQty > 0) {
    const undo = el('button', 'btn btn-ghost', 'Un-claim');
    undo.type = 'button';
    on(undo, 'click', () => releaseGift(gift, undo));
    actions.append(undo);
  }
  if (gift.remaining > 0) {
    const claim = el('button', 'btn btn-primary', gift.myQty > 0 ? 'Add one more' : 'Claim this gift');
    claim.type = 'button';
    on(claim, 'click', () => claimGift(gift, claim));
    actions.append(claim);
  }
  if (!actions.childElementCount) {
    const full = el('button', 'btn btn-ghost', 'Fully claimed');
    full.type = 'button';
    full.disabled = true;
    actions.append(full);
  }
  card.append(actions);
  return card;
}

function renderGifts() {
  const grid = $('#gift-grid');
  const empty = $('#gift-empty');
  if (!grid) return;

  grid.textContent = '';
  const gifts = state.gifts || [];

  if (empty) empty.hidden = gifts.length > 0;
  if (!gifts.length) {
    text($('#gifts-lede'), 'The wishlist is being written. Check back soon — or just bring cake 🍰');
    return;
  }

  const openCount = gifts.filter((gift) => gift.remaining > 0).length;
  text(
    $('#gifts-lede'),
    state.readOnly
      ? 'You are looking at a shared invitation, so the wishlist is view-only - claiming gifts is for the guest who invited you.'
      : openCount
        ? `Claim a gift so nobody buys the same thing twice. ${openCount} ${openCount === 1 ? 'idea is' : 'ideas are'} still open.`
        : 'Every gift on the list has been claimed — your presence is genuinely enough!'
  );

  gifts.forEach((gift) => {
    const card = buildGiftCard(gift);
    grid.append(card);
    observeReveal(card);
  });
}

function mergeGift(updated, myQty) {
  state.gifts = state.gifts.map((gift) => {
    if (gift.id !== updated.id) return gift;
    return { ...gift, ...updated, myQty: Number.isFinite(Number(myQty)) ? Number(myQty) : updated.myQty };
  });
  renderGifts();
}

async function claimGift(gift, button) {
  if (state.preview) {
    showToast('This is a preview — publish your site before guests claim gifts.', 'info');
    return;
  }
  setBusy(button, true, 'Claiming…');
  try {
    const result = await api.claimGift(gift.id, 1);
    mergeGift(result.gift, result.myQty);
    showToast(`Saved — ${gift.name} is on your list.`, 'success');
    burstConfetti(40);
  } catch (err) {
    if (isAuthError(err)) {
      handleSessionExpired();
      return;
    }
    setBusy(button, false);
    showToast(failMessage(err), 'error');
  }
}

async function releaseGift(gift, button) {
  if (state.preview) return;
  setBusy(button, true, 'Removing…');
  try {
    const result = await api.unclaimGift(gift.id);
    mergeGift(result.gift, 0);
    showToast(`Released ${gift.name}. Thank you for keeping the list tidy.`, 'info');
  } catch (err) {
    if (isAuthError(err)) {
      handleSessionExpired();
      return;
    }
    setBusy(button, false);
    showToast(failMessage(err), 'error');
  }
}

async function loadGifts() {
  try {
    const data = await api.getGifts();
    state.gifts = Array.isArray(data.gifts) ? data.gifts : [];
    renderGifts();
  } catch (err) {
    if (isAuthError(err)) {
      handleSessionExpired();
      return;
    }
    state.gifts = [];
    renderGifts();
    showToast(`Could not load the gift list: ${failMessage(err)}`, 'error');
  }
}

/* ---------------------------------- rsvp ---------------------------------- */

const MAX_GUESTS = 20;

function clampInt(value, min, max, fallback) {
  const num = Number.parseInt(value, 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

const rsvpAttending = (rsvp) => Boolean(rsvp) && (rsvp.attending === true || rsvp.attending === 'yes');

const rsvpSettings = () => ({ ...RSVP_DEFAULTS, ...(state.rsvpSettings || {}) });

function rsvpMaxGuests() {
  return clampInt(rsvpSettings().maxGuests, 1, MAX_GUESTS, MAX_GUESTS);
}

function rsvpUi() {
  return {
    yes: $('#rsvp-yes'),
    no: $('#rsvp-no'),
    details: $('#rsvp-details'),
    guests: $('#rsvp-guests'),
    veg: $('#rsvp-veg'),
    nonVeg: $('#rsvp-nonveg'),
    guestsField: $('#rsvp-guests-field'),
    vegField: $('#rsvp-veg-field'),
    nonVegField: $('#rsvp-nonveg-field'),
    prefField: $('#rsvp-pref-field'),
    prefOptions: $('#rsvp-pref-options'),
    menuField: $('#rsvp-menu-field'),
    menuOptions: $('#rsvp-menu-options'),
    noteField: $('#rsvp-note-field'),
    note: $('#rsvp-note'),
    counts: $('#rsvp-counts'),
    defaultsHint: $('#rsvp-defaults-hint'),
    form: $('#rsvp-form'),
    thanks: $('#rsvp-thanks'),
  };
}

/* ------------------------- rsvp form customisation ------------------------- */

function renderChoiceOptions(container, options, name, type) {
  if (!container) return;
  container.textContent = '';

  options.forEach((option, index) => {
    const label = el('label');
    const input = document.createElement('input');
    input.type = type;
    input.name = name;
    input.value = option.value;
    if (type === 'radio' && index === 0) input.checked = true;
    const span = el('span', '', option.emoji ? `${option.emoji} ${option.label}` : option.label);
    label.append(input, span);
    container.append(label);
  });

  if (!container.dataset.wired) {
    container.dataset.wired = '1';
    on(container, 'change', syncRsvpSummary);
  }
}

function selectedPreference() {
  const input = $('#rsvp-pref-options input:checked');
  return input ? input.value : '';
}

function selectedMenu() {
  return $$('#rsvp-menu-options input:checked').map((input) => input.value);
}

/** Applies the host's RSVP settings (labels, limits, menu) to the form. */
function applyRsvpSettings(raw) {
  const merged = { ...RSVP_DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
  merged.preferenceOptions = normalizeChoiceOptions(merged.preferenceOptions);
  merged.menuOptions = normalizeChoiceOptions(merged.menuOptions, { withMeta: true });
  state.rsvpSettings = merged;

  

  text($('#rsvp-guests-label'), merged.askGuests === false ? 'Guests' : 'Total guests');
  text($('#rsvp-veg-label'), merged.vegLabel);
  text($('#rsvp-nonveg-label'), merged.nonVegLabel);
  text($('#rsvp-pref-legend'), merged.preferenceLabel);
  text($('#rsvp-menu-legend'), merged.menuLabel);
  text($('#rsvp-menu-hint'), merged.menuHint);
  text($('#rsvp-note-label'), merged.noteLabel);
  text($('#rsvp-note-hint'), merged.noteHint);

  const noteInput = $('#rsvp-note');
  if (noteInput) {
    const noteMax = clampInt(merged.noteMax, 0, 1000, 300);
    noteInput.maxLength = noteMax || 1000;
    noteInput.disabled = merged.askNote === false || !noteMax;
  }

  const guestsField = $('#rsvp-guests-field');
  const vegField = $('#rsvp-veg-field');
  const nonVegField = $('#rsvp-nonveg-field');
  if (guestsField) guestsField.hidden = merged.askGuests === false;
  if (vegField) vegField.hidden = merged.askMealSplit === false;
  if (nonVegField) nonVegField.hidden = merged.askMealSplit === false;

  renderChoiceOptions($('#rsvp-pref-options'), merged.preferenceOptions, 'preference', 'radio');
  renderChoiceOptions($('#rsvp-menu-options'), merged.menuOptions, 'menu', 'checkbox');

  syncRsvpSummary();
}

/** Reads the visible inputs and returns plate counts that always add up. */
function readRsvpCounts() {
  const settings = rsvpSettings();
  const ui = rsvpUi();
  const max = rsvpMaxGuests();

  if (settings.askGuests !== false) {
    const guests = clampInt(ui.guests && ui.guests.value, 1, max, 1);
    const nonVeg = settings.askMealSplit === false ? 0 : clampInt(ui.nonVeg && ui.nonVeg.value, 0, guests, 0);
    return { guests, nonVeg, veg: guests - nonVeg };
  }

  if (settings.askMealSplit !== false) {
    const nonVeg = clampInt(ui.nonVeg && ui.nonVeg.value, 0, max, 0);
    const vegPlates = clampInt(ui.veg && ui.veg.value, 0, max, 1);
    const guests = clampInt(nonVeg + vegPlates, 1, max, 1);
    const safeNonVeg = Math.min(nonVeg, guests);
    return { guests, nonVeg: safeNonVeg, veg: guests - safeNonVeg };
  }

  return { guests: 1, nonVeg: 0, veg: 1 };
}

function syncRsvpSummary() {
  const settings = rsvpSettings();
  const ui = rsvpUi();
  const attending = Boolean(ui.yes && ui.yes.checked);

  if (ui.details) ui.details.hidden = !attending;

  const { guests, nonVeg, veg } = readRsvpCounts();
  const split = settings.askMealSplit !== false;
  const noteMax = clampInt(settings.noteMax, 0, 1000, 300);

  if (ui.prefField) ui.prefField.hidden = !(attending && split && settings.askPreference !== false && nonVeg > 0);
  if (ui.menuField) ui.menuField.hidden = !attending || settings.askMenu === false;
  if (ui.noteField) ui.noteField.hidden = !attending || settings.askNote === false || !noteMax;

  const guestLabel = `${guests} ${guests === 1 ? 'guest' : 'guests'}`;
  const vegLabel = String(settings.vegLabel || 'veg plates').toLowerCase();
  const nonVegLabel = String(settings.nonVegLabel || 'non-veg plates').toLowerCase();
  const plateText = split
    ? `${guestLabel} · ${veg} ${vegLabel} · ${nonVeg} ${nonVegLabel}${nonVeg ? '' : ' (all veg 🥗)'}`
    : guestLabel;

  text(ui.counts, attending ? plateText : 'No plates needed — thank you for letting us know.');
}

/** Veg + non-veg always add up to the guest count; the last edited field wins. */
function reconcileCounts(source) {
  const settings = rsvpSettings();
  const ui = rsvpUi();
  const max = rsvpMaxGuests();

  if (settings.askGuests !== false) {
    const guests = clampInt(ui.guests && ui.guests.value, 1, max, 1);
    let nonVeg = ui.nonVeg ? clampInt(ui.nonVeg.value, 0, guests, 0) : 0;
    if (ui.veg && source === 'veg') nonVeg = guests - clampInt(ui.veg.value, 0, guests, guests);
    if (ui.guests) ui.guests.value = String(guests);
    if (ui.nonVeg && settings.askMealSplit !== false) ui.nonVeg.value = String(nonVeg);
    if (ui.veg && settings.askMealSplit !== false) ui.veg.value = String(guests - nonVeg);
  } else if (settings.askMealSplit !== false) {
    if (ui.nonVeg) ui.nonVeg.value = String(clampInt(ui.nonVeg.value, 0, max, 0));
    if (ui.veg) ui.veg.value = String(clampInt(ui.veg.value, 0, max, 1));
  }

  syncRsvpSummary();
}

/**
 * The host can put an expected head count and plate split on the guest list. Those
 * numbers only pre-fill the form - the guest can change every one of them, and the
 * hint goes away as soon as they do.
 */
function applyRsvpDefaults() {
  const ui = rsvpUi();
  const hint = ui.defaultsHint;
  const defaults = state.rsvpDefaults || {};
  const seats = clampInt(defaults.seats, 0, MAX_GUESTS, 0);

  if (!seats) {
    if (hint) {
      hint.hidden = true;
      hint.textContent = '';
    }
    return false;
  }

  const settings = rsvpSettings();
  const guests = clampInt(seats, 1, rsvpMaxGuests(), 1);
  if (ui.guests) ui.guests.value = String(guests);

  if (settings.askMealSplit !== false) {
    const nonVeg = clampInt(defaults.nonVeg, 0, guests, 0);
    if (ui.nonVeg) ui.nonVeg.value = String(nonVeg);
    if (ui.veg) ui.veg.value = String(guests - nonVeg);
  }
  reconcileCounts('guests');

  if (hint) {
    hint.hidden = false;
    hint.textContent = `Filled in from the guest list: ${guests} ${
      guests === 1 ? 'guest' : 'guests'
    } expected for this invite. Change anything you like before you send.`;
  }
  return true;
}

function hideRsvpDefaultsHint() {
  const hint = $('#rsvp-defaults-hint');
  if (!hint) return;
  hint.hidden = true;
}

function fillRsvpForm(rsvp) {
  const ui = rsvpUi();
  if (!ui.form) return;
  const settings = rsvpSettings();
  const attending = rsvpAttending(rsvp);
  const max = rsvpMaxGuests();

  if (ui.yes) ui.yes.checked = attending;
  if (ui.no) ui.no.checked = !attending;
  if (ui.guests) ui.guests.value = String(clampInt(rsvp.guests, 1, max, 2));
  if (ui.nonVeg) ui.nonVeg.value = String(clampInt(rsvp.nonVeg, 0, max, 1));
  if (ui.veg) ui.veg.value = String(clampInt(rsvp.veg, 0, max, 1));

  const prefOptions = settings.preferenceOptions || [];
  const wanted =
    rsvp.nonVegPreference && prefOptions.some((option) => option.value === rsvp.nonVegPreference)
      ? rsvp.nonVegPreference
      : (prefOptions[0] && prefOptions[0].value) || '';
  $$('#rsvp-pref-options input').forEach((input) => {
    input.checked = input.value === wanted;
  });

  const chosen = new Set(Array.isArray(rsvp.menuChoices) ? rsvp.menuChoices : []);
  $$('#rsvp-menu-options input').forEach((input) => {
    input.checked = chosen.has(input.value);
  });

  if (ui.note) ui.note.value = typeof rsvp.note === 'string' ? rsvp.note : '';

  reconcileCounts('nonveg');
}

function rsvpSummaryText(rsvp) {
  const settings = rsvpSettings();
  const max = rsvpMaxGuests();
  const guests = clampInt(rsvp.guests, 1, max, 1);
  const nonVeg = clampInt(rsvp.nonVeg, 0, guests, 0);
  const veg = clampInt(rsvp.veg, 0, guests, guests - nonVeg);

  const pref = (settings.preferenceOptions || []).find((option) => option.value === rsvp.nonVegPreference);
  const prefText = nonVeg && pref ? ` (${pref.label})` : '';
  const plates =
    settings.askMealSplit === false
      ? ''
      : ` · ${veg} ${String(settings.vegLabel || 'veg plates').toLowerCase()} · ${nonVeg} ${String(
          settings.nonVegLabel || 'non-veg plates'
        ).toLowerCase()}`;

  const menu = (Array.isArray(rsvp.menuChoices) ? rsvp.menuChoices : [])
    .map((value) => (settings.menuOptions || []).find((option) => option.value === value))
    .filter(Boolean)
    .map((option) => (option.emoji ? `${option.emoji} ${option.label}` : option.label));
  const menuText = menu.length ? ` · ${menu.join(', ')}` : '';
  const noteText = rsvp.note ? ` · “${rsvp.note}”` : '';

  return `${guests} ${guests === 1 ? 'guest' : 'guests'}${plates}${prefText}${menuText}${noteText}`;
}

function showThanks(rsvp) {
  const ui = rsvpUi();
  const settings = rsvpSettings();
  const attending = rsvpAttending(rsvp);
  const name = firstName(state.guest && state.guest.name);
  const summary = attending ? rsvpSummaryText(rsvp) : '';

  text($('#thanks-emoji'), attending ? '🎉' : '💐');
  text($('#thanks-title'), fillTemplate(attending ? settings.thanksTitle : settings.declineTitle, { name, summary }));

  if (attending) {
    const when = rsvp.updatedAt ? ` Updated ${formatParty(rsvp.updatedAt)}.` : '';
    text($('#thanks-body'), `${summary}. ${fillTemplate(settings.thanksBody, { name, summary })}${when}`);
  } else {
    text($('#thanks-body'), fillTemplate(settings.declineBody, { name, summary }));
  }

  if (ui.form) ui.form.hidden = true;
  if (ui.thanks) ui.thanks.hidden = false;
}

function showRsvpForm() {
  const ui = rsvpUi();
  if (ui.form) ui.form.hidden = false;
  if (ui.thanks) ui.thanks.hidden = true;
  syncRsvpSummary();
}

async function submitRsvp(event) {
  if (event) event.preventDefault();
  if (state.preview) {
    showToast('This is a preview — publish your site to collect RSVPs.', 'info');
    return;
  }
  const ui = rsvpUi();
  const attending = Boolean(ui.yes && ui.yes.checked);
  const button = $('#rsvp-submit');
  const status = $('#rsvp-status');

  let payload;
  if (!attending) {
    payload = { attending: 'no' };
  } else {
    const settings = rsvpSettings();
    const counts = readRsvpCounts();
    const noteInput = $('#rsvp-note');
    payload = {
      attending: 'yes',
      guests: counts.guests,
      veg: counts.veg,
      nonVeg: counts.nonVeg,
      nonVegPreference:
        counts.nonVeg > 0 && settings.askPreference !== false ? selectedPreference() || 'none' : 'none',
      menuChoices: settings.askMenu === false ? [] : selectedMenu(),
      note:
        settings.askNote === false
          ? ''
          : String((noteInput && noteInput.value) || '').slice(0, clampInt(settings.noteMax, 0, 1000, 300)),
    };
  }

  text(status, 'Saving your RSVP…');
  setBusy(button, true, 'Saving…');
  try {
    const result = await api.saveRsvp(payload);
    state.rsvp = result.rsvp;
    fillRsvpForm(result.rsvp);
    showThanks(result.rsvp);
    text(status, '');
    showToast(rsvpAttending(result.rsvp) ? 'RSVP saved — see you at the party!' : 'Thank you for letting us know.', 'success');
    if (rsvpAttending(result.rsvp)) burstConfetti(120);
  } catch (err) {
    text(status, '');
    if (isAuthError(err)) {
      handleSessionExpired();
      return;
    }
    setBusy(button, false);
    showToast(failMessage(err), 'error');
  }
}

async function loadRsvp() {
  try {
    const data = await api.getRsvp();
    // The host's expected numbers for this invite - used only when there is no
    // answer yet, so a guest's own RSVP always wins.
    state.rsvpDefaults = (data.guest && data.guest.defaults) || (state.guest && state.guest.defaults) || null;
    if (!state.demo && data.guest) {
      state.guest = { ...state.guest, ...data.guest };
      if (Array.isArray(data.guest.kids) && data.guest.kids.length) {
        state.kids = data.guest.kids.filter((id) => KID_ORDER.includes(id));
      }
      // A restored share session learns its hop count from the same call.
      if (state.readOnly && data.share) {
        state.share.depth = Number(data.share.depth) || state.share.depth;
        state.share.maxReshares = Number(data.share.maxReshares) || state.share.maxReshares;
        state.share.canReshare = Boolean(data.share.canReshare);
      }
      applyGuest(state.guest);
    }

    if (state.readOnly) {
      // Nothing to fill in: a relative only gets to see where the invitee stands.
      state.rsvp = data.rsvp || null;
      applyReadOnly();
      return;
    }

    if (data.rsvp) {
      state.rsvp = data.rsvp;
      fillRsvpForm(data.rsvp);
      showThanks(data.rsvp);
    } else {
      state.rsvp = null;
      showRsvpForm();
      applyRsvpDefaults();
    }
  } catch (err) {
    if (isAuthError(err)) {
      handleSessionExpired();
      return;
    }
    if (state.readOnly) return;
    showRsvpForm();
    showToast(`Could not load your RSVP: ${failMessage(err)}`, 'error');
  }
}
/* ------------------------------ shared invites ----------------------------- */

const SHARE_TOKEN_PATTERN = /^[a-f0-9]{16,64}$/i;

/** The share settings: server payload first, then /api/config, then the built-in defaults. */
function shareConfig() {
  const fromState = (state.share && state.share.settings) || null;
  const fromConfig = (state.config && state.config.share) || {};
  return { enabled: true, maxReshares: 2, ttlDays: 14, ...fromConfig, ...(fromState || {}) };
}

/** ?share=<token> from the address bar - read once at boot, then stripped from the URL. */
function readShareParam() {
  const params = new URLSearchParams(window.location.search);
  const token = String(params.get(SHARE_PARAM) || '').trim();
  return SHARE_TOKEN_PATTERN.test(token) ? token : '';
}

/** Keeps the secret token out of screenshots and copy-pasted address bars. */
function stripShareParam() {
  if (!window.history || typeof window.history.replaceState !== 'function') return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has(SHARE_PARAM)) return;
  url.searchParams.delete(SHARE_PARAM);
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
}

/** "2 more passes allowed" - the one sentence that explains the hop limit. */
function shareLimitText(depth, max) {
  const limit = Math.max(0, Number(max) || 0);
  if (!limit) return 'The hosts did not allow this invitation to be passed on.';
  const left = Math.max(0, limit - (Number(depth) || 0));
  if (!left) return `This invitation has been passed on the maximum ${limit} time${limit === 1 ? '' : 's'}.`;
  return `${left} more pass${left === 1 ? '' : 'es'} allowed (host limit: ${limit}).`;
}

function shareMessage(url) {
  const when = formatParty(state.config.partyDate);
  const who = listKidNames(state.kids);
  const from = firstName(state.guest && state.guest.name);
  return `${from} here! Have a look at ${who}'s birthday invitation - ${when} at ${state.config.venue.name}. ${url}`;
}

function whatsappHref(url) {
  return `https://wa.me/?text=${encodeURIComponent(shareMessage(url))}`;
}

async function copyText(value) {
  if (!value) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    /* clipboard blocked - fall back to the old trick */
  }
  const input = $('#share-link');
  if (!input) return false;
  input.focus();
  input.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  }
}

function setShareStatus(message, tone) {
  const node = $('#share-status');
  if (!node) return;
  node.textContent = message || '';
  node.dataset.tone = tone || '';
}


/** Copies a server share payload into `state.share` and repaints whatever is visible. */
function applySharePayload(data) {
  const payload = data && typeof data === 'object' ? data : {};
  const settings = payload.settings ? { ...shareConfig(), ...payload.settings } : shareConfig();
  state.share.settings = settings;
  state.share.link = payload.share || null;
  state.share.links = Array.isArray(payload.links) ? payload.links : [];
  state.share.views = Number.isFinite(Number(payload.totalViews)) ? Number(payload.totalViews) : 0;
  state.share.hops = Number.isFinite(Number(payload.hops)) ? Number(payload.hops) : 0;
  if (payload.share) {
    state.share.token = payload.share.token;
    state.share.maxReshares = Number(payload.share.maxReshares) || settings.maxReshares;
  }
  if (state.guest) applyGuest(state.guest);
  renderSharePanel();
}

/** Repaints the share modal from `state.share` - no network, so it can be called freely. */
function renderSharePanel() {
  const modal = $('#share-modal');
  if (!modal || modal.hidden) return;

  const readOnly = Boolean(state.readOnly);
  const settings = shareConfig();
  const enabled = settings.enabled !== false;
  const link = state.share.link;
  const url = link && link.url ? link.url : '';
  const depth = readOnly ? Number(state.share.depth) || 0 : Number(link && link.depth) || 0;
  const max = readOnly ? Number(state.share.maxReshares) || 0 : Number(settings.maxReshares) || 0;
  const canPass = readOnly ? Boolean(state.share.canReshare) : enabled;

  const input = $('#share-link');
  if (input) input.value = url;

  const copy = $('#share-copy');
  if (copy) copy.disabled = !url;

  const whatsapp = $('#share-whatsapp');
  if (whatsapp) {
    whatsapp.href = url ? whatsappHref(url) : '#';
    whatsapp.setAttribute('aria-disabled', url ? 'false' : 'true');
    whatsapp.style.pointerEvents = url ? '' : 'none';
  }

  const native = $('#share-native');
  if (native) native.hidden = !(typeof navigator !== 'undefined' && typeof navigator.share === 'function');

  const newButton = $('#share-new');
  if (newButton) {
    newButton.hidden = !(enabled && canPass && (readOnly || Boolean(link)));
    newButton.textContent = readOnly ? 'Create a link to pass on' : 'New link';
  }

  const offButton = $('#share-off');
  if (offButton) offButton.hidden = readOnly || !enabled || !link;

  const name = firstName(state.guest && state.guest.name);
  text($('#share-title'), readOnly ? 'Pass this invitation on' : 'Share this invitation');
  text(
    $('#share-lede'),
    readOnly
      ? `You are looking at ${name}'s invitation. Anyone you send a link to sees it as ${name}, read-only - and can pass it on until the host's limit.`
      : `Anyone with this link sees the invitation as ${name}, read-only. They can pass it on, but only as many times as the hosts allow.`
  );

  const stats = readOnly
    ? [`This link was passed on ${depth} time${depth === 1 ? '' : 's'}.`, shareLimitText(depth, max)]
    : link
      ? [
          `${link.views || 0} open${Number(link.views) === 1 ? '' : 's'} · passed on ${state.share.hops} of ${max} times`,
          link.expiresAt ? `Works until ${formatParty(link.expiresAt)}.` : '',
        ]
      : ['No live link yet.'];
  text($('#share-stats'), stats.filter(Boolean).join(' '));

  if (!enabled) setShareStatus('The hosts switched sharing off for this invitation.', 'error');
  else if (!canPass && !url) setShareStatus(shareLimitText(depth, max), 'info');
  else if (!url && !readOnly) setShareStatus('Getting your link…', 'info');
}

async function refreshSharePanel({ mint = false } = {}) {
  if (state.demo) {
    setShareStatus('Demo mode: links are not saved anywhere.', 'info');
    renderSharePanel();
    return;
  }

  // A relative never gets the invitee's own link - only a link they can pass on.
  if (state.readOnly) {
    renderSharePanel();
    return;
  }

  try {
    const data = await api.getShare();
    applySharePayload(data);
    if (mint && !data.share && shareConfig().enabled !== false) {
      const created = await api.createShare();
      applySharePayload(created);
      setShareStatus('Your link is ready. Send it to family.', 'success');
    }
  } catch (err) {
    if (isAuthError(err)) {
      handleSessionExpired();
      return;
    }
    setShareStatus(failMessage(err), 'error');
    renderSharePanel();
  }
}

async function openSharePanel() {
  if (state.preview) {
    showToast('This is a preview — share links work after you publish.', 'info');
    return;
  }
  const modal = $('#share-modal');
  if (!modal) return;
  modal.hidden = false;
  document.body.classList.add('is-locked');
  setShareStatus('', '');
  renderSharePanel();
  await refreshSharePanel({ mint: true });
  const close = $('#share-close');
  if (close) close.focus();
}

function closeSharePanel() {
  const modal = $('#share-modal');
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  document.body.classList.remove('is-locked');
}


/* ------------------------------- share actions ------------------------------ */

async function copyShareLink(button) {
  const url = state.share.link && state.share.link.url;
  if (!url) {
    setShareStatus('Create a link first.', 'error');
    return;
  }
  const copied = await copyText(url);
  setBusy(button, true, 'Copying…');
  setBusy(button, false);
  setShareStatus(
    copied ? 'Link copied. Paste it wherever you like.' : 'Copy did not work - select the link and copy it.',
    copied ? 'success' : 'error'
  );
}

async function nativeShareLink(button) {
  const url = state.share.link && state.share.link.url;
  if (!url || typeof navigator === 'undefined' || typeof navigator.share !== 'function') return;
  setBusy(button, true, 'Opening…');
  try {
    await navigator.share({ title: 'Birthday invitation', text: shareMessage(url), url });
    setShareStatus('Shared!', 'success');
  } catch {
    /* the share sheet was dismissed - nothing worth reporting */
  } finally {
    setBusy(button, false);
  }
}

/** Guest: a fresh link (the old tree stops working). Relative: a link to pass on. */
async function createShareLink(button) {
  if (state.demo) {
    setShareStatus('Demo mode: links are not saved anywhere.', 'info');
    return;
  }

  setBusy(button, true, 'Creating…');
  try {
    if (state.readOnly) {
      const data = await api.reshare();
      state.share.link = data.shared || null;
      if (data.settings) state.share.settings = { ...shareConfig(), ...data.settings };
      if (state.share.link) {
        state.share.depth = Number(state.share.link.depth) || state.share.depth;
        state.share.canReshare = Boolean(state.share.link.canReshare);
      }
      renderSharePanel();
      setShareStatus('Link ready - send it on.', 'success');
    } else {
      const data = await api.createShare();
      applySharePayload(data);
      setShareStatus('New link ready. The old one stopped working.', 'success');
    }
  } catch (err) {
    if (isAuthError(err)) {
      handleSessionExpired();
      return;
    }
    if (err instanceof ApiError && err.details && err.details.shareLimit) state.share.canReshare = false;
    renderSharePanel();
    setShareStatus(failMessage(err), 'error');
  } finally {
    setBusy(button, false);
  }
}

async function switchShareOff(button) {
  if (!window.confirm('Switch sharing off? Every link you shared stops working straight away.')) return;

  setBusy(button, true, 'Stopping…');
  try {
    await api.revokeShare();
    state.share.link = null;
    state.share.links = [];
    state.share.views = 0;
    state.share.hops = 0;
    renderSharePanel();
    if (state.guest) applyGuest(state.guest);
    setShareStatus('Sharing is off - your links no longer open the invitation.', 'success');
  } catch (err) {
    if (isAuthError(err)) {
      handleSessionExpired();
      return;
    }
    setShareStatus(failMessage(err), 'error');
  } finally {
    setBusy(button, false);
  }
}

/* --------------------------- shared-invite session -------------------------- */

/** A shared session may look, never touch: the RSVP form and gift buttons go away. */
function applyReadOnly() {
  const readOnly = Boolean(state.readOnly);
  document.body.classList.toggle('is-readonly', readOnly);

  const notice = $('#rsvp-readonly');
  if (notice) {
    notice.hidden = !readOnly;
    if (readOnly) {
      const name = firstName(state.guest && state.guest.name);
      notice.textContent = `You are looking at ${name}'s invitation, so replying is ${name}'s job. Ask the hosts to add your own number if you would like your own invite.`;
    }
  }

  if (readOnly) {
    hide($('#rsvp-form'));
    hide($('#rsvp-thanks'));
  }
}

/**
 * The owner's preview is a real page with no guest identity. Keep the RSVP form
 * and wishlist area visible so the layout can be checked, but explain that the
 * actions switch on only after publishing.
 */
function applyPreviewState() {
  document.body.classList.add('is-preview');

  const notice = $('#rsvp-readonly');
  if (notice) {
    notice.hidden = false;
    notice.textContent = 'Preview only — RSVP replies and gift claims switch on after you publish.';
  }
  showRsvpForm();

  state.gifts = [];
  renderGifts();
  text($('#gifts-lede'), 'Your wishlist will appear here. Add gifts in Party HQ after you publish.');
  const empty = $('#gift-empty');
  if (empty) empty.hidden = true;
}

/** Turns a /api/share/open (or stored) payload into the read-only session. */
function adoptSharedInvite(data, fallbackToken) {
  const share = (data && data.share) || {};
  const token = share.token || fallbackToken || '';
  state.readOnly = true;
  state.share = {
    ...state.share,
    active: true,
    token,
    depth: Number(share.depth) || 0,
    maxReshares: Number(share.maxReshares) || shareConfig().maxReshares || 0,
    canReshare: Boolean(share.canReshare),
    link: null,
    links: [],
    views: Number(share.views) || 0,
    hops: Number(share.depth) || 0,
    settings: { ...shareConfig(), ...(share.maxReshares ? { maxReshares: Number(share.maxReshares) } : {}) },
  };

  storeShare({
    token,
    name: (data.guest && data.guest.name) || '',
    phone: (data.guest && data.guest.phone) || '',
    depth: state.share.depth,
    maxReshares: state.share.maxReshares,
    canReshare: state.share.canReshare,
    views: state.share.views,
  });
}

async function openSharedInvite(token) {
  try {
    const data = await api.openShare(token);
    setShareToken(data.token || '');
    // A shared session is never a real sign-in: nothing of the invitee's own
    // sign-in may linger on this browser.
    clearToken();
    clearGuest();
    adoptSharedInvite(data, token);
    stripShareParam();

    const guest = { ...(data.guest || {}) };
    if (!Array.isArray(guest.kids) || !guest.kids.length) guest.kids = kidsForInvite(guest.invitedBy);
    await enter(guest, { welcome: true, readOnly: true });
    showToast(
      `You are looking at ${firstName(guest.name)}'s invitation - it is view-only, but you can pass it on.`,
      'info',
      7000
    );
  } catch (err) {
    clearShareToken();
    clearShare();
    openGate(failMessage(err));
  }
}

/** Reload of a browser that already opened a share link. */
async function restoreSharedSession() {
  const stored = getStoredShare();
  if (!stored || !getShareToken()) return false;

  try {
    const data = await api.getRsvp();
    adoptSharedInvite({ guest: data.guest, share: data.share ? { ...data.share, ...stored } : stored }, stored.token);
    const guest = { ...(data.guest || {}) };
    if (!Array.isArray(guest.kids) || !guest.kids.length) guest.kids = kidsForInvite(guest.invitedBy);
    await enter(guest, { welcome: false, readOnly: true });
    return true;
  } catch (err) {
    clearShareToken();
    clearShare();
    if (isAuthError(err)) {
      openGate(failMessage(err));
      return true;
    }
    return false;
  }
}

/** "Sign out" inside a shared session: only the invitee's number may sign back in. */
function signOutOfShare() {
  const share = {
    token: state.share.token,
    name: (state.guest && state.guest.name) || '',
    phone: (state.guest && state.guest.phone) || '',
  };

  closeSharePanel();
  stopMusic();
  syncMusicButton();
  clearShareToken();
  clearShare();
  clearToken();
  clearGuest();
  state.guest = null;
  state.readOnly = false;
  state.share = {
    active: false,
    token: '',
    depth: 0,
    maxReshares: 0,
    canReshare: false,
    link: null,
    links: [],
    views: 0,
    hops: 0,
    settings: shareConfig(),
  };

  openGate('You signed out of the shared invitation.');
  // The token stays in memory (never in storage) so "open the shared invitation again"
  // can work without asking anyone for a new link.
  state.share.token = share.token;
  state.share.active = false;
  lockGateToSharedInvite(share);
}

/**
 * The signed-out shared gate: the number is pre-filled and locked, because this link
 * only ever stands for the invitee. Re-opening the link needs no code at all.
 */
function lockGateToSharedInvite(share) {
  const card = $('#gate-share');
  if (!card) return;

  const name = firstName(share && share.name);
  const phone = String((share && share.phone) || '');
  text($('#gate-share-body'), `${name}'s invitation was shared with you. Only ${prettyPhone(phone)} can sign in from this link.`);
  show(card);

  const open = $('#gate-share-open');
  if (open) open.hidden = !state.share.token && !(share && share.token);

  const parts = splitGuestPhone(phone);
  const input = $('#phone-input');
  if (input && parts.national) {
    input.value = parts.national;
    input.readOnly = true;
    input.setAttribute('aria-readonly', 'true');
  }
  const country = $('#phone-country');
  if (country && parts.countryCode) {
    if (!Array.from(country.options).some((option) => option.value === parts.countryCode)) {
      country.insertAdjacentHTML('beforeend', `<option value="${parts.countryCode}">${parts.countryCode}</option>`);
    }
    country.value = parts.countryCode;
    country.disabled = true;
  }
  const submit = $('#phone-submit');
  if (submit) submit.disabled = true;
}

function hideGateShare() {
  hide($('#gate-share'));
  const input = $('#phone-input');
  if (input) {
    input.readOnly = false;
    input.removeAttribute('aria-readonly');
  }
  const country = $('#phone-country');
  if (country) country.disabled = false;
  const submit = $('#phone-submit');
  if (submit) submit.disabled = false;
}

/** "Open the shared invitation again" - no SMS, the link itself is the key. */
async function reopenSharedInvite() {
  const token = state.share.token || (getStoredShare() || {}).token || '';
  if (!token) {
    setGateError('That link is no longer on this device. Ask for it again.');
    return;
  }
  await openSharedInvite(token);
}

/* ------------------------------- event wiring ------------------------------ */

function wireEvents() {
  on($('#phone-form'), 'submit', submitPhone);
  on($('#otp-form'), 'submit', submitOtp);
  on($('#phone-fallback'), 'click', useScreenCode);
  on($('#otp-back'), 'click', () => {
    hideGateNotFound();
    setGateStep('phone');
  });
  on($('#gate-soft-retry'), 'click', () => {
    hideGateNotFound();
    setGateStep('phone');
  });
  on($('#gate-budget-ask'), 'click', askForOtpTopUp);
  on($('#gate-budget-retry'), 'click', () => {
    hideGateBudget();
    setGateStep('phone');
  });
  on($('#phone-country'), 'change', () => {
    try {
      localStorage.setItem(COUNTRY_KEY, currentDial());
    } catch {
      /* ignore */
    }
  });

  on($('#welcome-go'), 'click', dismissWelcome);

  on($('#share-close'), 'click', closeSharePanel);
  $$('[data-share-close]').forEach((node) => on(node, 'click', closeSharePanel));
  on($('#share-copy'), 'click', () => copyShareLink($('#share-copy')));
  on($('#share-native'), 'click', () => nativeShareLink($('#share-native')));
  on($('#share-refresh'), 'click', () => refreshSharePanel({ mint: false }));
  on($('#share-new'), 'click', () => createShareLink($('#share-new')));
  on($('#share-off'), 'click', () => switchShareOff($('#share-off')));
  on($('#gate-share-open'), 'click', reopenSharedInvite);

  on($('#rsvp-form'), 'submit', submitRsvp);
  on($('#rsvp-edit'), 'click', showRsvpForm);
  on($('#rsvp-yes'), 'change', syncRsvpSummary);
  on($('#rsvp-no'), 'change', syncRsvpSummary);
  on($('#rsvp-guests'), 'change', () => {
    hideRsvpDefaultsHint();
    reconcileCounts('guests');
  });
  on($('#rsvp-veg'), 'change', () => {
    hideRsvpDefaultsHint();
    reconcileCounts('veg');
  });
  on($('#rsvp-nonveg'), 'change', () => {
    hideRsvpDefaultsHint();
    reconcileCounts('nonveg');
  });

  on($('#music-toggle'), 'click', toggleMusic);

  const audio = $('#music-audio');
  if (audio) {
    on(audio, 'ended', () => {
      if (!music.loop) startTrack(music.index + 1, { advance: true });
    });
    on(audio, 'error', () => {
      music.playing = false;
      syncMusicButton();
      showToast('That track would not play - make sure the Drive file is shared with "Anyone with the link" and is an MP3.', 'error');
    });
  }

  on($('#clip-prev'), 'click', () => scrollToClip(state.clipIndex - 1));
  on($('#clip-next'), 'click', () => scrollToClip(state.clipIndex + 1));
  const clipTrack = $('#clip-track');
  if (clipTrack) {
    on(clipTrack, 'scroll', () => {
      window.clearTimeout(state.clipScrollTimer);
      state.clipScrollTimer = window.setTimeout(syncClipNav, 120);
    });
    on(clipTrack, 'keydown', (event) => {
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        scrollToClip(state.clipIndex + 1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        scrollToClip(state.clipIndex - 1);
      }
    });
  }

  const watchIntro = $('#watch-intro');
  if (watchIntro) {
    on(watchIntro, 'click', () => {
      openMedia({
        type: 'video',
        url: state.config.introVideoUrl,
        caption: 'An invitation from the birthday girls',
      });
    });
  }

  on($('#video-close'), 'click', closeMedia);
  $$('[data-close]').forEach((node) => on(node, 'click', closeMedia));
  on($('#media-prev'), 'click', () => stepGallery(-1));
  on($('#media-next'), 'click', () => stepGallery(1));
  on($('#video-fallback'), 'click', () => {
    if (mediaModal.item) openDriveFrame(mediaModal.item);
  });
  on(document, 'keydown', (event) => {
    if (event.key === 'Escape') {
      closeMedia();
      closeSharePanel();
      return;
    }
    // ← → walk the album while its lightbox is open.
    if (state.gallery.items.length > 1 && !$('#video-modal').hidden) {
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        stepGallery(1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepGallery(-1);
      }
    }
  });

  // Swiping the album on a phone moves one photo at a time.
  const stage = $('#media-stage');
  let swipeFrom = null;
  on(stage, 'touchstart', (event) => {
    const touch = event.changedTouches && event.changedTouches[0];
    swipeFrom = touch ? { x: touch.clientX, y: touch.clientY } : null;
  }, { passive: true });
  on(stage, 'touchend', (event) => {
    if (!swipeFrom || state.gallery.items.length < 2) return;
    const touch = event.changedTouches && event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - swipeFrom.x;
    const dy = touch.clientY - swipeFrom.y;
    swipeFrom = null;
    // A horizontal flick, not a scroll: only then does it change the photo.
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.5) stepGallery(dx < 0 ? 1 : -1);
  }, { passive: true });

  const video = $('#video-player');
  on(video, 'error', () => {
    const modal = $('#video-modal');
    if (!modal || modal.hidden) return;
    if (video.hidden) return;
    // Drive refused the proxied stream (quota, permissions, an odd codec): give its
    // own player one shot before telling the guest the clip is unavailable.
    const item = mediaModal.item;
    if (!mediaModal.usedFrame && item && parseDriveId(item.driveId || item.url)) {
      openDriveFrame(item);
      return;
    }
    show($('#video-missing'));
    show($('#video-link-wrap'));
  });
  const image = $('#media-image');
  on(image, 'error', () => {
    if (image.dataset && image.dataset.fallback) {
      const fallback = image.dataset.fallback;
      delete image.dataset.fallback;
      image.src = fallback;
      return;
    }
    const modal = $('#video-modal');
    if (modal && !modal.hidden) show($('#video-missing'));
  });
}

/* ----------------------------------- boot --------------------------------- */

function readDemoFlag() {
  const params = new URLSearchParams(window.location.search);
  if (!params.has('demo')) return false;
  const value = params.get('demo');
  return value !== '0' && value !== 'false';
}

/** Hides the demo link when the host switched demo mode off in the dashboard. */
function applyDemoAvailability(enabled) {
  state.demoEnabled = Boolean(enabled);
  const wrap = $('#gate-demo-wrap');
  if (wrap) wrap.hidden = !state.demoEnabled;
  const link = $('#gate-demo-link');
  if (link) link.setAttribute('aria-hidden', state.demoEnabled ? 'false' : 'true');
}

function applySmsSettings(sms) {
  const payload = sms && typeof sms === 'object' ? sms : {};
  const otp = payload.otp && typeof payload.otp === 'object' ? payload.otp : {};
  state.sms = {
    mode: payload.mode === 'firebase' ? 'firebase' : 'fast2sms',
    provider: payload.provider || 'fast2sms',
    firebase: payload.firebase && typeof payload.firebase === 'object' ? payload.firebase : null,
    otp: {
      paused: Boolean(otp.paused),
      exhausted: Boolean(otp.exhausted),
      requestable: Boolean(otp.requestable),
      bypass: Boolean(otp.bypass),
      // The fallback: a one-time code on this screen when the texts cannot land.
      fallback: otp.fallback === undefined ? true : Boolean(otp.fallback),
      fallbackAfter: Number(otp.fallbackAfter) > 0 ? Number(otp.fallbackAfter) : 1,
      // 'both' (text, then screen code) | 'sms' (text only) | 'screen' (screen only)
      login: ['both', 'sms', 'screen'].includes(otp.login) ? otp.login : 'both',
    },
  };
  state.screen.after = state.sms.otp.fallbackAfter;

  // Screen-only nights: the button is the whole sign-in, so it says so.
  const submit = $('#phone-submit');
  if (submit) {
    const label = state.sms.otp.login === 'screen' ? 'Show my code' : 'Send my code';
    submit.dataset.label = label; // setBusy() restores from here
    submit.textContent = label;
  }

  // "Text not arriving?" only exists in 'both'; elsewhere the button is noise.
  if (state.sms.otp.login !== 'both') hideScreenFallback();

  // Handy when debugging the two sign-in paths from the browser console.
  document.body.dataset.smsMode = state.sms.mode;
  document.body.dataset.loginMode = state.sms.otp.login;
}

/**
 * The Super Admin's session rule for this site (platform default, partner or a
 * per-site override). Saying it before the code is typed makes "stays signed in
 * for 30 days" or "until this tab closes" an informed choice, not a surprise.
 */
function applySessionRule(session) {
  const note = $('#gate-session-note');
  if (!note) return;
  const days = Number(session && session.days);
  if (!Number.isFinite(days) || days < 1) {
    note.hidden = true;
    note.textContent = '';
    return;
  }
  note.textContent =
    session.remember === false
      ? 'After the code you stay signed in until you close this tab.'
      : `After the code you stay signed in on this device for ${days} day${days === 1 ? '' : 's'}.`;
  note.hidden = false;
}

async function boot() {
  fillCountrySelect();

  initConfetti();
  wireEvents();
  syncMusicButton();
  showMediaSkeletons();

  const demoFlag = readDemoFlag();
  // A share link in the address bar wins over everything else in this browser.
  const shareToken = readShareParam();
  applyDemoAvailability(false);

  let configLoaded = false;
  try {
    const data = await api.getConfig();
    applyConfig(data.config, data.media);
    applyDemoAvailability(Boolean(data.demo && data.demo.enabled));
    applySmsSettings(data.sms);
    applySessionRule(data.session);
    configLoaded = true;
  } catch (err) {
    applyConfig(DEFAULT_CONFIG, []);
    applyDemoAvailability(true);
    showBootError(`Showing the default invitation details — the server did not answer (${failMessage(err)}).`);
  }

  // The server marks a draft or a valid signed ?preview= link. The owner wants to
  // see the real invitation, not an OTP gate that only real guests need. This
  // branch wins over ?demo= and any stale guest/share session in this browser.
  if (TENANT && TENANT.preview) {
    const guest = { name: 'Preview guest', phone: '', invitedBy: 'all', kids: kidsForInvite('all') };
    await enter(guest, { preview: true });
    return;
  }

  state.demo = demoFlag && state.demoEnabled;
  setDemoMode(state.demo);

  if (demoFlag && !state.demo) {
    showToast('Demo mode is switched off by the host. Ask them to enable it in Settings.', 'info', 6000);
  }

  if (state.demo) {
    const guest = { ...DEMO_GUEST, kids: kidsForInvite(DEMO_GUEST.invitedBy) };
    await enter(guest, { welcome: true });
    text($('#gate-error'), '');
    showToast('Demo mode: nothing is saved. Drop ?demo=1 for the real invitation.', 'info', 7000);
    return;
  }

  if (!configLoaded) {
    // Without the config we cannot offer Firebase sign-in; the server OTP path
    // still works, so let the gate handle the failure.
    openGate();
    return;
  }

  if (shareToken) {
    if (demoFlag) {
      showToast('Close ?demo=1 to open the shared invitation.', 'info', 6000);
      openGate('This is a shared invitation link - open it without ?demo=1.');
      return;
    }
    if (!configLoaded) {
      openGate('The server did not answer, so that share link cannot be opened right now.');
      return;
    }
    await openSharedInvite(shareToken);
    return;
  }

  const stored = getStoredGuest();
  if (stored && getToken()) {
    try {
      const data = await api.getRsvp();
      const guest = { ...stored, ...(data.guest || {}) };
      await enter(guest, { welcome: false });
      return;
    } catch (err) {
      clearToken();
      clearGuest();
      openGate(isAuthError(err) ? 'Your sign-in expired. Please verify your number again.' : failMessage(err));
      return;
    }
  }

  // A browser that opened a share link earlier stays in that read-only session.
  if (await restoreSharedSession()) return;

  openGate();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}


