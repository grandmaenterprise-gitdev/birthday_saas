// Shared constants for the invitation (app.js) and the dashboard (admin.js).

// Same origin: the Express server that serves these pages also serves the API.
export const API_BASE = '';

/**
 * The site this page belongs to. The server injects a <meta name="tenant-slug">
 * into index.html/admin.html; the path fallback keeps a page opened from disk
 * (or an old cached HTML file) working against `/`.
 */
function readTenantSlug() {
  try {
    const meta = document.querySelector('meta[name="tenant-slug"]');
    const fromMeta = meta && meta.content ? String(meta.content).trim().toLowerCase() : '';
    if (/^[a-z0-9][a-z0-9-]{0,62}$/.test(fromMeta)) return fromMeta;
  } catch {
    /* no DOM - fall through */
  }
  try {
    const first = String(window.location.pathname || '/').split('/').filter(Boolean)[0] || '';
    if (
      ['admin', 'admin.html', 'dashboard', 'dashboard.html', 'index.html', 'js', 'assets', 'api', 'host'].includes(
        first
      )
    ) {
      return '';
    }
    return /^[a-z0-9][a-z0-9-]{0,62}$/.test(first) ? first : '';
  } catch {
    return '';
  }
}

export const TENANT_SLUG = readTenantSlug();
/**
 * Public tenant data the server injects into the page (`window.__TENANT__`).
 * The invitation uses it to replace the legacy three-child copy with this site's
 * child, venue and Drive/map links. Never contains anything private.
 */
export const TENANT =
  typeof window !== 'undefined' && window.__TENANT__ && typeof window.__TENANT__ === 'object'
    ? window.__TENANT__
    : null;
// The legacy site keeps its original storage keys so existing guests stay
// signed in after the migration; every other tenant gets its own namespace.
const TENANT_SUFFIX = !TENANT_SLUG || TENANT_SLUG === 'default' ? '' : `:${TENANT_SLUG}`;

export const TOKEN_KEY = `birthday_token${TENANT_SUFFIX}`;
export const GUEST_KEY = `birthday_guest${TENANT_SUFFIX}`;
// A relative who opened a share link gets a read-only session stored separately, so a
// shared invite can never be mistaken for a real sign-in.
export const SHARE_TOKEN_KEY = `birthday_share_token${TENANT_SUFFIX}`;
export const SHARE_KEY = `birthday_share${TENANT_SUFFIX}`;
export const SHARE_PARAM = 'share';
export const ADMIN_KEY = `admin_key${TENANT_SUFFIX}`;
export const TOKEN_TTL_DAYS = 7;
/** One invite (one person) can answer to this many numbers - mirrors the server. */
export const MAX_GUEST_NUMBERS = 5;

export const KIDS = {
  shivani: {
    id: 'shivani',
    name: 'Shivani',
    age: 7,
    turning: 8,
    emoji: '🎀',
    colour: '#e9407b',
    soft: '#ffe4ee',
    tagline: 'Lego architect, unicorn whisperer',
    wish: 'Anything Lego, anything unicorn',
    photo: '/assets/photos/shivani.jpg',
    video: '/assets/videos/shivani.mp4',
  },
  shivangi: {
    id: 'shivangi',
    name: 'Shivangi',
    age: 5,
    turning: 6,
    emoji: '👑',
    colour: '#7a5af8',
    soft: '#ece8ff',
    tagline: 'Doll mummy, puzzle queen',
    wish: 'Barbies, puzzles and board games',
    photo: '/assets/photos/shivangi.jpg',
    video: '/assets/videos/shivangi.mp4',
  },
  shivanshi: {
    id: 'shivanshi',
    name: 'Shivanshi',
    age: 3,
    turning: 4,
    emoji: '🐣',
    colour: '#0f9d8f',
    soft: '#dcf7f2',
    tagline: 'Chief balloon officer',
    wish: 'Songs, blocks and picture books',
    photo: '/assets/photos/shivanshi.jpg',
    video: '/assets/videos/shivanshi.mp4',
  },
};

export const KID_ORDER = ['shivani', 'shivangi', 'shivanshi'];

// Snapshot of the built-in profiles so admin overrides can be applied/reverted cleanly.
const KID_DEFAULTS = JSON.parse(JSON.stringify(KIDS));

/**
 * Merges `config.kids` over the built-in profiles (in place). Called by both pages
 * so the dashboard and the invitation always show the same names and wishes.
 */
export function applyKidProfiles(kidsMap, kids = KIDS) {
  const overrides = kidsMap && typeof kidsMap === 'object' ? kidsMap : {};

  KID_ORDER.forEach((id) => {
    if (!kids[id]) return;
    Object.assign(kids[id], KID_DEFAULTS[id]);

    const override = overrides[id];
    if (!override || typeof override !== 'object') return;

    const name = String(override.name || '').trim();
    const emoji = String(override.emoji || '').trim();
    const tagline = String(override.tagline || '').trim();
    const wish = String(override.wish || '').trim();
    const turning = Number(override.turning);

    if (name) kids[id].name = name;
    if (emoji) kids[id].emoji = emoji;
    if (tagline) kids[id].tagline = tagline;
    if (wish) kids[id].wish = wish;
    if (Number.isFinite(turning) && turning > 0 && turning < 100) {
      kids[id].turning = Math.round(turning);
      kids[id].age = Math.max(0, Math.round(turning) - 1);
    }
  });

  return kids;
}

/* ---------------------------- this site's children ------------------------- */

/**
 * The children this site celebrates, mapped onto the persona slots the design
 * ships with (the same mapping app.js uses for the invitation). A site built by
 * the wizard carries `TENANT.kids`; the legacy reference site has none and keeps
 * all three built-in profiles.
 *
 * The dashboard uses this for every "which child?" control, so a one-child site
 * never offers the legacy sisters in a gift or invite form.
 */
export function siteKidSlots() {
  const kids = Array.isArray(TENANT && TENANT.kids)
    ? TENANT.kids.filter((kid) => kid && String(kid.name || '').trim())
    : [];

  if (kids.length) {
    return kids.slice(0, KID_ORDER.length).map((kid, index) => {
      const id = KID_ORDER[index];
      return {
        id,
        name: String(kid.name).trim(),
        turning: Number(kid.turningAge || kid.age) || null,
        emoji: (KIDS[id] && KIDS[id].emoji) || '🎈',
      };
    });
  }

  // A tenant provisioned before Task 14E only carries `child`.
  const child = (TENANT && TENANT.child) || {};
  const name = String(child.name || '').trim();
  if (TENANT && TENANT.singleChild === true && name) {
    return [{ id: 'shivani', name, turning: Number(child.turning) || null, emoji: KIDS.shivani.emoji }];
  }

  return KID_ORDER.map((id) => ({
    id,
    name: (KIDS[id] && KIDS[id].name) || id,
    turning: (KIDS[id] && KIDS[id].turning) || null,
    emoji: (KIDS[id] && KIDS[id].emoji) || '🎈',
  }));
}

/** Just the slot ids - `['shivani']` for a one-child site. */
export function siteKidIds() {
  return siteKidSlots().map((slot) => slot.id);
}

/* ------------------------------ rsvp defaults ------------------------------ */

// Mirrors DEFAULT_RSVP in server.js so the form still renders when the server is
// unreachable (and gives the admin editor its starting values).
export const RSVP_DEFAULTS = {
  askGuests: true,
  maxGuests: 20,
  askMealSplit: true,
  vegLabel: 'Veg plates',
  nonVegLabel: 'Non-veg plates',
  askPreference: true,
  preferenceLabel: 'Non-veg preference',
  preferenceOptions: [
    { value: 'chicken', label: '🍗 Chicken' },
    { value: 'mutton', label: '🍖 Mutton' },
    { value: 'both', label: '🍽️ Both' },
  ],
  askMenu: true,
  menuLabel: 'What would you like on the menu?',
  menuHint: 'Pick as many as you like - we will make sure there is enough of everything.',
  menuOptions: [
    { value: 'veg-thali', label: 'Veg thali', emoji: '🥗', type: 'veg' },
    { value: 'chicken-biryani', label: 'Chicken biryani', emoji: '🍗', type: 'nonveg' },
    { value: 'mutton-curry', label: 'Mutton curry', emoji: '🍖', type: 'nonveg' },
  ],
  askNote: true,
  noteLabel: 'Anything we should know?',
  noteHint: 'Allergies, a high chair, extra plates - anything helps.',
  noteMax: 300,
  thanksTitle: "You're on the list, {name}!",
  thanksBody: 'Bring your dancing shoes - the cake is already ordered.',
  declineTitle: "We'll miss you, {name}",
  declineBody: 'Thanks for telling us. There will still be cake in spirit - and we will send you photos.',
};

/** Fills a template like "You're on the list, {name}!" without touching other braces. */
export function fillTemplate(template, values) {
  return String(template === undefined || template === null ? '' : template).replace(
    /\{(name|summary)\}/g,
    (match, key) => (values && values[key] !== undefined ? String(values[key]) : match)
  );
}

/** Menu / preference options saved by older versions may miss fields. */
export function normalizeChoiceOptions(list, { withMeta = false } = {}) {
  const raw = Array.isArray(list) ? list : [];
  const slug = (value) =>
    String(value || '')
      .toLowerCase()
      .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]+/gu, ' ')
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '');

  return raw
    .map((entry, index) => {
      const item = typeof entry === 'string' ? { label: entry } : entry;
      if (!item || typeof item !== 'object') return null;
      const label = String(item.label === undefined ? item.name || '' : item.label).trim();
      if (!label) return null;
      const value =
        slug(String(item.value === undefined ? item.id || '' : item.value).trim()) || slug(label) || `opt-${index + 1}`;
      const out = { value, label };
      if (withMeta) {
        out.emoji = String(item.emoji || '').trim();
        out.type = item.type === 'nonveg' ? 'nonveg' : 'veg';
      }
      return out;
    })
    .filter(Boolean);
}

/* ------------------------------ type & colour ------------------------------ */

/**
 * The fonts the dashboard offers. `stack` becomes the CSS variable and `google` is the
 * family query for fonts.googleapis.com (empty = the system stack is good enough).
 * A family's weight list has to be exact - Google rejects the whole stylesheet when a
 * weight is asked for that the family does not ship.
 *
 * Keep the keys in step with FONT_KEYS in server.js.
 */
export const FONT_CHOICES = {
  fredoka: { label: 'Fredoka — rounded and playful', stack: "'Fredoka', 'Trebuchet MS', sans-serif", google: 'Fredoka:wght@400;500;600;700' },
  nunito: { label: 'Nunito — soft and friendly', stack: "'Nunito', 'Segoe UI', system-ui, sans-serif", google: 'Nunito:wght@400;500;600;700' },
  baloo: { label: 'Baloo 2 — chunky and bouncy', stack: "'Baloo 2', 'Trebuchet MS', sans-serif", google: 'Baloo+2:wght@400;500;600;700;800' },
  poppins: { label: 'Poppins — clean and geometric', stack: "'Poppins', 'Segoe UI', sans-serif", google: 'Poppins:wght@400;500;600;700' },
  quicksand: { label: 'Quicksand — softly rounded', stack: "'Quicksand', 'Segoe UI', sans-serif", google: 'Quicksand:wght@400;500;600;700' },
  inter: { label: 'Inter — plain and modern', stack: "'Inter', 'Segoe UI', system-ui, sans-serif", google: 'Inter:wght@400;500;600;700' },
  worksans: { label: 'Work Sans — quiet and tidy', stack: "'Work Sans', 'Segoe UI', sans-serif", google: 'Work+Sans:wght@400;500;600;700' },
  lato: { label: 'Lato — warm and neutral', stack: "'Lato', 'Segoe UI', sans-serif", google: 'Lato:wght@400;700' },
  merriweather: { label: 'Merriweather — bookish serif', stack: "'Merriweather', Georgia, serif", google: 'Merriweather:wght@400;700' },
  lora: { label: 'Lora — friendly serif', stack: "'Lora', Georgia, serif", google: 'Lora:wght@400;500;600;700' },
  playfair: { label: 'Playfair Display — elegant headings', stack: "'Playfair Display', Georgia, serif", google: 'Playfair+Display:wght@400;500;600;700' },
  caveat: { label: 'Caveat — relaxed handwriting', stack: "'Caveat', 'Segoe Script', cursive", google: 'Caveat:wght@400;500;600;700' },
  dancing: { label: 'Dancing Script — curly script', stack: "'Dancing Script', 'Segoe Script', cursive", google: 'Dancing+Script:wght@400;500;600;700' },
  pacifico: { label: 'Pacifico — party script', stack: "'Pacifico', 'Segoe Script', cursive", google: 'Pacifico' },
};

export const HEADING_WEIGHTS = [400, 500, 600, 700];
export const BODY_WEIGHTS = [300, 400, 500, 600];

// Mirrors DEFAULT_THEME in server.js (and the :root block in index.html), so the page
// still looks right when the server cannot be reached.
export const THEME_DEFAULTS = {
  headingFont: 'fredoka',
  bodyFont: 'nunito',
  scale: 1,
  headingWeight: 700,
  bodyWeight: 400,
  lineHeight: 1.55,
  letterSpacing: 0,
  textColor: '#2a1a30',
  mutedColor: '#6b5673',
  headingColor: '',
  accentColor: '#e9407b',
  accentAltColor: '#7a5af8',
  accentThirdColor: '#0f9d8f',
  paperColor: '#fff7fb',
  motion: 'full',
};

export const DEFAULT_CONFIG = {
  partyDate: '2026-01-17T16:00:00+05:30',
  heroTitle: 'Three little stars, one very big day',
  heroSubtitle:
    'Cake, balloons and a whole lot of giggles - we would love for you to be there when Shivani, Shivangi and Shivanshi blow out their candles.',
  venue: {
    name: 'Celebration Garden',
    address: '24 Rose Avenue, Indiranagar, Bengaluru 560038',
    mapQuery: 'Celebration Garden, 24 Rose Avenue, Indiranagar, Bengaluru 560038',
    mapLink: '',
  },
  introVideoUrl: '/assets/videos/intro.mp4',
  introNotes:
    'Please RSVP before 10 January so we can plan the food properly - nothing makes a birthday sadder than wasted cake.',
  dressCode: 'Pastel party wear (comfortable shoes for the lawn)',
  parking: 'Street parking on Rose Avenue. Valet available after 5 PM.',
  brandName: 'Three Little Stars',
  heroEyebrow: "You're invited 🎈",
  footerNote: 'With love, Shivani, Shivangi & Shivanshi',
  copy: {
    notesTitle: 'Three birthdays, one party 🎉',
    notesBullets: [
      'Kindly reply even if you cannot make it - no hard feelings, just easier catering.',
      'Gifts are absolutely optional. The wishlist is only there to stop three unicorns arriving.',
      'Photos and clips from last year are in the cards below 👇',
    ],
    journeyEyebrow: 'The birthday girls',
    journeyTitle: 'Three sisters, three candles',
    journeyLede: 'Tap a card to watch a little clip from last year.',
    venueEyebrow: 'Where the magic happens',
    venueTitle: 'Venue & directions',
    giftsEyebrow: 'Gift wishlist',
    giftsTitle: 'Small gifts, big smiles',
    giftsLede:
      'Claim a gift so nobody buys the same thing twice. Changed your mind? You can always un-claim it.',
    clipsEyebrow: 'Party clips',
    clipsTitle: 'Little moments, big laughs',
    clipsLede: 'Swipe through the clips we have collected so far.',
    photosEyebrow: 'Photo album',
    photosTitle: 'Snapshots we love',
    photosLede: 'Every photo from the last few birthdays, all in one place.',
    rsvpEyebrow: 'RSVP',
    rsvpTitle: 'Will you be there?',
    rsvpHint: 'Please reply by 10 January so we can plan the food properly.',
    gateIntro:
      'Enter the mobile number your invitation was sent to. We will text you a one-time code — no password to remember.',
    gateNotFound:
      'Double-check the digits you typed, or ask the host to add your number to the guest list. We will save you a slice 🍰',
  },
  sections: { notes: true, journey: true, venue: true, gifts: true, clips: true, photos: true, rsvp: true },
  customSections: [],
  rsvp: RSVP_DEFAULTS,
  // How "share this invite" behaves. The server owns the real numbers; these are the
  // fallbacks used before /api/config answers (or in demo mode).
  share: { enabled: true, maxReshares: 2, ttlDays: 14 },
  background: { enabled: true, intervalMs: 9000, overlay: 0.45, fit: 'cover', items: [] },
  music: { enabled: true, volume: 0.5, loop: true, tracks: [] },
  theme: THEME_DEFAULTS,
  videos: [],
  photos: [],
  kids: {},
};

/* --------------------------- type & colour helpers -------------------------- */

/** Font entry for a stored key (unknown keys fall back to the default heading font). */
export function themeFont(key) {
  return FONT_CHOICES[key] || FONT_CHOICES[THEME_DEFAULTS.headingFont];
}

/** `#rrggbb` -> `rgba(r, g, b, a)`; '' when the value is not a full hex. */
function hexToRgba(hex, alpha) {
  const value = String(hex || '')
    .trim()
    .replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(value)) return '';
  const [r, g, b] = [0, 2, 4].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * The CSS custom properties a theme turns into, ready for
 * `element.style.setProperty(name, value)`. The invitation and the dashboard preview
 * both use this, so the preview cannot drift from what guests actually see.
 */
export function themeVars(theme) {
  const t = { ...THEME_DEFAULTS, ...(theme && typeof theme === 'object' ? theme : {}) };
  const heading = themeFont(t.headingFont);
  const body = themeFont(t.bodyFont);

  return {
    '--font-display': heading.stack,
    '--font-body': body.stack,
    '--font-scale': String(t.scale),
    '--heading-weight': String(t.headingWeight),
    '--body-weight': String(t.bodyWeight),
    '--line-height': String(t.lineHeight),
    '--letter-spacing': `${t.letterSpacing}em`,
    '--ink': t.textColor,
    '--ink-soft': t.mutedColor,
    '--heading-colour': t.headingColor || t.textColor,
    '--pink': t.accentColor,
    '--purple': t.accentAltColor,
    '--teal': t.accentThirdColor,
    '--paper': t.paperColor,
    // The frosted header needs the same tint with a little transparency.
    '--paper-veil': hexToRgba(t.paperColor, 0.82) || 'rgba(255, 247, 251, 0.82)',
  };
}

/** Google Fonts URL for the two chosen families, or '' when nothing has to be fetched. */
export function themeFontLink(theme) {
  const t = { ...THEME_DEFAULTS, ...(theme && typeof theme === 'object' ? theme : {}) };
  const families = [...new Set([t.headingFont, t.bodyFont].map((key) => themeFont(key).google).filter(Boolean))];
  if (!families.length) return '';
  return `https://fonts.googleapis.com/css2?${families.map((family) => `family=${family}`).join('&')}&display=swap`;
}

/* --------------------------- page section defaults -------------------------- */

export const SECTION_KEYS = ['notes', 'journey', 'venue', 'gifts', 'clips', 'photos', 'rsvp'];

export const SECTION_LABELS = {
  notes: 'Notes card',
  journey: 'The birthday girls',
  venue: 'Venue & directions',
  gifts: 'Gift wishlist',
  clips: 'Video carousel',
  photos: 'Photo gallery',
  rsvp: 'RSVP form',
};

export const EXTRA_PLACEMENTS = {
  top: 'Right after the hero',
  middle: 'After the venue',
  end: 'After the gifts, before RSVP',
};

/* --------------------------- google drive helpers --------------------------- */

// Accepts every shape a Drive share link can take and returns the file id.
//   https://drive.google.com/file/d/<ID>/view?usp=sharing
//   https://drive.google.com/open?id=<ID>
//   https://drive.google.com/uc?export=download&id=<ID>
//   https://drive.google.com/thumbnail?id=<ID>&sz=w1920
//   https://lh3.googleusercontent.com/d/<ID>=w1920
//   <ID>                       (bare id)
export function parseDriveId(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  if (!raw) return '';

  const direct = raw.match(/\/file\/d\/([\w-]{10,})/) || raw.match(/\/d\/([\w-]{10,})/);
  if (direct) return direct[1];

  if (/google(usercontent)?\.com/i.test(raw)) {
    const query = raw.match(/[?&]id=([\w-]{10,})/);
    if (query) return query[1];
  }

  if (/^[\w-]{20,}$/.test(raw)) return raw; // pasted the id on its own
  return '';
}

/** A share link to a whole folder - the server lists the files inside it. */
export function isDriveFolderLink(value) {
  return /drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\//i.test(String(value || ''));
}

/** Folder id out of .../drive/folders/<ID> (or a bare id). */
export function parseDriveFolderId(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  if (!raw) return '';
  const link = raw.match(/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]{10,})/i);
  if (link) return link[1];
  return /^[\w-]{10,}$/.test(raw) ? raw : '';
}

/** Link the dashboard shows for a folder source. */
export function driveFolderLink(source) {
  const id = parseDriveFolderId(source && (source.folderId || source.url)) || parseDriveFolderId(source);
  return id ? `https://drive.google.com/drive/folders/${id}` : '';
}

/** Only kitchen-sink-proof links: root-relative paths or http(s). */
export function isSafeUrl(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  if (!raw) return false;
  if (raw.startsWith('/') && !raw.startsWith('//')) return true;
  return /^https?:\/\//i.test(raw);
}

const driveIdOf = (item) => {
  if (!item) return '';
  if (typeof item === 'string') return parseDriveId(item);
  return parseDriveId(item.driveId) || parseDriveId(item.url) || parseDriveId(item.link) || '';
};

/** Background / photo source. `kind: 'gif'` keeps the original animation. */
export function driveImageUrl(item, width = 1920) {
  const id = driveIdOf(item);
  const rawUrl = typeof item === 'string' ? item : (item && item.url) || '';
  if (!id) return rawUrl;
  if (item && typeof item === 'object' && item.kind === 'gif') return `https://lh3.googleusercontent.com/d/${id}`;
  return `https://lh3.googleusercontent.com/d/${id}=w${width}`;
}

/** Second attempt when lh3 refuses (some accounts only expose the thumbnail API). */
export function driveImageFallback(item, width = 1920) {
  const id = driveIdOf(item);
  if (!id) return '';
  return `https://drive.google.com/thumbnail?id=${id}&sz=w${width}`;
}

const VIDEO_FILE_LINK = /\.(mp4|webm|ogv|ogg|mov|m4v)(?:[?#]|$)/i;

/** True when a slide is a video clip rather than a still picture. */
export function isVideoItem(item) {
  if (!item) return false;
  const rawUrl = typeof item === 'string' ? item : item.url || '';
  if (typeof item === 'object' && item.kind === 'video') return true;
  return VIDEO_FILE_LINK.test(rawUrl);
}

/**
 * Playable source for a clip. A Drive file never streams inline (Drive answers with
 * `Content-Disposition: attachment`), so it goes through this app's `/api/media/:id`
 * proxy, which forwards Range requests and serves the file same-origin - the only
 * shape a mobile Safari <video> reliably plays. A direct mp4/webm link plays as it is.
 */
export function driveVideoSrc(item) {
  const id = driveIdOf(item);
  if (id) return `/api/media/${encodeURIComponent(id)}`;
  return typeof item === 'string' ? item : (item && item.url) || '';
}

/**
 * Background clip source. Same rules as driveVideoSrc, but only clips qualify (a
 * slide that is a still picture has no video source).
 */
export function backgroundVideoSrc(item) {
  if (!isVideoItem(item)) return '';
  return driveVideoSrc(item);
}

export function driveVideoEmbed(item) {
  const id = driveIdOf(item);
  const rawUrl = typeof item === 'string' ? item : (item && item.url) || '';
  return id ? `https://drive.google.com/file/d/${id}/preview` : rawUrl;
}

export function driveVideoPoster(item, width = 960) {
  const id = driveIdOf(item);
  const rawUrl = typeof item === 'string' ? item : (item && item.url) || '';
  return id ? `https://drive.google.com/thumbnail?id=${id}&sz=w${width}` : rawUrl;
}

export function driveFileLink(item) {
  const id = driveIdOf(item);
  const rawUrl = typeof item === 'string' ? item : (item && item.url) || '';
  return id ? `https://drive.google.com/file/d/${id}/view` : rawUrl;
}

/**
 * Audio needs the download endpoint, and Drive's download endpoint refuses to be
 * played inline (attachment + CORP), so it goes through our own server instead.
 */
export function driveAudioSrc(item) {
  const id = driveIdOf(item);
  const rawUrl = typeof item === 'string' ? item : (item && item.url) || '';
  return id ? `/api/music/${encodeURIComponent(id)}` : rawUrl;
}


/** invitedBy can be "all", a single kid id, or an array of kid ids. */
export function kidsForInvite(invitedBy) {
  if (Array.isArray(invitedBy)) {
    const list = invitedBy.filter((id) => KID_ORDER.includes(id));
    return list.length ? list : KID_ORDER.slice();
  }
  if (!invitedBy || invitedBy === 'all') return KID_ORDER.slice();
  return KID_ORDER.includes(invitedBy) ? [invitedBy] : KID_ORDER.slice();
}

/** "Shivani", "Shivani & Shivangi", "Shivani, Shivangi & Shivanshi" */
export function listKidNames(kidIds) {
  const names = kidIds.map((id) => (KIDS[id] ? KIDS[id].name : id));
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;
}

export function kidEmojis(kidIds) {
  return kidIds.map((id) => (KIDS[id] ? KIDS[id].emoji : '🎈')).join('');
}

/* --------------------------- demo mode fixtures --------------------------- */

export const DEMO_GUEST = {
  name: 'Demo Guest',
  phone: '+919999999999',
  invitedBy: 'shivani',
  // What a host would put on the guest list - the RSVP form starts from these.
  defaults: { seats: 3, veg: 2, nonVeg: 1 },
};

export const DEMO_GIFTS = [
  { id: 'lego-friends-set', name: 'Lego Friends Set', emoji: '🧱', desc: 'Any Lego Friends set makes her day.', forKids: ['shivani'], totalWanted: 2, claimed: 1 },
  { id: 'unicorn-plush', name: 'Unicorn Plush', emoji: '🦄', desc: 'Big squishy pastel unicorn.', forKids: ['shivani'], totalWanted: 1, claimed: 0 },
  { id: 'art-craft-kit', name: 'Art & Craft Kit', emoji: '🎨', desc: 'Painting, glitter glue, pom-poms.', forKids: ['shivani'], totalWanted: 3, claimed: 0 },
  { id: 'barbie-doll', name: 'Barbie Doll', emoji: '👗', desc: 'Shivangi collects them.', forKids: ['shivangi'], totalWanted: 2, claimed: 0 },
  { id: 'outdoor-play-tent', name: 'Outdoor Play Tent', emoji: '⛺', desc: 'One tent, three very happy girls.', forKids: KID_ORDER.slice(), totalWanted: 1, claimed: 0 },
  { id: 'watercolour-set', name: 'Watercolour Set', emoji: '🖌️', desc: 'Washable watercolours for all three.', forKids: KID_ORDER.slice(), totalWanted: 3, claimed: 1 },
];

export const DEMO_MEDIA = [
  { id: 'shivani-photo-1', kidId: 'shivani', type: 'photo', url: '/assets/photos/shivani.jpg', caption: 'Shivani, 7', order: 1 },
  { id: 'shivani-video-2', kidId: 'shivani', type: 'video', url: '/assets/videos/shivani.mp4', caption: 'Shivani rehearsing the birthday song', order: 2 },
  { id: 'shivangi-photo-1', kidId: 'shivangi', type: 'photo', url: '/assets/photos/shivangi.jpg', caption: 'Shivangi, 5', order: 1 },
  { id: 'shivangi-video-2', kidId: 'shivangi', type: 'video', url: '/assets/videos/shivangi.mp4', caption: 'Tea party with the dolls', order: 2 },
  { id: 'shivanshi-photo-1', kidId: 'shivanshi', type: 'photo', url: '/assets/photos/shivanshi.jpg', caption: 'Shivanshi, 3', order: 1 },
  { id: 'shivanshi-video-2', kidId: 'shivanshi', type: 'video', url: '/assets/videos/shivanshi.mp4', caption: 'Discovering balloons', order: 2 },
];

/* ------------------------------ phone helpers ----------------------------- */

/**
 * Dial codes offered by the guest sign-in card and the dashboard's guest form.
 * India first (most of the guest list), then alphabetical. A host may type a
 * code that is not on this list in a spreadsheet - it is kept as typed.
 */
export const COUNTRIES = [
  { code: 'IN', dial: '+91', flag: '\u{1F1EE}\u{1F1F3}', name: 'India' },
  { code: 'AE', dial: '+971', flag: '\u{1F1E6}\u{1F1EA}', name: 'UAE' },
  { code: 'AU', dial: '+61', flag: '\u{1F1E6}\u{1F1FA}', name: 'Australia' },
  { code: 'BD', dial: '+880', flag: '\u{1F1E7}\u{1F1E9}', name: 'Bangladesh' },
  { code: 'BR', dial: '+55', flag: '\u{1F1E7}\u{1F1F7}', name: 'Brazil' },
  { code: 'CA', dial: '+1', flag: '\u{1F1E8}\u{1F1E6}', name: 'Canada' },
  { code: 'CN', dial: '+86', flag: '\u{1F1E8}\u{1F1F3}', name: 'China' },
  { code: 'DE', dial: '+49', flag: '\u{1F1E9}\u{1F1EA}', name: 'Germany' },
  { code: 'ES', dial: '+34', flag: '\u{1F1EA}\u{1F1F8}', name: 'Spain' },
  { code: 'FR', dial: '+33', flag: '\u{1F1EB}\u{1F1F7}', name: 'France' },
  { code: 'GB', dial: '+44', flag: '\u{1F1EC}\u{1F1E7}', name: 'United Kingdom' },
  { code: 'HK', dial: '+852', flag: '\u{1F1ED}\u{1F1F0}', name: 'Hong Kong' },
  { code: 'ID', dial: '+62', flag: '\u{1F1EE}\u{1F1E9}', name: 'Indonesia' },
  { code: 'IE', dial: '+353', flag: '\u{1F1EE}\u{1F1EA}', name: 'Ireland' },
  { code: 'IT', dial: '+39', flag: '\u{1F1EE}\u{1F1F9}', name: 'Italy' },
  { code: 'JP', dial: '+81', flag: '\u{1F1EF}\u{1F1F5}', name: 'Japan' },
  { code: 'KE', dial: '+254', flag: '\u{1F1F0}\u{1F1EA}', name: 'Kenya' },
  { code: 'KW', dial: '+965', flag: '\u{1F1F0}\u{1F1FC}', name: 'Kuwait' },
  { code: 'LK', dial: '+94', flag: '\u{1F1F1}\u{1F1F0}', name: 'Sri Lanka' },
  { code: 'MY', dial: '+60', flag: '\u{1F1F2}\u{1F1FE}', name: 'Malaysia' },
  { code: 'NG', dial: '+234', flag: '\u{1F1F3}\u{1F1EC}', name: 'Nigeria' },
  { code: 'NL', dial: '+31', flag: '\u{1F1F3}\u{1F1F1}', name: 'Netherlands' },
  { code: 'NP', dial: '+977', flag: '\u{1F1F3}\u{1F1F5}', name: 'Nepal' },
  { code: 'NZ', dial: '+64', flag: '\u{1F1F3}\u{1F1FF}', name: 'New Zealand' },
  { code: 'OM', dial: '+968', flag: '\u{1F1F4}\u{1F1F2}', name: 'Oman' },
  { code: 'PH', dial: '+63', flag: '\u{1F1F5}\u{1F1ED}', name: 'Philippines' },
  { code: 'QA', dial: '+974', flag: '\u{1F1F6}\u{1F1E6}', name: 'Qatar' },
  { code: 'SA', dial: '+966', flag: '\u{1F1F8}\u{1F1E6}', name: 'Saudi Arabia' },
  { code: 'SG', dial: '+65', flag: '\u{1F1F8}\u{1F1EC}', name: 'Singapore' },
  { code: 'TH', dial: '+66', flag: '\u{1F1F9}\u{1F1ED}', name: 'Thailand' },
  { code: 'US', dial: '+1', flag: '\u{1F1FA}\u{1F1F8}', name: 'United States' },
  { code: 'ZA', dial: '+27', flag: '\u{1F1FF}\u{1F1E6}', name: 'South Africa' },
];

/**
 * Anything a host may type into a "country code" cell -> "+91" style code.
 * Accepts "91", "+91", "0091", "IN" or "India"; returns '' when it is not a code
 * at all. Codes outside COUNTRIES are kept (a spreadsheet may hold any country).
 */
export function normalizeDialCode(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  if (!raw) return '';

  const digits = raw.replace(/\D/g, '');
  if (digits) {
    if (digits === '0' || digits.length > 4) return '';
    const known = COUNTRIES.find((country) => country.dial.replace(/\D/g, '') === digits);
    return known ? known.dial : `+${digits.replace(/^0+/, '')}`;
  }

  const key = raw.toLowerCase().replace(/[^a-z]/g, '');
  if (!key) return '';
  const country = COUNTRIES.find(
    (item) => item.code.toLowerCase() === key || item.name.toLowerCase().replace(/[^a-z]/g, '') === key
  );
  return country ? country.dial : '';
}

/** Country entry (flag + name) for a dial code - used to label the selects. */
export function countryForDial(dial) {
  const digits = String(dial === undefined || dial === null ? '' : dial).replace(/\D/g, '');
  return COUNTRIES.find((country) => country.dial.replace(/\D/g, '') === digits) || null;
}

/**
 * E.164 guest number -> { countryCode, national } for the dashboard tables.
 * Prefers the code stored on the record, then falls back to the longest matching
 * dial code (a number that matches nothing keeps its digits in `national`).
 */
export function splitGuestPhone(phone, storedCode) {
  const digits = String(phone === undefined || phone === null ? '' : phone).replace(/\D/g, '');
  const stored = String(storedCode === undefined || storedCode === null ? '' : storedCode).replace(/\D/g, '');
  if (stored && digits.startsWith(stored) && digits.length > stored.length) {
    return { countryCode: `+${stored}`, national: digits.slice(stored.length) };
  }

  const candidates = COUNTRIES.map((country) => country.dial.replace(/\D/g, '')).sort((a, b) => b.length - a.length);
  const match = candidates.find((code) => digits.startsWith(code) && digits.length - code.length >= 6);
  if (match) return { countryCode: `+${match}`, national: digits.slice(match.length) };
  return { countryCode: '', national: digits };
}
