'use strict';

require('dotenv').config();

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const express = require('express');
const cors = require('cors');
const { createStore } = require('./lib/store');
const { parseServiceAccount, verifyFirebaseIdToken, testCredentials } = require('./lib/firebase');
const drive = require('./lib/drive');
// Task 15: the Super Admin's Drive doubles as the platform's photo bucket.
const platformDrive = require('./lib/platform-drive');
const tenancy = require('./lib/tenancy');
const { createPlatformConfig, planOffer } = require('./lib/platform');
const provisioning = require('./lib/provisioning');
const { getPaymentProvider } = require('./lib/payments/cashfree');
const emailModule = require('./lib/email');
const { sendWelcomeEmail, sendPaymentReceipt, sendVendorApplicationReceived, sendPartnerApplicationReceived } =
  emailModule;
const marketplaceModel = require('./lib/marketplace/model');
const partnersModel = require('./lib/partners/model');
const registerMarketplaceRoutes = require('./lib/marketplace/routes');
const registerPartnerRoutes = require('./lib/partners/routes');
const coupons = require('./lib/coupons');
const { createAuditLog } = require('./lib/super/audit');
const registerSuperRoutes = require('./lib/super/routes');
const { registerSuperUserRoutes } = require('./lib/super/users');
const registerCommercialRoutes = require('./lib/super/commercial');
const { registerPhase4Routes, readContentDoc, findContentKey, readGatewayDoc } = require('./lib/super/phase4');
const { registerAnnouncementRoutes } = require('./lib/super/announcements');
const { registerAiThemeRoutes } = require('./lib/ai-theme-routes');
const { registerAiElementRoutes } = require('./lib/ai-element-routes');
const { registerDomainRoutes } = require('./lib/domain-routes');
const { registerSuperDomainRoutes } = require('./lib/super/domains');
const { registerShippingRoutes } = require('./lib/super/shipping');
const { registerProductStorageRoutes } = require('./lib/super/product-storage');
const domains = require('./lib/domains');
const runtimeConfig = require('./lib/runtime-config');
const onboarding = require('./lib/onboarding');
const applicationOtpLib = require('./lib/application-otp');
const { createAccountSessions } = require('./lib/account-session');
const { SESSION_COOKIE, sessionCookieNamesForRequest } = require('./lib/session-cookie');
const { createRateTelemetry } = require('./lib/super/telemetry');
const { SUPER_COOKIE, SUPER_TOKEN_TTL } = registerSuperRoutes;

/* -------------------------------------------------------------------------- */
/*                                  constants                                 */
/* -------------------------------------------------------------------------- */

const PORT = Number(process.env.PORT) || 4000;
const KID_IDS = ['shivani', 'shivangi', 'shivanshi'];
const KID_NAMES = { shivani: 'Shivani', shivangi: 'Shivangi', shivanshi: 'Shivanshi' };
const DEFAULT_TENANT_ID = tenancy.DEFAULT_TENANT_ID;

/**
 * A dev OTP is a full authentication bypass: anyone who knows the code can sign
 * in as any guest. It must be impossible to run a production server with it.
 */
const DEV_OTP_VALUE = String(process.env.DEV_OTP || '').trim();
if (process.env.NODE_ENV === 'production' && /^\d{4,8}$/.test(DEV_OTP_VALUE)) {
  throw new Error(
    'Refusing to start: DEV_OTP is set while NODE_ENV=production. Remove DEV_OTP from the production environment.'
  );
}

const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const OTP_RESEND_MS = 60 * 1000; // 1 send per 60s per phone
const OTP_MAX_ATTEMPTS = 5;
const OTP_FALLBACK_MAX_FAILURES = 5; // ceiling for the dashboard's "after N failed texts"
const MAX_GUEST_NUMBERS = 5; // one invite answers to this many numbers (primary + extras)
const GUEST_TOKEN_TTL = 7 * 24 * 60 * 60; // 7 days
const ADMIN_TOKEN_TTL = 12 * 60 * 60; // 12 hours
const DASHBOARD_LOGIN_TTL = 24 * 60 * 60; // one-time dashboard links live for 24 hours
const PARENT_TOKEN_TTL = 30 * 24 * 60 * 60; // Task 12: parent phone session lasts 30 days
const PARENT_OTP_TTL_MS = 10 * 60 * 1000; // a sign-in code is valid for 10 minutes
const PARENT_OTP_RESEND_MS = 60 * 1000; // one send per minute per number
const PARENT_OTP_MAX_ATTEMPTS = 5;
// Every platform sign-in writes the one cookie Firebase Hosting forwards.
const PARENT_COOKIE = SESSION_COOKIE;
const LEGACY_PARENT_COOKIE = 'parent_session';
const PAYMENT_RETURN_TTL = 7 * 24 * 60 * 60; // how long the success page may show the first password
const MAX_RSVP_HEADCOUNT = 20;
const MAX_SHARE_HOPS = 5; // hard ceiling for the dashboard's "re-share" setting
const SHARE_TTL_MAX_DAYS = 30;

const C = {
  config: 'config',
  settings: 'settings',
  users: 'allowedUsers',
  guestPhones: 'guestPhones', // phone -> the invite it belongs to (see findGuest)
  otp: 'otpSessions',
  otpSends: 'otpSends',
  rsvps: 'rsvps',
  gifts: 'gifts',
  claims: 'giftClaims',
  media: 'media',
  logs: 'logs',
  shares: 'shareLinks',
  tenants: 'tenants', // platform collections - never namespaced by lib/tenancy.js
  payments: 'payments',
  usedTokens: 'usedLoginTokens', // one-time dashboard links, namespaced per tenant
};

/** Shown when a number is not on the guest list - friendly, no OTP is spent. */
const SWEET_NOT_FOUND =
  'We could not find this number on the guest list 🌸 Double-check the digits, or ask the host to add you - we will save you a slice.';

const SMS_PROVIDERS = ['fast2sms', 'firebase'];
/**
 * How a guest may prove who they are. The hosts pick one in the dashboard:
 *   'both'   - send the text, and offer the code on the screen when it fails
 *   'sms'    - the text is the only way in (no screen code at all)
 *   'screen' - no text is ever sent; every guest gets the code on their screen
 */
const LOGIN_MODES = ['both', 'sms', 'screen'];
const FIREBASE_WEB_KEYS = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId'];

/**
 * The SMS budget. Every code costs a real credit, so the dashboard keeps a
 * counter, a hard cap and a few per-guest / per-device rate limits. Guests can
 * ask the hosts for a top-up once the bucket is empty (see otp.requests).
 */
const OTP_MAX_CREDITS = 10000;
const OTP_SEND_LOG_LIMIT = 200;
const OTP_REQUEST_LIMIT = 40;
const OTP_DAY_TIMEZONE = 'Asia/Kolkata';

const DEFAULT_OTP = {
  enabled: true,
  maxSends: 100, // codes allowed before the bucket is empty (0 = no cap)
  dailyMax: 20, // codes allowed per calendar day (0 = no cap)
  perPhoneDaily: 3, // one number gets at most this many codes a day
  perIpHourly: 6, // one device / network gets this many codes an hour
  cooldownSeconds: Math.round(OTP_RESEND_MS / 1000), // resend cooldown per number
  countDev: false, // count DEV_OTP test codes towards the budget
  /**
   * The screen fallback. When a text genuinely cannot go out (the provider is
   * down, the credits are gone, Firebase refused), the guest may ask for a
   * one-time code that is printed on their own screen instead. Only numbers on
   * the guest list qualify, the code is single-use and short-lived, and the
   * hosts can switch the whole thing off.
   */
  fallbackEnabled: true,
  fallbackAfter: 1, // failed texts on one number before the screen code is offered
  login: 'both', // 'both' | 'sms' | 'screen' - see LOGIN_MODES
  used: 0,
  usedToday: 0,
  dayKey: '',
  resetAt: null,
  updatedAt: null,
  phones: {},
  ips: {},
  boost: {},
  failures: {}, // phone -> { day, count, lastAt }: texts that never arrived
  requests: [],
};


const DEFAULT_RSVP = {
  askGuests: true,
  maxGuests: MAX_RSVP_HEADCOUNT,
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

/**
 * "Share this invite" links.
 *
 * A guest taps Share once and gets one private link that opens the invitation as
 * *them* (read-only) for anyone who has it. A relative may pass that link on, but
 * only `maxReshares` hops deep, so a private invite cannot travel forever. The host
 * can switch the whole feature off, change the hop limit, or revoke every link.
 */
const DEFAULT_SHARE = {
  enabled: true,
  maxReshares: 2, // how many times a shared link may be passed on (0 = view-only, never passed on)
  ttlDays: 14, // how long a link keeps working
};

const DEFAULT_SETTINGS = {
  demoEnabled: true,
  sms: { provider: 'fast2sms' },
  otp: DEFAULT_OTP,
  firebase: {
    webConfig: {
      apiKey: '',
      authDomain: '',
      projectId: '',
      storageBucket: '',
      messagingSenderId: '',
      appId: '',
    },
    serviceAccount: null,
    updatedAt: null,
  },
  updatedAt: null,
};


/**
 * The fonts the dashboard can pick for the guest page. Only the key is stored, so a
 * renamed Google family never breaks a saved invitation - unknown keys fall back to
 * the default. Keep this list in step with FONT_CHOICES in public/js/config.js.
 */
const FONT_KEYS = [
  'fredoka',
  'nunito',
  'baloo',
  'poppins',
  'quicksand',
  'inter',
  'worksans',
  'lato',
  'merriweather',
  'lora',
  'playfair',
  'caveat',
  'dancing',
  'pacifico',
];

/** Weights each role may use (the font list only ships these). */
const HEADING_WEIGHTS = [400, 500, 600, 700];
const BODY_WEIGHTS = [300, 400, 500, 600];

/**
 * Type and colour of the guest page. The defaults mirror the CSS in index.html, so an
 * untouched invitation looks exactly like it did before this panel existed.
 */
const DEFAULT_THEME = {
  headingFont: 'fredoka',
  bodyFont: 'nunito',
  scale: 1, // 0.85 - 1.3, multiplies the root font size
  headingWeight: 700,
  bodyWeight: 400,
  lineHeight: 1.55,
  letterSpacing: 0, // em, -0.02 - 0.12
  textColor: '#2a1a30',
  mutedColor: '#6b5673',
  headingColor: '', // '' = follow the text colour
  accentColor: '#e9407b',
  accentAltColor: '#7a5af8',
  accentThirdColor: '#0f9d8f',
  paperColor: '#fff7fb',
  // The parent can calm the theme down without choosing a different theme.
  // `full` keeps every animation, `subtle` shortens it and `off` disables motion.
  motion: 'full',
};

/**
 * Preset stylesheets in public/themes. `tenant.theme` stores only one of these
 * keys; the page renderer injects the matching CSS file and always falls back
 * to happy-cloud so an old or malformed tenant can never lose its styling.
 */
const THEME_IDS = ['little-star', 'happy-cloud', 'confetti-pop', 'once-upon-time', 'mission-space', 'jurassic-party'];
const DEFAULT_THEME_ID = 'happy-cloud';
// Friendly names + swatches for the onboarding theme picker (Task 12B step 4).
const THEME_CATALOGUE = [
  { id: 'little-star', name: 'Little Star', blurb: 'Twinkly night sky', palette: ['#2b2d6e', '#ffd166'] },
  { id: 'happy-cloud', name: 'Happy Cloud', blurb: 'Soft pastel skies', palette: ['#fff7fb', '#6ba8ff'] },
  { id: 'confetti-pop', name: 'Confetti Pop', blurb: 'Bright party energy', palette: ['#ffffff', '#ff6b9d'] },
  { id: 'once-upon-time', name: 'Once Upon a Time', blurb: 'Storybook charm', palette: ['#fdf6e3', '#b58900'] },
  { id: 'mission-space', name: 'Mission Space', blurb: 'Rockets and planets', palette: ['#0b1230', '#7a5af8'] },
  { id: 'jurassic-party', name: 'Jurassic Party', blurb: 'Dino-mite adventures', palette: ['#eaf7e6', '#3f8f3a'] },
];
// AI themes are written as `ai-<slug>.css` after Super Admin approval.
const AI_THEME_ID_RE = /^ai-[a-z0-9][a-z0-9-]{0,62}$/;
const PUBLIC_THEMES_DIR = path.join(__dirname, 'public', 'themes');

function tenantThemeId(tenant) {
  const id = String((tenant && tenant.theme) || '').trim().toLowerCase();
  return THEME_IDS.includes(id) || AI_THEME_ID_RE.test(id) ? id : DEFAULT_THEME_ID;
}

function themeStylesheetExists(id) {
  const safe = String(id || '').trim().toLowerCase();
  if (!/^[a-z0-9-]{1,64}$/.test(safe)) return false;
  return fs.existsSync(path.join(PUBLIC_THEMES_DIR, `${safe}.css`));
}

function themeDeleted(row) {
  return Boolean(row && typeof row === 'object' && (row.deleted === true || row.status === 'deleted'));
}

/**
 * A theme can be offered to a brand-new site only while its stylesheet exists
 * and Super Admin has not hidden it. AI themes also need approved catalogue
 * metadata; a hand-typed `ai-*` id is never enough.
 */
function themeOfferedToNewSite(id, config) {
  const safe = String(id || '').trim().toLowerCase();
  if (!THEME_IDS.includes(safe) && !AI_THEME_ID_RE.test(safe)) return false;
  const row = config && config.themes && config.themes[safe];
  if (row && (row.status === 'hidden' || themeDeleted(row))) return false;
  if (AI_THEME_ID_RE.test(safe) && (!row || typeof row !== 'object')) return false;
  return themeStylesheetExists(safe);
}

/**
 * Preset cards shown in Party HQ. A hidden preset is removed for everyone
 * except the site already using it, so an existing invitation keeps its look.
 */
function dashboardThemeIds(tenant, config) {
  const current = tenantThemeId(tenant);
  return THEME_IDS.filter((id) => {
    const row = config && config.themes && config.themes[id];
    if (themeDeleted(row)) return false;
    if (row && row.status === 'hidden') return id === current;
    return themeStylesheetExists(id);
  });
}

const DEFAULT_CONFIG = {
  partyDate: '2026-01-17T16:00:00+05:30',
  heroTitle: 'Three little stars, one very big day',
  heroSubtitle:
    'Cake, balloons and a whole lot of giggles - we would love for you to be there when Shivani, Shivangi and Shivanshi blow out their candles.',
  venue: {
    name: 'Celebration Garden',
    address: '24 Rose Avenue, Indiranagar, Bengaluru 560038',
    mapQuery: 'Celebration Garden, 24 Rose Avenue, Indiranagar, Bengaluru 560038',
    // Optional "open in Google Maps" link the parent pastes in the dashboard.
    mapLink: '',
  },
  introVideoUrl: '/assets/videos/intro.mp4',
  introNotes:
    'Please RSVP before 10 January so we can plan the food properly - nothing makes a birthday sadder than wasted cake. Gift ideas are on this page: pick something small for the birthday girl who invited you.',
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
      'Enter the mobile number your invitation was sent to. We will text you a one-time code - no password to remember.',
    gateNotFound:
      'Double-check the digits you typed, or ask the host to add your number to the guest list. We will save you a slice 🍰',
  },
  sections: { notes: true, journey: true, venue: true, gifts: true, clips: true, photos: true, rsvp: true },
  customSections: [],
  rsvp: DEFAULT_RSVP,
  share: DEFAULT_SHARE,
  background: { enabled: true, intervalMs: 9000, overlay: 0.45, fit: 'cover', items: [], folders: [] },
  music: { enabled: true, volume: 0.5, loop: true, tracks: [], folders: [] },
  theme: DEFAULT_THEME,
  videos: [],
  videoFolders: [],
  photos: [],
  photoFolders: [],
  kids: {},
  updatedAt: null,
};

const SECTION_KEYS = ['notes', 'journey', 'venue', 'gifts', 'clips', 'photos', 'rsvp'];
const EXTRA_PLACEMENTS = ['top', 'middle', 'end'];
const LIMITS = {
  background: 30,
  music: 10,
  videos: 20,
  photos: 60, // the gallery scrolls, so it can hold a whole album
  folders: 5,
  customSections: 24,
  menuOptions: 12,
  preferenceOptions: 8,
  guests: 500, // rows accepted by one spreadsheet import
};

/* -------------------------------------------------------------------------- */
/*                                  utilities                                 */
/* -------------------------------------------------------------------------- */

class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/**
 * Phone numbers are stored as E.164 ("+919876543210") because that is the
 * document id in `allowedUsers` and the key every OTP / RSVP row uses.
 *
 * - `countryCode` comes from the dashboard form or the spreadsheet's code column,
 *   so `input` may be the plain local number ("9876543210" + "+91").
 * - A number that already carries the code ("+919876543210", "0091 98765...") is
 *   not turned into "91919876543210".
 * - Without a country code the original rules stay: 10 digits or a leading trunk 0
 *   mean India, anything longer is taken as-is. That keeps the guest sign-in card,
 *   Firebase sign-in and the seeded demo numbers working.
 */
function normalizePhone(input, countryCode) {
  const digits = String(input || '').replace(/\D/g, '');
  if (!digits) return null;

  const cc = String(countryCode || '')
    .replace(/\D/g, '')
    .replace(/^0+/, '');

  if (cc) {
    let local = digits.replace(/^00+/, '');
    // "919876543210" typed next to a +91 code -> drop the code from the front.
    if (local.length > 10 && local.startsWith(cc)) local = local.slice(cc.length);
    local = local.replace(/^0+/, '');
    if (local.length < 6 || local.length > 13) return null;
    const e164 = `+${cc}${local}`;
    return e164.length <= 16 ? e164 : null;
  }

  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `+91${digits.slice(1)}`;
  if (digits.length >= 11 && digits.length <= 15) return `+${digits}`;
  return null;
}

function invitedKids(invitedBy) {
  // A SaaS site is about its own birthday star(s). The legacy persona slots stay
  // in the data model, but every invite resolves to this tenant's children.
  const tenant = tenancy.currentTenant();
  if (tenant && Array.isArray(tenant.kids) && tenant.kids.length) {
    // Task 14E: one persona slot per child, capped at the three the design has.
    const ids = tenant.kids
      .slice(0, KID_IDS.length)
      .map((kid, index) => (kid && kid.name ? KID_IDS[index] : ''))
      .filter(Boolean);
    if (ids.length) return ids;
  }
  if (tenant && tenant.singleChild === true) return ['shivani'];

  if (Array.isArray(invitedBy)) {
    const list = invitedBy.filter((id) => KID_IDS.includes(id));
    return list.length ? list : KID_IDS.slice();
  }
  if (invitedBy === 'all' || invitedBy === undefined || invitedBy === null || invitedBy === '') return KID_IDS.slice();
  return KID_IDS.includes(invitedBy) ? [invitedBy] : KID_IDS.slice();
}

function normalizeInvitedBy(value) {
  if (Array.isArray(value)) {
    const list = [...new Set(value.filter((id) => KID_IDS.includes(id)))];
    if (!list.length) throw new HttpError(400, 'Pick at least one child');
    return list.length === KID_IDS.length ? 'all' : list;
  }
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'all' || raw === 'everyone') return 'all';
  if (KID_IDS.includes(raw)) return raw;
  throw new HttpError(400, `invitedBy must be one of ${KID_IDS.join(', ')} or "all"`);
}

function asInt(value, fallback = 0) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const nowIso = () => new Date().toISOString();

/* ------------------------------- JWT (HS256) ------------------------------ */

function resolveJwtSecret() {
  const fromEnv = String(process.env.JWT_SECRET || '').trim();
  if (fromEnv && fromEnv !== 'generate_a_long_random_string') return fromEnv;

  const file = path.join('.data', 'jwt-secret');
  try {
    if (fs.existsSync(file)) {
      const saved = fs.readFileSync(file, 'utf8').trim();
      if (saved) return saved;
    }
    const generated = crypto.randomBytes(48).toString('hex');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, generated);
    console.warn('[auth] JWT_SECRET not set - generated a dev secret in .data/jwt-secret. Set JWT_SECRET before deploying!');
    return generated;
  } catch (err) {
    console.warn(`[auth] JWT_SECRET missing and dev secret could not be persisted (${err.message})`);
    return crypto.randomBytes(48).toString('hex');
  }
}

const JWT_SECRET = resolveJwtSecret();

const base64url = (input) =>
  Buffer.from(input).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const fromBase64url = (input) =>
  Buffer.from(String(input).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

function signToken(payload, ttlSeconds) {
  const issuedAt = Math.floor(Date.now() / 1000);
  const body = { ...payload, iat: issuedAt, exp: issuedAt + ttlSeconds };
  const unsigned = `${base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${base64url(JSON.stringify(body))}`;
  const signature = base64url(crypto.createHmac('sha256', JWT_SECRET).update(unsigned).digest());
  return `${unsigned}.${signature}`;
}

function verifyToken(token) {
  if (typeof token !== 'string' || token.split('.').length !== 3) return null;
  const [header, payload, signature] = token.split('.');
  const expected = base64url(crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest());
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const body = JSON.parse(fromBase64url(payload));
    if (!body || typeof body.exp !== 'number' || body.exp * 1000 < Date.now()) return null;
    return body;
  } catch {
    return null;
  }
}

/* --------------------------------- hashing -------------------------------- */

function hashCode(phone, code) {
  return crypto.createHash('sha256').update(`${phone}:${code}:${JWT_SECRET}`).digest('hex');
}

function hashPassword(password) {
  return crypto.createHash('sha256').update(`${password}:${JWT_SECRET}:admin`).digest('hex');
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

/**
 * One-time dashboard sign-in links.
 *
 * The email and the success page each get their own token. A token carries a
 * random `jti`; the first successful use writes it to the tenant's
 * `usedLoginTokens` collection inside a transaction, so two clicks cannot both
 * consume the same link.
 */
function generateOneTimeToken(tenantId, ttlSeconds = DASHBOARD_LOGIN_TTL) {
  return signToken(
    {
      role: 'dashboard-login',
      purpose: 'dashboard-auto-login',
      tid: tenantId,
      jti: crypto.randomUUID(),
    },
    ttlSeconds
  );
}

async function consumeOneTimeToken(token) {
  const payload = verifyToken(token);
  if (!payload || payload.role !== 'dashboard-login' || payload.purpose !== 'dashboard-auto-login') {
    throw new HttpError(401, 'This sign-in link is invalid or has expired.');
  }
  if (!payload.tid || !payload.jti) throw new HttpError(401, 'This sign-in link is incomplete.');
  if (!tokenMatchesTenant(payload)) throw new HttpError(401, 'This sign-in link belongs to a different site.');

  const accepted = await store.transaction(async (tx) => {
    const used = await tx.get(C.usedTokens, payload.jti);
    if (used) return false;
    tx.set(C.usedTokens, payload.jti, {
      tenantId: payload.tid,
      usedAt: nowIso(),
      expiresAt: new Date(payload.exp * 1000).toISOString(),
    });
    return true;
  });
  if (!accepted) throw new HttpError(401, 'This sign-in link has already been used. Please sign in with your password.');
  return payload;
}

/** AES-256-GCM so the first password is recoverable for the success page but never stored in clear. */
function credentialKey() {
  return crypto.createHash('sha256').update(`tenant-credential:${JWT_SECRET}`).digest();
}

function encryptCredential(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', credentialKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptCredential(payload) {
  try {
    const [iv, tag, encrypted] = String(payload || '').split('.');
    if (!iv || !tag || !encrypted) return '';
    const decipher = crypto.createDecipheriv('aes-256-gcm', credentialKey(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function hashReturnToken(token) {
  return crypto.createHash('sha256').update(`checkout-return:${String(token || '')}`).digest('hex');
}

function returnTokenMatches(token, expectedHash) {
  if (!token || !expectedHash) return false;
  return safeEqual(hashReturnToken(token), expectedHash);
}

/* -------------------------------------------------------------------------- */
/*                                   app setup                                */
/* -------------------------------------------------------------------------- */

/** Raw store (Firestore or local JSON) - platform code and migrations use this. */
/** @type {Awaited<ReturnType<typeof createStore>> | null} */
let baseStore = null;
/** Tenant-scoped facade - every route handler uses this. */
let store = null;
/** Cached reader for config/platform (plans + security limits). */
let platform = null;
/**
 * The Super Admin router is registered before main() creates the real reader, so
 * it receives this tiny proxy rather than a null snapshot.
 */
const platformProxy = {
  get: (...args) => platform.get(...args),
  plan: (...args) => platform.plan(...args),
  invalidate: (...args) => platform.invalidate(...args),
  get defaults() {
    return platform.defaults;
  },
};
/** Assigned once the partner routes are registered; used by checkout + webhooks. */
let partnerHooks = null;
/** Super-admin audit trail (shares the raw store) and in-memory security metrics. */
const audit = createAuditLog({ getStore: () => baseStore });
const rateTelemetry = createRateTelemetry();

const SUPER_ADMIN_EMAIL = String(process.env.SUPER_ADMIN_EMAIL || 'admin@littlemunchkins.in')
  .trim()
  .toLowerCase();
const SUPER_ADMIN_PASSWORD = String(
  process.env.SUPER_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD || ''
).trim();

const app = express();
app.disable('x-powered-by');

/**
 * How many proxies sit in front of the app. Every rate limit keys off `req.ip`,
 * so this has to match the real chain: 1 for a plain Node process or one tunnel
 * / load balancer (the default), 2 for Firebase Hosting -> Cloud Run, or `true`
 * to trust every hop. TRUST_PROXY in .env.example has the details.
 */
function trustProxySetting() {
  const raw = String(process.env.TRUST_PROXY || '').trim().toLowerCase();
  if (!raw) return 1;
  if (raw === 'true' || raw === 'all') return true;
  const hops = Number.parseInt(raw, 10);
  return Number.isFinite(hops) && hops >= 0 ? hops : 1;
}

app.set('trust proxy', trustProxySetting());

const CASHFREE_WEBHOOK_PATH = '/api/webhooks/cashfree';

app.use(
  express.json({
    limit: '256kb',
    // Webhook signatures cover the exact bytes Cashfree sent, so keep them.
    verify(req, _res, buffer) {
      if (String(req.originalUrl || '').split('?')[0] === CASHFREE_WEBHOOK_PATH) {
        req.rawBody = Buffer.from(buffer);
      }
    },
  })
);
app.use(express.urlencoded({ extended: false }));

/**
 * Traffic metrics + a guaranteed audit row for every successful super-admin
 * mutation. Individual handlers call audit.logAudit() with before/after
 * snapshots; this hook only fills gaps (and marks req.auditLogged) so no route
 * can silently escape the audit trail.
 */
app.use((req, res, next) => {
  const pathname = String(req.path || '');
  const isApi = pathname.startsWith('/api/');
  const started = Date.now();
  if (isApi) rateTelemetry.recordRequest(req);
  res.on('finish', () => {
    const elapsed = Date.now() - started;
    if (isApi) rateTelemetry.recordResponse(res, elapsed);
    const mutation = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (
      mutation &&
      pathname.startsWith('/api/super/') &&
      res.statusCode >= 200 &&
      res.statusCode < 400 &&
      !req.auditLogged
    ) {
      const targetType = /partner/.test(pathname)
        ? 'partner'
        : /vendor|product/.test(pathname)
          ? 'vendor'
          : /tenant/.test(pathname)
            ? 'tenant'
            : 'api';
      audit
        .logAudit(
          req,
          `${req.method} ${pathname}`,
          targetType,
          req.params?.id || req.params?.orderId || '',
          null,
          null,
          { status: res.statusCode, query: req.originalUrl.split('?')[1] || '' }
        )
        .catch(() => {});
    }
  });
  next();
});

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const allowedOrigins = String(process.env.ALLOWED_ORIGIN || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true); // same-origin, curl, server-to-server
      if (!allowedOrigins.length || allowedOrigins.includes(origin)) return callback(null, true);
      return callback(new HttpError(403, `Origin ${origin} is not allowed`));
    },
    credentials: false,
    allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-key', 'x-super-admin-key', 'x-tenant'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  })
);

/**
 * Maintenance mode. Mounted before tenant routing, page handlers and the API so
 * a paused platform cannot leak a public page or JSON payload. The middleware
 * exempts /super, /api/super, gateway webhooks, health checks and configured
 * admin IPs; it reads a two-second cached config entry that the Phase 4 save
 * routes invalidate immediately.
 */
app.use(runtimeConfig.maintenanceMiddleware(() => baseStore));

/** Uptime probes never require a tenant and stay reachable during maintenance. */
app.get(['/api/health', '/health', '/healthz'], (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    status: 'up',
    at: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
  });
});

/* ------------------------------ tenant routing ---------------------------- */

/**
 * Every request gets a tenant before any route runs:
 *   - pages: the first path segment (`/aarav-birthday`, `/aarav-birthday/admin`)
 *   - API:   `x-tenant` header, `?tenant=`, or the page that made the call
 *   - no tenant information at all -> `default` (littlemunchkins.in)
 *
 * The handler then runs inside tenancy.withTenant(), which is what scopes every
 * store call to that tenant's collections.
 */
const TENANT_HEADER = 'x-tenant';
const TENANT_SLUG_RE = tenancy.TENANT_SLUG_RE;
const RESERVED_SLUGS = provisioning.RESERVED_SLUGS;
const STATIC_PREFIXES = [
  '/js/',
  '/assets/',
  '/css/',
  '/fonts/',
  '/themes/',
  '/vendor/',
  '/gift-shop/',
  '/partner/',
  '/host/',
];
const PLATFORM_API_PATHS = new Set([
  CASHFREE_WEBHOOK_PATH,
  '/api/checkout/create-order',
  '/api/checkout/validate-coupon',
  '/api/platform/plans',
  '/api/plans',
]);
const TENANT_CACHE_TTL_MS = 60 * 1000;

/**
 * Task 14A: page routes that belong to the platform. A browser sends its own URL
 * as the Referer on every fetch, so `tenantSlugFromPath('/vendor/dashboard')`
 * used to resolve the slug `vendor` - a tenant that never exists - and platform
 * API calls were rejected with "This invitation does not exist.". These
 * prefixes are never treated as a tenant when reading a Referer.
 */
const PLATFORM_PAGE_SEGMENTS = new Set([
  'api',
  'admin',
  'host',
  'vendor',
  'partner',
  'super',
  'gift-shop',
  'start',
  'preview',
  'consent',
  'uploads',
  'checkout',
  'checkout-success',
  'privacy',
  'terms',
  'contact',
  'vendor-policy',
  'shipping-policy',
  'p',
  'health',
]);

/** Checkout status/mock routes are platform-scoped: they run before a tenant exists. */
function isPlatformApiPath(pathname) {
  return (
    PLATFORM_API_PATHS.has(pathname) ||
    pathname === '/api/checkout/mock-pay' ||
    pathname.startsWith('/api/checkout/status/') ||
    // Task 12: the onboarding wizard runs before a tenant exists (drafts live in
    // the platform `tenants` collection), so it is never tenant-scoped.
    pathname.startsWith('/api/start/') ||
    pathname === '/api/auth/session' ||
    // Task 16: the shared identity probe (which portals this sign-in can open).
    pathname === '/api/account' ||
    pathname.startsWith('/api/account/') ||
    // Partner portal + consent links belong to the platform, never a tenant.
    pathname.startsWith('/api/partner/') ||
    pathname.startsWith('/api/consent/') ||
    pathname.startsWith('/api/referrals/') ||
    // Task 14A: the vendor portal and the public gift shop also live on the
    // platform. Without these the tenant middleware read the browser Referer
    // (`/vendor/dashboard`) as a tenant slug and answered every vendor login
    // with 404 "This invitation does not exist.".
    pathname === '/api/vendor' ||
    pathname.startsWith('/api/vendor/') ||
    pathname === '/api/marketplace' ||
    pathname.startsWith('/api/marketplace/') ||
    // Task 14B/14D: phone verification for vendor/partner applications and
    // phone sign-in run before an account (or a tenant) exists.
    pathname === '/api/onboarding' ||
    pathname.startsWith('/api/onboarding/') ||
    pathname.startsWith('/api/super/') ||
    pathname === '/api/super' ||
    // Phase 4 public surfaces: editable content, feature switches, contact form.
    pathname === '/api/content' ||
    pathname === '/api/announcements' ||
    pathname === '/api/flags' ||
    pathname === '/api/support/tickets'
  );
}

const tenantCache = new Map();

function cleanSlug(value) {
  return String(value === undefined || value === null ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
}

/** First segment of a page path, or '' when the path is not a tenant page. */
function tenantSlugFromPath(pathname) {
  const clean = String(pathname || '/').split('?')[0].replace(/\/+$/, '') || '/';
  const plain = ['/', '/index.html', '/admin', '/admin.html', '/dashboard', '/dashboard.html'];
  if (plain.includes(clean)) return DEFAULT_TENANT_ID;
  const parts = clean.split('/').filter(Boolean);
  if (parts.length === 0 || parts.length > 2) return '';
  // Task 14A: never treat a platform page as a tenant slug (`/vendor/dashboard`).
  if (PLATFORM_PAGE_SEGMENTS.has(parts[0].toLowerCase())) return '';
  // `/aarav-birthday/admin` and `/aarav-birthday/dashboard` are tenant pages too.
  if (parts.length === 2 && !['admin', 'admin.html', 'dashboard', 'dashboard.html'].includes(parts[1])) return '';
  return cleanSlug(parts[0]);
}

function tenantSlugFromRequest(req) {
  const header = req.get(TENANT_HEADER) || req.get('x-tenant-slug');
  if (header) return cleanSlug(header);

  const query = req.query && (req.query.tenant || req.query.site);
  if (typeof query === 'string' && query.trim()) return cleanSlug(query);

  // <audio src="/api/music/..."> cannot send headers; the page that loaded it can.
  const referer = req.get('referer');
  if (referer) {
    try {
      const slug = tenantSlugFromPath(new URL(referer).pathname);
      if (slug) return slug;
    } catch {
      /* malformed referer - fall through */
    }
  }
  return DEFAULT_TENANT_ID;
}

function tenantLiveStatus(tenant) {
  if (!tenant) return 'missing';
  const status = String(tenant.status || 'active').toLowerCase();
  if (status !== 'active') return status;
  if (tenant.expiryDate && new Date(tenant.expiryDate).getTime() < Date.now()) return 'expired';
  return 'active';
}

async function findTenantBySlug(slug) {
  if (!slug || !TENANT_SLUG_RE.test(slug) || !baseStore) return null;
  const cached = tenantCache.get(slug);
  if (cached && cached.expiresAt > Date.now()) return cached.tenant;

  let tenant = null;
  try {
    tenant = await baseStore.get(C.tenants, slug);
  } catch (err) {
    console.warn(`[tenant] lookup failed for ${slug} (${err.message})`);
    return null;
  }
  if (tenant) {
    tenant = { ...tenant, id: tenant.id || slug, slug: tenant.slug || slug };
    tenantCache.set(slug, { tenant, expiresAt: Date.now() + TENANT_CACHE_TTL_MS });
  }
  return tenant;
}

function invalidateTenantCache(slug) {
  if (slug) tenantCache.delete(slug);
  else tenantCache.clear();
  domains.invalidateDomainCache(slug);
}

app.use(
  asyncHandler(async (req, res, next) => {
    if (!store) return next();

    const pathname = req.path || '/';
    const isApi = pathname === '/api' || pathname.startsWith('/api/');
    if (isPlatformApiPath(pathname)) return next();

    if (!isApi) {
      if (STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return next();
      if (/\.[a-z0-9]{1,8}$/i.test(pathname) && pathname !== '/admin.html') return next();
    }

    const slug = isApi ? tenantSlugFromRequest(req) : tenantSlugFromPath(pathname);
    const hostTenant = await domains.findActiveTenantByDomain(baseStore, req.hostname);
    const tenant = hostTenant || (await findTenantBySlug(hostTenant ? hostTenant.slug : slug)) || null;
    req.tenantRecord = tenant;
    req.tenantSlug = hostTenant ? hostTenant.slug : slug;
    req.customDomain = Boolean(hostTenant);
    req.customDomainHost = hostTenant ? String(req.hostname || '').toLowerCase() : '';

    // Task 12E - the draft site guard. A site that has not been paid for is
    // visible to its owner (phone session or signed preview link) and to nobody
    // else: the public gets a 404 "coming soon" page, API callers a 404 JSON.
    if (tenant && tenantLiveStatus(tenant) === 'draft') {
      if (!draftAccessAllowed(req, tenant)) {
        if (isApi) throw new HttpError(404, 'This site is not live yet.');
        return res.status(404).type('html').send(draftComingSoonPage(tenant));
      }
      req.tenant = tenant;
      req.draftAccess = true;
      return tenancy.withTenant(tenant, () => next());
    }

    if (!tenant || tenantLiveStatus(tenant) !== 'active') {
      if (isApi) {
        if (!tenant) throw new HttpError(404, 'This invitation does not exist.');
        const live = tenantLiveStatus(tenant);
        throw new HttpError(
          live === 'expired' ? 402 : live === 'suspended' ? 503 : 403,
          live === 'expired'
            ? 'This birthday site has expired. Please renew it to open the invitation.'
            : live === 'suspended'
              ? 'This birthday site is paused by Little Munchkins. Please contact support.'
              : 'This birthday site is not available right now.'
        );
      }
      // A suspended site answers 503 at the page URL too, which is what uptime
      // checks and the Super Admin "Suspend" action expect.
      if (tenant && tenantLiveStatus(tenant) === 'suspended') {
        return res
          .status(503)
          .type('html')
          .send(
            '<!doctype html><meta charset="utf-8"><title>Site paused · Little Munchkins</title>' +
              '<body style="font-family:system-ui;background:#FFF7FB;color:#2B2145;display:grid;place-items:center;min-height:100vh;margin:0">' +
              '<main style="max-width:520px;padding:32px;text-align:center">' +
              '<div style="font-size:44px">🎂</div><h1>This site is paused</h1>' +
              '<p style="color:#7b6f86">Little Munchkins has temporarily paused this birthday site. If it belongs to you, please contact support.</p>' +
              '<p><a href="/" style="color:#e9407b">littlemunchkins.in</a></p></main></body>'
          );
      }
      // A page route (below) renders the friendly 404 / expired card.
      return next();
    }

    req.tenant = tenant;
    return tenancy.withTenant(tenant, () => next());
  })
);

/* --------------------------------- logging -------------------------------- */

async function logEvent(type, message, meta) {
  const line = `[${type}] ${message}`;
  if (type === 'error') console.error(line, meta || '');
  else console.log(line, meta || '');
  if (!store) return;
  try {
    const id = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    await store.set(C.logs, id, { type, message, meta: meta || null, at: nowIso() });
    const all = await store.list(C.logs);
    if (all.length > 300) {
      const stale = all.sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(0, all.length - 300);
      await Promise.all(stale.map((doc) => store.delete(C.logs, doc.id)));
    }
  } catch (err) {
    console.warn(`[log] could not persist log entry: ${err.message}`);
  }
}

/* ---------------------------- Fast2SMS delivery --------------------------- */

/**
 * Quick ("OTP") route of Fast2SMS:
 * POST https://www.fast2sms.com/dev/bulkV2  (x-www-form-urlencoded)
 *   authorization / route=q / variables_values / numbers / flash
 */
async function sendOtpSms(phone, code) {
  const apiKey = String(process.env.FAST2SMS_API_KEY || '').trim();
  if (!apiKey || apiKey === 'your_key_here') {
    throw new HttpError(
      503,
      'SMS service is not configured. Add FAST2SMS_API_KEY to .env (or set DEV_OTP for local testing).'
    );
  }

  const numbers = phone.replace(/\D/g, '').slice(-10);
  const body = new URLSearchParams({
    authorization: apiKey,
    route: 'q',
    variables_values: code,
    numbers,
    flash: '0',
  });

  let response;
  try {
    response = await fetch('https://www.fast2sms.com/dev/bulkV2', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body,
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new HttpError(502, `Could not reach Fast2SMS (${err.message})`);
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.return === false) {
    throw new HttpError(502, `Fast2SMS rejected the OTP: ${payload.message || `HTTP ${response.status}`}`);
  }
  return payload;
}

/* -------------------------------- settings --------------------------------- */

/** Keeps the SMS budget sane whatever a stale/hand-edited document contains. */
function mergeOtp(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};

  const phones = {};
  const rawPhones = o.phones && typeof o.phones === 'object' ? o.phones : {};
  Object.keys(rawPhones)
    .slice(0, 500)
    .forEach((phone) => {
      const entry = rawPhones[phone];
      if (!entry || typeof entry !== 'object') return;
      const count = clamp(asInt(entry.count, 0), 0, OTP_MAX_CREDITS);
      if (!count) return;
      phones[phone] = { day: shortText(entry.day, 10), count, lastAt: entry.lastAt || null };
    });

  const ips = {};
  const rawIps = o.ips && typeof o.ips === 'object' ? o.ips : {};
  Object.keys(rawIps)
    .slice(0, 300)
    .forEach((ip) => {
      const list = Array.isArray(rawIps[ip]) ? rawIps[ip].filter((at) => Number.isFinite(at)).slice(-120) : [];
      if (list.length) ips[String(ip).slice(0, 60)] = list;
    });

  const boost = {};
  const rawBoost = o.boost && typeof o.boost === 'object' ? o.boost : {};
  Object.keys(rawBoost)
    .slice(0, 200)
    .forEach((phone) => {
      const entry = rawBoost[phone] || {};
      const extra = clamp(asInt(entry.extra, 0), 0, 100);
      if (extra > 0) boost[phone] = { extra, at: entry.at || null };
    });

  // Texts that never arrived - the counter behind the screen fallback.
  const failures = {};
  const rawFailures = o.failures && typeof o.failures === 'object' ? o.failures : {};
  Object.keys(rawFailures)
    .slice(0, 500)
    .forEach((phone) => {
      const entry = rawFailures[phone];
      if (!entry || typeof entry !== 'object') return;
      const count = clamp(asInt(entry.count, 0), 0, 99);
      if (!count) return;
      failures[phone] = { day: shortText(entry.day, 10), count, lastAt: entry.lastAt || null };
    });

  const mappedRequests = (Array.isArray(o.requests) ? o.requests : [])
    .filter((item) => item && typeof item === 'object' && item.id && item.phone)
    .slice(-OTP_REQUEST_LIMIT)
    .map((item) => ({
      id: shortText(item.id, 60),
      phone: shortText(item.phone, 20),
      name: shortText(item.name, 80),
      message: shortText(item.message, 300),
      reason: shortText(item.reason, 20) || 'exhausted',
      status: ['pending', 'approved', 'dismissed'].includes(item.status) ? item.status : 'pending',
      at: item.at || null,
      resolvedAt: item.resolvedAt || null,
    }));

  // Keep every open request but only a short trail of handled ones, so the
  // settings document cannot grow forever.
  const requests = [
    ...mappedRequests.filter((item) => item.status === 'pending').slice(-OTP_REQUEST_LIMIT),
    ...mappedRequests.filter((item) => item.status !== 'pending').slice(-10),
  ];

  return {
    enabled: o.enabled === undefined ? DEFAULT_OTP.enabled : Boolean(o.enabled),
    maxSends: clamp(asInt(o.maxSends, DEFAULT_OTP.maxSends), 0, OTP_MAX_CREDITS),
    dailyMax: clamp(asInt(o.dailyMax, DEFAULT_OTP.dailyMax), 0, OTP_MAX_CREDITS),
    perPhoneDaily: clamp(asInt(o.perPhoneDaily, DEFAULT_OTP.perPhoneDaily), 1, 50),
    perIpHourly: clamp(asInt(o.perIpHourly, DEFAULT_OTP.perIpHourly), 1, 120),
    cooldownSeconds: clamp(asInt(o.cooldownSeconds, DEFAULT_OTP.cooldownSeconds), 0, 600),
    countDev: Boolean(o.countDev),
    fallbackEnabled: o.fallbackEnabled === undefined ? DEFAULT_OTP.fallbackEnabled : Boolean(o.fallbackEnabled),
    fallbackAfter: clamp(asInt(o.fallbackAfter, DEFAULT_OTP.fallbackAfter), 1, OTP_FALLBACK_MAX_FAILURES),
    login: LOGIN_MODES.includes(String(o.login || '').toLowerCase())
      ? String(o.login).toLowerCase()
      : DEFAULT_OTP.login,
    used: clamp(asInt(o.used, 0), 0, 100000000),
    usedToday: clamp(asInt(o.usedToday, 0), 0, 100000000),
    dayKey: shortText(o.dayKey, 10),
    resetAt: o.resetAt || null,
    updatedAt: o.updatedAt || null,
    phones,
    ips,
    boost,
    failures,
    requests,
  };
}

/** Merges the stored settings document over the defaults (never throws). */
function mergeSettings(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const sms = { ...DEFAULT_SETTINGS.sms, ...(s.sms && typeof s.sms === 'object' ? s.sms : {}) };
  const provider = String(sms.provider || '').toLowerCase();
  const fb = s.firebase && typeof s.firebase === 'object' ? s.firebase : {};
  const webConfig = { ...DEFAULT_SETTINGS.firebase.webConfig };

  FIREBASE_WEB_KEYS.forEach((key) => {
    const value = fb.webConfig && fb.webConfig[key];
    if (typeof value === 'string' && value.trim()) webConfig[key] = value.trim();
  });

  return {
    demoEnabled: s.demoEnabled === undefined ? DEFAULT_SETTINGS.demoEnabled : Boolean(s.demoEnabled),
    sms: { provider: SMS_PROVIDERS.includes(provider) ? provider : DEFAULT_SETTINGS.sms.provider },
    otp: mergeOtp(s.otp),
    firebase: {
      webConfig,
      // The service account is environment-only; the dashboard must never be
      // able to install server credentials (see TASK 3.4).
      serviceAccount: null,
      updatedAt: fb.updatedAt || null,
    },
    updatedAt: s.updatedAt || null,
  };
}

async function readSettings() {
  try {
    return mergeSettings(await store.get(C.settings, 'app'));
  } catch (err) {
    console.warn(`[settings] could not read settings (${err.message})`);
    return mergeSettings(null);
  }
}

/** DEV_OTP wins (local testing), then whatever the dashboard picked. */
function smsMode(settings) {
  if (/^\d{4,8}$/.test(String(process.env.DEV_OTP || '').trim())) return 'dev';
  return settings && settings.sms && settings.sms.provider === 'firebase' ? 'firebase' : 'fast2sms';
}

/* ------------------------------- SMS budget -------------------------------- */

/** Calendar day in IST - credits reset on an Indian day, not a UTC one. */
function dayKey(date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: OTP_DAY_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const pick = (type) => (parts.find((part) => part.type === type) || {}).value || '';
    const stamp = `${pick('year')}-${pick('month')}-${pick('day')}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(stamp)) return stamp;
  } catch {
    /* no ICU -> fall through to UTC */
  }
  return date.toISOString().slice(0, 10);
}

const finiteOrNull = (value) => (Number.isFinite(value) ? value : null);

/** Where the bucket stands right now. */
function otpBudget(otp) {
  const today = dayKey();
  const usedToday = otp.dayKey === today ? otp.usedToday : 0;
  const remaining = otp.maxSends > 0 ? Math.max(0, otp.maxSends - otp.used) : Infinity;
  const remainingToday = otp.dailyMax > 0 ? Math.max(0, otp.dailyMax - usedToday) : Infinity;
  return {
    today,
    used: otp.used,
    usedToday,
    maxSends: otp.maxSends,
    dailyMax: otp.dailyMax,
    remaining,
    remainingToday,
    exhausted: remaining <= 0,
    dailyExhausted: remainingToday <= 0,
    paused: !otp.enabled,
  };
}

/** Counters only - nothing sensitive, safe to echo to a guest. */
function publicBudget(otp) {
  const budget = otpBudget(otp);
  return {
    used: budget.used,
    usedToday: budget.usedToday,
    maxSends: budget.maxSends,
    dailyMax: budget.dailyMax,
    remaining: finiteOrNull(budget.remaining),
    remainingToday: finiteOrNull(budget.remainingToday),
  };
}

/**
 * Why (if at all) this send must be refused. The global bucket saves credits;
 * the per-guest / per-device limits stop one person from draining it.
 *
 * `countFallback` says whether the refusal means "no text could go out at all",
 * which is what earns the guest a screen code. A refusal that only exists
 * because that number already received texts (or that a stranger could trigger
 * on purpose) must never count, otherwise knowing somebody's number would be
 * enough to sign in as them.
 */
function otpBlock(otp, { phone, ip, now = Date.now() }) {
  const budget = otpBudget(otp);

  if (!otp.enabled) {
    return {
      reason: 'paused',
      requestable: true,
      countFallback: false,
      message: 'The hosts have paused text codes for a moment. Ask them to switch the codes back on.',
    };
  }
  if (budget.exhausted) {
    return {
      reason: 'exhausted',
      requestable: true,
      countFallback: true,
      message: 'The hosts have used up the text codes for this party. Ask them for more and then try again.',
    };
  }
  if (budget.dailyExhausted) {
    return {
      reason: 'daily',
      requestable: true,
      countFallback: true,
      message: "That is today's batch of text codes. Ask the hosts for more and try again.",
    };
  }

  const entry = otp.phones[phone];
  const usedByPhone = entry && entry.day === budget.today ? asInt(entry.count, 0) : 0;
  const extra = otp.boost[phone] ? asInt(otp.boost[phone].extra, 0) : 0;
  if (usedByPhone >= otp.perPhoneDaily + extra) {
    return {
      reason: 'phone',
      requestable: true,
      // That number got its texts today, so "no code arrived" cannot be proven
      // by the server. It still counts as the guest's last allowed retry, which
      // is exactly the wall the screen code exists for.
      countFallback: true,
      message: 'That number has already had a few codes today. Ask the hosts for one more.',
    };
  }

  const hits = (otp.ips[ip] || []).filter((at) => now - at < 60 * 60 * 1000);
  if (hits.length >= otp.perIpHourly) {
    return {
      reason: 'ip',
      requestable: false,
      countFallback: false,
      message: 'Too many codes were asked for from this device. Please wait a little and try again.',
    };
  }

  return null;
}

/**
 * Takes one credit out of the bucket and writes the OTP session doc.
 *
 * Runs inside a store transaction so two guests racing for the last credit
 * cannot both win. Throws a 429 (with `details.budget`) when not allowed.
 */
async function reserveOtpSend({ phone, ip, mode, hashedOtp = null, ttlMs = OTP_TTL_MS }) {
  const sendId = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;

  const outcome = await store.transaction(async (tx) => {
    const stored = await tx.get(C.settings, 'app');
    const settings = mergeSettings(stored);
    const otp = settings.otp;
    const now = Date.now();
    const today = dayKey(new Date(now));

    // A new (Indian) day wipes the daily counters and the per-guest trail.
    if (otp.dayKey !== today) {
      otp.dayKey = today;
      otp.usedToday = 0;
      otp.phones = {};
      otp.ips = {};
    }

    const session = await tx.get(C.otp, phone);
    if (session && session.createdAt) {
      const elapsed = now - new Date(session.createdAt).getTime();
      const waitMs = otp.cooldownSeconds * 1000;
      if (Number.isFinite(elapsed) && elapsed < waitMs) {
        const retryAfter = Math.max(1, Math.ceil((waitMs - elapsed) / 1000));
        return {
          blocked: {
            status: 429,
            message: `Please wait ${retryAfter}s before asking for another code.`,
            details: {
              retryAfter,
              budget: { reason: 'cooldown', requestable: false, retryAfter, ...publicBudget(otp) },
            },
          },
        };
      }
    }

    const bypass = mode === 'dev' && !otp.countDev;

    if (!bypass) {
      const block = otpBlock(otp, { phone, ip, now });
      if (block) {
        return {
          blocked: {
            status: 429,
            message: block.message,
            details: { budget: { ...block, ...publicBudget(otp) } },
          },
        };
      }

      otp.used += 1;
      otp.usedToday += 1;

      const entry = otp.phones[phone] && otp.phones[phone].day === today ? otp.phones[phone] : { day: today, count: 0 };
      entry.count = asInt(entry.count, 0) + 1;
      entry.lastAt = new Date(now).toISOString();
      otp.phones[phone] = entry;

      const hits = (otp.ips[ip] || []).filter((at) => now - at < 60 * 60 * 1000);
      hits.push(now);
      otp.ips[ip] = hits.slice(-120);

      otp.updatedAt = new Date(now).toISOString();
      settings.otp = otp;
      settings.updatedAt = otp.updatedAt;
      tx.set(C.settings, 'app', settings);
    }

    tx.set(C.otp, phone, {
      phone,
      sendId,
      mode,
      counted: !bypass,
      hashedOtp,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
      attempts: 0,
    });

    return { sendId, counted: !bypass, budget: publicBudget(otp), createdAt: new Date(now).toISOString() };
  });

  if (outcome.blocked) throw new HttpError(outcome.blocked.status, outcome.blocked.message, outcome.blocked.details);
  return outcome;
}

/** Puts a credit back when the provider refused the message (nothing was sent). */
async function refundOtpSend({ phone, ip, sendId }) {
  try {
    await store.transaction(async (tx) => {
      const session = await tx.get(C.otp, phone);
      if (!session || String(session.sendId || '') !== String(sendId || '')) return;
      tx.delete(C.otp, phone);
      if (session.counted === false) return;

      const stored = await tx.get(C.settings, 'app');
      const settings = mergeSettings(stored);
      const otp = settings.otp;
      const today = dayKey();

      otp.used = Math.max(0, otp.used - 1);
      if (otp.dayKey === today) otp.usedToday = Math.max(0, otp.usedToday - 1);

      const entry = otp.phones[phone];
      if (entry && entry.day === today) {
        entry.count = Math.max(0, asInt(entry.count, 1) - 1);
        if (entry.count) otp.phones[phone] = entry;
        else delete otp.phones[phone];
      }

      const hits = otp.ips[ip] || [];
      if (hits.length) {
        const trimmed = hits.slice(0, -1);
        if (trimmed.length) otp.ips[ip] = trimmed;
        else delete otp.ips[ip];
      }

      otp.updatedAt = new Date().toISOString();
      settings.otp = otp;
      settings.updatedAt = otp.updatedAt;
      tx.set(C.settings, 'app', settings);
    });
  } catch (err) {
    console.warn(`[otp] could not refund a reserved code (${err.message})`);
  }
}

/* ----------------------------- screen fallback ----------------------------- */
/*
 * "The text never arrived." Once that has happened `fallbackAfter` times to the
 * same number, the guest may ask for a one-time code that is printed on their own
 * screen instead: /api/otp/fallback writes an ordinary OTP session (mode
 * 'screen'), so /api/verify-otp checks and burns it exactly like a texted code.
 *
 * Only failures the server itself observed count - a provider error, or a budget
 * with nothing left to send with. A refusal that says "this number already had
 * its codes today" never counts, otherwise knowing somebody's number would be
 * all it takes to sign in as them.
 */

/** What the screen code looks like for one number right now (safe to echo). */
function fallbackState(otp, phone) {
  const today = dayKey();
  const entry = otp.failures[phone];
  const failed = entry && entry.day === today ? asInt(entry.count, 0) : 0;
  const login = otp.login || DEFAULT_OTP.login;

  // 'sms' = the text is the only way in, so no screen code at all.
  // 'screen' = the screen code IS the sign-in, so it is always ready and the
  // failed-text counter is beside the point (nothing is ever texted).
  const enabled = login === 'screen' ? true : login === 'both' && Boolean(otp.fallbackEnabled);
  return {
    enabled,
    login,
    after: login === 'screen' ? 0 : otp.fallbackAfter,
    failed,
    ready: enabled && (login === 'screen' || failed >= otp.fallbackAfter),
  };
}

/** The state without touching the counter. */
async function readFallbackState(phone) {
  try {
    return fallbackState(mergeSettings(await store.get(C.settings, 'app')).otp, phone);
  } catch (err) {
    console.warn(`[otp] could not read the screen-code state (${err.message})`);
    return { enabled: true, after: DEFAULT_OTP.fallbackAfter, failed: 0, ready: false };
  }
}

/** One text that never arrived. Returns the state after counting it. */
async function noteFailedSend(phone) {
  try {
    return await store.transaction(async (tx) => {
      const settings = mergeSettings(await tx.get(C.settings, 'app'));
      const otp = settings.otp;
      const now = new Date();
      const today = dayKey(now);

      // A new (Indian) day starts the run of failures again, exactly like the
      // per-number and per-device counters.
      if (otp.dayKey !== today) {
        otp.dayKey = today;
        otp.usedToday = 0;
        otp.phones = {};
        otp.ips = {};
        otp.failures = {};
      }

      const entry = otp.failures[phone] || { day: today, count: 0 };
      entry.day = today;
      entry.count = Math.min(99, asInt(entry.count, 0) + 1);
      entry.lastAt = now.toISOString();
      otp.failures[phone] = entry;
      otp.updatedAt = entry.lastAt;

      settings.otp = otp;
      settings.updatedAt = entry.lastAt;
      tx.set(C.settings, 'app', settings);

      return fallbackState(otp, phone);
    });
  } catch (err) {
    console.warn(`[otp] could not count a failed text (${err.message})`);
    return { enabled: true, after: DEFAULT_OTP.fallbackAfter, failed: 0, ready: false };
  }
}

/** A text went out, so this number's run of failures is over. */
async function clearFailedSends(phone) {
  try {
    await store.transaction(async (tx) => {
      const settings = mergeSettings(await tx.get(C.settings, 'app'));
      const otp = settings.otp;
      if (!otp.failures[phone]) return;

      delete otp.failures[phone];
      otp.updatedAt = nowIso();
      settings.otp = otp;
      settings.updatedAt = otp.updatedAt;
      tx.set(C.settings, 'app', settings);
    });
  } catch (err) {
    console.warn(`[otp] could not clear the failed-text count (${err.message})`);
  }
}

/**
 * Wraps "no code could go out" so the gate knows a screen code is on offer, and
 * keeps the provider's own status / message / budget details intact.
 */
async function noCodeWentOut(err, { phone, count }) {
  const failures = count ? await noteFailedSend(phone) : await readFallbackState(phone);
  const status = err instanceof HttpError ? err.status : 502;
  const message = (err && err.message) || 'We could not send that code.';
  const details = { ...(err && err.details ? err.details : {}), fallback: failures };
  return new HttpError(status, message, details);
}

/**
 * The hosts may have switched the whole party to the code on the screen, in
 * which case no text may be asked for at all - no credit, no Firebase call.
 */
function screenOnlyRefusal(otp, phone) {
  return new HttpError(
    409,
    'The hosts are using the code on this screen for this party. Tap “Show my code”.',
    { fallback: fallbackState(otp, phone) }
  );
}

/** The registry the dashboard shows: one row per code that actually went out. */
async function recordOtpSend({ phone, name, mode, ip, sendId, counted }) {
  if (!store) return;
  try {
    await store.set(C.otpSends, sendId, {
      phone,
      name: name || '',
      mode: mode || 'fast2sms',
      ip: String(ip || ''),
      counted: Boolean(counted),
      at: nowIso(),
    });
    const all = await store.list(C.otpSends);
    if (all.length > OTP_SEND_LOG_LIMIT) {
      const stale = all
        .sort((a, b) => String(a.at).localeCompare(String(b.at)))
        .slice(0, all.length - OTP_SEND_LOG_LIMIT);
      await Promise.all(stale.map((doc) => store.delete(C.otpSends, doc.id)));
    }
  } catch (err) {
    console.warn(`[otp] could not write the send log (${err.message})`);
  }
}

/** Stores a guest's "please switch the codes back on" request (1 per phone / 30 min). */
async function addOtpRequest({ phone, name, message, reason }) {
  return store.transaction(async (tx) => {
    const stored = await tx.get(C.settings, 'app');
    const settings = mergeSettings(stored);
    const otp = settings.otp;
    const now = Date.now();

    const duplicate = otp.requests.find(
      (item) =>
        item.phone === phone && item.status === 'pending' && now - new Date(item.at || 0).getTime() < 30 * 60 * 1000
    );
    if (duplicate) return { duplicate: true, request: duplicate };

    const request = {
      id: `${now.toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      phone,
      name: name || '',
      message: shortText(message, 300),
      reason: shortText(reason, 20) || 'exhausted',
      status: 'pending',
      at: new Date(now).toISOString(),
      resolvedAt: null,
    };

    otp.requests = [...otp.requests, request].slice(-OTP_REQUEST_LIMIT);
    otp.updatedAt = request.at;
    settings.otp = otp;
    settings.updatedAt = request.at;
    tx.set(C.settings, 'app', settings);
    return { request, duplicate: false };
  });
}

/** Everything the "SMS budget" tab needs, in one payload. */
async function otpAdminPayload() {
  const settings = await readSettings();
  const otp = settings.otp;
  const budget = otpBudget(otp);
  const sends = await store.list(C.otpSends);
  sends.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));

  const hourAgo = Date.now() - 60 * 60 * 1000;
  const lastHour = sends.filter((row) => new Date(row.at || 0).getTime() >= hourAgo).length;
  const mode = smsMode(settings);

  return {
    otp: {
      enabled: otp.enabled,
      maxSends: otp.maxSends,
      dailyMax: otp.dailyMax,
      perPhoneDaily: otp.perPhoneDaily,
      perIpHourly: otp.perIpHourly,
      cooldownSeconds: otp.cooldownSeconds,
      countDev: otp.countDev,
      fallbackEnabled: otp.fallbackEnabled,
      fallbackAfter: otp.fallbackAfter,
      login: otp.login,
      failedToday: Object.keys(otp.failures).length,
      boosted: Object.keys(otp.boost).length,
      resetAt: otp.resetAt,
      updatedAt: otp.updatedAt,
    },
    budget: {
      ...budget,
      remaining: finiteOrNull(budget.remaining),
      remainingToday: finiteOrNull(budget.remainingToday),
      lastHour,
      requestable: Boolean(budget.paused || budget.exhausted || budget.dailyExhausted),
      bypass: mode === 'dev' && !otp.countDev,
    },
    requests: otp.requests
      .filter((item) => item.status === 'pending')
      .sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))),
    sends: sends.slice(0, 50).map((row) => ({
      id: row.id,
      phone: row.phone,
      name: row.name,
      mode: row.mode,
      counted: row.counted !== false,
      at: row.at,
    })),
    meta: {
      mode,
      provider: settings.sms.provider,
      devOtp: /^\d{4,8}$/.test(String(process.env.DEV_OTP || '').trim()),
    },
  };
}

/**
 * Server credentials come from the environment only. The dashboard form that
 * used to accept a pasted service account JSON is gone: it turned one stolen
 * admin password into full Firebase project access.
 */
function serviceAccountFor() {
  const rawEnv = String(process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!rawEnv) return null;
  try {
    if (rawEnv.startsWith('{')) return parseServiceAccount(rawEnv);
    if (!fs.existsSync(path.resolve(rawEnv))) return null;
    return parseServiceAccount(fs.readFileSync(path.resolve(rawEnv), 'utf8'));
  } catch (err) {
    console.warn(`[firebase] FIREBASE_SERVICE_ACCOUNT unusable (${err.message})`);
    return null;
  }
}

function serviceAccountSource() {
  return String(process.env.FIREBASE_SERVICE_ACCOUNT || '').trim() ? 'environment' : '';
}

/** What the dashboard is allowed to see - the private key never leaves the server. */
function safeSettings(settings) {
  const merged = mergeSettings(settings);
  const account = serviceAccountFor();
  return {
    demoEnabled: merged.demoEnabled,
    sms: { provider: merged.sms.provider, mode: smsMode(merged) },
    firebase: {
      webConfig: merged.firebase.webConfig,
      serviceAccount: {
        configured: Boolean(account),
        source: serviceAccountSource(),
        projectId: account ? account.project_id : '',
        clientEmail: account ? account.client_email : '',
        updatedAt: merged.firebase.updatedAt,
      },
    },
    updatedAt: merged.updatedAt,
  };
}

/** Guards against a dashboard admin nuking the party data by filling in junk. */
function sanitizeSettings(body, current) {
  const raw = body && typeof body === 'object' ? body : {};
  const next = mergeSettings(current);

  if (hasOwn(raw, 'demoEnabled')) next.demoEnabled = Boolean(raw.demoEnabled);

  const rawSms = raw.sms && typeof raw.sms === 'object' ? raw.sms : null;
  if (rawSms && hasOwn(rawSms, 'provider')) {
    const provider = String(rawSms.provider || '').trim().toLowerCase();
    if (!SMS_PROVIDERS.includes(provider)) {
      throw new HttpError(400, `SMS provider must be one of ${SMS_PROVIDERS.join(' or ')}.`);
    }
    next.sms.provider = provider;
  }

  const rawFb = raw.firebase && typeof raw.firebase === 'object' ? raw.firebase : null;
  if (rawFb) {
    if (rawFb.webConfig && typeof rawFb.webConfig === 'object') {
      FIREBASE_WEB_KEYS.forEach((key) => {
        if (hasOwn(rawFb.webConfig, key)) next.firebase.webConfig[key] = shortText(rawFb.webConfig[key], 300);
      });
    }

    if (hasOwn(rawFb, 'serviceAccount')) {
      // Deliberately refused instead of silently ignored: an operator who still
      // has the old form open must be told where the key belongs now.
      throw new HttpError(
        400,
        'The Firebase service account can only be set with the FIREBASE_SERVICE_ACCOUNT environment variable.'
      );
    }
  }

  next.updatedAt = nowIso();
  return next;
}

/* ------------------------------ rate limiting ----------------------------- */

const ipHits = new Map();

/**
 * Simple sliding-window limiter, per scope + IP. The scope matters: otherwise a
 * narrow limit (5 top-up requests an hour) would be used up by unrelated calls
 * such as /api/send-otp, because they all share the same IP.
 */
function limitByIp(ip, max, windowMs, scope = 'default') {
  const key = `${scope}|${String(ip || 'unknown')}`;
  const now = Date.now();
  const hits = (ipHits.get(key) || []).filter((at) => now - at < windowMs);
  if (hits.length >= max) {
    rateTelemetry.violation(ip, scope, 'rate_limit');
    throw new HttpError(429, 'Too many requests from this device. Please try again later.');
  }
  hits.push(now);
  ipHits.set(key, hits);

  // A busy NAT/proxy must not grow this map forever: drop expired buckets.
  if (ipHits.size > 5000) {
    for (const [entry, times] of ipHits) {
      if (!times.some((at) => now - at < windowMs)) ipHits.delete(entry);
    }
  }
  return hits.length;
}

/**
 * Limits come from `config/platform.security` (cached 5 minutes, see
 * lib/platform.js), with an optional per-site override in
 * `config/platform.securityOverrides`. The tenant is part of the scope, so one
 * party's traffic can never use up another party's allowance.
 */
function rateLimitFromPlatform(limitKey, scope, windowMs = 60 * 60 * 1000) {
  return asyncHandler(async (req, res, next) => {
    let max = 30;
    if (platform) {
      try {
        const config = await platform.get();
        const tenant = tenancy.currentTenant();
        const slug = cleanSlug((tenant && (tenant.slug || tenant.id)) || tenancy.currentTenantId());
        const override = slug && config && config.securityOverrides && config.securityOverrides[slug];
        const configured = Number(
          override && override[limitKey] !== undefined
            ? override[limitKey]
            : config && config.security && config.security[limitKey]
        );
        if (Number.isFinite(configured)) max = clamp(Math.trunc(configured), 1, 100000);
      } catch {
        /* platform config unavailable - the hard-coded ceiling protects the app */
      }
    }
    limitByIp(req.ip, max, windowMs, `${scope}|${tenancy.currentTenantId()}`);
    next();
  });
}

/* ------------------------------- middleware ------------------------------- */

/** The Bearer JWT a guest page sends (a real sign-in or a shared-invite session). */
function bearerToken(req) {
  const header = String(req.headers.authorization || '');
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

/** Tenant a freshly minted token belongs to. */
function tenantClaim() {
  return tenancy.currentTenantId();
}

/**
 * A token minted for tenant A is worthless on tenant B. Tokens issued before
 * multi-tenancy have no `tid` and therefore belong to the default tenant.
 */
function tokenMatchesTenant(payload) {
  const expected = tenancy.currentTenantId();
  const actual = payload && payload.tid ? String(payload.tid) : DEFAULT_TENANT_ID;
  return actual === expected;
}

/** The identity + RSVP defaults every guest-facing route works from. */
async function guestPayload(phone) {
  const user = await store.get(C.users, phone);
  if (!user) return null;
  return {
    phone,
    name: user.name,
    invitedBy: user.invitedBy,
    kids: invitedKids(user.invitedBy),
    // Head count / plate split the host set for this invite - the RSVP form starts
    // from these and the guest is free to change them.
    defaults: guestDefaults(user),
  };
}

/**
 * A normal guest sign-in. Shared-invite sessions are read-only by design, so they
 * are refused here with a message that explains why instead of a bare 401.
 */
async function requireGuest(req, res, next) {
  try {
    const payload = verifyToken(bearerToken(req));
    if (payload && payload.role === 'share') {
      throw new HttpError(
        403,
        'Shared invitations are view-only - ask the hosts to add your own number so you can reply for yourself.'
      );
    }
    if (!payload || payload.role !== 'guest' || !payload.phone) {
      throw new HttpError(401, 'Your session expired. Please verify your phone number again.');
    }
    if (!tokenMatchesTenant(payload)) {
      throw new HttpError(401, 'This session belongs to a different invitation. Please sign in again.');
    }
    const guest = await guestPayload(payload.phone);
    if (!guest) throw new HttpError(403, 'This number is no longer on the guest list.');
    req.guest = guest;
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Read endpoints that both a signed-in guest and a relative holding a share link may
 * call. Sets `req.readOnly` so writes stay out of reach of a shared session.
 */
async function requireViewer(req, res, next) {
  try {
    const payload = verifyToken(bearerToken(req));
    if (payload && !tokenMatchesTenant(payload)) {
      throw new HttpError(401, 'This session belongs to a different invitation. Please sign in again.');
    }

    if (payload && payload.role === 'share' && payload.phone) {
      const doc = payload.shareId ? await store.get(C.shares, payload.shareId) : null;
      const status = shareStatus(doc);
      // Revoking a link (or letting it expire) ends every session it handed out.
      if (status !== 'active') throw new HttpError(401, shareClosedMessage(status), { share: true });
      const guest = await guestPayload(payload.phone);
      if (!guest) throw new HttpError(403, 'This invitation is no longer on the guest list.');
      const config = mergeConfig(await store.get(C.config, 'main'));
      const settings = shareSettings(config);
      const depth = asInt(doc.depth, 0);
      req.guest = guest;
      req.readOnly = true;
      req.share = {
        id: doc.id,
        depth,
        maxReshares: settings.maxReshares,
        canReshare: settings.enabled && depth < settings.maxReshares,
      };
      return next();
    }

    if (!payload || payload.role !== 'guest' || !payload.phone) {
      throw new HttpError(401, 'Your session expired. Please verify your phone number again.');
    }
    const guest = await guestPayload(payload.phone);
    if (!guest) throw new HttpError(403, 'This number is no longer on the guest list.');
    req.guest = guest;
    req.readOnly = false;
    req.share = null;
    next();
  } catch (err) {
    next(err);
  }
}

/** A session that came from a share link (re-sharing is the only thing it may write). */
async function requireShare(req, res, next) {
  try {
    const payload = verifyToken(bearerToken(req));
    if (!payload || payload.role !== 'share' || !payload.shareId) {
      throw new HttpError(401, 'This shared invitation has expired. Open the link again.', { share: true });
    }
    if (!tokenMatchesTenant(payload)) {
      throw new HttpError(401, 'This shared invitation belongs to a different site.', { share: true });
    }
    const doc = await store.get(C.shares, payload.shareId);
    const status = shareStatus(doc);
    if (status !== 'active') throw new HttpError(410, shareClosedMessage(status), { share: true });

    const guest = await guestPayload(doc.phone);
    if (!guest) throw new HttpError(410, 'This invitation is no longer on the guest list.', { share: true });

    req.guest = guest;
    req.shareDoc = doc;
    req.readOnly = true;
    next();
  } catch (err) {
    next(err);
  }
}

async function currentAdminHash() {
  const security = await store.get(C.config, 'security');
  if (security && security.passwordHash) return security.passwordHash;
  // Only the legacy site may fall back to ADMIN_PASSWORD. A new tenant without
  // its own password must not become open to the platform's password.
  if (tenancy.currentTenantId() !== DEFAULT_TENANT_ID) return null;
  // Trimmed because env values pick up stray whitespace/newlines from secret
  // managers and PowerShell pipes, which would silently become part of the password.
  const initial = String(process.env.ADMIN_PASSWORD || '').trim() || 'change_me';
  return hashPassword(initial);
}

async function verifyAdminPassword(password) {
  if (!password || typeof password !== 'string') return false;
  const stored = await currentAdminHash();
  if (!stored) return false;
  return safeEqual(hashPassword(password), stored);
}

function parseCookieHeader(header) {
  const out = {};
  String(header || '')
    .split(';')
    .forEach((part) => {
      const index = part.indexOf('=');
      if (index < 0) return;
      const key = part.slice(0, index).trim();
      if (!key) return;
      try {
        out[key] = decodeURIComponent(part.slice(index + 1).trim());
      } catch {
        out[key] = part.slice(index + 1).trim();
      }
    });
  return out;
}

/**
 * The shared platform identity stored in the one `__session` cookie. Every
 * sign-in endpoint mints it, so one phone/email can move between `/admin`,
 * `/vendor/dashboard` and `/partner/dashboard` without signing in again.
 */
const accounts = createAccountSessions({ signToken, verifyToken, parseCookieHeader, normalizePhone });

/**
 * Every tenant password sign-in also writes the one `__session` cookie. The
 * token keeps its tenant scope in `adminTenant` so the parent, vendor and
 * partner guards can keep using the same browser identity without another
 * cookie that Firebase Hosting would strip.
 */
function tenantSessionCookieName() {
  return SESSION_COOKIE;
}

/** The owner phone/name stored on the site, used by one-time console links. */
function tenantOwnerIdentity(tenant) {
  const parent = tenant && tenant.parent && typeof tenant.parent === 'object' ? tenant.parent : {};
  return {
    phone: normalizePhone(parent.phone || (tenant && tenant.ownerPhone) || (tenant && tenant.ownerId) || ''),
    name: shortText(parent.name, 120) || shortText(tenant && tenant.ownerName, 120) || '',
  };
}

/**
 * Every cookie a tenant-admin guard should inspect. A valid canonical
 * `__session` wins; legacy names are migration-only fallback for browsers that
 * have no new session yet.
 */
function tenantSessionTokens(req) {
  const cookies = parseCookieHeader(req.headers.cookie);
  const canonical = cookies[SESSION_COOKIE];
  if (canonical && verifyToken(canonical)) return [canonical];

  const names = sessionCookieNamesForRequest(req, [
    tenantSessionCookieName(req.tenant || { slug: req.tenantSlug }),
    'tenant_session',
  ]);
  const tokens = [];
  for (const name of names) {
    if (name === SESSION_COOKIE) continue;
    const token = cookies[name];
    if (token && !tokens.includes(token)) tokens.push(token);
  }
  return tokens;
}

/** Tenant id an admin-capable token belongs to (`''` when it is not admin-capable). */
function tokenAdminTenant(payload) {
  if (!payload) return '';
  if (payload.role === 'admin') return payload.tid ? cleanSlug(payload.tid) : DEFAULT_TENANT_ID;
  if (payload.role === 'account' && payload.adminTenant) return cleanSlug(payload.adminTenant);
  return '';
}

/**
 * Password sign-in mints an account token carrying `adminTenant`. The caller
 * still receives the short-lived admin JWT for `x-admin-key` clients, but the
 * browser gets the same single cookie as every other console.
 */
function setTenantSessionCookie(req, res, tenant, token) {
  const payload = typeof token === 'string' ? verifyToken(token) : token && typeof token === 'object' ? token : {};
  const lifetime =
    payload && Number(payload.exp) > Number(payload.iat)
      ? Math.max(60, Number(payload.exp) - Number(payload.iat))
      : ADMIN_TOKEN_TTL;
  // Deliberately no owner phone here: a site password proves admin access to
  // *that* site, not the owner's platform identity. `?site=` on another slug must
  // still bounce to `/host`, exactly as the old namespaced tenant cookie did.
  return accounts.set(
    req,
    res,
    { adminTenant: (tenant && tenant.slug) || DEFAULT_TENANT_ID },
    { ttlSeconds: lifetime }
  );
}

/** Signing out of a site ends the single platform identity too. */
function clearTenantSessionCookie(req, res) {
  accounts.clear(req, res);
}

function adminSessionToken(req) {
  const expected = tenancy.currentTenantId();
  for (const token of tenantSessionTokens(req)) {
    const payload = verifyToken(token);
    if (!payload) continue;
    if (payload.role === 'admin' && tokenMatchesTenant(payload)) return token;
    if (payload.role === 'account' && tokenAdminTenant(payload) === expected) return token;
  }
  return '';
}

async function requireAdmin(req, res, next) {
  try {
    const provided = String(req.headers['x-admin-key'] || '').trim();
    if (provided) {
      const payload = verifyToken(provided);
      if (payload && payload.role === 'admin' && tokenMatchesTenant(payload)) return next();
      // The raw password is also accepted, handy for curl / CLI testing.
      if (await verifyAdminPassword(provided)) return next();
    }
    // The one-time dashboard link exchanges for this httpOnly cookie. Keeping the
    // header path first means existing clients and tests behave exactly as before.
    if (adminSessionToken(req)) return next();

    // The signed-in owner of this site may use Party HQ without re-entering a
    // password: `/admin/party` is served from the session identity (phone or the
    // shared account cookie) and the tenant is always the one they own.
    const session = parentSession(req);
    if (session && req.tenant && tenantOwnedByPhone(req.tenant, session.phone)) {
      req.parentSession = session;
      return next();
    }

    throw new HttpError(401, 'Admin key is invalid or expired. Please sign in again.');
  } catch (err) {
    return next(err);
  }
}

/* ------------------------------ super admin auth --------------------------- */

/** The httpOnly session minted by POST /api/super/auth/login. */
function superSession(req) {
  const token = parseCookieHeader(req.headers.cookie)[SUPER_COOKIE] || '';
  if (!token) return null;
  const payload = verifyToken(token);
  if (!payload || payload.role !== 'super') return null;
  return payload;
}

/**
 * One gate for every /api/super/* route.
 *
 * The dedicated super-admin cookie is the normal path. The legacy
 * x-admin-key / raw admin password path stays available for the existing
 * partner/vendor probes and CLI workflows, but it is marked `legacy` in every
 * audit row so a future hardening pass can remove it safely.
 */
async function requireSuperAdmin(req, res, next) {
  try {
    if (req.method === 'OPTIONS') return next();

    const session = superSession(req);
    if (session) {
      req.superAdmin = {
        email: String(session.email || session.sub || SUPER_ADMIN_EMAIL).toLowerCase(),
        legacy: false,
      };
      return next();
    }

    const provided = String(req.headers['x-super-admin-key'] || req.headers['x-admin-key'] || '').trim();
    if (provided) {
      const payload = verifyToken(provided);
      if (payload && payload.role === 'admin') {
        req.superAdmin = { email: SUPER_ADMIN_EMAIL, legacy: true };
        return next();
      }
      if (SUPER_ADMIN_PASSWORD && safeEqual(provided, SUPER_ADMIN_PASSWORD)) {
        req.superAdmin = { email: SUPER_ADMIN_EMAIL, legacy: true };
        return next();
      }
      if (await verifyAdminPassword(provided)) {
        req.superAdmin = { email: SUPER_ADMIN_EMAIL, legacy: true };
        return next();
      }
    }

    throw new HttpError(401, 'Super-admin sign-in is required.');
  } catch (err) {
    return next(err);
  }
}

/** Partner id carried by the one platform session (`__session`) or a legacy cookie. */
function partnerIdForRequest(req) {
  const cookies = parseCookieHeader(req.headers.cookie);
  const canonical = cookies[SESSION_COOKIE];
  if (canonical) {
    const payload = verifyToken(canonical);
    if (payload) {
      if (payload.role === 'partner' && payload.pid) return String(payload.pid);
      // The shared identity carries `pid` when the partner signed in anywhere,
      // so a delegated site opens from that session too.
      const account = accounts.read(req);
      return account && account.pid ? String(account.pid) : '';
    }
  }

  // Migration only: an existing browser with no valid `__session` yet.
  const legacy = cookies.partner_session;
  if (legacy) {
    const payload = verifyToken(legacy);
    if (payload && payload.role === 'partner' && payload.pid) return String(payload.pid);
  }
  const account = accounts.read(req);
  return account && account.pid ? String(account.pid) : '';
}

/**
 * The parent dashboard authenticates exactly like the admin page (a password
 * minted token for this tenant). The separate name documents the intent at every
 * route and gives us one place to add owner-specific rules later (e.g. only the
 * paying account may edit).
 *
 * An approved partner with an active delegation for this tenant is allowed too,
 * which is what "log into the tenant dashboard" means for partner-on-behalf.
 */
async function requireTenantOwnership(req, res, next) {
  try {
    if (!req.tenant) {
      throw new HttpError(404, 'This invitation does not exist.');
    }

    const provided = String(req.headers['x-admin-key'] || '').trim();
    if (provided) {
      const payload = verifyToken(provided);
      if (payload && payload.role === 'admin' && tokenMatchesTenant(payload)) return next();
      if (await verifyAdminPassword(provided)) return next();
    }
    if (adminSessionToken(req)) return next();

    // Task 12: the phone session that built the site is also a valid owner.
    const session = parentSession(req);
    if (session && tenantOwnedByPhone(req.tenant, session.phone)) {
      req.parentSession = session;
      return next();
    }

    const cookies = parseCookieHeader(req.headers.cookie);
    const cookieToken = cookies[SESSION_COOKIE] || cookies.partner_session || '';
    const explicitPartnerToken = cookieToken || String(req.headers['x-partner-token'] || '').trim();
    let partnerId = '';
    if (explicitPartnerToken) {
      const payload = verifyToken(explicitPartnerToken);
      if (payload && payload.role === 'partner' && payload.pid) partnerId = String(payload.pid);
    }
    if (!partnerId) partnerId = partnerIdForRequest(req);
    if (partnerId && partnerHooks) {
      const allowed = await partnerHooks.canManageTenant(partnerId, req.tenant.slug);
      if (allowed) {
        req.partnerDelegation = { partnerId };
        return next();
      }
    }

    throw new HttpError(401, 'Admin key is invalid or expired. Please sign in again.');
  } catch (err) {
    return next(err);
  }
}

/* ------------------------- Task 12: parent sessions ------------------------ */

/**
 * The phone-signup session. It is a platform identity ("this human is +91…"),
 * not a tenant identity: one parent can own a draft, publish it, and come back
 * to a second site later without signing in again.
 *
 * `adminTenant` is added when the same session was minted by a one-time console
 * link, so that one account token can open the parent wizard *and* the site's
 * admin API without a second cookie.
 */
function setParentSessionCookie(req, res, { phone, name, adminTenant } = {}) {
  return accounts.set(req, res, { phone, name: name || '', adminTenant });
}

function clearParentSessionCookie(req, res) {
  accounts.clear(req, res);
}

/**
 * `{ role:'parent'|'account', phone, name }` or null. Never trusts an expired or
 * edited JWT.
 *
 * The canonical `__session` account token is the only cookie the platform needs;
 * a legacy `parent_session` token is still accepted for browsers that signed in
 * before the Hosting-cookie fix.
 */
function parentSession(req) {
  const cookies = parseCookieHeader(req.headers.cookie);
  const canonical = cookies[PARENT_COOKIE];
  if (canonical) {
    const payload = verifyToken(canonical);
    if (payload) {
      if (payload.role === 'parent' && payload.phone) return payload;
      if (payload.role === 'account' && payload.phone) {
        return { role: 'parent', phone: payload.phone, name: payload.name || '' };
      }
      // A valid Super-Admin or password-only session is not a parent identity.
      return null;
    }
  }

  // Migration only: browsers that signed in before the Hosting-cookie fix have
  // no valid `__session` yet.
  const legacyParent = cookies[LEGACY_PARENT_COOKIE];
  if (legacyParent) {
    const payload = verifyToken(legacyParent);
    if (payload && payload.role === 'parent' && payload.phone) return payload;
  }
  const account = accounts.read(req);
  if (account && account.phone) {
    return { role: 'parent', phone: account.phone, name: account.name || '' };
  }
  return null;
}


/** Does this session phone own the tenant? Used by the dashboard and the guard. */
function tenantOwnedByPhone(tenant, phone) {
  const wanted = normalizePhone(phone);
  if (!wanted || !tenant) return false;
  const row = tenant;
  const candidates = [
    row.parent && row.parent.phone,
    row.ownerPhone,
    row.ownerId,
    row.draft && row.draft.parentPhone,
  ];
  return candidates.some((value) => normalizePhone(value) === wanted);
}

/**
 * Task 12E: who may see a draft. The owner's phone session, a signed preview
 * link (`?preview=`), or a tenant admin session (used by staff tooling).
 */
function draftAccessAllowed(req, tenant) {
  if (!tenant) return false;
  if (isPreviewAllowed(req, tenant)) return true;
  if (adminSessionToken(req)) return true;
  const session = parentSession(req);
  return Boolean(session && tenantOwnedByPhone(tenant, session.phone));
}

/** Friendly 404 for a draft the visitor does not own. */
function draftComingSoonPage(tenant) {
  const name =
    (tenant.child && tenant.child.name) ||
    (Array.isArray(tenant.kids) && tenant.kids[0] && tenant.kids[0].name) ||
    'this birthday';
  return messagePage(
    'Almost ready 🎈',
    `${name}'s birthday site is still being built. Please check back soon - the party page is not live yet.`,
    404
  );
}

/** The upload folder a tenant's platform-uploaded media lives in. */
function uploadDirFor(tenantId) {
  const safe = cleanSlug(tenantId);
  return safe ? path.join(publicDir, 'uploads', safe) : '';
}

/** Uploads stored on the tenant document, in page order. */
function tenantUploads(tenant) {
  const media = tenant && tenant.media && typeof tenant.media === 'object' ? tenant.media : {};
  const list = Array.isArray(media.uploads) ? media.uploads : [];
  return list.filter((row) => row && row.url).slice(0, 500);
}

/** Quota the tenant's paid plan grants (or the most generous live plan for a draft). */
async function mediaQuotaForTenant(tenant) {
  const plans = await platform.plans();
  if (!tenant || tenantLiveStatus(tenant) === 'draft') return onboarding.draftMediaQuota(plans);
  const plan = plans.find((row) => row.id === String(tenant.planId || '').toLowerCase());
  return onboarding.mediaQuotaForPlan(plan, onboarding.mediaQuotaForPlan(plans[0]));
}

function sortMedia(items) {
  return items
    .filter((item) => item && item.url)
    .sort((a, b) => {
      const kidDiff = KID_IDS.indexOf(a.kidId) - KID_IDS.indexOf(b.kidId);
      if (kidDiff !== 0) return kidDiff;
      const orderDiff = asInt(a.order, 0) - asInt(b.order, 0);
      if (orderDiff !== 0) return orderDiff;
      return String(a.caption || '').localeCompare(String(b.caption || ''));
    });
}

/**
 * A draft has no tenant collections yet: its starting config is built from the
 * wizard's answers every time it is previewed. Publishing copies the same
 * object into the new tenant, so the preview and the live site cannot drift.
 */
async function draftConfigFor(tenant) {
  const plan = tenant && tenant.planId ? await platform.plan(tenant.planId) : null;
  const built = provisioning.buildTenantConfig(
    onboarding.draftConfigInput(tenant),
    plan || { id: 'draft', name: 'Draft' }
  );
  return mergeConfig(built);
}

/** Media the invitation iframe should show for a draft (uploads + linked Drive folder). */
async function draftPageMedia(tenant) {
  const uploads = tenantUploads(tenant);
  const items = onboarding.mediaItemsFromUploads(uploads);
  const media = tenant && tenant.media && typeof tenant.media === 'object' ? tenant.media : {};
  const photoFolderId = media.photoFolderId || media.driveFolderId || '';
  const videoFolderId = media.videoFolderId || photoFolderId;
  const pageMedia = {
    configured: Boolean(photoFolderId || videoFolderId || items.length),
    driveFolderId: photoFolderId || videoFolderId,
    photoFolderId,
    videoFolderId,
    introVideo: media.introVideo || '',
    photos: items.filter((item) => item.kind !== 'video'),
    videos: items.filter((item) => item.kind === 'video'),
    error: '',
  };
  if (!photoFolderId && !videoFolderId) return pageMedia;

  const folders = new Map();
  for (const id of new Set([photoFolderId, videoFolderId].filter(Boolean))) {
    try {
      folders.set(id, await drive.listFolder(id, { limit: 20, depth: 2 }));
    } catch (err) {
      folders.set(id, { error: err });
      pageMedia.error = MEDIA_FOLDER_ERROR;
      console.warn(`[onboarding] draft ${tenant.slug} folder ${id} is unavailable: ${err.message}`);
    }
  }
  if (photoFolderId && folders.get(photoFolderId) && !folders.get(photoFolderId).error) {
    const files = Array.isArray(folders.get(photoFolderId).files) ? folders.get(photoFolderId).files : [];
    pageMedia.photos.push(...files.filter(isPhotoMedia).map(mediaItemView).filter(Boolean));
  }
  if (videoFolderId && folders.get(videoFolderId) && !folders.get(videoFolderId).error) {
    const files = Array.isArray(folders.get(videoFolderId).files) ? folders.get(videoFolderId).files : [];
    pageMedia.videos.push(
      ...files.filter((file) => file && file.kind === 'video').map(mediaItemView).filter(Boolean)
    );
  }
  return pageMedia;
}

/** Signed preview URL for a draft, valid for two hours. */
function draftPreviewUrl(req, tenant) {
  const token = signToken({ role: 'preview', tid: tenant.slug }, 2 * 60 * 60);
  return `${publicBaseUrl(req)}/${encodeURIComponent(tenant.slug)}?preview=${encodeURIComponent(token)}`;
}

/* -------------------------------------------------------------------------- */


/* -------------------------------------------------------------------------- */
/*                               public endpoints                             */
/* -------------------------------------------------------------------------- */

app.get(
  '/health',
  asyncHandler(async (req, res) => {
    res.json({
      ok: true,
      store: store ? store.mode : 'uninitialised',
      uptimeSeconds: Math.round(process.uptime()),
      time: nowIso(),
    });
  })
);

/* Google Drive is not a media CDN: it answers with
   `Content-Disposition: attachment` and `Cross-Origin-Resource-Policy: same-site`,
   and browsers refuse to feed that to an <audio> or <video> element. Streaming the
   file through this server gives the page a same-origin URL with the headers a media
   element expects (inline, ranged, cacheable), so a pasted Drive link just plays.
   `/api/music/:id` serves background music, `/api/media/:id` serves background clips. */
const DRIVE_FILE_ID = /^[\w-]{10,}$/;

/**
 * Firebase Hosting cuts proxied requests off after 60 seconds, which is shorter
 * than a full song or a long clip. When MEDIA_BASE_URL holds this API's own
 * public address (the Cloud Run service URL), media asked for through Hosting is
 * bounced straight to it, so the stream never runs through the proxy.
 *
 * Unset -> no redirect at all, exactly the old behaviour.
 */
const MEDIA_BASE_URL = String(process.env.MEDIA_BASE_URL || '').trim().replace(/\/+$/, '');

function mediaBounceUrl(req, id) {
  if (!MEDIA_BASE_URL) return '';
  try {
    const base = new URL(MEDIA_BASE_URL);
    const host = String(req.headers.host || '').toLowerCase();
    // Already talking to the API itself (or to something that fronts it with the
    // same name): serving here is the whole point, and a second hop would loop.
    if (base.host.toLowerCase() === host) return '';
    const forwardedHost = String(req.headers['x-forwarded-host'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (forwardedHost && forwardedHost === base.hostname.toLowerCase()) return '';
    const route = req.path.startsWith('/api/media/') ? '/api/media/' : '/api/music/';
    return `${base.origin}${route}${encodeURIComponent(id)}`;
  } catch {
    return '';
  }
}

app.get(
  ['/api/music/:id', '/api/media/:id'],
  asyncHandler(async (req, res) => {
    const id = String(req.params.id || '').trim();
    if (!DRIVE_FILE_ID.test(id)) {
      throw new HttpError(400, 'That link has no Google Drive file id in it.');
    }

    const bounce = mediaBounceUrl(req, id);
    if (bounce) {
      res.setHeader('Cache-Control', 'no-store');
      return res.redirect(302, bounce);
    }

    const headers = {};
    if (req.headers.range) headers.Range = String(req.headers.range);
    const fallbackType = req.path.startsWith('/api/media/') ? 'video/mp4' : 'audio/mpeg';

    let upstream;
    try {
      upstream = await fetch(
        `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download`,
        { headers, redirect: 'follow' }
      );
    } catch (err) {
      throw new HttpError(502, `Could not reach Google Drive for that track (${err.message}).`);
    }

    const type = String(upstream.headers.get('content-type') || '');
    if (!upstream.ok || !upstream.body || /text\/html/i.test(type)) {
      if (upstream.body) upstream.body.cancel().catch(() => {});
      throw new HttpError(
        502,
        'Google Drive would not hand over that file — share it with "Anyone with the link" and check it is an audio or video file.'
      );
    }

    res.status(upstream.status === 206 ? 206 : 200);
    res.setHeader('Content-Type', /^(audio|video)\//i.test(type) ? type : fallbackType);
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    const length = upstream.headers.get('content-length');
    if (length) res.setHeader('Content-Length', length);
    const range = upstream.headers.get('content-range');
    if (range) res.setHeader('Content-Range', range);

    const body = Readable.fromWeb(upstream.body);
    res.on('close', () => body.destroy());
    body.on('error', () => res.destroy());
    body.pipe(res);
  })
);

/* ------------------------ one invite, several numbers ---------------------- */
/*
 * A guest row is keyed by its *primary* number: that id is what every RSVP, gift
 * claim and share link hangs off. Extra numbers (a partner's phone, a work
 * number, a parent's phone) live in `phones` on that same row plus the small
 * `guestPhones` index (number -> primary), so any of them signs in as the same
 * one person instead of splitting the invite in two.
 */

/** Every number one invite answers to: the primary first, then the extras. */
function guestNumbers(guest) {
  const primary = normalizePhone(guest && guest.phone);
  const extras = (Array.isArray(guest && guest.phones) ? guest.phones : [])
    .map((value) => normalizePhone(value && typeof value === 'object' ? value.phone : value))
    .filter(Boolean)
    .filter((number) => number !== primary);

  const all = primary ? [primary] : [];
  extras.forEach((number) => {
    if (!all.includes(number)) all.push(number);
  });
  return all;
}

/** Points `number -> primary` for every extra number, and drops the ones removed. */
async function indexGuestNumbers(guest, previous) {
  const primary = guest.phone;
  const numbers = guestNumbers(guest);

  for (const number of numbers) {
    if (number === primary) continue;
    await store.set(C.guestPhones, number, { phone: number, primary, at: nowIso() });
  }

  for (const number of guestNumbers(previous || {})) {
    if (number === primary || numbers.includes(number)) continue;
    await store.delete(C.guestPhones, number);
  }

  return numbers;
}

/**
 * One number -> the invite it belongs to. The primary number is the document id
 * and every other number is a row in the index; a guest saved before the index
 * existed is still found (one list read) and healed on the way out.
 */
async function findGuest(phone) {
  const key = normalizePhone(phone);
  if (!key) return null;

  const direct = await store.get(C.users, key);
  if (direct) return { ...direct, id: key, phone: normalizePhone(direct.phone) || key };

  const alias = await store.get(C.guestPhones, key);
  if (alias && alias.primary) {
    const owner = await store.get(C.users, alias.primary);
    if (owner) return { ...owner, id: alias.primary, phone: normalizePhone(owner.phone) || alias.primary };
    await store.delete(C.guestPhones, key); // an index row pointing at nothing
  }

  const all = await store.list(C.users);
  const owner = all.find((doc) => guestNumbers({ ...doc, phone: doc.phone || doc.id }).includes(key));
  if (!owner) return null;

  const healed = { ...owner, phone: normalizePhone(owner.phone) || owner.id };
  await indexGuestNumbers(healed, healed);
  return healed;
}

/**
 * "One number, one invite." Refuses a number that already belongs to another
 * guest, whether it is that guest's own number or one of their extras.
 */
async function assertNumbersFree(guest) {
  const primary = guest.phone;
  for (const number of guestNumbers(guest)) {
    if (number !== primary) {
      const taken = await store.get(C.users, number);
      if (taken) {
        throw new HttpError(
          409,
          `${number} is already on the guest list for ${taken.name || 'another guest'}. One number can only belong to one invite.`
        );
      }
    }
    const alias = await store.get(C.guestPhones, number);
    if (alias && alias.primary && alias.primary !== primary) {
      const owner = await store.get(C.users, alias.primary);
      throw new HttpError(
        409,
        `${number} is already a second number for ${(owner && owner.name) || 'another guest'}. One number can only belong to one invite.`
      );
    }
  }
}

app.post(
  '/api/check-guest',
  rateLimitFromPlatform('checkGuestLimitPerHour', 'check-guest'),
  asyncHandler(async (req, res) => {
    const phone = normalizePhone(req.body && req.body.phone);
    if (!phone) throw new HttpError(400, 'Enter a valid mobile number (pick the country code, then the number).');

    // This endpoint used to answer 404 for a number that was not on the list,
    // which turned the guest-list into something anyone could enumerate. It now
    // gives the same answer for every valid number: existence is only revealed
    // by a code that actually arrives on that phone.
    res.json({
      ok: true,
      phone,
      message: 'If this number is on the guest list, we can send it a one-time code.',
    });
  })
);

app.post(
  '/api/send-otp',
  rateLimitFromPlatform('otpLimitPerHour', 'send-otp'),
  asyncHandler(async (req, res) => {
    const phone = normalizePhone(req.body && req.body.phone);
    if (!phone) throw new HttpError(400, 'Enter a valid mobile number (pick the country code, then the number).');

    const user = await findGuest(phone);

    const settings = await readSettings();
    if (settings.otp.login === 'screen') throw screenOnlyRefusal(settings.otp, phone);

    const mode = smsMode(settings);
    if (mode === 'firebase') {
      throw new HttpError(
        409,
        'This invitation sends codes through Firebase. Reload the page and use the Firebase sign-in button.'
      );
    }

    if (!user) {
      // Same shape as a real send: no code is stored and no credit is spent, so
      // the response cannot be used to find out whether a number is invited.
      return res.json({
        ok: true,
        phone,
        guestPhone: phone,
        name: '',
        sendId: crypto.randomBytes(12).toString('hex'),
        delivered: mode === 'dev' ? 'dev' : 'sms',
        expiresIn: Math.round(OTP_TTL_MS / 1000),
        resendIn: settings.otp.cooldownSeconds,
        budget: publicBudget(settings.otp),
        devHint: mode === 'dev' ? `Dev mode: enter ${crypto.randomInt(100000, 1000000)}` : undefined,
      });
    }

    const useDevOtp = mode === 'dev';
    const code = useDevOtp ? String(process.env.DEV_OTP).trim() : String(crypto.randomInt(100000, 1000000));

    // Cooldown, per-number/device limits and the credit bucket are all checked
    // inside this one transaction - the code is not sent before it succeeds.
    let reserved;
    try {
      reserved = await reserveOtpSend({
        phone,
        ip: req.ip,
        mode: useDevOtp ? 'dev' : 'fast2sms',
        hashedOtp: hashCode(phone, code),
      });
    } catch (err) {
      // Nothing went out. When the refusal means "there is no text to be had"
      // (credits gone, that number already used today's batch) the guest earns
      // the screen code; a plain cooldown or a busy device does not.
      const budget = err instanceof HttpError && err.details ? err.details.budget : null;
      throw await noCodeWentOut(err, { phone, count: Boolean(budget && budget.countFallback) });
    }

    if (!useDevOtp) {
      try {
        await sendOtpSms(phone, code);
      } catch (err) {
        // The provider refused, so the credit goes back and the failure is
        // counted - after enough of them the gate offers the screen code.
        await refundOtpSend({ phone, ip: req.ip, sendId: reserved.sendId });
        throw await noCodeWentOut(err, { phone, count: true });
      }
    } else {
      console.log(`[otp] DEV_OTP is active - code for ${phone} is ${code}`);
    }

    // A text made it out, so this number's run of failures is over.
    await clearFailedSends(phone);

    await recordOtpSend({
      phone,
      name: user.name,
      mode: useDevOtp ? 'dev' : 'fast2sms',
      ip: req.ip,
      sendId: reserved.sendId,
      counted: reserved.counted,
    });
    await logEvent('otp', `OTP issued for ${phone}`, {
      channel: useDevOtp ? 'dev' : 'fast2sms',
      counted: reserved.counted,
      guestPhone: user.phone !== phone ? user.phone : undefined,
    });

    res.json({
      ok: true,
      phone, // the number the guest typed - the code session is keyed by it
      guestPhone: user.phone,
      name: user.name,
      sendId: reserved.sendId,
      delivered: useDevOtp ? 'dev' : 'sms',
      expiresIn: Math.round(OTP_TTL_MS / 1000),
      resendIn: settings.otp.cooldownSeconds,
      budget: reserved.budget,
      devHint: useDevOtp ? `Dev mode: enter ${code}` : undefined,
    });
  })
);

/**
 * Firebase sends the SMS from the browser, so the guest asks for permission
 * first: this endpoint spends the credit and hands back a `sendId` that
 * /api/firebase-session then insists on.
 */
app.post(
  '/api/otp/start',
  rateLimitFromPlatform('otpLimitPerHour', 'otp-start'),
  asyncHandler(async (req, res) => {
    const phone = normalizePhone(req.body && req.body.phone);
    if (!phone) throw new HttpError(400, 'Enter a valid mobile number (pick the country code, then the number).');

    const user = await findGuest(phone);
    // Firebase sends this text from the browser, so a generic "ok" here would
    // make an attacker spend the host's SMS budget on strangers. Unknown
    // numbers are refused; the dynamic IP limit above keeps probing slow.
    if (!user) throw new HttpError(404, SWEET_NOT_FOUND, { notFound: true });

    const settings = await readSettings();
    if (settings.otp.login === 'screen') throw screenOnlyRefusal(settings.otp, phone);
    if (smsMode(settings) !== 'firebase') {
      throw new HttpError(409, 'This invitation sends codes from the server. Use “Send my code” instead.');
    }

    let reserved;
    try {
      reserved = await reserveOtpSend({ phone, ip: req.ip, mode: 'firebase', ttlMs: 15 * 60 * 1000 });
    } catch (err) {
      const budget = err instanceof HttpError && err.details ? err.details.budget : null;
      throw await noCodeWentOut(err, { phone, count: Boolean(budget && budget.countFallback) });
    }

    await recordOtpSend({
      phone,
      name: user.name,
      mode: 'firebase',
      ip: req.ip,
      sendId: reserved.sendId,
      counted: reserved.counted,
    });

    res.json({
      ok: true,
      phone, // the typed number: the reservation and the sign-in are keyed by it
      guestPhone: user.phone,
      name: user.name,
      sendId: reserved.sendId,
      expiresIn: 15 * 60,
      budget: reserved.budget,
    });
  })
);

/**
 * Gives a credit back when the browser never managed to trigger the Firebase SMS.
 * The browser is the only witness of a Firebase failure, so it may say so with
 * `failed: true` - that counts towards the screen-code fallback.
 */
app.post(
  '/api/otp/cancel',
  asyncHandler(async (req, res) => {
    const phone = normalizePhone(req.body && req.body.phone);
    const sendId = String((req.body && req.body.sendId) || '').trim();
    const failed = Boolean(req.body && req.body.failed);
    // The browser is the only witness of a Firebase failure, so it may name the
    // error code (auth/...) - that is how a host finds out from the dashboard log
    // whether the project is out of quota, blocked the device or never had Phone
    // sign-in switched on. Anything that is not a plain code is dropped.
    const rawReason = String((req.body && req.body.reason) || '').trim();
    const reason = /^[A-Za-z0-9/_.-]{3,60}$/.test(rawReason) ? rawReason : '';
    if (!phone || !sendId) throw new HttpError(400, 'Nothing to cancel.');

    limitByIp(req.ip, 30, 60 * 60 * 1000, 'otp-cancel');
    await refundOtpSend({ phone, ip: req.ip, sendId });
    const fallback = failed ? await noteFailedSend(phone) : await readFallbackState(phone);
    if (failed) {
      await logEvent('otp', `No text went out to ${phone}${reason ? ` (${reason})` : ''}`, {
        mode: 'firebase',
        reason: reason || undefined,
      });
    }
    res.json({ ok: true, fallback });
  })
);

/** "The codes are used up - can I have one more?" lands in the dashboard. */
app.post(
  '/api/otp/request',
  asyncHandler(async (req, res) => {
    const phone = normalizePhone(req.body && req.body.phone);
    if (!phone) throw new HttpError(400, 'Enter a valid mobile number (pick the country code, then the number).');

    limitByIp(req.ip, 10, 60 * 60 * 1000, 'otp-request');

    const user = await findGuest(phone);

    const settings = await readSettings();
    const block = otpBlock(settings.otp, { phone, ip: req.ip });

    if (!user) {
      return res.json({
        ok: true,
        duplicate: false,
        message: 'If this number is on the guest list, the hosts have been notified.',
      });
    }

    const { request, duplicate } = await addOtpRequest({
      phone,
      name: user.name,
      message: req.body && req.body.message,
      reason: block ? block.reason : 'exhausted',
    });

    if (!duplicate) {
      await logEvent('otp', `Top-up request from ${user.name} (${phone})`, { reason: request.reason });
    }

    res.json({
      ok: true,
      duplicate: Boolean(duplicate),
      message: duplicate
        ? 'You already asked - the hosts can see your request.'
        : 'We let the hosts know. Once they top up the codes you can try again.',
    });
  })
);

app.post(
  '/api/verify-otp',
  asyncHandler(async (req, res) => {
    const phone = normalizePhone(req.body && req.body.phone);
    const code = String((req.body && req.body.code) || '').replace(/\D/g, '');
    if (!phone) throw new HttpError(400, 'Enter a valid mobile number (pick the country code, then the number).');
    if (code.length < 4) throw new HttpError(400, 'Enter the OTP you received.');

    limitByIp(req.ip, 40, 15 * 60 * 1000, 'verify-otp');

    const session = await store.get(C.otp, phone);
    if (!session) throw new HttpError(400, 'No active OTP found. Please request a new code.');

    const attempts = asInt(session.attempts, 0);
    if (attempts >= OTP_MAX_ATTEMPTS) {
      throw new HttpError(423, 'Too many wrong attempts. Please request a new code.');
    }

    if (!session.expiresAt || new Date(session.expiresAt).getTime() < Date.now()) {
      await store.delete(C.otp, phone);
      throw new HttpError(410, 'That OTP has expired. Please request a new one.');
    }

    const devOtp = String(process.env.DEV_OTP || '').trim();
    const matches = safeEqual(hashCode(phone, code), String(session.hashedOtp || '')) || (/^\d{4,8}$/.test(devOtp) && safeEqual(code, devOtp));

    if (!matches) {
      const nextAttempts = attempts + 1;
      await store.update(C.otp, phone, { attempts: nextAttempts });
      const left = Math.max(0, OTP_MAX_ATTEMPTS - nextAttempts);
      if (!left) throw new HttpError(423, 'Too many wrong attempts. Please request a new code.');
      throw new HttpError(401, `That code is not right. ${left} attempt${left === 1 ? '' : 's'} left.`);
    }

    const user = await findGuest(phone);
    if (!user) {
      await store.delete(C.otp, phone);
      throw new HttpError(404, 'This number is not on the guest list.');
    }

    await store.delete(C.otp, phone);
    await clearFailedSends(phone);

    // A screen code says so in the log, so the hosts can see who came in that
    // way (and when the texts stopped working).
    const channel = session.mode === 'screen' ? ' with a screen code' : '';
    await logEvent('auth', `Guest ${user.name} (${user.phone}) verified${channel}`, {
      signedInWith: user.phone !== phone ? phone : undefined,
      mode: session.mode || 'sms',
    });

    const guestSession = await mintGuestSession(req, user, phone);

    res.json({
      ok: true,
      token: guestSession.token,
      phone: user.phone, // the invite's main number - every RSVP / gift hangs off it
      matchedPhone: phone, // the number this guest actually signed in with
      name: user.name,
      invitedBy: user.invitedBy,
      kids: invitedKids(user.invitedBy),
      expiresIn: guestSession.expiresIn,
      sessionDays: guestSession.sessionDays,
      remember: guestSession.remember,
      sessionSource: guestSession.sessionSource,
    });
  })
);

/**
 * The fallback for "the text just will not arrive": a one-time code printed on
 * the guest's own screen.
 *
 * It is only handed out after the server has seen this number's texts fail (see
 * noteFailedSend), only for a number on the guest list, and the code is written
 * as an ordinary OTP session - mode 'screen' - so /api/verify-otp burns it on
 * first use exactly like a texted code.
 */
app.post(
  '/api/otp/fallback',
  asyncHandler(async (req, res) => {
    const phone = normalizePhone(req.body && req.body.phone);
    if (!phone) throw new HttpError(400, 'Enter a valid mobile number (pick the country code, then the number).');

    limitByIp(req.ip, 12, 60 * 60 * 1000, 'otp-fallback');

    // Not on the guest list means no code - the fallback never widens the party.
    const user = await findGuest(phone);

    const settings = await readSettings();
    const otp = settings.otp;
    const state = fallbackState(otp, phone);

    if (!user) {
      // Same answer a real guest gets before any text has failed, so this route
      // cannot be used to test whether a number is on the list.
      throw new HttpError(
        409,
        state.failed
          ? `A screen code appears after ${state.after} failed text${state.after === 1 ? '' : 's'}. Try sending yourself another one.`
          : 'Send yourself a text code first - the screen code is only the fallback.',
        { fallback: state }
      );
    }

    // "Codes on the screen only": the screen code is the sign-in itself, so the
    // SMS pause and the run of failed texts do not apply to it - nothing is texted.
    const screenOnly = otp.login === 'screen';
    if (!otp.enabled && !screenOnly) {
      throw new HttpError(403, 'The hosts have paused sign-in codes for a moment. Ask them to switch them back on.', {
        fallback: state,
      });
    }
    if (!state.enabled) {
      throw new HttpError(
        403,
        otp.login === 'sms'
          ? 'The hosts are sending text codes for this party. Ask them for a text, or for one of your other numbers to be added.'
          : 'The hosts switched the on-screen code off. Ask them for a fresh text code, or for one of your other numbers to be added.',
        { fallback: state }
      );
    }

    if (!state.ready) {
      throw new HttpError(
        409,
        state.failed
          ? `A screen code appears after ${state.after} failed text${state.after === 1 ? '' : 's'}. Try sending yourself another one.`
          : 'Send yourself a text code first - the screen code is only the fallback.',
        { fallback: state }
      );
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const sendId = `screen-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;

    // Same shape as a texted code, so verify-otp needs no special case. It is
    // deliberately not counted against the SMS budget: no credit was spent.
    await store.set(C.otp, phone, {
      phone,
      sendId,
      mode: 'screen',
      counted: false,
      hashedOtp: hashCode(phone, code),
      createdAt: nowIso(),
      expiresAt: new Date(Date.now() + OTP_TTL_MS).toISOString(),
      attempts: 0,
    });

    await logEvent('otp', `Screen code issued for ${user.name} (${phone})`, {
      mode: 'screen',
      failedSends: state.failed,
    });

    res.json({
      ok: true,
      phone, // the typed number (what the session is keyed by)
      guestPhone: user.phone,
      name: user.name,
      code,
      expiresIn: Math.round(OTP_TTL_MS / 1000),
      fallback: { ...state, issued: true },
    });
  })
);

app.post(
  '/api/firebase-session',
  asyncHandler(async (req, res) => {
    const settings = await readSettings();
    if (smsMode(settings) !== 'firebase') {
      throw new HttpError(400, 'Firebase phone sign-in is not switched on for this invitation.');
    }

    limitByIp(req.ip, 30, 15 * 60 * 1000, 'firebase-session');

    const idToken = String((req.body && req.body.idToken) || '').trim();
    const sendId = String((req.body && req.body.sendId) || '').trim();
    if (!idToken) throw new HttpError(400, 'The Firebase sign-in token is missing.');
    if (idToken.length > 4096) throw new HttpError(400, 'The Firebase sign-in token is too long.');
    if (sendId.length > 100) throw new HttpError(400, 'That code request does not look right.');

    const credentials = serviceAccountFor();
    if (!credentials) {
      throw new HttpError(503, 'Firebase is not configured on the server yet. Set FIREBASE_SERVICE_ACCOUNT in the environment.');
    }

    let decoded;
    try {
      decoded = await verifyFirebaseIdToken(credentials, idToken);
    } catch (err) {
      throw new HttpError(401, `Firebase could not verify that sign-in (${err.message}).`);
    }

    const phone = normalizePhone(decoded && decoded.phone_number);
    if (!phone) throw new HttpError(400, 'That Firebase account has no phone number attached.');

    const user = await findGuest(phone);
    if (!user) throw new HttpError(404, SWEET_NOT_FOUND, { notFound: true });

    // Firebase sent the SMS only because /api/otp/start reserved a credit for
    // this exact number, so the sign-in must point back at that reservation.
    const reservation = await store.get(C.otp, phone);
    if (!reservation || reservation.mode !== 'firebase' || !sendId || String(reservation.sendId || '') !== sendId) {
      throw new HttpError(400, 'This sign-in does not match an approved code request. Please send yourself a new code.');
    }
    if (!reservation.expiresAt || new Date(reservation.expiresAt).getTime() < Date.now()) {
      await store.delete(C.otp, phone);
      throw new HttpError(410, 'That code request expired. Please send a new code.');
    }
    await store.delete(C.otp, phone);
    await clearFailedSends(phone);

    await logEvent('auth', `Guest ${user.name} (${user.phone}) verified with Firebase`, {
      signedInWith: user.phone !== phone ? phone : undefined,
    });
    const guestSession = await mintGuestSession(req, user, phone);

    res.json({
      ok: true,
      token: guestSession.token,
      phone: user.phone,
      matchedPhone: phone,
      name: user.name,
      invitedBy: user.invitedBy,
      kids: invitedKids(user.invitedBy),
      expiresIn: guestSession.expiresIn,
      sessionDays: guestSession.sessionDays,
      remember: guestSession.remember,
      sessionSource: guestSession.sessionSource,
    });
  })
);

app.get(
  '/api/config',
  asyncHandler(async (req, res) => {
    // A draft has no saved config yet. The wizard's answers are rendered on the
    // fly, which is exactly what the preview iframe shows the parent.
    if (req.tenant && tenantLiveStatus(req.tenant) === 'draft') {
      const config = await draftConfigFor(req.tenant);
      const sessionPolicy = await guestSessionFor(req.tenant);
      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        ok: true,
        config: guestConfigView(config),
        // How long an invitee may reuse a sign-in on this site (Super Admin rule).
        session: { days: sessionPolicy.days, remember: sessionPolicy.remember },
        media: sortMedia(onboarding.mediaDocsFromUploads(tenantUploads(req.tenant))),
        kids: KID_IDS,
        devMode: false,
        partyMode: true,
        demo: { enabled: false },
        sms: {
          mode: 'dev',
          provider: 'fast2sms',
          firebase: null,
          otp: {
            paused: false,
            exhausted: false,
            requestable: false,
            bypass: true,
            fallback: true,
            fallbackAfter: 5,
            login: 'both',
          },
        },
        draft: true,
      });
    }

    const [storedConfig, media, users, settings] = await Promise.all([
      store.get(C.config, 'main'),
      store.list(C.media),
      store.list(C.users),
      readSettings(),
    ]);

    // Folders are read here (not at save time) so files added to a shared folder
    // appear without the host touching the dashboard again. The guest payload then
    // drops the folder lists: only the files they produced are public.
    const config = await expandConfig(mergeConfig(storedConfig));
    const { media: expandedMedia } = await expandMedia([
      ...media,
      ...onboarding.mediaDocsFromUploads(tenantUploads(req.tenant)),
    ]);
    const mode = smsMode(settings);
    const credentials = serviceAccountFor();
    const budget = otpBudget(settings.otp);
    const bypass = mode === 'dev' && !settings.otp.countDev;

    // How the gate may let a guest in: the hosts pick text, screen code or both.
    // `fallback` is the effective answer for "may a code appear on the screen?".
    const login = settings.otp.login;
    const screenAllowed = login === 'screen' || (login === 'both' && settings.otp.fallbackEnabled);
    const sessionPolicy = await guestSessionFor(req.tenant);

    // The gallery changes whenever the host edits a folder, so a phone that reloads
    // the page has to ask again instead of replaying the copy it kept - otherwise a
    // photo that was deleted in Drive keeps showing up on that device.
    res.setHeader('Cache-Control', 'no-store');

    res.json({
      ok: true,
      config: guestConfigView(config),
      media: sortMedia(expandedMedia),
      kids: KID_IDS,
      devMode: Boolean(String(process.env.DEV_OTP || '').trim()),
      partyMode: users.length > 0,
      demo: { enabled: Boolean(settings.demoEnabled) },
      // The gate tells the invitee how long this device stays signed in.
      session: { days: sessionPolicy.days, remember: sessionPolicy.remember },
      sms: {
        mode,
        provider: settings.sms.provider,
        // The web config is public by design (it ships in every Firebase web app).
        firebase:
          mode === 'firebase'
            ? { webConfig: settings.firebase.webConfig, ready: Boolean(credentials) }
            : null,
        // Lets the gate warn before a guest types: no point asking for a code
        // the host cannot pay for. The exact credit count stays private.
        otp: {
          paused: budget.paused,
          exhausted: Boolean(budget.exhausted || budget.dailyExhausted),
          requestable: Boolean(!bypass && (budget.paused || budget.exhausted || budget.dailyExhausted)),
          bypass,
          // The gate may offer a code on the screen when the texts keep failing.
          fallback: screenAllowed,
          fallbackAfter: settings.otp.fallbackAfter,
          login,
        },
      },
    });
  })
);

/* -------------------------------------------------------------------------- */
/*                                guest endpoints                             */
/* -------------------------------------------------------------------------- */

const stripId = (doc) => {
  const { id, ...rest } = doc || {};
  return rest;
};

function giftView(gift, claims) {
  const forKids =
    Array.isArray(gift.forKids) && gift.forKids.length
      ? gift.forKids.filter((kid) => KID_IDS.includes(kid))
      : KID_IDS.slice();
  const safeKids = forKids.length ? forKids : KID_IDS.slice();
  const totalWanted = Math.max(1, asInt(gift.totalWanted, 1));
  const claimed = clamp(asInt(gift.claimed, 0), 0, totalWanted);
  const myQty = clamp(asInt(claims && claims[gift.id], 0), 0, totalWanted);

  return {
    id: gift.id,
    name: gift.name || 'Surprise gift',
    emoji: gift.emoji || '🎁',
    desc: gift.desc || '',
    forKids: safeKids,
    shared: safeKids.length === KID_IDS.length,
    totalWanted,
    claimed,
    remaining: Math.max(0, totalWanted - claimed),
    myQty,
    // A wishlist entry copied from the marketplace keeps its photo, price,
    // vendor and product link so invitees can buy the exact item they claimed.
    productId: gift.productId || '',
    vendorId: gift.vendorId || '',
    vendorName: gift.vendorName || '',
    price: gift.price === undefined || gift.price === null ? null : Number(gift.price) || 0,
    image: gift.image || '',
    source: gift.source || 'host',
    returnGiftEligible: Boolean(gift.returnGiftEligible),
  };
}

/**
 * Normalises an RSVP against the host's RSVP settings: guest limits, plate
 * split, non-veg preference list, menu item list and the optional note.
 *
 * `suggested` is the head count / plate split the host put on the guest list. It
 * is only used for the numbers the guest did not send - an explicit answer always
 * wins, which is what makes the pre-filled form safe.
 */
function normalizeRsvp(body, rsvpConfig, suggested) {
  const raw = body || {};
  const cfg = { ...DEFAULT_RSVP, ...(rsvpConfig && typeof rsvpConfig === 'object' ? rsvpConfig : {}) };
  const maxGuests = clamp(asInt(cfg.maxGuests, MAX_RSVP_HEADCOUNT), 1, MAX_RSVP_HEADCOUNT);
  const hint = suggested && typeof suggested === 'object' ? suggested : {};
  const hintSeats = clamp(asInt(hint.seats, 0), 0, MAX_RSVP_HEADCOUNT);
  const hintNonVeg = clamp(asInt(hint.nonVeg, 0), 0, MAX_RSVP_HEADCOUNT);
  const hintVeg = Math.max(0, hintSeats - hintNonVeg);
  const attending = raw.attending === true || raw.attending === 'yes' || raw.attending === 'true';

  if (!attending) {
    return { attending: false, guests: 0, veg: 0, nonVeg: 0, nonVegPreference: 'none', menuChoices: [], note: '' };
  }

  const askGuests = cfg.askGuests !== false;
  const split = cfg.askMealSplit !== false;

  let guests;
  let nonVeg;
  if (askGuests) {
    guests = clamp(asInt(raw.guests, hintSeats || 1), 1, maxGuests);
    nonVeg = split ? clamp(asInt(raw.nonVeg, Math.min(hintNonVeg, guests)), 0, guests) : 0;
  } else if (split) {
    // No "total guests" question: the two plate counts are what the host cares about.
    nonVeg = clamp(asInt(raw.nonVeg, hintNonVeg), 0, maxGuests);
    const vegPlates = clamp(asInt(raw.veg, hintVeg), 0, maxGuests);
    guests = clamp(nonVeg + vegPlates, 1, maxGuests);
    nonVeg = Math.min(nonVeg, guests);
  } else {
    guests = 1;
    nonVeg = 0;
  }

  const veg = guests - nonVeg;

  const prefOptions = Array.isArray(cfg.preferenceOptions) ? cfg.preferenceOptions : [];
  const requested = String(raw.nonVegPreference || '').toLowerCase();
  const fallbackPref = prefOptions.length && prefOptions[0].value ? String(prefOptions[0].value) : 'none';
  const nonVegPreference =
    cfg.askPreference === false || nonVeg === 0
      ? 'none'
      : prefOptions.some((option) => option.value === requested)
        ? requested
        : fallbackPref;

  const menuOptions = Array.isArray(cfg.menuOptions) ? cfg.menuOptions : [];
  const requestedMenu = Array.isArray(raw.menuChoices) ? raw.menuChoices : [];
  const menuChoices =
    cfg.askMenu === false
      ? []
      : [...new Set(requestedMenu.map((value) => String(value || '').toLowerCase()))]
          .filter((value) => menuOptions.some((option) => option.value === value))
          .slice(0, menuOptions.length);

  const noteMax = clamp(asInt(cfg.noteMax, 300), 0, 1000);
  const note = cfg.askNote === false || !noteMax ? '' : shortText(raw.note, noteMax);

  return { attending: true, guests, veg, nonVeg, nonVegPreference, menuChoices, note };
}

app.post(
  '/api/rsvp',
  requireGuest,
  asyncHandler(async (req, res) => {
    const config = mergeConfig(await store.get(C.config, 'main'));
    const normalized = normalizeRsvp(req.body, config.rsvp, req.guest.defaults);
    const rsvp = {
      phone: req.guest.phone,
      name: req.guest.name,
      invitedBy: req.guest.invitedBy,
      ...normalized,
      updatedAt: nowIso(),
    };

    await store.set(C.rsvps, req.guest.phone, rsvp);
    await logEvent('rsvp', `${req.guest.name} RSVP ${normalized.attending ? `yes for ${normalized.guests}` : 'no'}`);
    res.json({ ok: true, rsvp });
  })
);

app.get(
  '/api/rsvp/me',
  requireViewer,
  asyncHandler(async (req, res) => {
    const rsvp = await store.get(C.rsvps, req.guest.phone);
    res.json({
      ok: true,
      rsvp: rsvp || null,
      guest: {
        phone: req.guest.phone,
        name: req.guest.name,
        invitedBy: req.guest.invitedBy,
        kids: req.guest.kids,
        // Pre-fills the empty RSVP form; every value can still be changed.
        defaults: req.guest.defaults,
      },
      // A relative holding a share link sees this invite, but cannot answer for it.
      readOnly: Boolean(req.readOnly),
      share: req.readOnly ? req.share : null,
    });
  })
);

app.get(
  '/api/gifts',
  requireViewer,
  asyncHandler(async (req, res) => {
    // A shared session is not the invitee, so it never carries their claims around.
    const [gifts, claimDoc] = await Promise.all([
      store.list(C.gifts),
      req.readOnly ? Promise.resolve(null) : store.get(C.claims, req.guest.phone),
    ]);
    const claims = (claimDoc && claimDoc.claims) || {};

    const visible = gifts
      .map((gift) => giftView(gift, claims))
      .filter((gift) => gift.shared || gift.forKids.some((kid) => req.guest.kids.includes(kid)))
      .sort((a, b) => {
        if (a.shared !== b.shared) return a.shared ? 1 : -1;
        return a.name.localeCompare(b.name);
      });

    res.json({
      ok: true,
      gifts: visible,
      guest: { phone: req.guest.phone, name: req.guest.name, invitedBy: req.guest.invitedBy, kids: req.guest.kids },
      readOnly: Boolean(req.readOnly),
    });
  })
);

app.post(
  '/api/gifts/claim',
  requireGuest,
  asyncHandler(async (req, res) => {
    const giftId = String((req.body && req.body.giftId) || '').trim();
    const qty = clamp(asInt(req.body && req.body.qty, 1), 1, 10);
    if (!giftId) throw new HttpError(400, 'giftId is required.');

    const phone = req.guest.phone;
    const kids = req.guest.kids;

    const result = await store.transaction(async (tx) => {
      const gift = await tx.get(C.gifts, giftId);
      if (!gift) throw new HttpError(404, 'That gift is no longer on the list.');

      const view = giftView(gift, {});
      if (!view.forKids.some((kid) => kids.includes(kid))) {
        throw new HttpError(403, 'That gift is not on your list.');
      }
      if (view.remaining <= 0) throw new HttpError(409, 'Every unit of this gift has already been claimed.');
      if (qty > view.remaining) throw new HttpError(409, `Only ${view.remaining} left to claim.`);

      const claimDoc = await tx.get(C.claims, phone);
      const claims = { ...((claimDoc && claimDoc.claims) || {}) };
      const myQty = asInt(claims[giftId], 0) + qty;
      claims[giftId] = myQty;

      tx.set(C.gifts, giftId, { ...stripId(gift), claimed: view.claimed + qty });
      tx.set(C.claims, phone, { phone, claims });

      return {
        gift: { ...view, claimed: view.claimed + qty, remaining: view.remaining - qty, myQty },
        myQty,
      };
    });

    await logEvent('gift', `${req.guest.name} claimed ${qty} x ${result.gift.name}`);
    res.json({ ok: true, gift: result.gift, myQty: result.myQty });
  })
);

app.post(
  '/api/gifts/unclaim',
  requireGuest,
  asyncHandler(async (req, res) => {
    const giftId = String((req.body && req.body.giftId) || '').trim();
    if (!giftId) throw new HttpError(400, 'giftId is required.');

    const phone = req.guest.phone;

    const result = await store.transaction(async (tx) => {
      const claimDoc = await tx.get(C.claims, phone);
      const claims = { ...((claimDoc && claimDoc.claims) || {}) };
      const mine = asInt(claims[giftId], 0);
      const gift = await tx.get(C.gifts, giftId);

      if (!mine) {
        if (!gift) throw new HttpError(404, 'That gift is no longer on the list.');
        return { gift: giftView(gift, claims), released: 0 };
      }

      delete claims[giftId];
      tx.set(C.claims, phone, { phone, claims });

      if (!gift) return { gift: null, released: mine };

      const view = giftView(gift, {});
      const claimed = Math.max(0, view.claimed - mine);
      tx.set(C.gifts, giftId, { ...stripId(gift), claimed });

      return {
        gift: { ...view, claimed, remaining: Math.max(0, view.totalWanted - claimed), myQty: 0 },
        released: mine,
      };
    });

    await logEvent('gift', `${req.guest.name} released ${result.released} x ${giftId}`);
    res.json({ ok: true, gift: result.gift, released: result.released });
  })
);

/* -------------------------------------------------------------------------- */
/*                             shared invitations                             */
/* -------------------------------------------------------------------------- */

/**
 * A share link means "anyone holding the link can look at this invitation, as the
 * guest it belongs to". The link itself is the secret (16 random bytes, so it cannot
 * be guessed) and it is re-checked against the stored doc on every request - which is
 * also how revoking and the hop limit take effect immediately.
 */
function shareSettings(config) {
  const raw =
    config && typeof config === 'object' && config.share && typeof config.share === 'object' ? config.share : {};
  return {
    enabled: raw.enabled !== false,
    maxReshares: clamp(asInt(raw.maxReshares, DEFAULT_SHARE.maxReshares), 0, MAX_SHARE_HOPS),
    ttlDays: clamp(asInt(raw.ttlDays, DEFAULT_SHARE.ttlDays), 1, SHARE_TTL_MAX_DAYS),
  };
}

const SHARE_TOKEN_RE = /^[a-f0-9]{16,64}$/i;

const newShareToken = () => crypto.randomBytes(16).toString('hex');

/** 'active' | 'revoked' | 'expired' | 'missing' - the only states a link can be in. */
function shareStatus(doc) {
  if (!doc) return 'missing';
  if (doc.revokedAt) return 'revoked';
  if (doc.expiresAt && new Date(doc.expiresAt).getTime() < Date.now()) return 'expired';
  return 'active';
}

function shareClosedMessage(status) {
  if (status === 'revoked') return 'Whoever shared this invitation switched the link off.';
  if (status === 'expired') return 'This share link has expired. Ask for a fresh one.';
  return 'This share link is not valid any more. Ask for a fresh one.';
}

/** Full URL a relative can open, built from the public request origin. */
function shareUrl(req, token) {
  const base = publicBaseUrl(req);
  // Every tenant now has an explicit path, including the legacy site at
  // /default. The landing route still redirects old `/?share=` links.
  const tenantId = tenancy.currentTenantId();
  return `${base}/${encodeURIComponent(tenantId)}/?share=${token}`;
}

/** The shape the guest page and the dashboard both render. */
function shareLinkView(req, doc, config) {
  const settings = shareSettings(config);
  const depth = clamp(asInt(doc.depth, 0), 0, MAX_SHARE_HOPS);
  const status = shareStatus(doc);
  return {
    token: doc.id,
    url: shareUrl(req, doc.id),
    phone: doc.phone,
    name: doc.name || 'Guest',
    depth,
    parentId: doc.parentId || '',
    maxReshares: settings.maxReshares,
    canReshare: status === 'active' && settings.enabled && depth < settings.maxReshares,
    views: asInt(doc.views, 0),
    createdAt: doc.createdAt || null,
    lastViewAt: doc.lastViewAt || null,
    expiresAt: doc.expiresAt || null,
    revokedAt: doc.revokedAt || null,
    status,
  };
}

async function mintShare(req, { phone, name, depth, parentId }, config) {
  const settings = shareSettings(config);
  const token = newShareToken();
  const now = Date.now();
  const doc = {
    phone,
    name: name || 'Guest',
    depth: clamp(asInt(depth, 0), 0, MAX_SHARE_HOPS),
    parentId: parentId || '',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + settings.ttlDays * 24 * 60 * 60 * 1000).toISOString(),
    views: 0,
    lastViewAt: null,
    revokedAt: null,
    revokedBy: null,
  };
  await store.set(C.shares, token, doc);
  return { id: token, ...doc };
}

/** Every link that belongs to one invitation (the guest's own link + every re-share). */
async function shareLinksFor(phone) {
  const all = await store.list(C.shares);
  return all
    .filter((link) => String(link.phone || '') === String(phone || ''))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

/** Revokes one link and everything that was re-shared from it. */
async function revokeShareBranch(token, by) {
  const all = await store.list(C.shares);
  const doomed = new Set([String(token)]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const link of all) {
      if (link.parentId && doomed.has(String(link.parentId)) && !doomed.has(String(link.id))) {
        doomed.add(String(link.id));
        grew = true;
      }
    }
  }

  const stamp = nowIso();
  const revoked = [];
  for (const link of all) {
    if (!doomed.has(String(link.id)) || link.revokedAt) continue;
    await store.update(C.shares, link.id, { revokedAt: stamp, revokedBy: by || 'host' });
    revoked.push(link.id);
  }
  return revoked;
}

/** Revokes every live link of one invitation (rotating a link, removing a guest). */
async function revokeInviteShares(phone, by) {
  const links = await shareLinksFor(phone);
  const stamp = nowIso();
  const revoked = [];
  for (const link of links) {
    if (link.revokedAt) continue;
    await store.update(C.shares, link.id, { revokedAt: stamp, revokedBy: by || 'host' });
    revoked.push(link.id);
  }
  return revoked;
}

/** The guest page payload: the guest's own link, every re-share and the counters. */
async function sharePayloadFor(req, phone, config) {
  const links = await shareLinksFor(phone);
  const settings = shareSettings(config);
  const live = links.filter((link) => shareStatus(link) === 'active');
  const root = live.find((link) => asInt(link.depth, 0) === 0) || live[0] || null;

  return {
    settings,
    share: root ? shareLinkView(req, root, config) : null,
    links: links.map((link) => shareLinkView(req, link, config)),
    active: live.length,
    totalViews: links.reduce((total, link) => total + asInt(link.views, 0), 0),
    hops: live.reduce((max, link) => Math.max(max, asInt(link.depth, 0)), 0),
  };
}

/**
 * The guest's own share link. Minting a new one retires the previous tree, so a link
 * that was forwarded too far can always be cut off by tapping "New link".
 */
app.post(
  '/api/share',
  requireGuest,
  asyncHandler(async (req, res) => {
    const config = mergeConfig(await store.get(C.config, 'main'));
    const settings = shareSettings(config);
    if (!settings.enabled) throw new HttpError(403, 'The hosts switched sharing off for this invitation.');

    await revokeInviteShares(req.guest.phone, 'rotated');
    await mintShare(req, { phone: req.guest.phone, name: req.guest.name, depth: 0, parentId: '' }, config);

    await logEvent('share', `${req.guest.name} created a share link`);
    res.json({ ok: true, ...(await sharePayloadFor(req, req.guest.phone, config)) });
  })
);

app.get(
  '/api/share',
  requireGuest,
  asyncHandler(async (req, res) => {
    const config = mergeConfig(await store.get(C.config, 'main'));
    res.json({ ok: true, ...(await sharePayloadFor(req, req.guest.phone, config)) });
  })
);

app.delete(
  '/api/share/mine',
  requireGuest,
  asyncHandler(async (req, res) => {
    const revoked = await revokeInviteShares(req.guest.phone, 'guest');
    if (revoked.length) await logEvent('share', `${req.guest.name} switched their share links off`);
    res.json({ ok: true, revoked: revoked.length });
  })
);

/**
 * "Open this link" - the only public share route. It hands out a read-only session
 * for the invite the link belongs to and counts the view.
 */
app.post(
  '/api/share/open',
  asyncHandler(async (req, res) => {
    limitByIp(req.ip, 120, 60 * 60 * 1000, 'share-open');

    const token = String((req.body && req.body.token) || '').trim();
    if (!SHARE_TOKEN_RE.test(token)) throw new HttpError(400, 'That share link does not look right.', { share: true });

    const config = mergeConfig(await store.get(C.config, 'main'));
    const settings = shareSettings(config);
    if (!settings.enabled) throw new HttpError(403, 'The hosts switched sharing off for this invitation.', { share: true });

    const opened = await store.transaction(async (tx) => {
      const doc = await tx.get(C.shares, token);
      const status = shareStatus(doc);
      if (status !== 'active') {
        throw new HttpError(status === 'expired' ? 410 : 404, shareClosedMessage(status), { share: true });
      }

      const user = await tx.get(C.users, doc.phone);
      if (!user) throw new HttpError(404, 'This invitation is no longer on the guest list.', { share: true });

      const views = asInt(doc.views, 0) + 1;
      tx.update(C.shares, token, { views, lastViewAt: nowIso() });
      return { doc: { ...doc, views }, user };
    });

    const depth = clamp(asInt(opened.doc.depth, 0), 0, MAX_SHARE_HOPS);
    const ttlSeconds = settings.ttlDays * 24 * 60 * 60;
    // A share session lives as long as its link; revoking the link kills it sooner
    // because requireViewer re-reads the doc on every request.
    const sessionToken = signToken(
      { role: 'share', phone: opened.doc.phone, shareId: token, tid: tenantClaim() },
      ttlSeconds
    );

    await logEvent('share', `Shared invite opened: ${opened.user.name}${depth ? ` (passed on ${depth}x)` : ''}`);

    res.json({
      ok: true,
      token: sessionToken,
      expiresIn: ttlSeconds,
      readOnly: true,
      guest: {
        phone: opened.doc.phone,
        name: opened.user.name,
        invitedBy: opened.user.invitedBy,
        kids: invitedKids(opened.user.invitedBy),
      },
      share: {
        token,
        depth,
        maxReshares: settings.maxReshares,
        canReshare: depth < settings.maxReshares,
        views: opened.doc.views,
        expiresAt: opened.doc.expiresAt || null,
      },
    });
  })
);

/**
 * A relative passing the invitation on. Allowed until the hop limit is reached, and
 * the child link dies together with the link it came from.
 */
app.post(
  '/api/share/reshare',
  requireShare,
  asyncHandler(async (req, res) => {
    const config = mergeConfig(await store.get(C.config, 'main'));
    const settings = shareSettings(config);
    if (!settings.enabled) throw new HttpError(403, 'The hosts switched sharing off for this invitation.');

    const depth = clamp(asInt(req.shareDoc.depth, 0), 0, MAX_SHARE_HOPS);
    if (depth >= settings.maxReshares) {
      throw new HttpError(
        429,
        settings.maxReshares
          ? `This invitation can only be passed on ${settings.maxReshares} time${
              settings.maxReshares === 1 ? '' : 's'
            }. Ask the hosts for a fresh link.`
          : 'This invitation is view-only - the hosts did not allow it to be passed on.',
        { shareLimit: true }
      );
    }

    const doc = await mintShare(
      req,
      {
        phone: req.shareDoc.phone,
        name: req.shareDoc.name || req.guest.name,
        depth: depth + 1,
        parentId: req.shareDoc.id,
      },
      config
    );

    await logEvent('share', `Shared invite for ${req.guest.name} passed on (hop ${depth + 1} of ${settings.maxReshares})`);
    res.json({ ok: true, shared: shareLinkView(req, doc, config), settings });
  })
);

/* -------------------------------------------------------------------------- */
/*                                admin endpoints                             */
/* -------------------------------------------------------------------------- */

const shortText = (value, max) => String(value === undefined || value === null ? '' : value).slice(0, max).trim();

const hasOwn = (obj, key) => Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);

/** Keeps only URLs a guest page can safely load (root-relative or http/https). */
function safeUrl(value, max = 800) {
  const raw = shortText(value, max);
  if (!raw) return '';
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  return /^https?:\/\//i.test(raw) ? raw : '';
}

/** Pulls the file id out of any Google Drive share link (or a pasted bare id). */
function driveIdFrom(value) {
  const raw = shortText(value, 800);
  if (!raw) return '';
  const direct = raw.match(/\/file\/d\/([\w-]{10,})/) || raw.match(/\/d\/([\w-]{10,})/);
  if (direct) return direct[1];
  if (/google(usercontent)?\.com/i.test(raw)) {
    const query = raw.match(/[?&]id=([\w-]{10,})/);
    if (query) return query[1];
  }
  return /^[\w-]{20,}$/.test(raw) ? raw : '';
}

function itemId(value, index) {
  const raw = shortText(value, 60);
  return /^[\w-]{3,60}$/.test(raw) ? raw : `i${index + 1}${crypto.randomBytes(3).toString('hex')}`;
}

// A Drive folder link has no file to render, and plenty of CDNs keep the extension
// behind a query string (…/photo.gif?token=…, …/image?v=2), so judging a link by
// "does it end in .jpg" used to throw away perfectly good slides without a word.
// Folders are not dropped though - they are picked up by sanitizeFolderSources and
// expanded into the files inside them.
const VIDEO_FILE = /\.(mp4|webm|ogv|ogg|mov|m4v)(?:[?#]|$)/i;

function sanitizeDriveItem(entry, index, { maxTitle = 120, maxNote = 240, kinds = null } = {}) {
  const src = typeof entry === 'string' ? { url: entry } : entry;
  if (!src || typeof src !== 'object') return null;

  const url = safeUrl(src.url !== undefined ? src.url : src.link);
  const driveId = driveIdFrom(src.driveId) || driveIdFrom(url);
  if (!url && !driveId) return null;

  // safeUrl already refused javascript:/data: links, so any http(s) or site path the
  // host pasted is kept — a broken thumbnail in the dashboard is easier to notice
  // than a link that silently disappeared. A folder link is not a slide on its own;
  // it becomes a *source* and its files join the list at read time.
  if (!driveId && drive.isFolderLink(url)) return null;

  const doc = {
    id: itemId(src.id, index),
    title: shortText(src.title, maxTitle),
    note: shortText(src.note !== undefined ? src.note : src.caption, maxNote),
    url,
    driveId,
  };

  if (kinds) {
    const requested = String(src.kind || '').toLowerCase();
    let kind = kinds.includes(requested) ? requested : '';
    // A .mp4/.webm link is a clip even when the host left the type on "Photo".
    if (kinds.includes('video') && VIDEO_FILE.test(url)) kind = 'video';
    doc.kind = kind || kinds[0];
  }

  return doc;
}

function sanitizeDriveList(rawList, options) {
  const list = Array.isArray(rawList) ? rawList : typeof rawList === 'string' ? rawList.split(/\r?\n/) : [];
  const seen = new Set();
  const out = [];

  list.forEach((entry, index) => {
    if (entry && typeof entry === 'object' && entry.remove) return;
    // A file a Drive folder produced is read from Drive again on every page view, so
    // it is never saved: a stored copy would keep a photo on the page after the host
    // deletes it in Drive.
    if (isFolderFile(entry)) return;
    const item = sanitizeDriveItem(entry, index, options);
    if (!item) return;
    const key = item.driveId || item.url;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  });

  return out.slice(0, options.limit || 30);
}

/** The canonical folder link the config stores (and the dashboard links back to). */
function driveFolderUrl(folderId) {
  return `https://drive.google.com/drive/folders/${folderId}`;
}

/**
 * Folder *sources*. A host pastes one folder link and every photo, GIF, clip or
 * track inside it joins the section - including files added later, because the
 * folder is re-read whenever the config is served (see expandConfig).
 */
function sanitizeFolderSources(rawList, { limit = LIMITS.folders } = {}) {
  const list = Array.isArray(rawList) ? rawList : typeof rawList === 'string' ? rawList.split(/\r?\n/) : [];
  const seen = new Set();
  const out = [];

  for (const entry of list) {
    if (out.length >= limit) break;
    if (entry && typeof entry === 'object' && entry.remove) continue;
    const src = typeof entry === 'string' ? { url: entry } : entry;
    if (!src || typeof src !== 'object') continue;

    const url = safeUrl(src.url !== undefined ? src.url : src.link);
    const folderId = drive.folderIdFrom(src.folderId) || drive.folderIdFrom(url);
    if (!folderId || seen.has(folderId)) continue;
    seen.add(folderId);

    out.push({
      id: itemId(src.id, out.length),
      folderId,
      url: driveFolderUrl(folderId),
      title: shortText(src.title, 120),
    });
  }

  return out;
}

function sanitizeKidProfiles(rawMap) {
  const source = rawMap && typeof rawMap === 'object' ? rawMap : {};
  const out = {};

  for (const id of KID_IDS) {
    const entry = source[id];
    if (!entry || typeof entry !== 'object') continue;

    const profile = {};
    const name = shortText(entry.name, 40);
    const emoji = shortText(entry.emoji, 8);
    const tagline = shortText(entry.tagline, 120);
    const wish = shortText(entry.wish, 160);
    const turning = clamp(asInt(entry.turning, 0), 0, 99);

    if (name) profile.name = name;
    if (emoji) profile.emoji = emoji;
    if (tagline) profile.tagline = tagline;
    if (wish) profile.wish = wish;
    if (turning) profile.turning = turning;

    if (Object.keys(profile).length) out[id] = profile;
  }

  return out;
}

function sanitizeCustomSections(rawList) {
  const list = Array.isArray(rawList) ? rawList : [];
  return list
    .slice(0, LIMITS.customSections)
    .map((entry, index) => {
      if (!entry || typeof entry !== 'object') return null;
      const title = shortText(entry.title, 120);
      const body = shortText(entry.body, 2000);
      if (!title && !body) return null;
      const placement = String(entry.placement || '').toLowerCase();
      return {
        id: itemId(entry.id, index),
        emoji: shortText(entry.emoji, 8),
        title,
        body,
        placement: EXTRA_PLACEMENTS.includes(placement) ? placement : 'end',
        visible: entry.visible === undefined ? true : Boolean(entry.visible),
      };
    })
    .filter(Boolean);
}

/** Turns an option list (menu items / preferences) into a clean, unique list. */
function sanitizeChoiceList(rawList, { limit = 12, maxLabel = 60, withMeta = false } = {}) {
  const list = Array.isArray(rawList) ? rawList : typeof rawList === 'string' ? rawList.split(/\r?\n/) : [];
  const seen = new Set();
  const out = [];

  const slugOf = (value) =>
    String(value || '')
      .toLowerCase()
      .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]+/gu, ' ')
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '');

  list.forEach((entry, index) => {
    const src = typeof entry === 'string' ? { label: entry } : entry;
    if (!src || typeof src !== 'object') return;

    const label = shortText(src.label !== undefined ? src.label : src.name, maxLabel);
    if (!label) return;

    const value = slugOf(shortText(src.value !== undefined ? src.value : src.id, 40)) || slugOf(label) || `opt-${index + 1}`;
    if (seen.has(value)) return;
    seen.add(value);

    const item = { value, label };
    if (withMeta) {
      let emoji = shortText(src.emoji, 8);
      if (!emoji) {
        const match = label.match(/^([^\p{L}\p{N}]+)\s*(.+)$/u);
        if (match && /\p{Extended_Pictographic}/u.test(match[1])) emoji = match[1].trim();
      }
      item.emoji = emoji;
      item.type = String(src.type || '').toLowerCase() === 'nonveg' ? 'nonveg' : 'veg';
    }
    out.push(item);
  });

  return out.slice(0, limit);
}

/** Normalises the host's RSVP form settings (menu, plate labels, copy). */
function sanitizeRsvpSettings(rawMap, storedMap) {
  const raw = rawMap && typeof rawMap === 'object' ? rawMap : {};
  const base = { ...DEFAULT_RSVP, ...(storedMap && typeof storedMap === 'object' ? storedMap : {}) };
  const pick = (key) => (hasOwn(raw, key) ? raw[key] : base[key]);
  const bool = (key) => Boolean(pick(key));
  const text = (key, max, fallback) => shortText(pick(key), max) || fallback;

  return {
    askGuests: bool('askGuests'),
    maxGuests: clamp(asInt(pick('maxGuests'), MAX_RSVP_HEADCOUNT), 1, MAX_RSVP_HEADCOUNT),
    askMealSplit: bool('askMealSplit'),
    vegLabel: text('vegLabel', 40, DEFAULT_RSVP.vegLabel),
    nonVegLabel: text('nonVegLabel', 40, DEFAULT_RSVP.nonVegLabel),
    askPreference: bool('askPreference'),
    preferenceLabel: text('preferenceLabel', 60, DEFAULT_RSVP.preferenceLabel),
    preferenceOptions: sanitizeChoiceList(pick('preferenceOptions'), {
      limit: LIMITS.preferenceOptions,
      maxLabel: 60,
    }),
    askMenu: bool('askMenu'),
    menuLabel: text('menuLabel', 120, DEFAULT_RSVP.menuLabel),
    menuHint: shortText(pick('menuHint'), 200),
    menuOptions: sanitizeChoiceList(pick('menuOptions'), {
      limit: LIMITS.menuOptions,
      maxLabel: 60,
      withMeta: true,
    }),
    askNote: bool('askNote'),
    noteLabel: text('noteLabel', 120, DEFAULT_RSVP.noteLabel),
    noteHint: shortText(pick('noteHint'), 200),
    noteMax: clamp(asInt(pick('noteMax'), DEFAULT_RSVP.noteMax), 0, 1000),
    thanksTitle: text('thanksTitle', 160, DEFAULT_RSVP.thanksTitle),
    thanksBody: text('thanksBody', 400, DEFAULT_RSVP.thanksBody),
    declineTitle: text('declineTitle', 160, DEFAULT_RSVP.declineTitle),
    declineBody: text('declineBody', 400, DEFAULT_RSVP.declineBody),
  };
}

/**
 * Normalises a config payload. Any key missing from the payload keeps whatever
 * is stored, so each dashboard card can save only its own slice.
 */
/**
 * Accepts `#rgb`, `#rrggbb` (with or without the hash) and returns `#rrggbb`.
 * Anything else keeps the fallback, so a typo can never reach a CSS rule.
 */
function hexColor(value, fallback = '') {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  if (!raw) return fallback;
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(raw)) {
    return `#${raw
      .slice(1)
      .split('')
      .map((ch) => ch + ch)
      .join('')}`.toLowerCase();
  }
  if (/^[0-9a-f]{6}$/i.test(raw)) return `#${raw.toLowerCase()}`;
  return fallback;
}

/**
 * Fonts, weights and colours for the guest page. Every field is optional: a dashboard
 * card that only sends `{ theme: { textColor } }` keeps the stored font choices.
 */
function sanitizeTheme(rawTheme, storedTheme) {
  const raw = rawTheme && typeof rawTheme === 'object' ? rawTheme : null;
  const base = { ...DEFAULT_THEME, ...(storedTheme && typeof storedTheme === 'object' ? storedTheme : {}) };

  const pick = (key) => (raw && hasOwn(raw, key) ? raw[key] : base[key]);
  const font = (key) => {
    const value = String(pick(key) || '').toLowerCase();
    return FONT_KEYS.includes(value) ? value : DEFAULT_THEME[key];
  };
  const number = (key, min, max, fallback) => {
    const value = Number(pick(key));
    return Number.isFinite(value) ? clamp(value, min, max) : fallback;
  };
  const colour = (key) => hexColor(pick(key), DEFAULT_THEME[key]);
  const weight = (key, choices) => {
    const value = asInt(pick(key), DEFAULT_THEME[key]);
    return choices.includes(value) ? value : DEFAULT_THEME[key];
  };
  const round = (value, places) => {
    const factor = 10 ** places;
    return Math.round(value * factor) / factor;
  };

  return {
    headingFont: font('headingFont'),
    bodyFont: font('bodyFont'),
    scale: round(number('scale', 0.85, 1.3, DEFAULT_THEME.scale), 2),
    headingWeight: weight('headingWeight', HEADING_WEIGHTS),
    bodyWeight: weight('bodyWeight', BODY_WEIGHTS),
    lineHeight: round(number('lineHeight', 1.2, 2, DEFAULT_THEME.lineHeight), 2),
    letterSpacing: round(number('letterSpacing', -0.02, 0.12, DEFAULT_THEME.letterSpacing), 3),
    textColor: colour('textColor'),
    mutedColor: colour('mutedColor'),
    // An empty heading colour means "same as the text colour" - that is a real
    // choice, so it is kept rather than replaced with the default.
    headingColor: hexColor(pick('headingColor'), ''),
    accentColor: colour('accentColor'),
    accentAltColor: colour('accentAltColor'),
    accentThirdColor: colour('accentThirdColor'),
    paperColor: colour('paperColor'),
    motion: ['full', 'subtle', 'off'].includes(String(pick('motion') || '').toLowerCase())
      ? String(pick('motion')).toLowerCase()
      : DEFAULT_THEME.motion,
  };
}

function sanitizeConfig(body, base) {
  const raw = body && typeof body === 'object' ? body : {};
  const stored = base && typeof base === 'object' ? base : {};

  const text = (key, max, fallback = '') => {
    if (hasOwn(raw, key)) return shortText(raw[key], max);
    return shortText(stored[key], max) || fallback;
  };

  const rawVenue = raw.venue && typeof raw.venue === 'object' ? raw.venue : null;
  const storedVenue = { ...DEFAULT_CONFIG.venue, ...(stored.venue && typeof stored.venue === 'object' ? stored.venue : {}) };
  const venueText = (key, max, fallback = '') => {
    if (rawVenue && hasOwn(rawVenue, key)) return shortText(rawVenue[key], max);
    return shortText(storedVenue[key], max) || fallback;
  };

  const rawCopy = raw.copy && typeof raw.copy === 'object' ? raw.copy : null;
  const storedCopy = { ...DEFAULT_CONFIG.copy, ...(stored.copy && typeof stored.copy === 'object' ? stored.copy : {}) };
  const copyText = (key, max, fallback = '') => {
    if (rawCopy && hasOwn(rawCopy, key)) return shortText(rawCopy[key], max);
    return shortText(storedCopy[key], max) || fallback;
  };

  const bulletSource =
    rawCopy && hasOwn(rawCopy, 'notesBullets')
      ? rawCopy.notesBullets
      : hasOwn(stored, 'copy')
        ? storedCopy.notesBullets
        : DEFAULT_CONFIG.copy.notesBullets;
  const notesBullets = (Array.isArray(bulletSource) ? bulletSource : String(bulletSource || '').split(/\r?\n/))
    .map((line) => shortText(line, 240))
    .filter(Boolean)
    .slice(0, 12);

  const rawSections = raw.sections && typeof raw.sections === 'object' ? raw.sections : null;
  const storedSections = { ...DEFAULT_CONFIG.sections, ...(stored.sections && typeof stored.sections === 'object' ? stored.sections : {}) };
  const sections = {};
  for (const key of SECTION_KEYS) {
    sections[key] = rawSections && hasOwn(rawSections, key) ? Boolean(rawSections[key]) : Boolean(storedSections[key]);
  }

  const rawBg = raw.background && typeof raw.background === 'object' ? raw.background : null;
  const storedBg = { ...DEFAULT_CONFIG.background, ...(stored.background && typeof stored.background === 'object' ? stored.background : {}) };
  const background = {
    enabled: rawBg && hasOwn(rawBg, 'enabled') ? Boolean(rawBg.enabled) : Boolean(storedBg.enabled),
    intervalMs: clamp(asInt(rawBg && rawBg.intervalMs, asInt(storedBg.intervalMs, 9000)), 4000, 60000),
    overlay: clamp(Number(rawBg && rawBg.overlay !== undefined ? rawBg.overlay : storedBg.overlay) || 0, 0, 0.9),
    fit: String((rawBg && rawBg.fit) || storedBg.fit) === 'contain' ? 'contain' : 'cover',
    items: sanitizeDriveList(rawBg && hasOwn(rawBg, 'items') ? rawBg.items : storedBg.items, {
      limit: LIMITS.background,
      kinds: ['photo', 'gif', 'video'],
      maxNote: 160,
    }),
    folders: sanitizeFolderSources(rawBg && hasOwn(rawBg, 'folders') ? rawBg.folders : storedBg.folders),
  };

  const rawMusic = raw.music && typeof raw.music === 'object' ? raw.music : null;
  const storedMusic = { ...DEFAULT_CONFIG.music, ...(stored.music && typeof stored.music === 'object' ? stored.music : {}) };
  const music = {
    enabled: rawMusic && hasOwn(rawMusic, 'enabled') ? Boolean(rawMusic.enabled) : Boolean(storedMusic.enabled),
    volume: clamp(Number(rawMusic && rawMusic.volume !== undefined ? rawMusic.volume : storedMusic.volume) || 0, 0, 1),
    loop: rawMusic && hasOwn(rawMusic, 'loop') ? Boolean(rawMusic.loop) : Boolean(storedMusic.loop),
    tracks: sanitizeDriveList(rawMusic && hasOwn(rawMusic, 'tracks') ? rawMusic.tracks : storedMusic.tracks, {
      limit: LIMITS.music,
      maxNote: 160,
    }),
    folders: sanitizeFolderSources(rawMusic && hasOwn(rawMusic, 'folders') ? rawMusic.folders : storedMusic.folders),
  };

  const videos = sanitizeDriveList(hasOwn(raw, 'videos') ? raw.videos : stored.videos, {
    limit: LIMITS.videos,
    maxNote: 240,
  });

  const videoFolders = sanitizeFolderSources(hasOwn(raw, 'videoFolders') ? raw.videoFolders : stored.videoFolders);

  // Fonts and colours for the guest page. The dashboard's "Fonts & colours" card
  // saves just this block, so every field falls back to what is already stored.
  const theme = sanitizeTheme(raw.theme, stored.theme);

  // The gallery only holds stills: a GIF keeps its animation, a clip pasted by
  // mistake is dropped rather than rendered as a broken <img>.
  const photos = sanitizeDriveList(hasOwn(raw, 'photos') ? raw.photos : stored.photos, {
    limit: LIMITS.photos,
    maxNote: 240,
    kinds: ['photo', 'gif'],
  });

  const photoFolders = sanitizeFolderSources(hasOwn(raw, 'photoFolders') ? raw.photoFolders : stored.photoFolders);

  const customSections = sanitizeCustomSections(hasOwn(raw, 'customSections') ? raw.customSections : stored.customSections);

  const kids = sanitizeKidProfiles(hasOwn(raw, 'kids') ? raw.kids : stored.kids);

  const rsvp = sanitizeRsvpSettings(hasOwn(raw, 'rsvp') ? raw.rsvp : stored.rsvp, stored.rsvp);

  // Sharing is stored next to the rest of the invitation config, but it has its own
  // dashboard card (and its own tiny save endpoint) so guests never lose it when the
  // content tab is saved without a `share` key.
  const rawShare = raw.share && typeof raw.share === 'object' ? raw.share : {};
  const storedShare = { ...DEFAULT_SHARE, ...(stored.share && typeof stored.share === 'object' ? stored.share : {}) };
  const share = {
    enabled: hasOwn(rawShare, 'enabled') ? Boolean(rawShare.enabled) : Boolean(storedShare.enabled),
    maxReshares: clamp(
      asInt(hasOwn(rawShare, 'maxReshares') ? rawShare.maxReshares : storedShare.maxReshares, DEFAULT_SHARE.maxReshares),
      0,
      MAX_SHARE_HOPS
    ),
    ttlDays: clamp(
      asInt(hasOwn(rawShare, 'ttlDays') ? rawShare.ttlDays : storedShare.ttlDays, DEFAULT_SHARE.ttlDays),
      1,
      SHARE_TTL_MAX_DAYS
    ),
  };

  return {
    partyDate: text('partyDate', 64) || DEFAULT_CONFIG.partyDate,
    heroTitle: text('heroTitle', 160) || DEFAULT_CONFIG.heroTitle,
    heroSubtitle: text('heroSubtitle', 600) || DEFAULT_CONFIG.heroSubtitle,
    heroEyebrow: text('heroEyebrow', 80),
    brandName: text('brandName', 60) || DEFAULT_CONFIG.brandName,
    footerNote: text('footerNote', 160),
    venue: {
      name: venueText('name', 120) || DEFAULT_CONFIG.venue.name,
      address: venueText('address', 240) || DEFAULT_CONFIG.venue.address,
      mapQuery: venueText('mapQuery', 240) || venueText('address', 240) || DEFAULT_CONFIG.venue.address,
      mapLink: venueText('mapLink', 600),
    },
    introVideoUrl: text('introVideoUrl', 800),
    introNotes: text('introNotes', 1200),
    dressCode: text('dressCode', 200),
    parking: text('parking', 300),
    copy: {
      notesTitle: copyText('notesTitle', 120),
      notesBullets,
      journeyEyebrow: copyText('journeyEyebrow', 80),
      journeyTitle: copyText('journeyTitle', 160),
      journeyLede: copyText('journeyLede', 400),
      venueEyebrow: copyText('venueEyebrow', 80),
      venueTitle: copyText('venueTitle', 160),
      giftsEyebrow: copyText('giftsEyebrow', 80),
      giftsTitle: copyText('giftsTitle', 160),
      giftsLede: copyText('giftsLede', 400),
      clipsEyebrow: copyText('clipsEyebrow', 80),
      clipsTitle: copyText('clipsTitle', 160),
      clipsLede: copyText('clipsLede', 400),
      photosEyebrow: copyText('photosEyebrow', 80),
      photosTitle: copyText('photosTitle', 160),
      photosLede: copyText('photosLede', 400),
      rsvpEyebrow: copyText('rsvpEyebrow', 80),
      rsvpTitle: copyText('rsvpTitle', 160),
      rsvpHint: copyText('rsvpHint', 400),
      gateIntro: copyText('gateIntro', 400),
      gateNotFound: copyText('gateNotFound', 240),
    },
    sections,
    customSections,
    rsvp,
    share,
    background,
    music,
    theme,
    videos,
    videoFolders,
    photos,
    photoFolders,
    kids,
    updatedAt: nowIso(),
  };
}

/** Deep-ish merge used by both config GETs so older documents gain the new shape. */
function mergeConfig(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const bg = { ...DEFAULT_CONFIG.background, ...(s.background && typeof s.background === 'object' ? s.background : {}) };
  const music = { ...DEFAULT_CONFIG.music, ...(s.music && typeof s.music === 'object' ? s.music : {}) };

  return {
    ...DEFAULT_CONFIG,
    ...s,
    venue: { ...DEFAULT_CONFIG.venue, ...(s.venue && typeof s.venue === 'object' ? s.venue : {}) },
    copy: { ...DEFAULT_CONFIG.copy, ...(s.copy && typeof s.copy === 'object' ? s.copy : {}) },
    sections: { ...DEFAULT_CONFIG.sections, ...(s.sections && typeof s.sections === 'object' ? s.sections : {}) },
    customSections: Array.isArray(s.customSections) ? s.customSections : [],
    rsvp: {
      ...DEFAULT_RSVP,
      ...(s.rsvp && typeof s.rsvp === 'object' ? s.rsvp : {}),
      preferenceOptions: Array.isArray(s.rsvp && s.rsvp.preferenceOptions)
        ? s.rsvp.preferenceOptions
        : DEFAULT_RSVP.preferenceOptions,
      menuOptions: Array.isArray(s.rsvp && s.rsvp.menuOptions) ? s.rsvp.menuOptions : DEFAULT_RSVP.menuOptions,
    },
    background: {
      ...bg,
      items: Array.isArray(bg.items) ? bg.items : [],
      folders: Array.isArray(bg.folders) ? bg.folders : [],
    },
    share: { ...DEFAULT_SHARE, ...(s.share && typeof s.share === 'object' ? s.share : {}) },
    music: {
      ...music,
      tracks: Array.isArray(music.tracks) ? music.tracks : [],
      folders: Array.isArray(music.folders) ? music.folders : [],
    },
    theme: { ...DEFAULT_THEME, ...(s.theme && typeof s.theme === 'object' ? s.theme : {}) },
    videos: Array.isArray(s.videos) ? s.videos : [],
    videoFolders: Array.isArray(s.videoFolders) ? s.videoFolders : [],
    photos: Array.isArray(s.photos) ? s.photos : [],
    photoFolders: Array.isArray(s.photoFolders) ? s.photoFolders : [],
    kids: s.kids && typeof s.kids === 'object' ? s.kids : {},
  };
}
/* -------------------------------------------------------------------------- */
/*                              folder expansion                              */
/* -------------------------------------------------------------------------- */

/** How many files one "Drive folder" media row may contribute to a kid card. */
const MEDIA_FOLDER_LIMIT = 60;

/** Stable id for a file that came out of a folder, so the dashboard rows keep keys. */
function folderItemId(folderId, fileId) {
  return `f${String(folderId).slice(0, 6)}-${fileId}`;
}

/**
 * The key a folder file always gets: `f<folder>-<drive file id>` (see folderItemId).
 * A hand-added row gets something like `p1a2b3c4` instead, so the shape tells the
 * two apart even in settings that were saved before the `fromFolder` marker existed.
 */
const FOLDER_FILE_ID = /^f[\w-]{6}-([\w-]{10,})$/;

/**
 * True for a row that only exists because a Drive folder listed it.
 *
 * Those rows are worked out again on every read (see expandConfig), so they must
 * never be stored: a stored copy is what kept a photo on the page after the host
 * deleted it in Drive. Two shapes count as "from a folder" - the explicit marker
 * the expansion writes, and the `f<folder>-<file id>` key with no url that older
 * saves left behind.
 */
function isFolderFile(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.fromFolder) return true;
  const driveId = String(item.driveId || '');
  if (!driveId) return false;
  if (String(item.url || '').trim()) return false;
  const match = FOLDER_FILE_ID.exec(String(item.id || ''));
  return Boolean(match && match[1] === driveId);
}

/** Only the hand-added rows of a list - everything a folder produced is dropped. */
function manualRows(list) {
  return (Array.isArray(list) ? list : []).filter((item) => !isFolderFile(item));
}

function stripExtension(name) {
  return String(name || '').replace(/\.[a-z0-9]{2,5}$/i, '');
}

/**
 * Reads every configured folder and returns the files a section can use.
 * Never throws: a folder that cannot be read lands in `errors` and the rest of the
 * page renders anyway.
 */
async function folderEntries(sources, acceptedKinds, section, errors) {
  const list = Array.isArray(sources) ? sources : [];
  const results = await Promise.all(
    list.map(async (source) => {
      try {
        return { source, folder: await drive.listFolder(source.folderId) };
      } catch (err) {
        errors.push({
          section,
          folderId: source.folderId,
          title: source.title || '',
          message: err.message,
        });
        return null;
      }
    })
  );

  const out = [];
  for (const result of results) {
    if (!result) continue;
    for (const file of result.folder.files) {
      if (!acceptedKinds.includes(file.kind)) continue;
      out.push({ source: result.source, folderName: result.folder.name, file });
    }
  }
  return out;
}

/** Appends folder files to a list, skipping files that are already there. */
function appendFolderItems(items, entries, limit, make) {
  const base = Array.isArray(items) ? items : [];
  const seen = new Set(base.map((item) => item.driveId || item.url));
  const out = base.slice();

  for (const entry of entries) {
    if (out.length >= limit) break;
    if (seen.has(entry.file.id)) continue;
    seen.add(entry.file.id);
    out.push(make(entry));
  }

  return out;
}

/**
 * Adds everything inside the configured Drive folders to the slideshow, the music
 * playlist and the video carousel. Run on every config read (results are cached in
 * lib/drive.js), so a photo dropped into the folder shows up by itself.
 */
async function expandConfig(config, { withErrors = false } = {}) {
  const base = config && typeof config === 'object' ? config : {};
  const background = { ...(base.background || {}) };
  const music = { ...(base.music || {}) };
  const videoFolders = Array.isArray(base.videoFolders) ? base.videoFolders : [];
  const photoFolders = Array.isArray(base.photoFolders) ? base.photoFolders : [];
  const errors = [];

  const [bgEntries, musicEntries, videoEntries, photoEntries] = await Promise.all([
    folderEntries(background.folders, ['photo', 'gif', 'video'], 'background', errors),
    folderEntries(music.folders, ['audio'], 'music', errors),
    folderEntries(videoFolders, ['video'], 'videos', errors),
    folderEntries(photoFolders, ['photo', 'gif'], 'photos', errors),
  ]);

  // Folder files are worked out from Drive on every read, so they are dropped from
  // what is stored: a photo deleted in Drive has to leave the page, and only the
  // rows the host added by hand may survive their folder.
  background.items = appendFolderItems(manualRows(background.items), bgEntries, LIMITS.background, ({ source, file }) => ({
    id: folderItemId(source.folderId, file.id),
    title: file.name,
    note: '',
    url: '',
    driveId: file.id,
    kind: file.kind,
    fromFolder: source.folderId,
  }));

  music.tracks = appendFolderItems(manualRows(music.tracks), musicEntries, LIMITS.music, ({ source, file }) => ({
    id: folderItemId(source.folderId, file.id),
    title: stripExtension(file.name),
    note: '',
    url: '',
    driveId: file.id,
    fromFolder: source.folderId,
  }));

  const videos = appendFolderItems(manualRows(base.videos), videoEntries, LIMITS.videos, ({ source, file }) => ({
    id: folderItemId(source.folderId, file.id),
    title: stripExtension(file.name),
    note: '',
    url: '',
    driveId: file.id,
    fromFolder: source.folderId,
  }));

  const photos = appendFolderItems(manualRows(base.photos), photoEntries, LIMITS.photos, ({ source, file }) => ({
    id: folderItemId(source.folderId, file.id),
    title: stripExtension(file.name),
    note: '',
    url: '',
    driveId: file.id,
    kind: file.kind === 'gif' ? 'gif' : 'photo',
    fromFolder: source.folderId,
  }));

  const next = { ...base, background, music, videos, videoFolders, photos, photoFolders };
  if (withErrors) next.folderErrors = errors;
  return next;
}

/**
 * The dashboard needs to know which folders are linked; the guest page only needs the
 * files they produced. Folder links and folder errors never leave the admin payload.
 */
function guestConfigView(config) {
  const { videoFolders, photoFolders, folderErrors, ...rest } = config && typeof config === 'object' ? config : {};
  const background = { ...(rest.background || {}) };
  const music = { ...(rest.music || {}) };
  delete background.folders;
  delete music.folders;
  return { ...rest, background, music };
}

/**
 * "Drive folder" rows in the media tab become one row per photo/clip inside the
 * folder. The folder row itself is kept (the dashboard shows it as the source), but
 * only for the admin list - the guest page only ever sees the files.
 */
async function expandMedia(media, { withErrors = false } = {}) {
  const docs = Array.isArray(media) ? media.filter(Boolean) : [];
  const errors = [];

  const groups = await Promise.all(
    docs.map(async (doc) => {
      if (String(doc.type || '') !== 'folder') return [doc];

      const folderId = drive.folderIdFrom(doc.driveId) || drive.folderIdFrom(doc.url);
      if (!folderId) return [];

      try {
        const folder = await drive.listFolder(folderId);
        return folder.files
          .filter((file) => file.kind === 'photo' || file.kind === 'gif' || file.kind === 'video')
          .slice(0, MEDIA_FOLDER_LIMIT)
          .map((file) => ({
            id: `${doc.id}-${file.id}`,
            kidId: doc.kidId,
            type: file.kind === 'video' ? 'video' : 'photo',
            url: file.url,
            driveId: file.id,
            caption: file.name,
            order: doc.order,
            fromFolder: doc.id,
            updatedAt: doc.updatedAt,
          }));
      } catch (err) {
        errors.push({ section: 'media', folderId, title: doc.caption || '', message: err.message });
        return [];
      }
    })
  );

  const out = [];
  for (const group of groups) out.push(...group);
  return withErrors ? { media: out, errors } : { media: out, errors: [] };
}



app.post(
  '/api/admin/login',
  rateLimitFromPlatform('adminLoginLimitPerHour', 'admin-login'),
  asyncHandler(async (req, res) => {
    const password = String((req.body && req.body.password) || '');
    if (!password) throw new HttpError(400, 'Enter the admin password.');

    const ok = await verifyAdminPassword(password);
    if (!ok) {
      await logEvent('security', 'Failed admin login', { ip: req.ip });
      throw new HttpError(401, 'That password is not right.');
    }

    const key = signToken({ role: 'admin', tid: tenantClaim() }, ADMIN_TOKEN_TTL);
    const tenant = req.tenant || { slug: req.tenantSlug };
    setTenantSessionCookie(req, res, tenant, key);
    await logEvent('security', 'Admin signed in', { ip: req.ip });

    res.json({ ok: true, key, expiresIn: ADMIN_TOKEN_TTL, store: store.mode });
  })
);

app.post(
  '/api/admin/logout',
  asyncHandler(async (req, res) => {
    // Party HQ, the parent console, the wizard and the portals share one token:
    // signing out of any of them ends the whole platform identity.
    clearTenantSessionCookie(req, res);
    res.json({ ok: true });
  })
);

app.get(
  '/api/admin/config',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const stored = await store.get(C.config, 'main');
    const config = await expandConfig(mergeConfig(stored), { withErrors: true });
    const access = await adminPanelAccessFor(adminTenantSlug(req));
    const planId = shortText(req.tenant && req.tenant.planId, 60).toLowerCase();
    const plan = planId ? await platform.plan(planId) : null;
    res.json({
      ok: true,
      config,
      panels: access.panels,
      panelItems: access.items,
      // Subscription features Party HQ mirrors in its forms. The server still
      // enforces each one on write, so hiding a control is not the security
      // boundary.
      features: {
        multipleGuestPhones: plan ? plan.multipleGuestPhones !== false : true,
      },
      // The selected theme can freeze its look. The Party HQ page uses this to
      // explain why the appearance controls are read-only; the POST below
      // enforces the same rule even if someone calls the API directly.
      themePolicy: await themePolicyFor(req.tenant),
      meta: { store: store.mode, kids: KID_IDS },
    });
  })
);

/** The Party HQ section + element map for this site (used by the legacy page). */
app.get(
  '/api/admin/panels',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const access = await adminPanelAccessFor(adminTenantSlug(req));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, panels: access.panels, items: access.items });
  })
);

app.post(
  '/api/admin/config',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (body.theme !== undefined || body.background !== undefined || body.music !== undefined) {
      const policy = await themePolicyFor(req.tenant);
      if (policy.lockAppearance) {
        throw new HttpError(
          403,
          `The ${policy.name || 'selected'} theme locks its look. Choose another theme or ask the platform team to unlock it.`
        );
      }
    }
    const stored = await store.get(C.config, 'main');
    const config = sanitizeConfig(body, stored);
    await store.set(C.config, 'main', config);
    await logEvent('admin', 'Invitation content updated');
    // Send the expanded view back so the dashboard shows what the folders contain.
    const expanded = await expandConfig(config, { withErrors: true });
    // The next read re-lists every folder. A host who removes a photo in Drive and
    // then touches the dashboard sees the page without it straight away, instead of
    // waiting out the listing cache.
    drive.clearFolderCache();
    res.json({ ok: true, config: expanded });
  })
);

/** Previews a Drive folder before it is saved (dashboard "folder" button). */
app.post(
  '/api/admin/drive/folder',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const folderId = drive.folderIdFrom(body.folderId) || drive.folderIdFrom(body.url);
    if (!folderId) {
      throw new HttpError(400, 'Paste the Google Drive folder link (it looks like .../drive/folders/<id>).');
    }

    if (body.refresh) drive.clearFolderCache(folderId);

    let folder;
    try {
      folder = await drive.listFolder(folderId);
    } catch (err) {
      throw new HttpError(502, err.message);
    }

    res.json({
      ok: true,
      folder: {
        id: folder.id,
        name: folder.name,
        url: driveFolderUrl(folder.id),
        truncated: folder.truncated,
        files: folder.files.map((file) => ({ id: file.id, name: file.name, kind: file.kind, url: file.url })),
      },
      counts: {
        photo: folder.files.filter((file) => file.kind === 'photo' || file.kind === 'gif').length,
        video: folder.files.filter((file) => file.kind === 'video').length,
        audio: folder.files.filter((file) => file.kind === 'audio').length,
      },
    });
  })
);

/* ---------------------------------- guests -------------------------------- */

/**
 * Dial codes the dashboard offers (see `COUNTRIES` in public/js/config.js), longest
 * first. Only used to split a number that arrives without its code, so the list is
 * deliberately short - an unknown code stays in `national`.
 */
const DIAL_CODES = [
  '971',
  '880',
  '977',
  '968',
  '974',
  '966',
  '965',
  '852',
  '353',
  '254',
  '234',
  '91',
  '61',
  '55',
  '86',
  '49',
  '34',
  '33',
  '44',
  '62',
  '39',
  '81',
  '94',
  '60',
  '31',
  '64',
  '63',
  '65',
  '66',
  '27',
  '1',
];

function dialCodeOf(digits) {
  return DIAL_CODES.find((code) => digits.startsWith(code) && digits.length - code.length >= 6) || '';
}

/**
 * E.164 number + the code the host picked -> the two fields the dashboard shows
 * (and exports) as separate columns. A number saved without a code (API call, old
 * row) still gets the best guess, so the table never has to hide anything.
 */
function guestParts(e164, countryCode) {
  const stored = String(countryCode || '').replace(/\D/g, '');
  const digits = String(e164 || '').replace(/\D/g, '');
  const cc = stored && digits.startsWith(stored) ? stored : dialCodeOf(digits);
  if (!cc) return { countryCode: '', national: digits };
  return { countryCode: `+${cc}`, national: digits.slice(cc.length) };
}

/**
 * The optional "this invite is for N people, X veg and Y non-veg" numbers the host
 * can put on a guest. They are only the starting values of that guest's RSVP form -
 * the guest can change every one of them - so they are kept in the same shape the
 * RSVP uses. Rules, in order:
 *
 *   - the head count wins, the non-veg plates come next, veg is what is left
 *   - plates without a head count add up to one
 *   - nothing given means nothing stored, so the party defaults stay in charge
 */
function guestDefaults(input) {
  const body = input || {};
  const count = (key) => {
    if (body[key] === undefined || body[key] === null) return null;
    const digits = String(body[key]).replace(/\D/g, '');
    if (!digits) return null;
    const value = Number.parseInt(digits, 10);
    return Number.isFinite(value) ? value : null;
  };

  const seats = count('seats');
  const veg = count('veg');
  const nonVeg = count('nonVeg');
  if (seats === null && veg === null && nonVeg === null) return {};

  // Plates are given as strings ("4 pax", "3 veg") by spreadsheets, so the counts
  // are read from the digits and everything ends up inside one party.
  const people = clamp(seats === null ? (veg || 0) + (nonVeg || 0) : seats, 1, MAX_RSVP_HEADCOUNT);
  const meat = clamp(nonVeg === null ? (veg === null ? 0 : people - veg) : nonVeg, 0, people);

  return { seats: people, veg: people - meat, nonVeg: meat };
}

/**
 * The extra numbers on one invite (`body.phones`), normalised.
 *
 * Each entry is either a typed string ("98765 43210", "+919876543210") or an
 * object `{ countryCode, phone }` - the dashboard sends objects so a number from
 * another country keeps its own code. The primary number is dropped from the
 * list and the whole invite never holds more than MAX_GUEST_NUMBERS numbers.
 */
function guestExtraNumbers(input, countryCode, primary) {
  const entries = Array.isArray(input) ? input : input ? [input] : [];
  const numbers = [];
  let given = 0;

  entries.forEach((entry) => {
    const value = entry && typeof entry === 'object' ? entry.phone : entry;
    const digits = String(value || '').replace(/\D/g, '');
    if (!digits) return;

    given += 1;
    const code = entry && typeof entry === 'object' && entry.countryCode ? entry.countryCode : countryCode;
    const phone = normalizePhone(digits, String(code || '').replace(/\D/g, ''));
    if (!phone) throw new HttpError(400, `"${shortText(value, 20)}" is not a mobile number we can read.`);
    if (phone === primary || numbers.includes(phone)) return;
    numbers.push(phone);
  });

  if (given >= MAX_GUEST_NUMBERS) {
    throw new HttpError(400, `One invite can hold up to ${MAX_GUEST_NUMBERS} mobile numbers.`);
  }
  return numbers;
}

/**
 * One guest from the manual form or an import row. Throws a 400 with a message a
 * host can act on, so both callers report the same thing.
 */
function normalizeGuestStatus(value, fallback = 'invited') {
  const status = String(value === undefined || value === null ? '' : value)
    .trim()
    .toLowerCase();
  return status === 'pending' || status === 'invited' ? status : fallback;
}

function buildGuest(input) {
  const body = input || {};
  const countryCode = String(body.countryCode || '').replace(/\D/g, '').slice(0, 4);
  const digits = String(body.phone || '').replace(/\D/g, '');
  if (!digits) throw new HttpError(400, 'Enter a mobile number.');

  const phone = normalizePhone(digits, countryCode);
  if (!phone) {
    throw new HttpError(
      400,
      countryCode
        ? 'That mobile number does not look right for the country code you picked.'
        : 'Enter a valid mobile number, including the country code.'
    );
  }

  const name = shortText(body.name, 80);
  if (!name) throw new HttpError(400, 'Guest name is required.');

  return {
    phone,
    ...guestParts(phone, countryCode),
    name,
    invitedBy: normalizeInvitedBy(body.invitedBy),
    // Extra numbers share the invite: any of them signs in as this one person.
    phones: guestExtraNumbers(body.phones, countryCode, phone),
    // The parent dashboard shows and edits this ("Invited" / "Pending"). Rows
    // created before this field existed count as invited.
    status: normalizeGuestStatus(body.status, 'invited'),
    ...guestDefaults(body),
  };
}

/**
 * Spreadsheet-friendly "invited by": hosts type "All three", "Shivani", the kid
 * id or a list ("Shivani, Shivangi"). Anything unrecognised means all three,
 * which is the safe default (the guest then sees the whole party).
 */
function invitedByFromCell(value) {
  const key = String(value === undefined || value === null ? '' : value)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (!key) return 'all';
  if (['all', 'all3', 'allthree', 'everyone', 'everybody', 'any', 'both'].includes(key)) return 'all';

  const picked = KID_IDS.filter((id) => key.includes(id) || key.includes(KID_NAMES[id].toLowerCase()));
  if (!picked.length) return 'all';
  return picked.length === KID_IDS.length ? 'all' : picked;
}

/** Guest doc -> the row the dashboard renders (old rows get their code split out). */
function guestRow(user) {
  const phone = user.phone || user.id;
  const parts =
    user.countryCode && user.national
      ? { countryCode: user.countryCode, national: user.national }
      : guestParts(phone, user.countryCode);
  const defaults = guestDefaults(user);
  const orNull = (value) => (value === undefined ? null : value);

  // The primary number keeps its own columns (the table and the CSV have always
  // shown those); every other number of the invite rides along in `phones`.
  const extra = Array.isArray(user.phones) ? user.phones : [];
  const extras = extra
    .map((value) => normalizePhone(value && typeof value === 'object' ? value.phone : value))
    .filter((number) => number && number !== phone)
    .map((number) => ({ phone: number, ...guestParts(number) }));

  return {
    phone,
    name: user.name || 'Guest',
    invitedBy: user.invitedBy || 'all',
    status: normalizeGuestStatus(user.status, 'invited'),
    countryCode: parts.countryCode,
    national: parts.national,
    phones: extras,
    numbers: [{ phone, countryCode: parts.countryCode, national: parts.national }, ...extras],
    // Starting values for this guest's RSVP form - null means "nothing suggested".
    seats: orNull(defaults.seats),
    veg: orNull(defaults.veg),
    nonVeg: orNull(defaults.nonVeg),
    addedAt: user.addedAt || null,
  };
}

/**
 * Same primary number again updates the name / invite, exactly like the manual
 * form. The extra numbers are indexed on the way in and out, so adding or
 * dropping one takes effect for the very next sign-in.
 */
async function upsertGuest(guest) {
  const existing = await store.get(C.users, guest.phone);
  await assertNumbersFree(guest);

  const record = {
    ...guest,
    phones: guestNumbers(guest).slice(1),
    addedAt: existing && existing.addedAt ? existing.addedAt : nowIso(),
    updatedAt: nowIso(),
  };

  await store.set(C.users, guest.phone, record);
  await indexGuestNumbers(record, existing || null);
  return { record, created: !existing };
}

/* ------------------------------- guest list ------------------------------- */

/** Guests allowed by the tenant's plan (0 = no limit, e.g. the legacy site). */
function guestLimitFor(req) {
  const limit = Number(req.tenant && req.tenant.limits && req.tenant.limits.guests);
  return Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : 0;
}

/** Plan switch for "one invitation may hold several mobile numbers". */
async function multipleGuestPhonesAllowed(req) {
  const planId = shortText(req.tenant && req.tenant.planId, 60).toLowerCase();
  if (!planId) return true;
  const plan = await platform.plan(planId);
  return plan ? plan.multipleGuestPhones !== false : true;
}

/**
 * A plan without `multipleGuestPhones` keeps one number per invite. Editing an
 * existing invite may retain its saved extra numbers, but cannot introduce a
 * new one without an upgrade.
 */
async function assertExtraGuestPhonesAllowed(req, guest, existing, allowed) {
  const primary = guest && guest.phone;
  const extras = guestNumbers(guest).filter((number) => number !== primary);
  if (!extras.length) return;

  const permitted = allowed === undefined ? await multipleGuestPhonesAllowed(req) : allowed;
  if (permitted) return;

  const alreadySaved = new Set(existing ? guestNumbers(existing) : []);
  const added = extras.filter((number) => !alreadySaved.has(number));
  if (!added.length) return;
  throw new HttpError(
    403,
    'Your plan includes one mobile number per invitation. Upgrade the plan to add another number to this guest.'
  );
}

async function assertGuestCapacity(req) {
  const limit = guestLimitFor(req);
  if (!limit) return;
  const users = await store.list(C.users);
  if (users.length >= limit) {
    throw new HttpError(
      403,
      `Your plan allows ${limit} invited numbers. Remove an invite or upgrade the plan to add more.`
    );
  }
}

app.get(
  '/api/admin/guests',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const users = await store.list(C.users);
    const guests = users
      .map(guestRow)
      .sort((a, b) => String(b.addedAt || '').localeCompare(String(a.addedAt || '')) || a.name.localeCompare(b.name));

    res.json({ ok: true, guests, total: guests.length });
  })
);

app.post(
  '/api/admin/guests',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const guest = buildGuest(req.body || {});
    const existingGuest = await store.get(C.users, guest.phone);
    await assertExtraGuestPhonesAllowed(req, guest, existingGuest);
    if (!existingGuest) await assertGuestCapacity(req);
    const { record, created } = await upsertGuest(guest);

    await logEvent('admin', `${created ? 'Added' : 'Updated'} guest ${record.name} (${record.phone})`);

    res.status(created ? 201 : 200).json({ ok: true, guest: record, created });
  })
);

/**
 * Bulk import from the dashboard's spreadsheet reader (CSV, TSV, pasted cells or
 * .xlsx). The browser has already parsed the file, so the rows arrive as JSON -
 * every row is validated again here and a bad row is reported instead of failing
 * the whole batch.
 */
app.post(
  '/api/admin/guests/import',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const rows = req.body && Array.isArray(req.body.rows) ? req.body.rows : null;
    if (!rows) throw new HttpError(400, 'Send the guest rows as { rows: [...] }.');
    if (!rows.length) throw new HttpError(400, 'That sheet had no guest rows in it.');
    if (rows.length > LIMITS.guests) {
      throw new HttpError(400, `That is ${rows.length} rows - import at most ${LIMITS.guests} guests at a time.`);
    }

    const skipped = [];
    const savedRows = [];
    const seen = new Set();
    const guestLimit = guestLimitFor(req);
    const allowExtraPhones = await multipleGuestPhonesAllowed(req);
    let guestCount = guestLimit ? (await store.list(C.users)).length : 0;

    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index] || {};
      const declaredLine = Number.parseInt(row.line, 10);
      const line = Number.isFinite(declaredLine) && declaredLine > 0 ? declaredLine : index + 1;

      let guest;
      try {
        guest = buildGuest({
          name: row.name,
          phone: row.phone,
          countryCode: row.countryCode,
          invitedBy: invitedByFromCell(row.invitedBy),
          seats: row.seats,
          veg: row.veg,
          nonVeg: row.nonVeg,
          phones: row.phones,
        });
      } catch (err) {
        skipped.push({
          line,
          name: shortText(row.name, 80),
          phone: shortText(row.phone, 20),
          reason: err.message || 'That row could not be read.',
        });
        continue;
      }

      // A number may only be on one invite, including the extra ones, so both
      // the sheet itself and the saved guests are checked before anything lands.
      const clash = guestNumbers(guest).find((number) => seen.has(number));
      if (clash) {
        skipped.push({ line, name: guest.name, phone: clash, reason: 'That number appears twice in the sheet' });
        continue;
      }

      const existingGuest = await store.get(C.users, guest.phone);
      try {
        await assertExtraGuestPhonesAllowed(req, guest, existingGuest, allowExtraPhones);
      } catch (err) {
        skipped.push({
          line,
          name: guest.name,
          phone: guest.phone,
          reason: err.message || 'The plan does not allow extra numbers on this invite.',
        });
        continue;
      }

      if (guestLimit && !existingGuest && guestCount >= guestLimit) {
        skipped.push({
          line,
          name: guest.name,
          phone: guest.phone,
          reason: `The plan allows ${guestLimit} invited numbers`,
        });
        continue;
      }

      let savedGuest;
      try {
        savedGuest = await upsertGuest(guest);
      } catch (err) {
        skipped.push({
          line,
          name: guest.name,
          phone: guest.phone,
          reason: err.message || 'That row could not be saved.',
        });
        continue;
      }

      if (savedGuest.created) guestCount += 1;

      guestNumbers(guest).forEach((number) => seen.add(number));
      savedRows.push({ ...savedGuest.record, created: savedGuest.created });
    }

    const added = savedRows.filter((row) => row.created).length;
    const updated = savedRows.length - added;

    if (savedRows.length) {
      await logEvent(
        'admin',
        `Imported guests from a spreadsheet: ${added} new, ${updated} updated${
          skipped.length ? `, ${skipped.length} skipped` : ''
        }`
      );
    }

    res.json({ ok: true, added, updated, total: savedRows.length, skipped, guests: savedRows });
  })
);

app.delete(
  '/api/admin/guests/:phone',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const phone = normalizePhone(req.params.phone);
    if (!phone) throw new HttpError(400, 'Invalid phone number.');

    const existing = await store.get(C.users, phone);
    if (!existing) throw new HttpError(404, 'That guest is not on the list.');

    // Every number the invite answered to loses its index row and any open code.
    const numbers = guestNumbers(existing);
    await store.delete(C.users, phone);
    for (const number of numbers) {
      await store.delete(C.otp, number);
      if (number !== phone) await store.delete(C.guestPhones, number);
    }

    // A removed guest must not keep a working share link behind them.
    const revokedShares = await revokeInviteShares(phone, 'guest-removed');
    await logEvent('admin', `Removed guest ${existing.name} (${phone})`, {
      shareLinksRevoked: revokedShares.length || undefined,
      alsoRemoved: numbers.filter((number) => number !== phone).join(', ') || undefined,
    });

    res.json({ ok: true, removed: phone, numbers, shareLinksRevoked: revokedShares.length });
  })
);

/* ------------------------------ shared invites ----------------------------- */

app.get(
  '/api/admin/shares',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const config = mergeConfig(await store.get(C.config, 'main'));
    const links = await store.list(C.shares);

    const rows = links
      .map((link) => shareLinkView(req, link, config))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

    res.json({
      ok: true,
      settings: shareSettings(config),
      links: rows,
      total: rows.length,
      active: rows.filter((row) => row.status === 'active').length,
      views: rows.reduce((total, row) => total + row.views, 0),
    });
  })
);

/** The dashboard's "how many times may a link be passed on / how long" trio. */
app.post(
  '/api/admin/shares/settings',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const stored = (await store.get(C.config, 'main')) || {};
    const current = shareSettings(mergeConfig(stored));
    const next = shareSettings({
      share: {
        enabled: hasOwn(body, 'enabled') ? Boolean(body.enabled) : current.enabled,
        maxReshares: hasOwn(body, 'maxReshares') ? body.maxReshares : current.maxReshares,
        ttlDays: hasOwn(body, 'ttlDays') ? body.ttlDays : current.ttlDays,
      },
    });

    // Written straight onto the stored config so the content tab's own save (which
    // never sends a `share` key) cannot quietly reset these three numbers.
    await store.set(C.config, 'main', { ...stored, share: next, updatedAt: nowIso() });
    await logEvent('admin', 'Share link settings updated', next);
    res.json({ ok: true, settings: next });
  })
);

app.delete(
  '/api/admin/shares/:token',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const token = String((req.params && req.params.token) || '').trim();
    if (!SHARE_TOKEN_RE.test(token)) throw new HttpError(400, 'That share link does not look right.');
    const doc = await store.get(C.shares, token);
    if (!doc) throw new HttpError(404, 'That share link does not exist any more.');

    const revoked = await revokeShareBranch(token, 'admin');
    await logEvent('admin', `Revoked ${revoked.length} share link${revoked.length === 1 ? '' : 's'}`, { token });
    res.json({ ok: true, revoked: revoked.length });
  })
);

app.post(
  '/api/admin/shares/revoke-all',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const links = await store.list(C.shares);
    const stamp = nowIso();
    let revoked = 0;
    for (const link of links) {
      if (link.revokedAt) continue;
      await store.update(C.shares, link.id, { revokedAt: stamp, revokedBy: 'admin' });
      revoked += 1;
    }
    await logEvent('admin', `Switched every share link off (${revoked})`);
    res.json({ ok: true, revoked });
  })
);

/* ----------------------------------- RSVPs -------------------------------- */

app.get(
  '/api/admin/rsvps',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const [rsvps, users, storedConfig] = await Promise.all([
      store.list(C.rsvps),
      store.list(C.users),
      store.get(C.config, 'main'),
    ]);
    const nameByPhone = new Map(users.map((user) => [user.id, user.name]));
    const config = mergeConfig(storedConfig);

    const rows = rsvps
      .map((rsvp) => ({
        phone: rsvp.phone || rsvp.id,
        name: rsvp.name || nameByPhone.get(rsvp.id) || 'Guest',
        invitedBy: rsvp.invitedBy || 'all',
        attending: Boolean(rsvp.attending),
        guests: asInt(rsvp.guests, 0),
        veg: asInt(rsvp.veg, 0),
        nonVeg: asInt(rsvp.nonVeg, 0),
        nonVegPreference: rsvp.nonVegPreference || 'none',
        menuChoices: Array.isArray(rsvp.menuChoices) ? rsvp.menuChoices : [],
        note: typeof rsvp.note === 'string' ? rsvp.note : '',
        updatedAt: rsvp.updatedAt || null,
      }))
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));

    const summary = {
      responses: rows.length,
      attending: 0,
      notAttending: 0,
      totalGuests: 0,
      veg: 0,
      nonVeg: 0,
      prefChicken: 0,
      prefMutton: 0,
      prefBoth: 0,
      notes: 0,
      prefCounts: {},
      menuCounts: {},
    };

    for (const row of rows) {
      if (!row.attending) {
        summary.notAttending += 1;
        continue;
      }
      summary.attending += 1;
      summary.totalGuests += row.guests;
      summary.veg += row.veg;
      summary.nonVeg += row.nonVeg;
      if (row.note) summary.notes += 1;

      if (row.nonVegPreference && row.nonVegPreference !== 'none') {
        summary.prefCounts[row.nonVegPreference] = (summary.prefCounts[row.nonVegPreference] || 0) + 1;
      }
      row.menuChoices.forEach((value) => {
        summary.menuCounts[value] = (summary.menuCounts[value] || 0) + 1;
      });
    }

    summary.prefChicken = summary.prefCounts.chicken || 0;
    summary.prefMutton = summary.prefCounts.mutton || 0;
    summary.prefBoth = summary.prefCounts.both || 0;

    res.json({ ok: true, rows, summary, rsvp: config.rsvp });
  })
);

/* ----------------------------------- gifts -------------------------------- */

app.get(
  '/api/admin/gifts',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const [gifts, claimDocs] = await Promise.all([store.list(C.gifts), store.list(C.claims)]);

    const rows = gifts
      .map((gift) => {
        const view = giftView(gift, {});
        const claimCount = claimDocs.reduce(
          (total, doc) => total + (asInt(doc.claims && doc.claims[gift.id], 0) > 0 ? 1 : 0),
          0
        );
        return { ...view, claimCount, createdAt: gift.createdAt || null, updatedAt: gift.updatedAt || null };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    const summary = {
      total: rows.length,
      wanted: rows.reduce((total, row) => total + row.totalWanted, 0),
      claimed: rows.reduce((total, row) => total + row.claimed, 0),
      fullyClaimed: rows.filter((row) => row.remaining === 0).length,
    };

    res.json({ ok: true, gifts: rows, summary });
  })
);

app.post(
  '/api/admin/gifts',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const id = shortText(body.id, 80);
    const name = shortText(body.name, 100);
    if (!name) throw new HttpError(400, 'Gift name is required.');

    const requestedKids = Array.isArray(body.forKids) ? body.forKids : body.forKids ? [body.forKids] : [];
    const forKids = [...new Set(requestedKids.map((kid) => String(kid).toLowerCase()).filter((kid) => KID_IDS.includes(kid)))];
    if (!forKids.length) throw new HttpError(400, 'Pick at least one child for this gift.');

    const totalWanted = clamp(asInt(body.totalWanted, 1), 1, 50);
    const existing = id ? await store.get(C.gifts, id) : null;
    const claimed = Math.min(asInt(existing && existing.claimed, 0), totalWanted);

    const doc = {
      name,
      emoji: shortText(body.emoji, 8) || '🎁',
      desc: shortText(body.desc, 240),
      forKids,
      totalWanted,
      claimed,
      // Editing a marketplace-sourced wishlist item must not sever its link to
      // the product card / "buy this gift" button on the invitation.
      ...(existing && existing.productId
        ? {
            productId: existing.productId,
            vendorId: existing.vendorId || '',
            vendorName: existing.vendorName || '',
            price: existing.price,
            image: existing.image || '',
            source: existing.source || 'marketplace',
            returnGiftEligible: Boolean(existing.returnGiftEligible),
          }
        : {}),
      createdAt: (existing && existing.createdAt) || nowIso(),
      updatedAt: nowIso(),
    };

    const giftId = existing ? existing.id : `${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
    await store.set(C.gifts, giftId, doc);
    await logEvent('admin', `${existing ? 'Updated' : 'Added'} gift "${name}"`);

    res.status(existing ? 200 : 201).json({ ok: true, gift: { id: giftId, ...doc } });
  })
);

app.delete(
  '/api/admin/gifts/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const giftId = String(req.params.id || '').trim();
    const gift = await store.get(C.gifts, giftId);
    if (!gift) throw new HttpError(404, 'That gift does not exist.');

    await store.delete(C.gifts, giftId);

    // Drop the deleted gift from every guest's claim list.
    const claims = await store.list(C.claims);
    await Promise.all(
      claims
        .filter((doc) => doc.claims && Object.prototype.hasOwnProperty.call(doc.claims, giftId))
        .map(async (doc) => {
          const nextClaims = { ...doc.claims };
          delete nextClaims[giftId];
          await store.set(C.claims, doc.id, { phone: doc.phone || doc.id, claims: nextClaims });
        })
    );

    await logEvent('admin', `Deleted gift "${gift.name}"`);
    res.json({ ok: true, removed: giftId });
  })
);

/* ----------------------------------- media -------------------------------- */

app.get(
  '/api/admin/media',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const media = await store.list(C.media);
    const docs = media.filter((item) => item && item.url);
    const { media: expanded, errors } = await expandMedia(docs, { withErrors: true });
    // Folder rows stay in the list (the dashboard shows them as the source) and are
    // followed by the files they contain, so the host can see what came from where.
    const sources = docs.filter((item) => String(item.type || '') === 'folder');
    const files = expanded.filter((item) => String(item.type || '') !== 'folder');

    res.json({ ok: true, media: [...sortMedia(sources), ...sortMedia(files)], folderErrors: errors });
  })
);

app.post(
  '/api/admin/media',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const id = shortText(body.id, 80);
    const kidId = String(body.kidId || '').toLowerCase();
    const type = String(body.type || 'photo').toLowerCase();
    const url = safeUrl(body.url, 500);

    if (!KID_IDS.includes(kidId)) throw new HttpError(400, `kidId must be one of ${KID_IDS.join(', ')}.`);
    if (!['photo', 'video', 'folder'].includes(type)) {
      throw new HttpError(400, 'type must be "photo", "video" or "folder".');
    }
    if (!url) throw new HttpError(400, 'A media URL is required (use /assets/photos/... or a full https URL).');

    if (type === 'folder' && !drive.folderIdFrom(url)) {
      throw new HttpError(400, 'That is not a Google Drive folder link (.../drive/folders/<id>).');
    }

    const doc = {
      kidId,
      type,
      url,
      driveId: type === 'folder' ? drive.folderIdFrom(url) : '',
      caption: shortText(body.caption, 160),
      order: clamp(asInt(body.order, 0), 0, 999),
      updatedAt: nowIso(),
    };
    if (!doc.driveId) delete doc.driveId;

    const mediaId = id || `${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
    await store.set(C.media, mediaId, doc);
    await logEvent('admin', `Saved media for ${kidId}`, { mediaId, type });

    res.status(id ? 200 : 201).json({ ok: true, media: { id: mediaId, ...doc } });
  })
);

app.delete(
  '/api/admin/media/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const mediaId = String(req.params.id || '').trim();
    const existing = await store.get(C.media, mediaId);
    if (!existing) throw new HttpError(404, 'That media item does not exist.');

    await store.delete(C.media, mediaId);
    await logEvent('admin', `Deleted media ${mediaId}`, { kidId: existing.kidId });
    res.json({ ok: true, removed: mediaId });
  })
);

/* --------------------------- settings & diagnostics ------------------------ */

app.post(
  '/api/admin/password',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const newPassword = String(body.newPassword || body.password || '');
    if (newPassword.length < 6) throw new HttpError(400, 'Use at least 6 characters for the new password.');

    const security = (await store.get(C.config, 'security')) || {};
    const next = { ...security, passwordHash: hashPassword(newPassword), updatedAt: nowIso() };
    delete next.password;

    await store.set(C.config, 'security', next);
    await logEvent('security', 'Admin password changed', { ip: req.ip });

    res.json({ ok: true, message: 'Password updated. Use the new password next time you sign in.' });
  })
);

/* ------------------------------ parent dashboard --------------------------- */

/** Every non-legacy site is a one-child site (the old site keeps all three). */
function isSingleChildTenant(tenant) {
  return Boolean(tenant && tenant.slug !== DEFAULT_TENANT_ID && tenant.singleChild !== false);
}

function tenantSitePath(tenant) {
  if (!tenant || !tenant.slug) return '';
  return `/${encodeURIComponent(tenant.slug)}`;
}

function dashboardSiteUrl(req, tenant) {
  return `${publicBaseUrl(req)}${tenantSitePath(tenant)}`;
}

/**
 * An unpublished site is still previewable by the owner. The URL carries a
 * short-lived signed token instead of sharing the dashboard password.
 */
function dashboardPreviewUrl(req, tenant) {
  const token = signToken({ role: 'preview', tid: tenant.slug }, 2 * 60 * 60);
  return `${dashboardSiteUrl(req, tenant)}?preview=${encodeURIComponent(token)}`;
}

function isPreviewAllowed(req, tenant) {
  const raw = String((req.query && req.query.preview) || '');
  if (!raw) return false;
  const payload = verifyToken(raw);
  return Boolean(payload && payload.role === 'preview' && String(payload.tid || '') === String(tenant.slug));
}

/**
 * The five basics the parent edits. Tenant fields win; the legacy config is only
 * a fallback so a migrated site opens with its current content pre-filled.
 */
/** Task 14E: every child a site celebrates, in the order they were entered. */
function tenantKidsView(tenant) {
  const rows = Array.isArray(tenant && tenant.kids) ? tenant.kids : [];
  const kids = rows
    .map((kid, index) => ({
      id: shortText(kid.id, 40) || `kid-${index + 1}`,
      name: shortText(kid.name, 60),
      age: asInt(kid.age !== undefined ? kid.age : kid.turningAge, 0) || null,
      turningAge: asInt(kid.turningAge !== undefined ? kid.turningAge : kid.age, 0) || null,
      dateOfBirth: shortText(kid.dateOfBirth, 30),
      partyDate: shortText(kid.partyDate, 64),
    }))
    .filter((kid) => kid.name);
  if (kids.length) return kids;

  // A tenant provisioned before Task 14E only carries `child`.
  const child = (tenant && tenant.child) || {};
  const name = shortText(child.name, 60);
  if (!name) return [];
  const turning = asInt(child.turning, 0) || null;
  return [
    {
      id: 'kid-1',
      name,
      age: turning,
      turningAge: turning,
      dateOfBirth: shortText(child.birthday, 30),
      partyDate: '',
    },
  ];
}

function tenantDetailsView(tenant, config) {
  const child = tenant.child && typeof tenant.child === 'object' ? tenant.child : {};
  const event = tenant.event && typeof tenant.event === 'object' ? tenant.event : {};
  const kid = (config.kids && config.kids.shivani) || {};
  const venue = config.venue || {};

  const turning = asInt(child.turning !== undefined ? child.turning : kid.turning, 0);

  return {
    childName: shortText(child.name, 60) || shortText(kid.name, 40) || shortText(config.brandName, 60),
    turningAge: turning > 0 ? clamp(turning, 1, 99) : null,
    // Task 14E: the dashboard lists every child, not just the first.
    kids: tenantKidsView(tenant),
    partyDate: shortText(event.partyDate, 64) || shortText(config.partyDate, 64),
    eventDescription: shortText(event.description, 600) || shortText(config.heroSubtitle, 600),
    venueName: shortText(event.venueName, 120) || shortText(venue.name, 120),
    venueAddress: shortText(event.venueAddress, 240) || shortText(venue.address, 240),
    mapLink: shortText(event.mapLink, 600) || shortText(venue.mapLink, 600),
  };
}

/** Folder the parent linked (the same source powers photos and clips). */
function dashboardDriveView(config) {
  const photos = Array.isArray(config.photoFolders) ? config.photoFolders : [];
  const videos = Array.isArray(config.videoFolders) ? config.videoFolders : [];
  const source = photos[0] || videos[0] || null;
  if (!source || !source.folderId) return { folderId: '', url: '', title: '' };
  return {
    folderId: source.folderId,
    url: source.url || driveFolderUrl(source.folderId),
    title: shortText(source.title, 120),
  };
}

/* --------------------------- Drive media (dashboard) ---------------------- */

const MEDIA_FOLDER_URL = /^https:\/\/drive\.google\.com\/drive\/folders\/[\w-]+/i;
const MEDIA_FILE_URL = /^https:\/\/drive\.google\.com\/file\/d\/[\w-]+/i;
const MEDIA_FOLDER_ERROR =
  "We couldn't access that folder. Make sure it's shared as 'Anyone with the link can view' and try again.";
const MEDIA_FOLDER_FORMAT_ERROR = "That doesn't look like a Google Drive folder link";
const MEDIA_VIDEO_ERROR = "That video won't play. Check that it's shared publicly.";
const MEDIA_EMPTY_ERROR = 'This folder has no photos or videos. Add some and try again.';

function mediaFolderIdFromUrl(value) {
  const raw = shortText(value, 600);
  const match = raw.match(MEDIA_FOLDER_URL);
  if (!match) return '';
  const id = String(match[0].split('/').pop() || '').trim();
  return /^[\w-]+$/.test(id) ? id : '';
}

function mediaFileIdFromUrl(value) {
  const raw = shortText(value, 800);
  const match = raw.match(MEDIA_FILE_URL);
  if (!match) return '';
  const parts = String(match[0]).split('/');
  const id = String(parts[parts.length - 1] || '').trim();
  return /^[\w-]+$/.test(id) ? id : '';
}

function mediaTitleFromName(name) {
  return shortText(
    String(name || '')
      .replace(/\.[a-z0-9]{2,5}$/i, '')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
    100
  );
}

function isPhotoMedia(file) {
  return Boolean(file && (file.kind === 'photo' || file.kind === 'gif'));
}

function mediaItemView(file) {
  const id = String((file && file.id) || '').trim();
  if (!id) return null;
  return {
    id,
    driveId: id,
    url: String((file && file.url) || `https://drive.google.com/file/d/${id}/view`),
    title: mediaTitleFromName(file && file.name),
    kind: file && file.kind ? file.kind : 'photo',
  };
}

function mediaThumbnailUrl(id) {
  return id ? `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w640` : '';
}

/**
 * One Drive folder page is enough for both the preview and the guest site. The
 * dashboard asks for up to 500 entries so it can report a useful total, while
 * the public page only ever keeps the first 20.
 */
function mediaPreviewFromFolder(folder) {
  const files = Array.isArray(folder && folder.files) ? folder.files : [];
  const photos = files.filter(isPhotoMedia);
  const videos = files.filter((file) => file && file.kind === 'video');
  const thumbnails = files
    .filter((file) => file && (isPhotoMedia(file) || file.kind === 'video'))
    .slice(0, 5)
    .map((file) => mediaThumbnailUrl(file.id))
    .filter(Boolean);
  const shownCount = Math.min(files.length, 50);

  return {
    photoCount: photos.length,
    videoCount: videos.length,
    thumbnails,
    totalCount: files.length,
    shownCount,
    truncated: Boolean(folder && folder.truncated) || files.length > 50,
    folderTitle: shortText(folder && folder.name, 120),
  };
}

/**
 * Reads the photo and video folders (which may be the same folder) and combines
 * them into the preview shape the dashboard already understands.
 */
async function mediaPreviewFromFolders({ photoFolderId = '', videoFolderId = '' } = {}, limit = 500) {
  const targets = [
    { role: 'photo', id: String(photoFolderId || '') },
    { role: 'video', id: String(videoFolderId || '') },
  ].filter((target) => target.id);
  const preview = {
    photoCount: 0,
    videoCount: 0,
    thumbnails: [],
    totalCount: 0,
    shownCount: 0,
    truncated: false,
    folderTitle: '',
    photoFolderTitle: '',
    videoFolderTitle: '',
    error: '',
  };
  if (!targets.length) return preview;

  const listings = new Map();
  for (const target of targets) {
    if (listings.has(target.id)) continue;
    try {
      listings.set(target.id, { folder: await listMediaFolder(target.id, limit) });
    } catch (err) {
      listings.set(target.id, { error: err });
    }
  }

  const seenThumbs = new Set();
  const countedFolders = new Set();
  targets.forEach((target) => {
    const listing = listings.get(target.id);
    if (!listing || listing.error) {
      preview.error = MEDIA_FOLDER_ERROR;
      return;
    }
    const files = Array.isArray(listing.folder.files) ? listing.folder.files : [];
    const title = shortText(listing.folder.name, 120);
    if (target.role === 'photo') {
      preview.photoCount += files.filter(isPhotoMedia).length;
      preview.photoFolderTitle = title;
    } else {
      preview.videoCount += files.filter((file) => file && file.kind === 'video').length;
      preview.videoFolderTitle = title;
    }
    if (!countedFolders.has(target.id)) {
      countedFolders.add(target.id);
      preview.totalCount += files.length;
      preview.shownCount += Math.min(files.length, 50);
      preview.truncated = preview.truncated || Boolean(listing.folder.truncated) || files.length > 50;
    }

    files
      .filter(
        (file) =>
          file &&
          (target.role === 'photo' ? isPhotoMedia(file) : file.kind === 'video') &&
          mediaThumbnailUrl(file.id)
      )
      .slice(0, 5)
      .forEach((file) => {
        if (seenThumbs.has(file.id)) return;
        seenThumbs.add(file.id);
        preview.thumbnails.push(mediaThumbnailUrl(file.id));
      });
  });

  preview.thumbnails = preview.thumbnails.slice(0, 8);
  preview.folderTitle =
    preview.photoFolderTitle && preview.videoFolderTitle && preview.photoFolderTitle !== preview.videoFolderTitle
      ? `${preview.photoFolderTitle} · ${preview.videoFolderTitle}`
      : preview.photoFolderTitle || preview.videoFolderTitle;
  if (!preview.photoFolderTitle) preview.photoFolderTitle = preview.folderTitle;
  if (!preview.videoFolderTitle) preview.videoFolderTitle = videoFolderId ? preview.folderTitle : '';
  return preview;
}

function mediaPreviewWarning(preview) {
  if (!preview) return '';
  if (!preview.photoCount && !preview.videoCount) return MEDIA_EMPTY_ERROR;
  if (!preview.photoCount && preview.videoCount) {
    return `${preview.videoCount} video${preview.videoCount === 1 ? '' : 's'} found. Photos will show as placeholders.`;
  }
  return '';
}

async function listMediaFolder(folderId, limit) {
  const wanted = Number(limit) > 0 ? Math.min(Math.trunc(Number(limit)), 500) : 500;
  drive.clearFolderCache(folderId);
  return drive.listFolder(folderId, { limit: wanted, depth: 2 });
}

async function verifyDriveIntroVideo(fileId) {
  const url = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download`;
  let response;
  try {
    response = await fetch(url, {
      headers: {
        range: 'bytes=0-0',
        'user-agent': 'Mozilla/5.0 (compatible; LittleMunchkins/1.0; +https://littlemunchkins.in)',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(9000),
    });
  } catch {
    // A network hiccup is not proof that the link is broken. The public player
    // still gets its chance; only a clear Drive refusal blocks the save.
    return { ok: true, checked: false };
  }

  const type = String(response.headers.get('content-type') || '').toLowerCase();
  const status = response.status;
  try {
    if (response.body) await response.body.cancel();
  } catch {
    /* the body may already be consumed */
  }

  if (status === 401 || status === 403 || status === 404 || /text\/html/.test(type)) {
    return { ok: false, checked: true };
  }
  return { ok: true, checked: true };
}

/** One stored Drive folder, normalised for the dashboard and guest page. */
function mediaFolderView(value, idValue) {
  const folder = shortText(value, 600);
  const folderId = mediaFolderIdFromUrl(folder) || String(idValue || '').trim().replace(/[^\w-]/g, '');
  return {
    folderId,
    url: folderId ? folder || driveFolderUrl(folderId) : '',
  };
}

/** The stored Drive settings, with a migrated site's legacy folder as fallback. */
function tenantMediaView(tenant, config) {
  const stored = tenant && tenant.media && typeof tenant.media === 'object' ? tenant.media : {};
  let photo = mediaFolderView(stored.photoFolder || stored.driveFolder, stored.photoFolderId || stored.driveFolderId);
  let video = mediaFolderView(stored.videoFolder || stored.driveVideoFolder, stored.videoFolderId || stored.driveVideoFolderId);
  let lastVerified = shortText(stored.lastVerified, 64);
  let legacy = false;

  // A site linked before separate folders existed keeps working: its one folder
  // becomes both the photo and video source until the host changes it.
  if (!photo.folderId && !video.folderId) {
    const oldDrive = dashboardDriveView(config || {});
    if (oldDrive.folderId) {
      photo = { folderId: oldDrive.folderId, url: oldDrive.url || driveFolderUrl(oldDrive.folderId) };
      video = { ...photo };
      lastVerified = '';
      legacy = true;
    }
  } else {
    if (!photo.folderId && video.folderId) photo = { folderId: '', url: '' };
    if (!video.folderId && photo.folderId) video = { ...photo };
  }

  const introVideo = shortText(stored.introVideo, 800);
  const uploads = tenantUploads(tenant);
  const primary = photo.folderId ? photo : video;
  return {
    configured: Boolean(photo.folderId || video.folderId || uploads.length),
    photoFolder: photo.url,
    photoFolderId: photo.folderId,
    videoFolder: video.url,
    videoFolderId: video.folderId,
    // Backwards-compatible aliases used by older dashboard code and tests.
    driveFolder: primary.url,
    driveFolderId: primary.folderId,
    introVideo,
    uploads: uploads.map((row) => onboarding.uploadView(row)),
    uploadCount: uploads.length,
    lastVerified: lastVerified || null,
    legacy,
  };
}

function dashboardGlobalThemes(tenant, config) {
  const themes = config && config.themes && typeof config.themes === 'object' ? config.themes : {};
  const planId = shortText(tenant && tenant.planId, 60).toLowerCase();
  const plan = (config && Array.isArray(config.plans) ? config.plans : []).find((row) => row.id === planId);
  // The legacy reference site predates plans and has always seen the full
  // catalogue. A real plan gates premium themes, including generated ones.
  const premiumAllowed = !plan || plan.premiumThemes === true;
  const currentTheme = tenantThemeId(tenant);
  return Object.entries(themes)
    .filter(([id, row]) => {
      if (!row || typeof row !== 'object') return false;
      if (!/^ai-[a-z0-9][a-z0-9-]{0,62}$/.test(id)) return false;
      if (themeDeleted(row) || !themeStylesheetExists(id)) return false;
      if (id !== currentTheme && row.status === 'hidden') return false;
      if (id !== currentTheme && row.tier === 'premium' && !premiumAllowed) return false;
      return true;
    })
    .map(([id, row]) => {
      const colors = row.colors && typeof row.colors === 'object' ? row.colors : {};
      return {
        id,
        name: shortText(row.name, 80) || id.replace(/-/g, ' '),
        description: shortText(row.description, 240),
        category: shortText(row.category, 40) || 'AI generated',
        tags: Array.isArray(row.tags) ? row.tags.slice(0, 8) : [],
        tier: row.tier === 'free' ? 'free' : 'premium',
        palette: {
          primary: colors.primary || '',
          secondary: colors.secondary || '',
          accent: colors.accent || colors.secondary || '',
          background: colors.background || '',
          text: colors.text || '',
        },
        fonts: row.fonts && typeof row.fonts === 'object' ? row.fonts : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Sale-pricing fields every public plan response shares. */
function planPricingFields(plan) {
  const offer = planOffer(plan);
  return {
    compareAtPrice: offer.compareAtPrice,
    offerLabel: offer.offerLabel,
    savings: offer.savings,
    discountPercent: offer.discountPercent,
  };
}

function dashboardPayload(
  req,
  tenant,
  config,
  users,
  globalThemes = [],
  platformPlans = [],
  platformConfig = null
) {
  const guests = users.map(guestRow);
  const drive = dashboardDriveView(config);
  const availablePlans = (Array.isArray(platformPlans) ? platformPlans : []).filter(
    (row) => row && row.id && row.active !== false
  );
  const dashboardPlan = availablePlans.find(
    (row) => row.id === shortText(tenant.planId, 60).toLowerCase()
  ) || (Array.isArray(config.plans) ? config.plans : []).find(
    (row) => row.id === shortText(tenant.planId, 60).toLowerCase()
  );
  return {
    ok: true,
    tenant: {
      slug: tenant.slug,
      id: tenant.id || tenant.slug,
      url: dashboardSiteUrl(req, tenant),
      previewUrl: dashboardPreviewUrl(req, tenant),
      dashboardUrl: `${publicBaseUrl(req)}/admin`,
      plan: {
        id: tenant.planId || '',
        name: tenant.planName || '',
        price: dashboardPlan ? Number(dashboardPlan.price) || 0 : 0,
        ...planPricingFields(dashboardPlan || {}),
        aiElements: dashboardPlan && dashboardPlan.aiElements ? dashboardPlan.aiElements : {},
        multipleGuestPhones: dashboardPlan ? dashboardPlan.multipleGuestPhones !== false : true,
      },
      status: tenantLiveStatus(tenant),
      expiryDate: tenant.expiryDate || null,
      published: tenant.published !== false,
      singleChild: isSingleChildTenant(tenant),
      editable: tenant.slug !== DEFAULT_TENANT_ID,
      theme: tenantThemeId(tenant),
      details: tenantDetailsView(tenant, config),
    },
    themes: dashboardThemeIds(tenant, platformConfig),
    globalThemes,
    plans: availablePlans.map((plan) => ({
      id: plan.id,
      name: plan.name,
      price: Number(plan.price) || 0,
      ...planPricingFields(plan),
      currency: plan.currency || 'INR',
      durationDays: Number(plan.durationDays) || 30,
      maxGuests: Number(plan.maxGuests) || null,
    })),
    drive,
    media: tenantMediaView(tenant, config),
    guests: {
      total: guests.length,
      invited: guests.filter((row) => row.status === 'invited').length,
      pending: guests.filter((row) => row.status === 'pending').length,
      limit: guestLimitFor(req) || null,
      rows: guests,
    },
  };
}

function normalizeGoogleMapsLink(value) {
  const raw = shortText(value, 600);
  if (!raw) return '';
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new HttpError(400, 'The Google Maps link must be a full URL starting with https://.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new HttpError(400, 'The Google Maps link must start with https://.');
  }
  const host = parsed.hostname.toLowerCase();
  const ok =
    host === 'maps.app.goo.gl' ||
    host === 'goo.gl' ||
    host === 'maps.google.com' ||
    /^(www\.|maps\.)?google\.[a-z.]{2,}$/.test(host);
  if (!ok) {
    throw new HttpError(400, 'Paste a Google Maps link (maps.app.goo.gl, goo.gl/maps or google.com/maps).');
  }
  return parsed.toString();
}

function normalizePartyDate(value) {
  const raw = shortText(value, 64);
  if (!raw) throw new HttpError(400, 'Pick the party date and time.');
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime())) throw new HttpError(400, 'That party date is not a real date.');
  return date.toISOString();
}

function normalizeTenantDetails(body) {
  const raw = body && typeof body === 'object' ? body : {};
  const childName = shortText(raw.childName, 60);
  if (!childName) throw new HttpError(400, "Enter the birthday child's name.");

  const venueName = shortText(raw.venueName, 120);
  if (!venueName) throw new HttpError(400, 'Enter the venue name.');

  const venueAddress = shortText(raw.venueAddress, 240);
  if (!venueAddress) throw new HttpError(400, 'Enter the venue address.');

  const rawTurning =
    raw.turningAge === undefined || raw.turningAge === null || raw.turningAge === '' ? null : Number(raw.turningAge);
  const turningAge = rawTurning === null ? null : Math.trunc(rawTurning);
  if (turningAge !== null && (!Number.isFinite(turningAge) || turningAge < 1 || turningAge > 99)) {
    throw new HttpError(400, 'Turning age must be a number between 1 and 99.');
  }

  return {
    childName,
    turningAge,
    partyDate: normalizePartyDate(raw.partyDate),
    eventDescription: shortText(raw.eventDescription, 600),
    venueName,
    venueAddress,
    mapLink: normalizeGoogleMapsLink(raw.mapLink),
  };
}

async function saveTenantDocument(tenant, patch) {
  const next = { ...tenant, ...patch, updatedAt: nowIso() };
  await baseStore.set(C.tenants, tenant.slug, next);
  invalidateTenantCache(tenant.slug);
  return next;
}

/* All parent-dashboard routes are scoped to the tenant the password belongs to. */

app.get(
  '/api/dashboard/tenant',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const [stored, users] = await Promise.all([store.get(C.config, 'main'), store.list(C.users)]);
    const config = mergeConfig(stored);
    const platformConfig = await platform.get(true);
    res.json(
      dashboardPayload(
        req,
        req.tenant,
        config,
        users,
        dashboardGlobalThemes(req.tenant, platformConfig),
        platformConfig.plans,
        platformConfig
      )
    );
  })
);

app.put(
  '/api/dashboard/details',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const tenant = req.tenant;
    if (tenant.slug === DEFAULT_TENANT_ID) {
      throw new HttpError(403, 'The legacy multi-child site is edited from /admin, not the parent dashboard.');
    }

    const details = normalizeTenantDetails(req.body);
    const stored = (await store.get(C.config, 'main')) || {};
    const base = mergeConfig(stored);

    // Keep the visitor config in step with the tenant document so /api/config,
    // shared invites and the admin preview all show the same thing.
    const kids = { ...(base.kids || {}) };
    kids.shivani = { ...(kids.shivani || {}), name: details.childName };
    if (details.turningAge) kids.shivani.turning = details.turningAge;
    else delete kids.shivani.turning;

    const heroTitle = details.turningAge
      ? `${details.childName} is turning ${details.turningAge}!`
      : `${details.childName}'s birthday`;

    const nextConfig = sanitizeConfig(
      {
        heroTitle,
        heroSubtitle: details.eventDescription || `Join us for ${details.childName}'s birthday party.`,
        brandName: details.childName,
        partyDate: details.partyDate,
        venue: {
          name: details.venueName,
          address: details.venueAddress,
          mapQuery: `${details.venueName}, ${details.venueAddress}`,
          mapLink: details.mapLink,
        },
        kids,
        sections: { journey: false },
      },
      stored
    );
    await store.set(C.config, 'main', nextConfig);

    const updated = await saveTenantDocument(tenant, {
      child: { ...(tenant.child || {}), name: details.childName, turning: details.turningAge || null },
      event: {
        description: details.eventDescription,
        partyDate: details.partyDate,
        venueName: details.venueName,
        venueAddress: details.venueAddress,
        mapLink: details.mapLink,
      },
      singleChild: true,
    });

    await logEvent('admin', 'Parent dashboard updated the child & event details');

    const users = await store.list(C.users);
    const platformConfig = await platform.get(true);
    res.json({
      ...dashboardPayload(
        req,
        updated,
        mergeConfig(nextConfig),
        users,
        dashboardGlobalThemes(updated, platformConfig),
        platformConfig.plans,
        platformConfig
      ),
      message: 'Details saved — your invitation is up to date.',
    });
  })
);

app.put(
  '/api/dashboard/drive',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const rawUrl = shortText((req.body || {}).url, 600);
    if (!rawUrl) throw new HttpError(400, 'Paste the link to a Google Drive folder.');

    const folderId = drive.folderIdFrom(rawUrl);
    if (!folderId) {
      throw new HttpError(400, 'That is not a Google Drive folder link. Open the folder, click Share and copy the link.');
    }

    // Format is not enough: a private folder looks fine in the link but makes an
    // empty gallery. Listing it now turns that into a useful error message.
    let folder;
    try {
      folder = await drive.listFolder(folderId);
    } catch (err) {
      throw new HttpError(400, err.message || 'Google Drive would not open that folder. Share it as “Anyone with the link”.');
    }

    const photos = folder.files.filter((file) => file.kind === 'photo' || file.kind === 'gif').length;
    const videos = folder.files.filter((file) => file.kind === 'video').length;
    if (!photos && !videos) {
      throw new HttpError(400, 'That Drive folder has no photos or videos in it. Add some (or open a subfolder) and paste its link.');
    }

    const source = {
      folderId,
      url: driveFolderUrl(folderId),
      title: shortText(folder.name, 120) || 'Party photos',
    };
    const stored = (await store.get(C.config, 'main')) || {};
    await store.set(C.config, 'main', {
      ...stored,
      photoFolders: [source],
      videoFolders: [source],
      updatedAt: nowIso(),
    });

    await logEvent('admin', `Parent dashboard linked Drive folder ${folderId}`);

    res.json({
      ok: true,
      message: `Folder linked — ${photos} photo${photos === 1 ? '' : 's'} and ${videos} clip${videos === 1 ? '' : 's'} found.`,
      drive: source,
      counts: { photos, videos },
    });
  })
);

/* ------------------------------ media library ----------------------------- */

app.get(
  '/api/dashboard/media',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const stored = (await store.get(C.config, 'main')) || {};
    const media = tenantMediaView(req.tenant, mergeConfig(stored));

    if (!media.photoFolderId && !media.videoFolderId) {
      return res.json({ ok: true, media, preview: null });
    }

    const preview = await mediaPreviewFromFolders(
      { photoFolderId: media.photoFolderId, videoFolderId: media.videoFolderId },
      500
    );
    if (preview.error) {
      console.warn(`[media] dashboard refresh could not read a folder for ${req.tenant.slug}`);
      preview.error = MEDIA_FOLDER_ERROR;
    }

    res.json({ ok: true, media, preview });
  })
);

app.put(
  '/api/dashboard/media',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const tenant = req.tenant;
    if (tenant.slug === DEFAULT_TENANT_ID) {
      throw new HttpError(403, 'The legacy multi-child site is edited from /admin, not the parent dashboard.');
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const testOnly = String((req.query && req.query.test) || '').toLowerCase() === 'true' || body.test === true;
    const rawPhoto = shortText(body.photoFolder || body.driveFolder || body.url, 600);
    const rawVideo = shortText(body.videoFolder || body.driveVideoFolder, 600);
    if (!rawPhoto && !rawVideo) {
      throw new HttpError(400, 'Paste a Google Drive folder link for photos or videos.');
    }

    const photoFolderId = rawPhoto ? mediaFolderIdFromUrl(rawPhoto) : '';
    if (rawPhoto && !photoFolderId) throw new HttpError(400, MEDIA_FOLDER_FORMAT_ERROR);
    const videoFolderId = rawVideo ? mediaFolderIdFromUrl(rawVideo) : '';
    if (rawVideo && !videoFolderId) throw new HttpError(400, MEDIA_FOLDER_FORMAT_ERROR);
    // An older caller (or a host who only pasted one folder) gets the same
    // folder for clips too, exactly as the single-folder dashboard did.
    const effectiveVideoFolderId = videoFolderId || photoFolderId;

    const rawIntro = shortText(body.introVideo, 800);
    const introId = rawIntro ? mediaFileIdFromUrl(rawIntro) : '';
    if (rawIntro && !introId) {
      throw new HttpError(400, "That doesn't look like a Google Drive video link");
    }

    const preview = await mediaPreviewFromFolders(
      { photoFolderId, videoFolderId: effectiveVideoFolderId },
      500
    );
    if (preview.error && !testOnly) throw new HttpError(400, MEDIA_FOLDER_ERROR);
    if (!preview.photoCount && !preview.videoCount && !testOnly) {
      throw new HttpError(400, MEDIA_EMPTY_ERROR);
    }

    if (introId) {
      const video = await verifyDriveIntroVideo(introId);
      if (!video.ok) throw new HttpError(400, MEDIA_VIDEO_ERROR);
    }

    if (testOnly) {
      return res.json({
        ok: true,
        test: true,
        preview,
        warning: preview.error ? MEDIA_FOLDER_ERROR : mediaPreviewWarning(preview),
      });
    }

    const verifiedAt = nowIso();
    const primaryFolderId = photoFolderId || videoFolderId;
    const media = {
      photoFolder: photoFolderId ? driveFolderUrl(photoFolderId) : '',
      photoFolderId,
      videoFolder: effectiveVideoFolderId ? driveFolderUrl(effectiveVideoFolderId) : '',
      videoFolderId: effectiveVideoFolderId,
      // Kept for older pages and existing stored rows.
      driveFolder: primaryFolderId ? driveFolderUrl(primaryFolderId) : '',
      driveFolderId: primaryFolderId,
      introVideo: introId ? `https://drive.google.com/file/d/${introId}/view` : '',
      lastVerified: verifiedAt,
    };
    const updated = await saveTenantDocument(tenant, { media });
    await logEvent(
      'admin',
      `Parent dashboard linked media folders photo=${photoFolderId || 'none'} video=${videoFolderId || 'none'} (${preview.photoCount} photos, ${preview.videoCount} videos)`
    );

    const noun = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
    res.json({
      ok: true,
      media: tenantMediaView(updated, {}),
      preview,
      message: `Media saved — ${noun(preview.photoCount, 'photo')} and ${noun(preview.videoCount, 'video')} found.`,
    });
  })
);

app.delete(
  '/api/dashboard/media',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const tenant = req.tenant;
    if (tenant.slug === DEFAULT_TENANT_ID) {
      throw new HttpError(403, 'The legacy multi-child site is edited from /admin, not the parent dashboard.');
    }

    const previous = tenant.media && typeof tenant.media === 'object' ? tenant.media : {};
    const updated = await saveTenantDocument(tenant, { media: null });

    // A site migrated from the old dashboard may still carry the same link in
    // its visitor config. Removing the media should not leave that ghost behind.
    const stored = (await store.get(C.config, 'main')) || {};
    const nextConfig = { ...stored, photoFolders: [], videoFolders: [], updatedAt: nowIso() };
    if (previous.introVideo && stored.introVideoUrl === previous.introVideo) nextConfig.introVideoUrl = '';
    await store.set(C.config, 'main', nextConfig);

    await logEvent('admin', 'Parent dashboard removed the Drive media');
    res.json({
      ok: true,
      media: tenantMediaView(updated, {}),
      message: 'Media removed — the invitation is back to its default photos.',
    });
  })
);

app.put(
  '/api/dashboard/theme',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const theme = String((req.body || {}).theme || '').trim().toLowerCase();
    const platformConfig = await platform.get(true);
    const globalThemes = dashboardGlobalThemes(req.tenant, platformConfig);
    const currentTheme = tenantThemeId(req.tenant);
    const themeRow = platformConfig.themes && platformConfig.themes[theme];
    const hidden = Boolean(themeRow && themeRow.status === 'hidden');
    const deleted = themeDeleted(themeRow);
    const allowedPreset =
      !deleted &&
      THEME_IDS.includes(theme) &&
      themeStylesheetExists(theme) &&
      (!hidden || theme === currentTheme);
    const allowedGlobal =
      !deleted &&
      (globalThemes.some((row) => row.id === theme) ||
        (theme === currentTheme &&
          AI_THEME_ID_RE.test(theme) &&
          themeStylesheetExists(theme)));
    if (!allowedPreset && !allowedGlobal) {
      throw new HttpError(400, 'Pick one of the available themes.');
    }

    const updated = await saveTenantDocument(req.tenant, { theme });
    await logEvent('admin', `Parent dashboard selected theme ${theme}`);

    res.json({
      ok: true,
      theme: tenantThemeId(updated),
      themes: dashboardThemeIds(updated, platformConfig),
      globalThemes,
      message: 'Theme saved - your invitation has a new look.',
    });
  })
);

app.post(
  '/api/dashboard/guests',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const digits = String(body.phone || '').replace(/\D/g, '');
    if (!digits) throw new HttpError(400, 'Enter the guest’s mobile number.');

    // The quick-add form only asks for a number; a readable placeholder keeps the
    // guest list, the welcome screen and the RSVP table sensible.
    const name = shortText(body.name, 80) || `Guest ${digits.slice(-4)}`;
    const guest = buildGuest({
      ...body,
      name,
      status: normalizeGuestStatus(body.status, 'pending'),
      invitedBy: 'shivani',
    });

    const existingGuest = await store.get(C.users, guest.phone);
    await assertExtraGuestPhonesAllowed(req, guest, existingGuest);
    await assertGuestCapacity(req);
    const { record, created } = await upsertGuest(guest);
    await logEvent('admin', `${created ? 'Added' : 'Updated'} guest ${guest.phone} from the parent dashboard`);

    const users = await store.list(C.users);
    res.status(created ? 201 : 200).json({
      ok: true,
      created,
      guest: guestRow(record),
      guests: {
        total: users.length,
        invited: users.filter((row) => normalizeGuestStatus(row.status, 'invited') === 'invited').length,
        pending: users.filter((row) => normalizeGuestStatus(row.status, 'invited') === 'pending').length,
        limit: guestLimitFor(req) || null,
      },
    });
  })
);

app.put(
  '/api/dashboard/guests/:phone',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const phone = normalizePhone(req.params.phone);
    if (!phone) throw new HttpError(400, 'Invalid phone number.');

    const body = req.body || {};
    const status = normalizeGuestStatus(body.status, '');
    if (!status) throw new HttpError(400, 'Guest status must be "invited" or "pending".');

    const existing = await store.get(C.users, phone);
    if (!existing) throw new HttpError(404, 'That guest is not on the list.');

    await store.update(C.users, phone, { status, updatedAt: nowIso() });
    res.json({ ok: true, guest: guestRow({ ...existing, status }) });
  })
);

app.delete(
  '/api/dashboard/guests/:phone',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const phone = normalizePhone(req.params.phone);
    if (!phone) throw new HttpError(400, 'Invalid phone number.');

    const existing = await store.get(C.users, phone);
    if (!existing) throw new HttpError(404, 'That guest is not on the list.');

    const numbers = guestNumbers(existing);
    await store.delete(C.users, phone);
    for (const number of numbers) {
      await store.delete(C.otp, number);
      if (number !== phone) await store.delete(C.guestPhones, number);
    }

    const revokedShares = await revokeInviteShares(phone, 'guest-removed');
    await logEvent('admin', `Parent dashboard removed guest ${existing.name} (${phone})`, {
      shareLinksRevoked: revokedShares.length || undefined,
    });

    res.json({ ok: true, removed: phone, numbers, shareLinksRevoked: revokedShares.length });
  })
);

app.put(
  '/api/dashboard/publish',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const tenant = req.tenant;
    const current = tenant.published !== false;
    const body = req.body || {};
    const published = typeof body.published === 'boolean' ? body.published : !current;

    if (tenant.slug === DEFAULT_TENANT_ID && !published) {
      throw new HttpError(400, 'The legacy site is always live and cannot be unpublished.');
    }

    const updated = await saveTenantDocument(tenant, { published });
    await logEvent('admin', published ? 'Parent dashboard published the site' : 'Parent dashboard unpublished the site');

    res.json({
      ok: true,
      published,
      url: dashboardSiteUrl(req, updated),
      previewUrl: dashboardPreviewUrl(req, updated),
      message: published
        ? 'Your invitation is live — anyone with the link can visit it.'
        : 'Your invitation is hidden. Use Preview Site to see it until you publish again.',
    });
  })
);

/**
 * A host asks Little Munchkins to change plan or extend the current site. The
 * request becomes a normal support ticket, tagged with the tenant and the plan
 * the host asked for, so Super Admin can apply it from Tenants.
 */
app.post(
  '/api/dashboard/plan-request',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const tenant = req.tenant;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const requestType = String(body.requestType || 'change').toLowerCase() === 'extend' ? 'extend' : 'change';
    const planId = shortText(body.planId, 60).toLowerCase();
    const note = shortText(body.note, 600);
    const platformConfig = await platform.get(true);
    const plan = (platformConfig.plans || []).find((row) => row.id === planId && row.active !== false);
    if (!plan) throw new HttpError(400, 'Choose an available plan from the list.');

    const periods = Math.min(12, Math.max(1, asInt(body.periods, 1)));
    const days = Math.max(1, asInt(plan.durationDays, 30)) * periods;
    const parent = tenant.parent || tenant.owner || tenant.contact || {};
    const name =
      shortText(parent.name, 120) ||
      shortText(tenant.parentName, 120) ||
      shortText(tenant.child && tenant.child.name, 120) ||
      'Birthday host';
    const email =
      shortText(parent.email, 200).toLowerCase() ||
      shortText(tenant.email, 200).toLowerCase() ||
      'support@littlemunchkins.in';
    const phone = shortText(parent.phone, 40) || shortText(tenant.phone, 40);
    const id = `PLAN-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const actionLabel = requestType === 'extend' ? 'extend the site expiry' : 'change the plan';
    const subject =
      requestType === 'extend'
        ? `Plan request · ${tenant.slug} · +${days} days of ${plan.name}`
        : `Plan request · ${tenant.slug} · change to ${plan.name}`;
    const message = [
      `${name} has asked to ${actionLabel} for /${tenant.slug}.`,
      '',
      `Current plan: ${tenant.planName || tenant.planId || 'not set'}`,
      `Current expiry: ${tenant.expiryDate || 'no expiry'}`,
      `Requested plan: ${plan.name} (${plan.id})`,
      requestType === 'extend'
        ? `Requested extension: ${periods} period${periods === 1 ? '' : 's'} · ${days} days`
        : 'Requested change: move this site to the plan above.',
      note ? `Host note: ${note}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const ticket = {
      id,
      name,
      email,
      phone,
      topic: 'Plan change',
      subject,
      message,
      status: 'new',
      priority: 'high',
      tenantSlug: tenant.slug,
      source: 'plan-request',
      planRequest: {
        requestType,
        planId: plan.id,
        planName: plan.name,
        planPrice: Number(plan.price) || 0,
        currency: plan.currency || 'INR',
        durationDays: asInt(plan.durationDays, 30),
        periods,
        days,
        currentPlanId: tenant.planId || '',
        currentPlanName: tenant.planName || '',
        currentExpiry: tenant.expiryDate || null,
        note,
        requestedAt: nowIso(),
      },
      replies: [],
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    await baseStore.set('supportTickets', id, ticket);
    await logEvent('admin', `Parent dashboard requested ${requestType === 'extend' ? 'an expiry extension' : 'a plan change'} for ${tenant.slug}`, {
      reference: id,
      planId: plan.id,
      periods,
    });

    res.status(201).json({
      ok: true,
      reference: id,
      ticket: { id, status: ticket.status, createdAt: ticket.createdAt },
      message: `Request sent to Little Munchkins (reference ${id}). The team will confirm the plan and amount with you.`,
    });
  })
);

/**
 * Top-up purchases. An add-on grants extra days, AI tokens, requests, picture
 * credits or individual AI Elements to one site. The mock payment provider
 * applies the grant immediately so local demos never need a card.
 */
const ADDON_KIND_LABELS = {
  days: 'extra days',
  ai_tokens: 'AI tokens',
  ai_requests: 'AI requests',
  ai_images: 'AI picture credits',
  ai_element: 'AI Elements',
};

async function availableAddonsFor(tenant) {
  const config = await platform.get(true);
  const planId = shortText(tenant && tenant.planId, 60).toLowerCase();
  return (config.addons || []).filter(
    (addon) =>
      addon &&
      addon.active !== false &&
      (!Array.isArray(addon.planIds) || !addon.planIds.length || addon.planIds.includes(planId))
  );
}

async function grantAddon(tenant, addon, source = 'purchase') {
  const now = new Date();
  const storedExpiry = tenant.expiryDate ? new Date(tenant.expiryDate) : null;
  const hasLiveExpiry = Boolean(
    storedExpiry && Number.isFinite(storedExpiry.getTime()) && storedExpiry.getTime() > now.getTime()
  );
  const baseExpiry = hasLiveExpiry ? new Date(storedExpiry.getTime()) : new Date(now.getTime());
  const expiry = new Date(baseExpiry.getTime());
  if (addon.kind === 'days') expiry.setDate(expiry.getDate() + Math.max(1, Number(addon.amount) || 30));
  // Credits follow the site expiry when one exists. A legacy site with no
  // expiry keeps that shape; its top-up credits simply last a year.
  const creditExpiry = hasLiveExpiry
    ? new Date(baseExpiry.getTime())
    : new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);

  const currentCredits =
    tenant.aiCredits && typeof tenant.aiCredits === 'object' ? { ...tenant.aiCredits } : {};
  const credits = {
    ...currentCredits,
    tokens: Math.max(0, Number(currentCredits.tokens) || 0),
    requests: Math.max(0, Number(currentCredits.requests) || 0),
    images: Math.max(0, Number(currentCredits.images) || 0),
    expiresAt: creditExpiry.toISOString(),
  };
  if (addon.kind === 'ai_tokens') credits.tokens += Math.max(1, Number(addon.amount) || 0);
  if (addon.kind === 'ai_requests') credits.requests += Math.max(1, Number(addon.amount) || 0);
  if (addon.kind === 'ai_images') credits.images += Math.max(1, Number(addon.amount) || 0);

  const aiElements =
    tenant.aiElements && typeof tenant.aiElements === 'object' ? { ...tenant.aiElements } : {};
  if (addon.kind === 'ai_element') {
    (addon.elementIds || []).forEach((id) => {
      if (id) aiElements[id] = true;
    });
  }
  const updated = await saveTenantDocument(tenant, {
    ...(addon.kind === 'days' ? { expiryDate: expiry.toISOString() } : {}),
    aiCredits: credits,
    ...(Object.keys(aiElements).length ? { aiElements } : {}),
    lastAddonPurchase: {
      id: addon.id,
      name: addon.name,
      kind: addon.kind,
      amount: Number(addon.amount) || 0,
      source,
      grantedAt: nowIso(),
    },
  });
  await baseStore.set('addonPurchases', `${tenant.slug}_${addon.id}_${Date.now()}`, {
    id: `${tenant.slug}_${addon.id}_${Date.now()}`,
    tenantSlug: tenant.slug,
    addonId: addon.id,
    addonName: addon.name,
    kind: addon.kind,
    amount: Number(addon.amount) || 0,
    price: Number(addon.price) || 0,
    source,
    createdAt: nowIso(),
  });
  await logEvent('admin', `Applied add-on ${addon.id} (${ADDON_KIND_LABELS[addon.kind] || addon.kind}) to ${tenant.slug}`, {
    addonId: addon.id,
    source,
  });
  return updated;
}

app.get(
  '/api/dashboard/addons',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const tenant = req.tenant;
    const addons = await availableAddonsFor(tenant);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      addons: addons.map((addon) => ({
        id: addon.id,
        name: addon.name,
        description: addon.description,
        kind: addon.kind,
        amount: addon.amount,
        price: Number(addon.price) || 0,
        currency: addon.currency || 'INR',
        elementIds: addon.elementIds || [],
      })),
      credits: tenant.aiCredits || {},
      planId: tenant.planId || '',
    });
  })
);

app.post(
  '/api/dashboard/addons/:id/purchase',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const tenant = req.tenant;
    const addons = await availableAddonsFor(tenant);
    const addon = addons.find((row) => row.id === cleanSlug(req.params.id));
    if (!addon) throw new HttpError(404, 'That top-up is not available on your plan.');
    if (!(Number(addon.price) > 0)) {
      const updated = await grantAddon(tenant, addon, 'free_topup');
      return res.status(201).json({
        ok: true,
        granted: true,
        addon: { id: addon.id, name: addon.name },
        credits: updated.aiCredits || {},
        expiryDate: updated.expiryDate || null,
      });
    }

    let provider;
    try {
      provider = await paymentProviderFor();
    } catch (err) {
      throw new HttpError(503, `Top-ups need a payment gateway: ${err.message}`);
    }
    if (!provider) throw new HttpError(503, 'The payment gateway is unavailable.');
    const orderId = `addon_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const parent = tenant.parent || tenant.owner || tenant.contact || {};
    const customer = {
      name: shortText(parent.name, 120) || shortText(tenant.child && tenant.child.name, 120) || '',
      email: shortText(parent.email, 160) || shortText(tenant.email, 160) || '',
      phone: shortText(parent.phone, 20) || shortText(tenant.phone, 20) || '',
    };
    const base = publicBaseUrl(req);
    let order;
    try {
      order = await provider.createOrder({
        orderId,
        amount: Number(addon.price) || 0,
        currency: addon.currency || 'INR',
        customer,
        notes: { kind: 'addon', addonId: addon.id, tenantSlug: tenant.slug },
        returnUrl: `${base}/admin#plan`,
        notifyUrl: `${base}/api/checkout/webhook`,
      });
    } catch (err) {
      throw new HttpError(err.status || 502, `Could not start the top-up payment: ${err.message}`);
    }
    const paid = Boolean(order.mock);
    const now = nowIso();
    const payment = {
      id: orderId,
      orderId,
      kind: 'addon',
      tenantId: tenant.id || tenant.slug,
      tenantSlug: tenant.slug,
      addonId: addon.id,
      addonName: addon.name,
      amount: Number(addon.price) || 0,
      currency: addon.currency || 'INR',
      status: paid ? 'paid' : 'created',
      provider: paid ? 'mock' : 'cashfree',
      paymentSessionId: shortText(order.paymentSessionId, 200),
      checkoutUrl: shortText(order.checkoutUrl, 500),
      customer,
      createdAt: now,
      paidAt: paid ? now : null,
      updatedAt: now,
    };
    await baseStore.set('payments', orderId, payment);
    if (!paid) {
      return res.json({
        ok: true,
        paymentRequired: true,
        orderId,
        amount: payment.amount,
        checkoutUrl: payment.checkoutUrl,
        paymentSessionId: payment.paymentSessionId,
        addon: { id: addon.id, name: addon.name },
        message: 'Complete the payment to add this top-up.',
      });
    }
    const updated = await grantAddon(tenant, addon, 'purchase');
    await baseStore.update('payments', orderId, { fulfilledAt: nowIso(), updatedAt: nowIso() });
    res.status(201).json({
      ok: true,
      granted: true,
      orderId,
      addon: { id: addon.id, name: addon.name },
      credits: updated.aiCredits || {},
      expiryDate: updated.expiryDate || null,
      message: `${addon.name} added to your site.`,
    });
  })
);

app.post(
  '/api/dashboard/addon-purchases/:orderId/confirm',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const tenant = req.tenant;
    const orderId = shortText(req.params.orderId, 80);
    const payment = await baseStore.get('payments', orderId);
    if (!payment || payment.kind !== 'addon' || shortText(payment.tenantSlug, 80) !== tenant.slug) {
      throw new HttpError(404, 'Unknown top-up payment.');
    }
    if (payment.fulfilledAt) {
      return res.json({ ok: true, granted: true, message: 'This top-up is already active.' });
    }
    let paid = payment.status === 'paid';
    if (!paid) {
      let provider;
      try {
        provider = await paymentProviderFor();
      } catch (err) {
        throw new HttpError(503, `The payment gateway is unavailable: ${err.message}`);
      }
      if (provider && provider.usingMock) paid = true;
      else {
        let state;
        try {
          state = await provider.fetchOrder(orderId);
        } catch (err) {
          throw new HttpError(502, `Could not check the payment: ${err.message}`);
        }
        const status = shortText(state && state.status, 40).toUpperCase();
        paid = ['PAID', 'SUCCESS', 'COMPLETED', 'CAPTURED'].includes(status);
      }
    }
    if (!paid) {
      return res.json({
        ok: true,
        pending: true,
        orderId,
        checkoutUrl: payment.checkoutUrl || '',
        message: 'The payment has not reached us yet. Finish the checkout and try again.',
      });
    }
    const config = await platform.get(true);
    const addon = (config.addons || []).find((row) => row.id === payment.addonId);
    if (!addon) throw new HttpError(410, 'This top-up is no longer available.');
    const updated = await grantAddon(tenant, addon, 'purchase');
    await baseStore.update('payments', orderId, {
      status: 'paid',
      paidAt: payment.paidAt || nowIso(),
      fulfilledAt: nowIso(),
      updatedAt: nowIso(),
    });
    res.json({
      ok: true,
      granted: true,
      addon: { id: addon.id, name: addon.name },
      credits: updated.aiCredits || {},
      expiryDate: updated.expiryDate || null,
    });
  })
);

/**
 * Partner access on this site. The parent sees who is managing their site and
 * can remove access immediately; removing it also blocks the partner's own
 * "Managed Sites" row (the same document is the source of truth).
 */
app.get(
  '/api/dashboard/partners',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!partnerHooks) return res.json({ ok: true, partners: [] });
    const rows = (await baseStore.list('delegatedTenants')).filter(
      (row) => row.tenantId === req.tenant.slug
    );
    res.json({
      ok: true,
      partners: rows
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
        .map((row) => ({
          id: row.partnerId,
          businessName: row.partnerBusinessName || row.partnerName || 'Partner',
          contactName: row.partnerName || '',
          status: row.status || 'revoked',
          parentConsentAt: row.parentConsentAt || null,
          grantedAt: row.createdAt || null,
          expiresAt: row.expiresAt || null,
          revokedAt: row.revokedAt || null,
        })),
    });
  })
);

app.delete(
  '/api/dashboard/partners/:partnerId',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const partnerId = shortText(req.params.partnerId, 80);
    const id = `dt_${partnerId}_${req.tenant.slug}`;
    const delegation = await baseStore.get('delegatedTenants', id);
    if (!delegation) throw new HttpError(404, 'That partner does not have access to this site.');
    if (String(delegation.status || '') !== 'active') {
      return res.json({ ok: true, message: 'Access was already removed.' });
    }
    const updated = await baseStore.update('delegatedTenants', id, {
      status: 'revoked',
      revokedAt: nowIso(),
      revokedBy: 'parent',
      updatedAt: nowIso(),
    });
    await logEvent('admin', `Parent removed partner access (${partnerId})`, { tenantId: req.tenant.slug });
    res.json({
      ok: true,
      partner: {
        id: updated.partnerId,
        businessName: updated.partnerBusinessName || updated.partnerName || 'Partner',
        status: updated.status,
        revokedAt: updated.revokedAt,
      },
      message: 'Access removed. That partner can no longer open your dashboard.',
    });
  })
);

/**
 * Gift-shop tab in the parent console. Surfaces the approved vendor catalogue
 * for this event and builds the storefront link that preselects "deliver to the
 * birthday host". No vendor bank, contact or moderation data is returned.
 */
app.get(
  '/api/dashboard/marketplace',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const [vendors, products, gifts] = await Promise.all([
      baseStore.list(marketplaceModel.COLLECTIONS.vendors),
      baseStore.list(marketplaceModel.COLLECTIONS.products),
      store.list(C.gifts).catch(() => []),
    ]);
    const activeVendors = vendors.filter((row) => row.status === 'active');
    const activeIds = new Set(activeVendors.map((row) => row.id));
    const venueAddress = (req.tenant.event && req.tenant.event.venueAddress) || '';
    const addressPin = String(venueAddress).match(/\b(\d{6})\b/);
    const inferredState =
      marketplaceModel.INDIAN_STATES.find((name) =>
        String(venueAddress).toLowerCase().includes(String(name).toLowerCase())
      ) || '';
    const state = marketplaceModel.normalizeStateName(req.query.state) || inferredState || '';
    const pincode = String(req.query.pincode || (addressPin ? addressPin[1] : '')).replace(/\D/g, '');
    const purpose = String(req.query.purpose || '').toLowerCase() === 'return-gift' ? 'return-gift' : 'gift';
    const published = products
      .filter((row) => row.status === 'published' && activeIds.has(row.vendorId))
      .filter((row) => purpose !== 'return-gift' || (row.returnGift && row.returnGift.enabled))
      .filter((row) => marketplaceModel.productServes(row, { state, pincode }))
      .sort((a, b) =>
        String(b.publishedAt || b.createdAt || '').localeCompare(String(a.publishedAt || a.createdAt || ''))
      );
    const wishlistProductIds = gifts.map((gift) => gift.productId).filter(Boolean);
    const vendorRows = activeVendors
      .map((vendor) => {
        const mine = published.filter((row) => row.vendorId === vendor.id);
        return {
          id: vendor.id,
          businessName: vendor.businessName || 'Vendor',
          categoryLabel: vendor.categoryLabel || marketplaceModel.CATEGORY_LABELS[vendor.category] || 'Other',
          productCount: mine.length,
          products: mine.slice(0, 4).map((row) => marketplaceModel.publicProduct(row)),
        };
      })
      .filter((row) => row.productCount > 0)
      .sort((a, b) => b.productCount - a.productCount || a.businessName.localeCompare(b.businessName));
    const baseUrl = String(publicBaseUrl(req)).replace(/\/+$/, '');
    const slug = String(req.tenant.slug || '');
    const locationQuery = new URLSearchParams();
    if (state) locationQuery.set('state', state);
    if (pincode) locationQuery.set('pincode', pincode);
    const storefrontUrl = `${baseUrl}/gift-shop?site=${encodeURIComponent(slug)}&delivery=host&purpose=${encodeURIComponent(
      purpose
    )}${locationQuery.toString() ? `&${locationQuery.toString()}` : ''}`;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      host: {
        slug,
        childName: (req.tenant.child && req.tenant.child.name) || '',
        venueName: (req.tenant.event && req.tenant.event.venueName) || '',
        venueAddress,
        state,
        pincode,
        partyDate: (req.tenant.event && req.tenant.event.partyDate) || null,
      },
      storefrontUrl,
      vendors: vendorRows,
      featured: published.slice(0, 12).map((row) => marketplaceModel.publicProduct(row)),
      wishlistProductIds,
      states: marketplaceModel.INDIAN_STATES,
      filters: { purpose, state, pincode, inferred: !req.query.state && !req.query.pincode },
      totals: {
        vendors: vendorRows.length,
        products: published.length,
      },
      deliveryTypes: marketplaceModel.DELIVERY_TYPES.map((id) => ({
        id,
        label: marketplaceModel.DELIVERY_TYPE_LABELS[id],
      })),
    });
  })
);

/**
 * The host's wishlist is still a normal gift registry; this endpoint copies a
 * published marketplace product into it so the public invitation can show a
 * photo, price and a direct "buy this" link.
 */
app.post(
  '/api/dashboard/marketplace/gifts',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const productId = shortText(body.productId, 80);
    if (!productId) throw new HttpError(400, 'Choose a marketplace product first.');
    const product = await baseStore.get(marketplaceModel.COLLECTIONS.products, productId);
    if (!product || product.status !== 'published') {
      throw new HttpError(404, 'That marketplace product is not available.');
    }
    const vendor = await baseStore.get(marketplaceModel.COLLECTIONS.vendors, product.vendorId);
    if (!vendor || vendor.status !== 'active') {
      throw new HttpError(409, 'That vendor is not active right now.');
    }

    const requestedKids = Array.isArray(body.forKids) ? body.forKids : body.forKids ? [body.forKids] : [];
    const tenantKids = (Array.isArray(req.tenant.kids) ? req.tenant.kids : [])
      .map((kid) => String(kid.id || '').toLowerCase())
      .filter((kid) => KID_IDS.includes(kid));
    const forKids = [
      ...new Set(
        requestedKids.map((kid) => String(kid).toLowerCase()).filter((kid) => KID_IDS.includes(kid))
      ),
    ];
    const kids = forKids.length ? forKids : tenantKids.length ? tenantKids : KID_IDS.slice();
    const totalWanted = clamp(asInt(body.totalWanted, 1), 1, 50);
    const existing = (await store.list(C.gifts)).find((gift) => gift.productId === productId);
    const giftId = existing ? existing.id : `${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
    const now = nowIso();
    const doc = {
      name: shortText(product.name, 100),
      emoji: shortText(body.emoji, 8) || '🎁',
      desc: shortText(product.description, 240),
      forKids: kids,
      totalWanted,
      claimed: existing ? Math.min(asInt(existing.claimed, 0), totalWanted) : 0,
      productId,
      vendorId: vendor.id,
      vendorName: shortText(vendor.businessName, 120),
      price: marketplaceModel.money(product.salePrice || product.price),
      image: Array.isArray(product.images) && product.images[0] ? product.images[0] : '',
      source: 'marketplace',
      returnGiftEligible: Boolean(product.returnGift && product.returnGift.enabled),
      createdAt: (existing && existing.createdAt) || now,
      updatedAt: now,
    };
    await store.set(C.gifts, giftId, doc);
    await logEvent('admin', `${existing ? 'Updated' : 'Added'} marketplace gift "${doc.name}" to the wishlist`);
    res.status(existing ? 200 : 201).json({
      ok: true,
      gift: { id: giftId, ...doc, ...giftView({ id: giftId, ...doc }, {}) },
      message: existing ? 'That gift is already on the wishlist.' : 'Added to the invitation wishlist.',
    });
  })
);
app.delete(
  '/api/parent/delegated/:tenantId',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const tenantId = cleanSlug(req.params.tenantId);
    if (!tenantId || tenantId !== req.tenant.slug) {
      throw new HttpError(404, 'This invitation does not exist.');
    }
    const rows = (await baseStore.list('delegatedTenants')).filter(
      (row) => row.tenantId === tenantId && String(row.status || '') === 'active'
    );
    await Promise.all(
      rows.map((row) =>
        baseStore
          .update('delegatedTenants', row.id, {
            status: 'revoked',
            revokedAt: nowIso(),
            revokedBy: 'parent',
            updatedAt: nowIso(),
          })
          .catch(() => {})
      )
    );
    res.json({ ok: true, revoked: rows.length });
  })
);

app.get(
  '/api/admin/settings',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const settings = await readSettings();
    res.json({
      ok: true,
      settings: safeSettings(settings),
      meta: {
        store: store.mode,
        devOtp: /^\d{4,8}$/.test(String(process.env.DEV_OTP || '').trim()),
        fast2sms: Boolean(
          String(process.env.FAST2SMS_API_KEY || '').trim() &&
            String(process.env.FAST2SMS_API_KEY || '').trim() !== 'your_key_here'
        ),
      },
    });
  })
);

app.post(
  '/api/admin/settings',
  requireAdmin,
  asyncHandler(async (req, res) => {
    // Platform settings (demo mode, SMS provider, Firebase) belong to the Super
    // Admin control centre. The legacy reference site keeps its old API; a real
    // site owner cannot change sign-in behaviour from Party HQ any more.
    if (adminTenantSlug(req) !== DEFAULT_TENANT_ID) {
      throw new HttpError(
        403,
        'Sign-in and demo settings are managed from the Little Munchkins control centre.'
      );
    }
    const stored = await store.get(C.settings, 'app');
    const next = sanitizeSettings(req.body, stored);
    await store.set(C.settings, 'app', next);
    await logEvent('admin', 'Sign-in & demo settings updated', {
      demoEnabled: next.demoEnabled,
      provider: next.sms.provider,
    });
    res.json({ ok: true, settings: safeSettings(next) });
  })
);

/* --------------------------- SMS budget (admin) ---------------------------- */

app.get(
  '/api/admin/otp',
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json({ ok: true, ...(await otpAdminPayload()) });
  })
);

/**
 * Saves the budget and/or nudges the counters. The counters themselves are
 * never taken from the browser - only the policy plus explicit actions.
 */
app.post(
  '/api/admin/otp',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const reset = body.reset === 'all' || body.reset === 'today' ? body.reset : null;
    const addSends = clamp(asInt(body.addSends, 0), -OTP_MAX_CREDITS, OTP_MAX_CREDITS);

    await store.transaction(async (tx) => {
      const stored = await tx.get(C.settings, 'app');
      const settings = mergeSettings(stored);
      const otp = settings.otp;
      const stamp = nowIso();

      if (hasOwn(body, 'enabled')) otp.enabled = Boolean(body.enabled);
      if (hasOwn(body, 'maxSends')) otp.maxSends = clamp(asInt(body.maxSends, otp.maxSends), 0, OTP_MAX_CREDITS);
      if (hasOwn(body, 'dailyMax')) otp.dailyMax = clamp(asInt(body.dailyMax, otp.dailyMax), 0, OTP_MAX_CREDITS);
      if (hasOwn(body, 'perPhoneDaily')) otp.perPhoneDaily = clamp(asInt(body.perPhoneDaily, otp.perPhoneDaily), 1, 50);
      if (hasOwn(body, 'perIpHourly')) otp.perIpHourly = clamp(asInt(body.perIpHourly, otp.perIpHourly), 1, 120);
      if (hasOwn(body, 'cooldownSeconds')) {
        otp.cooldownSeconds = clamp(asInt(body.cooldownSeconds, otp.cooldownSeconds), 0, 600);
      }
      if (hasOwn(body, 'countDev')) otp.countDev = Boolean(body.countDev);
      if (hasOwn(body, 'fallbackEnabled')) otp.fallbackEnabled = Boolean(body.fallbackEnabled);
      if (hasOwn(body, 'fallbackAfter')) {
        otp.fallbackAfter = clamp(asInt(body.fallbackAfter, otp.fallbackAfter), 1, OTP_FALLBACK_MAX_FAILURES);
      }
      if (hasOwn(body, 'login')) {
        const login = String(body.login || '').trim().toLowerCase();
        if (!LOGIN_MODES.includes(login)) {
          throw new HttpError(400, `Sign-in mode must be one of ${LOGIN_MODES.join(', ')}.`);
        }
        otp.login = login;
      }

      if (addSends) otp.maxSends = clamp(otp.maxSends + addSends, 0, OTP_MAX_CREDITS);

      if (reset) {
        otp.usedToday = 0;
        otp.dayKey = dayKey();
        otp.phones = {};
        otp.ips = {};
        otp.failures = {};
        if (reset === 'all') {
          otp.used = 0;
          otp.boost = {};
          otp.resetAt = stamp;
        }
      }

      if (body.clearRequests) otp.requests = [];

      otp.updatedAt = stamp;
      settings.otp = otp;
      settings.updatedAt = stamp;
      tx.set(C.settings, 'app', settings);
    });

    if (body.clearLog) {
      const rows = await store.list(C.otpSends);
      await Promise.all(rows.map((row) => store.delete(C.otpSends, row.id)));
    }

    await logEvent('admin', 'SMS budget updated', {
      maxSends: asInt(body.maxSends, null),
      addSends: addSends || undefined,
      reset: reset || undefined,
      enabled: hasOwn(body, 'enabled') ? Boolean(body.enabled) : undefined,
      login: hasOwn(body, 'login') ? String(body.login) : undefined,
      clearLog: body.clearLog ? true : undefined,
    });

    res.json({ ok: true, ...(await otpAdminPayload()) });
  })
);

/** Approve (top up) or dismiss a guest's "send me one more code" request. */
app.post(
  '/api/admin/otp/requests/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = String((req.params && req.params.id) || '').trim();
    const action = String((req.body && req.body.action) || 'approve').toLowerCase();
    const extra = clamp(asInt(req.body && req.body.extra, 5), 1, 100);

    const resolved = await store.transaction(async (tx) => {
      const stored = await tx.get(C.settings, 'app');
      const settings = mergeSettings(stored);
      const otp = settings.otp;
      const request = otp.requests.find((item) => item.id === id);
      if (!request) throw new HttpError(404, 'That request is gone - reload the page.');
      if (request.status !== 'pending') throw new HttpError(409, 'That request was already handled.');

      const stamp = nowIso();
      request.status = action === 'dismiss' ? 'dismissed' : 'approved';
      request.resolvedAt = stamp;

      if (action !== 'dismiss') {
        // One more code for this number (valid for the day), plus a bigger
        // bucket when the global limit was what ran out.
        const boost = otp.boost[request.phone] || { extra: 0, at: stamp };
        boost.extra = clamp(asInt(boost.extra, 0) + extra, 1, 100);
        boost.at = stamp;
        otp.boost[request.phone] = boost;

        otp.maxSends = clamp(otp.maxSends + extra, 0, OTP_MAX_CREDITS);
        if (otp.dailyMax > 0 && otp.usedToday >= otp.dailyMax) otp.dailyMax = otp.usedToday + extra;
        otp.enabled = true;
      }

      otp.updatedAt = stamp;
      settings.otp = otp;
      settings.updatedAt = stamp;
      tx.set(C.settings, 'app', settings);
      return { request, action, extra };
    });

    await logEvent(
      'admin',
      `${resolved.action === 'dismiss' ? 'Dismissed' : 'Approved'} an SMS top-up request from ${
        resolved.request.name || resolved.request.phone
      }`,
      { extra: resolved.action === 'dismiss' ? undefined : resolved.extra }
    );

    res.json({ ok: true, ...(await otpAdminPayload()) });
  })
);

app.post(
  '/api/admin/firebase-test',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const settings = await readSettings();
    const credentials = serviceAccountFor();
    if (!credentials) {
      throw new HttpError(400, 'Set FIREBASE_SERVICE_ACCOUNT in the server environment first.');
    }

    try {
      const result = await testCredentials(credentials);
      await logEvent('admin', `Firebase connection tested for ${result.projectId}`);
      res.json({ ok: true, ...result });
    } catch (err) {
      throw new HttpError(502, `Firebase refused the credentials: ${err.message}`);
    }
  })
);

app.get(
  '/api/admin/logs',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const logs = await store.list(C.logs);
    logs.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    res.json({ ok: true, logs: logs.slice(0, 100) });
  })
);

app.get(
  '/api/admin/overview',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const [users, rsvps, gifts] = await Promise.all([store.list(C.users), store.list(C.rsvps), store.list(C.gifts)]);

    const attendingRows = rsvps.filter((row) => row.attending);
    const summary = {
      invited: users.length,
      responses: rsvps.length,
      attending: attendingRows.length,
      headcount: attendingRows.reduce((total, row) => total + asInt(row.guests, 0), 0),
      notAttending: rsvps.length - attendingRows.length,
      veg: attendingRows.reduce((total, row) => total + asInt(row.veg, 0), 0),
      nonVeg: attendingRows.reduce((total, row) => total + asInt(row.nonVeg, 0), 0),
      giftsClaimed: gifts.reduce((total, gift) => total + asInt(gift.claimed, 0), 0),
      giftsWanted: gifts.reduce((total, gift) => total + Math.max(1, asInt(gift.totalWanted, 1)), 0),
    };

    res.json({ ok: true, summary, store: store.mode });
  })
);
/* -------------------------------------------------------------------------- */
/*                  Task 12: unified onboarding wizard (stage 1)              */
/* -------------------------------------------------------------------------- */

const ONBOARDING = onboarding.ONBOARDING_COLLECTIONS;

function requireParent(req, res, next) {
  const session = parentSession(req);
  if (!session) return next(new HttpError(401, 'Sign in with your phone number to continue.'));
  req.parentSession = session;
  return next();
}

/** The parent account row (`role: 'parent'`) created on the first sign-in. */
async function parentUserFor(phone, patch = null) {
  const existing = await baseStore.get(ONBOARDING.parents, phone);
  const now = nowIso();
  if (!existing) {
    const row = {
      id: phone,
      phone,
      role: 'parent',
      name: (patch && patch.name) || '',
      email: (patch && patch.email) || '',
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now,
    };
    await baseStore.set(ONBOARDING.parents, phone, row);
    return row;
  }
  if (!patch) return existing;
  const next = { ...existing, ...patch, updatedAt: now };
  await baseStore.set(ONBOARDING.parents, phone, next);
  return next;
}

/** Every tenant this phone owns (drafts included). */
async function tenantsOwnedBy(phone) {
  const tenants = await baseStore.list(C.tenants);
  return tenants
    .filter((tenant) => tenant && tenantOwnedByPhone(tenant, phone))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

/** Latest draft for a phone, or null. */
async function draftForPhone(phone) {
  const rows = await baseStore.list(C.tenants);
  return (
    rows
      .filter(
        (tenant) =>
          tenant &&
          tenantLiveStatus(tenant) === 'draft' &&
          String(tenant.source || '') === 'wizard' &&
          tenantOwnedByPhone(tenant, phone)
      )
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0] || null
  );
}

/**
 * A host may own more than one website, and each site keeps its own plan and
 * subscription. `ownedSitesForPhone` is the one place that splits a phone's
 * tenants into what can be opened now (`active`), what still has to be paid for
 * (`drafts`) and the rest (expired or paused) - the console hub at `/admin`, the
 * `?site=` lookup and the host sign-in page all read it.
 *
 * `rows` keeps `tenantsOwnedBy`'s newest-first order, which is what a one-site
 * host sees: `/admin` opens `active[0]` without any picker.
 */
async function ownedSitesForPhone(phone) {
  const rows = await tenantsOwnedBy(phone);
  return {
    rows,
    active: rows.filter((tenant) => tenantLiveStatus(tenant) === 'active'),
    drafts: rows.filter((tenant) => tenantLiveStatus(tenant) === 'draft'),
  };
}

async function draftBySlug(slug) {
  const clean = cleanSlug(slug);
  if (!clean || !clean.startsWith('temp-')) return null;
  const tenant = await baseStore.get(C.tenants, clean);
  if (!tenant || tenantLiveStatus(tenant) !== 'draft') return null;
  return { ...tenant, id: tenant.id || clean, slug: tenant.slug || clean };
}

/** Everything the wizard needs to restore itself after a refresh. */
async function draftPayload(req, draft) {
  if (!draft) return null;
  const plans = await platform.plans();
  const quota = onboarding.draftMediaQuota(plans);
  const uploads = tenantUploads(draft);
  const view = onboarding.draftDetails(draft);
  return {
    ...view,
    checklist: onboarding.draftChecklist(draft),
    previewUrl: draftPreviewUrl(req, draft),
    quota: { used: uploads.length, limit: quota },
    plans: plans
      .filter((plan) => plan.active)
      .map((plan) => ({
        id: plan.id,
        name: plan.name,
        price: plan.price,
        ...planPricingFields(plan),
        currency: plan.currency,
        durationDays: plan.durationDays,
        maxGuests: plan.maxGuests,
        mediaQuota: onboarding.mediaQuotaForPlan(plan),
      })),
  };
}

/** Session payload shared by the landing page and the wizard. */
async function parentSessionPayload(req) {
  const session = parentSession(req);
  if (!session) return { ok: true, signedIn: false };
  const [user, tenants] = await Promise.all([parentUserFor(session.phone), tenantsOwnedBy(session.phone)]);
  const active = tenants.find((tenant) => tenantLiveStatus(tenant) === 'active') || null;
  const draft = tenants.find((tenant) => tenantLiveStatus(tenant) === 'draft') || null;
  return {
    ok: true,
    signedIn: true,
    phone: session.phone,
    name: (user && user.name) || (active && active.parent && active.parent.name) || '',
    tenants: tenants.map((tenant) => ({
      slug: tenant.slug,
      status: tenantLiveStatus(tenant),
      published: tenant.published !== false,
      planName: tenant.planName || '',
      childName:
        (tenant.child && tenant.child.name) || (tenant.kids && tenant.kids[0] && tenant.kids[0].name) || '',
      // Browser-facing links stay relative. The browser already knows the public
      // origin, so a stale PUBLIC_URL or a LAN address can never win here.
      dashboardUrl: `/admin?site=${encodeURIComponent(tenant.slug)}`,
      siteUrl: `/${encodeURIComponent(tenant.slug)}`,
    })),
    siteCount: tenants.length,
    activeSlug: active ? active.slug : null,
    draftSlug: draft ? draft.slug : null,
  };
}


/* -------------------------------------------------------------------------- */
/*                         platform: plans, checkout, webhook                 */
/* -------------------------------------------------------------------------- */

/**
 * Checkout must use the credentials Super Admin saved in `config/gateways`,
 * not a possibly stale Cloud Run environment. Environment variables remain the
 * fallback for a fresh install (and for the local mock-mode test suites).
 */
async function paymentProviderFor() {
  let saved = null;
  try {
    if (baseStore) {
      const gateways = await readGatewayDoc(baseStore);
      const cashfree = gateways && gateways.gateways && gateways.gateways.cashfree;
      if (cashfree && cashfree.credentials && cashfree.credentials.clientId && cashfree.credentials.clientSecret) {
        saved = cashfree;
      }
    }
  } catch (err) {
    console.warn(`[payments] could not read the saved gateway settings (${err.message}); using environment`);
  }

  const credentials = saved && saved.credentials;
  return getPaymentProvider({
    env: credentials ? (saved.environment === 'live' ? 'production' : 'sandbox') : process.env.CASHFREE_ENV,
    clientId: credentials ? credentials.clientId : process.env.CASHFREE_CLIENT_ID,
    clientSecret: credentials ? credentials.clientSecret : process.env.CASHFREE_CLIENT_SECRET,
    webhookSecret:
      (credentials && credentials.webhookSecret) || process.env.CASHFREE_WEBHOOK_SECRET,
    // A saved gateway is a real credential set. Never let an old CASHFREE_MOCK
    // environment value turn a saved live/test gateway into a fake payment.
    mock: !credentials && String(process.env.CASHFREE_MOCK || '').toLowerCase() === 'true',
  });
}

/** First value of a proxy header (`a, b` -> `a`). */
function firstForwarded(value) {
  return String(value || '')
    .split(',')[0]
    .trim();
}

/**
 * The origin the browser actually used. Proxies may preserve an internal Host,
 * so `x-forwarded-host` / `x-forwarded-proto` win when present. The returned
 * value is always a bare origin, never a path.
 */
function requestBaseUrl(req) {
  if (!req) return '';
  const forwardedHost = firstForwarded(req.headers && req.headers['x-forwarded-host']);
  const rawHost = forwardedHost || String(req.get('host') || '');
  const host = /^[a-z0-9.[\]:-]+$/i.test(rawHost) ? rawHost : String(req.get('host') || '');
  if (!host) return '';
  const forwardedProto = firstForwarded(req.headers && req.headers['x-forwarded-proto']).toLowerCase();
  const protocol = forwardedProto === 'http' || forwardedProto === 'https' ? forwardedProto : req.protocol;
  return `${protocol || 'http'}://${host}`.replace(/\/+$/, '');
}

/** Loopback, RFC1918 and other addresses that cannot be public links. */
function isLocalHostname(hostname) {
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (host === '::1' || host === '0.0.0.0') return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)) return true;
  if (/^169\.254\./.test(host) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return true;
  const private172 = /^172\.(\d+)\./.exec(host);
  return Boolean(private172 && Number(private172[1]) >= 16 && Number(private172[1]) <= 31);
}

function originLooksLocal(origin) {
  try {
    return isLocalHostname(new URL(origin).hostname);
  } catch {
    return true;
  }
}

/**
 * Public base used for emails, share links and the dashboard's copy-link field.
 *
 * The live request origin wins, because a stale `PUBLIC_URL` (localhost or a LAN
 * IP from an earlier deployment) must never leak into a link a host clicks.
 * `PUBLIC_URL` is the fallback when the request itself came through an internal
 * address (for example a proxy that strips `x-forwarded-host`).
 */
function publicBaseUrl(req) {
  const configured = String(process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  const current = requestBaseUrl(req);
  if (!current) return configured;
  if (!configured) return current;
  try {
    const currentUrl = new URL(current);
    const configuredUrl = new URL(configured);
    if (currentUrl.host.toLowerCase() === configuredUrl.host.toLowerCase()) {
      // Same host: keep the configured canonical scheme unless the live request
      // is HTTPS and the setting still says HTTP.
      return current.startsWith('https://') && !configured.startsWith('https://') ? current : configured;
    }
  } catch {
    /* a malformed setting falls through to the request origin */
  }
  if (originLooksLocal(current) && !originLooksLocal(configured)) return configured;
  return current;
}

function checkoutSuccessUrl(baseUrl, orderId, returnToken) {
  // Cashfree replaces the literal `{order_id}` in return_url; it must not be
  // percent-encoded or the gateway will not recognise the placeholder.
  const id = orderId === '{order_id}' ? '{order_id}' : encodeURIComponent(orderId);
  return `${baseUrl}/checkout-success?order_id=${id}&token=${encodeURIComponent(returnToken)}`;
}

/**
 * 12A - the landing page asks this once on load. It never exposes a full phone
 * number, only the last four digits.
 */
app.get(
  '/api/auth/session',
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const payload = await parentSessionPayload(req);
    if (payload.signedIn) {
      payload.phoneLast4 = String(payload.phone).replace(/\D/g, '').slice(-4);
      delete payload.phone;
    }
    res.json(payload);
  })
);

/**
 * Task 16: what can this sign-in reach?
 *
 * One phone/email is one platform identity, so after signing in anywhere the
 * client can ask which consoles are open to it. `areas` is the list of places
 * that need no second sign-in; the shared `__session` account token is what makes
 * them answer without another code.
 */
app.get(
  '/api/account/session',
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = parentSession(req);
    const account = accounts.read(req);
    if (!session) return res.json({ ok: true, signedIn: false, areas: [] });

    const phone = normalizePhone(session.phone) || '';
    const email = String((account && account.email) || '').toLowerCase();
    const [tenants, vendors, partners] = await Promise.all([
      tenantsOwnedBy(phone),
      baseStore.list(marketplaceModel.COLLECTIONS.vendors),
      baseStore.list(partnersModel.COLLECTIONS.partners),
    ]);

    const vendor = vendors.find((row) => {
      if (!row) return false;
      if (account && account.vid && String(row.id) === String(account.vid)) return true;
      const rowPhone = normalizePhone(row.phone);
      const rowEmail = String(row.loginEmail || row.email || '').toLowerCase();
      return Boolean((phone && rowPhone === phone) || (email && rowEmail === email));
    });
    const vendorActive = Boolean(
      vendor && ['active', 'approved'].includes(String(vendor.status || '').toLowerCase())
    );

    const partner = partners.find((row) => {
      if (!row) return false;
      if (account && account.pid && String(row.id) === String(account.pid)) return true;
      const rowPhone = normalizePhone(row.phone);
      const rowEmail = String(row.loginEmail || row.email || '').toLowerCase();
      return Boolean((phone && rowPhone === phone) || (email && rowEmail === email));
    });
    const partnerActive = Boolean(
      partner && ['active', 'approved'].includes(String(row.status || '').toLowerCase())
    );

    const site = tenants.find((row) => tenantLiveStatus(row) === 'active') || tenants[0] || null;
    const areas = [];
    if (site) areas.push({ id: 'admin', label: 'Your website', url: '/admin' });
    if (vendorActive) areas.push({ id: 'vendor', label: 'Vendor dashboard', url: '/vendor/dashboard' });
    if (partnerActive) areas.push({ id: 'partner', label: 'Partner dashboard', url: '/partner/dashboard' });

    res.json({
      ok: true,
      signedIn: true,
      name: session.name || (account && account.name) || '',
      phoneLast4: String(phone || session.phone).replace(/\D/g, '').slice(-4),
      email,
      areas,
      site: site ? { slug: site.slug, status: tenantLiveStatus(site) } : null,
    });
  })
);

/** The wizard's own session probe (also restores the latest draft). */
app.get(
  '/api/start/session',
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const payload = await parentSessionPayload(req);
    if (!payload.signedIn) return res.json(payload);
    const draft = await draftForPhone(parentSession(req).phone);
    res.json({ ...payload, draft: draft ? await draftPayload(req, draft) : null });
  })
);

/** Everything the wizard renders: themes, plans, categories and activation fees. */
app.get(
  '/api/start/options',
  asyncHandler(async (req, res) => {
    const config = await platform.get(true);
    const globalThemes = Object.entries(config.themes || {})
      .filter(
        ([id, row]) =>
          row && typeof row === 'object' && /^ai-[a-z0-9][a-z0-9-]{0,62}$/.test(id) && themeOfferedToNewSite(id, config)
      )
      .map(([id, row]) => ({
        id,
        name: shortText(row.name, 80) || id.replace(/-/g, ' '),
        blurb: shortText(row.description, 160) || 'AI-designed theme',
        palette: [
          (row.colors && row.colors.primary) || '#ff6b9d',
          (row.colors && (row.colors.accent || row.colors.secondary)) || '#7a5af8',
        ],
      }));

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      journeys: ['parent', 'vendor', 'partner'],
      themes: THEME_CATALOGUE.filter((theme) => themeOfferedToNewSite(theme.id, config)),
      globalThemes,
      plans: config.plans
        .filter((plan) => plan.active)
        .map((plan) => ({
          id: plan.id,
          name: plan.name,
          price: plan.price,
          ...planPricingFields(plan),
          currency: plan.currency,
          durationDays: plan.durationDays,
          maxGuests: plan.maxGuests,
          mediaQuota: onboarding.mediaQuotaForPlan(plan),
          premiumThemes: Boolean(plan.premiumThemes),
          aiElements: plan.aiElements || {},
        })),
      categories: marketplaceModel.CATEGORIES.map((id) => ({
        id,
        label: marketplaceModel.CATEGORY_LABELS[id] || id,
      })),
      businessTypes: partnersModel.BUSINESS_TYPES.map((id) => ({
        id,
        label: partnersModel.BUSINESS_TYPE_LABELS[id] || id,
      })),
      fees: onboarding.onboardingFees(config),
      currency: config.tax.currency,
      currencySymbol: config.tax.currencySymbol,
    });
  })
);

/* ------------------------------ phone sign-in ----------------------------- */

function parentOtpDoc(phone, code, { dev = false, screen = false, sends = 1, dayKey: day = '' } = {}) {
  const now = Date.now();
  return {
    id: phone,
    phone,
    codeHash: hashCode(phone, code),
    expiresAt: new Date(now + PARENT_OTP_TTL_MS).toISOString(),
    sentAt: new Date(now).toISOString(),
    attempts: 0,
    sends,
    dayKey: day,
    dev: Boolean(dev),
    screen: Boolean(screen),
  };
}

app.post(
  '/api/start/otp/send',
  asyncHandler(async (req, res) => {
    limitByIp(req.ip, 12, 60 * 60 * 1000, 'parent-otp-send');
    const phone = normalizePhone((req.body || {}).phone, (req.body || {}).countryCode);
    if (!phone) throw new HttpError(400, 'Enter a valid mobile number with its country code.');

    const existing = await baseStore.get(ONBOARDING.otps, phone);
    const today = dayKey(new Date());
    const sameDay = Boolean(existing && existing.dayKey === today);
    if (existing && existing.sentAt) {
      const waited = Date.now() - new Date(existing.sentAt).getTime();
      if (waited < PARENT_OTP_RESEND_MS) {
        throw new HttpError(429, 'A code was just sent - please wait a minute before asking for another.', {
          retryAfter: Math.ceil((PARENT_OTP_RESEND_MS - waited) / 1000),
        });
      }
      if (sameDay && Number(existing.sends) >= 6) {
        throw new HttpError(429, 'That number has had a lot of codes today. Please try again tomorrow.');
      }
    }

    const settings = await readSettings();
    const screenOnly = settings.otp.login === 'screen';
    const dev = /^\d{4,8}$/.test(DEV_OTP_VALUE);
    const code = screenOnly || !dev ? String(crypto.randomInt(100000, 1000000)) : DEV_OTP_VALUE;
    let sent = false;
    let screen = false;
    if (dev) console.log(`[onboarding] DEV_OTP for ${phone}: ${code}`);
    if (screenOnly) {
      // The hosts chose "code on screen" for this site. No SMS is attempted and
      // no credit is spent; the browser shows this one-time code instead. This
      // still wins over DEV_OTP so the screen-code flow can be tested locally.
      screen = true;
      console.log(`[onboarding] Screen code issued for ${phone}`);
    } else if (!dev) {
      try {
        await sendOtpSms(phone, code);
        sent = true;
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 502;
        throw new HttpError(status, err.message || 'We could not send that code. Please try again.');
      }
    }

    await baseStore.set(
      ONBOARDING.otps,
      phone,
      parentOtpDoc(phone, code, {
        dev,
        screen,
        sends: (sameDay ? Number(existing.sends) || 0 : 0) + 1,
        dayKey: today,
      })
    );

    res.json({
      ok: true,
      phone,
      sent,
      dev,
      screen,
      code: screen ? code : undefined,
      expiresIn: Math.round(PARENT_OTP_TTL_MS / 1000),
      message: screen
        ? 'The hosts are using the code on this screen. Enter the code shown here.'
        : dev
          ? 'Test mode: use the DEV_OTP code from your .env file.'
          : 'We sent you a 6-digit code on WhatsApp/SMS.',
    });
  })
);

app.post(
  '/api/start/otp/verify',
  asyncHandler(async (req, res) => {
    limitByIp(req.ip, 30, 60 * 60 * 1000, 'parent-otp-verify');
    const body = req.body || {};
    const phone = normalizePhone(body.phone, body.countryCode);
    const code = String(body.code || '').replace(/\D/g, '');
    if (!phone) throw new HttpError(400, 'Enter the mobile number that received the code.');
    if (!code) throw new HttpError(400, 'Enter the code we sent you.');

    const doc = await baseStore.get(ONBOARDING.otps, phone);
    if (!doc) throw new HttpError(400, 'Ask for a new code - this one is no longer valid.');
    if (doc.expiresAt && new Date(doc.expiresAt).getTime() < Date.now()) {
      await baseStore.delete(ONBOARDING.otps, phone);
      throw new HttpError(410, 'That code expired. Please send yourself a new one.');
    }
    if (Number(doc.attempts) >= PARENT_OTP_MAX_ATTEMPTS) {
      await baseStore.delete(ONBOARDING.otps, phone);
      throw new HttpError(429, 'Too many wrong codes. Ask for a new one.');
    }

    const devCode = /^\d{4,8}$/.test(DEV_OTP_VALUE) && code === DEV_OTP_VALUE;
    const matches = devCode || safeEqual(hashCode(phone, code), String(doc.codeHash || ''));
    if (!matches) {
      await baseStore.set(ONBOARDING.otps, phone, {
        ...doc,
        attempts: Number(doc.attempts || 0) + 1,
        lastAttemptAt: nowIso(),
      });
      throw new HttpError(401, 'That code is not right. Check the digits and try again.');
    }

    await baseStore.delete(ONBOARDING.otps, phone);
    const name = shortText(body.name, 80);
    const user = await parentUserFor(phone, name ? { name } : null);
    setParentSessionCookie(req, res, { phone, name: user.name });

    const draft = await draftForPhone(phone);
    await logEvent('auth', `Parent ${phone} signed in with a phone code`, { ip: req.ip });
    res.json({
      ok: true,
      phone,
      name: user.name || '',
      expiresIn: PARENT_TOKEN_TTL,
      draft: draft ? await draftPayload(req, draft) : null,
    });
  })
);

app.post('/api/start/logout', (req, res) => {
  clearParentSessionCookie(req, res);
  res.json({ ok: true });
});

/* --------------------- 14B/14D: business phone verification ---------------- */

/**
 * A vendor/partner application (and phone sign-in) is only accepted for a number
 * that answered a one-time code. The browser never gets to assert "verified":
 * the code is exchanged for a signed ticket, and the ticket is what the submit /
 * sign-in route checks.
 */
app.post(
  '/api/onboarding/send-otp',
  asyncHandler(async (req, res) => {
    limitByIp(req.ip, 12, 60 * 60 * 1000, 'application-otp-send');
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    res.setHeader('Cache-Control', 'no-store');
    const result = await applicationOtp.send({
      phone: body.phone,
      countryCode: body.countryCode,
      journey: body.journey,
    });
    res.json({ ok: true, ...result });
  })
);

app.post(
  '/api/onboarding/verify-otp',
  asyncHandler(async (req, res) => {
    limitByIp(req.ip, 30, 60 * 60 * 1000, 'application-otp-verify');
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    res.setHeader('Cache-Control', 'no-store');
    const result = await applicationOtp.verify({
      phone: body.phone,
      countryCode: body.countryCode,
      code: body.code,
      journey: body.journey,
    });
    await logEvent('auth', `Phone ${result.phone} verified for the ${result.journey} application`, {
      ip: req.ip,
    });
    res.json({ ok: true, ...result });
  })
);


/* ------------------------- draft site (step 2 onward) ---------------------- */

function newDraftSlug() {
  return `temp-${crypto.randomBytes(5).toString('hex')}`;
}

/** `aarav-birthday`, offered as a starting point in step 4 (never claimed here). */
function suggestedSlugFor(draft) {
  const first = (Array.isArray(draft.kids) && draft.kids[0]) || {};
  const base = provisioning.slugify(`${first.name || 'birthday'}-birthday`, 48);
  return onboarding.normalizeSlug(base) || 'birthday-party';
}

async function slugAvailability(candidate) {
  const slug = onboarding.normalizeSlug(candidate);
  if (!slug) {
    return {
      slug: '',
      available: false,
      message: 'Use 2-60 letters, numbers or dashes (no spaces).',
    };
  }
  if (RESERVED_SLUGS.has(slug)) {
    return { slug, available: false, message: `“${slug}” is reserved - please pick another address.` };
  }
  const existing = await baseStore.get(C.tenants, slug);
  if (existing) {
    return { slug, available: false, message: `“${slug}” is already taken. Try ${slug}-2.` };
  }
  return { slug, available: true, message: `/${slug} is available.` };
}

/** Writes a draft (the tenant document) without touching any tenant collection. */
async function saveDraft(req, draft, patch) {
  const next = { ...draft, ...patch, updatedAt: nowIso() };
  await baseStore.set(C.tenants, next.slug, next);
  invalidateTenantCache(next.slug);
  return next;
}

app.get(
  '/api/start/draft',
  requireParent,
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const draft = await draftForPhone(req.parentSession.phone);
    if (!draft) return res.json({ ok: true, draft: null });
    res.json({ ok: true, draft: { ...(await draftPayload(req, draft)), suggestedSlug: suggestedSlugFor(draft) } });
  })
);

app.post(
  '/api/start/draft',
  requireParent,
  asyncHandler(async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const details = onboarding.normalizeDraftDetails(body.details || body);
    const phone = req.parentSession.phone;

    // A host may build another site at any time: every site is its own
    // subscription, so a live one is not a reason to refuse a new draft.
    let draft = await draftForPhone(phone);
    const kids = details.kids;
    const first = kids[0];
    const now = nowIso();
    let created = false;

    if (!draft) {
      created = true;
      const slug = newDraftSlug();
      draft = {
        id: slug,
        slug,
        status: 'draft',
        published: false,
        singleChild: true,
        ownerId: phone,
        ownerPhone: phone,
        parent: { name: details.parentName, phone, email: details.parentEmail },
        kids,
        child: { name: first.name, birthday: first.dateOfBirth, turning: first.turningAge },
        draft: {
          journey: 'parent',
          venueName: details.venueName,
          venueAddress: details.venueAddress,
          accentColor: details.accentColor,
        },
        // The spec's `tenant.draftDetails`: exactly what the parent entered.
        draftDetails: {
          parentName: details.parentName,
          parentEmail: details.parentEmail,
          kids,
          venueName: details.venueName,
          venueAddress: details.venueAddress,
        },
        media: { mode: 'none', uploads: [], driveFolder: '', driveFolderId: '', introVideo: '' },
        theme: '',
        desiredSlug: '',
        planId: '',
        payment: null,
        source: 'wizard',
        createdAt: now,
        updatedAt: now,
      };
    } else {
      draft = {
        ...draft,
        parent: { ...(draft.parent || {}), name: details.parentName, phone, email: details.parentEmail },
        kids,
        child: { name: first.name, birthday: first.dateOfBirth, turning: first.turningAge },
        draft: {
          ...(draft.draft || {}),
          journey: 'parent',
          venueName: details.venueName,
          venueAddress: details.venueAddress,
          accentColor: details.accentColor,
        },
        draftDetails: {
          parentName: details.parentName,
          parentEmail: details.parentEmail,
          kids,
          venueName: details.venueName,
          venueAddress: details.venueAddress,
        },
        updatedAt: now,
      };
    }

    await baseStore.set(C.tenants, draft.slug, draft);
    invalidateTenantCache(draft.slug);
    await parentUserFor(phone, { name: details.parentName, email: details.parentEmail });
    // Keep the shared identity's email current: a vendor/partner account that
    // uses this address then opens its portal without another sign-in.
    accounts.set(req, res, { phone, name: details.parentName, email: details.parentEmail });

    res.status(created ? 201 : 200).json({
      ok: true,
      draft: { ...(await draftPayload(req, draft)), suggestedSlug: suggestedSlugFor(draft) },
      message: 'Saved - your site details are in.',
    });
  })
);

/* ------------------------- platform media uploader ------------------------- */

/**
 * 12B step 3 / 12D / 15B: parent photo uploads.
 *
 * The browser sends one raw file per request (no multipart dependency), with
 * `x-file-name` and the real Content-Type. Storage is chosen per request:
 *
 *   - PLATFORM_DRIVE_* configured - the Super Admin's Drive (`Tenant_<slug>/`)
 *     through lib/platform-drive, and the row keeps the public Drive URL;
 *   - otherwise - `public/uploads/<slug>/`, served through the guarded
 *     `/uploads/...` route, so a draft's photos stay private until it is paid for.
 */
app.post(
  '/api/dashboard/upload',
  requireTenantOwnership,
  express.raw({ type: () => true, limit: '12mb' }),
  asyncHandler(async (req, res) => {
    const tenant = req.tenant;
    if (tenant.slug === DEFAULT_TENANT_ID) {
      throw new HttpError(403, 'The legacy site uses Google Drive only.');
    }
    if (!Buffer.isBuffer(req.body)) throw new HttpError(400, 'Send the file as the request body.');

    const declared = onboarding.verifyUpload(req.body, req.get('content-type'));
    const uploads = tenantUploads(tenant);
    const quota = await mediaQuotaForTenant(tenant);
    if (uploads.length >= quota) {
      throw new HttpError(
        403,
        `Your plan allows ${quota} uploaded photo${quota === 1 ? '' : 's'}. Remove one, or pick a bigger plan at checkout.`,
        { quota: { used: uploads.length, limit: quota } }
      );
    }

    let originalName = '';
    try {
      originalName = decodeURIComponent(String(req.get('x-file-name') || ''));
    } catch {
      originalName = String(req.get('x-file-name') || '');
    }

    const id = onboarding.newUploadId();
    const row = {
      id,
      name: onboarding.safeFileName(originalName) || `Memory ${uploads.length + 1}`,
      kind: declared.kind,
      size: req.body.length,
      at: nowIso(),
    };

    if (platformDrive.isConfigured()) {
      // 15A/15B: folder per tenant, file link-shared, URL stored on the row.
      let uploaded;
      try {
        uploaded = await platformDrive.uploadFile(
          tenant.slug,
          tenant.slug,
          req.body,
          `${id}.${declared.ext}`,
          declared.mime
        );
      } catch (err) {
        console.error(`[upload] ${tenant.slug}: ${err.message}`);
        throw new HttpError(502, 'Photo storage is not available right now. Please try again in a minute.');
      }
      row.url = uploaded.url;
      row.driveId = uploaded.id;
      row.storage = 'platform-drive';
    } else {
      const why = platformDrive.status().reason;
      console.warn(
        `[upload] Platform Drive not configured, using local fallback.${why ? ` (${why})` : ''}`
      );
      const dir = uploadDirFor(tenant.slug);
      if (!dir) throw new HttpError(400, 'That site cannot accept uploads.');
      await fs.promises.mkdir(dir, { recursive: true });

      const fileName = `${id}.${declared.ext}`;
      await fs.promises.writeFile(path.join(dir, fileName), req.body);
      row.url = `/uploads/${encodeURIComponent(tenant.slug)}/${fileName}`;
      row.storage = 'local';
    }

    const media = {
      ...(tenant.media && typeof tenant.media === 'object' ? tenant.media : {}),
      mode: 'platform',
      storage: row.storage,
      uploads: [...uploads, row],
      lastVerified: nowIso(),
    };
    await saveTenantDocument(tenant, { media });

    res.status(201).json({
      ok: true,
      file: onboarding.uploadView(row),
      quota: { used: uploads.length + 1, limit: quota },
      message: 'Photo added.',
    });
  })
);

app.delete(
  '/api/dashboard/upload/:id',
  requireTenantOwnership,
  asyncHandler(async (req, res) => {
    const tenant = req.tenant;
    const id = shortText(req.params.id, 60);
    const uploads = tenantUploads(tenant);
    const row = uploads.find((item) => item.id === id);
    if (!row) throw new HttpError(404, 'That photo is not on this site any more.');

    const remaining = uploads.filter((item) => item.id !== id);
    const media = {
      ...(tenant.media && typeof tenant.media === 'object' ? tenant.media : {}),
      uploads: remaining,
    };
    await saveTenantDocument(tenant, { media });

    // Best effort: the row is gone even if the file already was. A Task 15 row
    // lives in the platform Drive and is deleted through the API; a local row
    // stays in the folder it was created in (a pre-publish temp slug).
    const driveFileId = row.driveId || (/^\/uploads\//.test(String(row.url || '')) ? '' : drive.fileIdFrom(row.url));
    if (driveFileId && platformDrive.isConfigured()) {
      const removed = await platformDrive.deleteFile(driveFileId);
      if (!removed.ok) {
        console.warn(`[upload] Drive file ${driveFileId} was not deleted: ${removed.reason}`);
      }
    } else {
      try {
        const parts = String(row.url || '')
          .split('/')
          .filter(Boolean);
        const folder = parts[0] === 'uploads' && parts[1] ? parts[1] : tenant.slug;
        const fileName = parts.length ? parts[parts.length - 1] : '';
        if (fileName) await fs.promises.unlink(path.join(uploadDirFor(folder), fileName));
      } catch {
        /* already deleted */
      }
    }

    const quota = await mediaQuotaForTenant({ ...tenant, media });
    res.json({
      ok: true,
      removed: id,
      quota: { used: remaining.length, limit: quota },
      message: 'Photo removed.',
    });
  })
);

/* --------------------- step 5: pay to publish the draft -------------------- */

/**
 * Creates the Cashfree order for an existing draft. Unlike the landing-page
 * checkout this never creates a tenant: `order.draftSlug` tells the webhook to
 * publish the site the parent already built.
 */
async function createDraftPublishOrder({ req, draft, planId, couponCode } = {}) {
  const plan = await platform.plan(planId);
  if (!plan || !plan.active) throw new HttpError(404, 'That plan is not available.');
  if (!(plan.price > 0)) throw new HttpError(400, 'That plan has no payable amount configured.');

  const uploads = tenantUploads(draft);
  const quota = onboarding.mediaQuotaForPlan(plan);
  if (uploads.length > quota) {
    throw new HttpError(
      400,
      `${plan.name} includes ${quota} uploaded photo${quota === 1 ? '' : 's'} and your site has ${uploads.length}. Pick a bigger plan or remove some photos.`
    );
  }

  const desired = onboarding.normalizeSlug(draft.desiredSlug);
  if (!desired) throw new HttpError(400, 'Pick the web address for your site before paying.');
  const availability = await slugAvailability(desired);
  if (!availability.available) throw new HttpError(409, availability.message);

  const view = onboarding.draftDetails(draft);
  const firstKid = view.kids[0] || {};
  const parentSnapshot = {
    name: view.parentName,
    phone: view.parentPhone,
    email: view.parentEmail,
    childName: firstKid.name || '',
    childBirthday: firstKid.dateOfBirth || '',
    partyDate: firstKid.partyDate || '',
    venueName: view.venueName,
    venueAddress: view.venueAddress,
    accentColor: view.accentColor,
  };

  let couponQuote = null;
  let payable = Math.round(Number(plan.price) * 100) / 100;
  const wantedCoupon = coupons.normalizeCode(couponCode);
  if (wantedCoupon) {
    try {
      couponQuote = await coupons.consume(baseStore, wantedCoupon, { planId: plan.id, amount: plan.price });
    } catch (err) {
      throw new HttpError(Number(err.status) || 400, err.message);
    }
    payable = couponQuote.finalAmount;
    if (!(payable > 0)) {
      await coupons.release(baseStore, couponQuote.coupon && couponQuote.coupon.id);
      throw new HttpError(400, 'That coupon covers the full price. Please pick another plan or coupon.');
    }
  }
  const discountAmount = couponQuote ? couponQuote.discount : 0;

  const orderId = `draft_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
  const returnToken = crypto.randomBytes(24).toString('hex');
  const baseUrl = publicBaseUrl(req);
  const provider = await paymentProviderFor();

  let created;
  try {
    created = await provider.createOrder({
      orderId,
      amount: payable,
      currency: plan.currency,
      customer: {
        id: parentSnapshot.phone,
        name: parentSnapshot.name,
        email: parentSnapshot.email || 'care@littlemunchkins.in',
        phone: parentSnapshot.phone,
      },
      notes: {
        planId: plan.id,
        planName: plan.name,
        child: parentSnapshot.childName,
        draft: draft.slug,
        ...(couponQuote ? { coupon: couponQuote.coupon.code, discount: String(discountAmount) } : {}),
      },
      returnUrl: checkoutSuccessUrl(baseUrl, '{order_id}', returnToken),
      notifyUrl: `${baseUrl}${CASHFREE_WEBHOOK_PATH}`,
    });
  } catch (err) {
    await coupons.release(baseStore, couponQuote && couponQuote.coupon && couponQuote.coupon.id);
    throw new HttpError(Number(err.status) || 502, err.message);
  }

  const now = nowIso();
  const record = {
    id: orderId,
    kind: 'draft-publish',
    provider: 'cashfree',
    draftSlug: draft.slug,
    planId: plan.id,
    plan: {
      id: plan.id,
      name: plan.name,
      price: plan.price,
      currency: plan.currency,
      durationDays: plan.durationDays,
      maxGuests: plan.maxGuests,
      mediaQuota: onboarding.mediaQuotaForPlan(plan),
    },
    parent: parentSnapshot,
    originalAmount: plan.price,
    discountAmount,
    ...(couponQuote ? { couponId: couponQuote.coupon.id, couponCode: couponQuote.coupon.code } : {}),
    amount: payable,
    currency: plan.currency,
    status: 'created',
    mock: Boolean(created.mock),
    returnTokenHash: hashReturnToken(returnToken),
    returnTokenExpiresAt: new Date(Date.now() + PAYMENT_RETURN_TTL * 1000).toISOString(),
    siteBaseUrl: baseUrl,
    createdAt: now,
    updatedAt: now,
  };
  await baseStore.set(C.payments, orderId, record);

  return {
    record,
    order: {
      id: orderId,
      provider: 'cashfree',
      planId: plan.id,
      kind: 'draft-publish',
      originalAmount: plan.price,
      discountAmount,
      ...(couponQuote ? { couponCode: couponQuote.coupon.code } : {}),
      amount: payable,
      currency: plan.currency,
      paymentSessionId: created.paymentSessionId || '',
      checkoutUrl: created.checkoutUrl || '',
      environment:
        created.environment ||
        (String(process.env.CASHFREE_ENV).toLowerCase() === 'production' ? 'production' : 'sandbox'),
      mock: Boolean(created.mock),
      ...(created.mock ? { returnToken } : {}),
      draftSlug: draft.slug,
      desiredSlug: desired,
    },
  };
}

app.post(
  '/api/start/checkout',
  requireParent,
  asyncHandler(async (req, res) => {
    limitByIp(req.ip, 20, 60 * 60 * 1000, 'draft-checkout');
    const draft = await draftForPhone(req.parentSession.phone);
    if (!draft) throw new HttpError(404, 'Build your site before paying for it.');

    const checklist = onboarding.draftChecklist(draft);
    const missing = [
      !checklist.details ? 'your child details' : '',
      !checklist.theme ? 'a theme' : '',
      !checklist.slug ? 'a web address' : '',
    ].filter(Boolean);
    if (missing.length) throw new HttpError(400, `Add ${missing.join(', ')} before publishing.`);

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { record, order } = await createDraftPublishOrder({
      req,
      draft,
      planId: body.planId || body.plan,
      couponCode: body.couponCode || body.coupon || '',
    });

    await logEvent('onboarding', `Draft ${draft.slug} started checkout on ${record.planId}`, {
      orderId: order.id,
      amount: order.amount,
    });
    res.status(201).json({ ok: true, order, draftSlug: draft.slug });
  })
);

/* -------------------------------------------------------------------------- */
/*               Task 12C: vendor & partner onboarding journeys              */
/* -------------------------------------------------------------------------- */

const APPLICATION_COLLECTIONS = { vendor: 'vendorApplications', partner: 'partnerApplications' };
const APPLICATION_JOURNEYS = ['vendor', 'partner'];

function applicationDraftId(journey, phone) {
  return `${journey}_${String(phone || '').replace(/\D/g, '')}`;
}

function modelError(err) {
  const status = Number(err && err.status) || 400;
  return new HttpError(status, (err && err.message) || 'Please check those details.');
}

async function applicationDraftFor(phone, journey) {
  return baseStore.get(ONBOARDING.drafts, applicationDraftId(journey, phone));
}

/** The wizard's view of a vendor/partner application draft. */
async function applicationPayload(draft) {
  const config = await platform.get(true);
  const fees = onboarding.onboardingFees(config);
  const business = draft.business || {};
  return {
    journey: draft.journey,
    status: draft.status || 'draft',
    business: business.businessName ? business : null,
    profile: draft.profile || null,
    payout: draft.payoutSummary || null,
    product: draft.product || null,
    ready: {
      business: Boolean(business.businessName && business.email),
      profile: Boolean(draft.profile && draft.profile.about),
      payout: Boolean(draft.payoutSummary),
      product: draft.journey === 'vendor' ? Boolean(draft.product) : true,
    },
    fee: fees[draft.journey] || 0,
    feePaid: Boolean(draft.feePaidAt),
    // Task 14B: the wizard shows "✅ Phone verified" and only then enables submit.
    phone: draft.phone || '',
    phoneVerified: draft.phoneVerified === true,
    phoneVerifiedAt: draft.phoneVerifiedAt || null,
    applicationId: draft.applicationId || null,
    submittedAt: draft.submittedAt || null,
  };
}

app.get(
  '/api/start/application',
  requireParent,
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const journey = String((req.query && req.query.journey) || '').toLowerCase();
    if (!APPLICATION_JOURNEYS.includes(journey)) throw new HttpError(400, 'Choose vendor or partner.');
    const draft = await applicationDraftFor(req.parentSession.phone, journey);
    res.json({ ok: true, application: draft ? await applicationPayload(draft) : null });
  })
);

app.post(
  '/api/start/application',
  requireParent,
  asyncHandler(async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const journey = String(body.journey || '').toLowerCase();
    if (!APPLICATION_JOURNEYS.includes(journey)) throw new HttpError(400, 'Choose vendor or partner.');
    const phone = req.parentSession.phone;

    const existing = (await applicationDraftFor(phone, journey)) || null;
    if (existing && existing.status === 'submitted') {
      throw new HttpError(409, 'This application has already been submitted. We review new applications within 2 working days.');
    }

    const now = nowIso();
    const draft = existing || {
      id: applicationDraftId(journey, phone),
      journey,
      phone,
      status: 'draft',
      createdAt: now,
    };
    draft.updatedAt = now;

    if (body.business !== undefined) {
      try {
        draft.business = onboarding.normalizeBusinessDetails(journey, body.business);
      } catch (err) {
        throw modelError(err);
      }
    }

    if (body.profile !== undefined) {
      const profile = body.profile && typeof body.profile === 'object' ? body.profile : {};
      draft.profile = {
        tagline: shortText(profile.tagline, 160),
        about: shortText(profile.about, 1000),
        city: shortText(profile.city || (draft.business && draft.business.city), 80),
        updatedAt: now,
      };
    }

    if (body.payout) {
      try {
        if (journey === 'vendor') {
          const bank = marketplaceModel.normalizeBankDetails(body.payout);
          draft.payout = marketplaceModel.encryptBankDetails(bank);
          draft.payoutSummary = marketplaceModel.bankSummary(bank);
        } else {
          const account = partnersModel.normalizePayoutAccount(body.payout);
          draft.payout = partnersModel.encryptPayoutAccount(account);
          draft.payoutSummary = partnersModel.payoutSummary(account);
        }
      } catch (err) {
        throw modelError(err);
      }
    }

    if (journey === 'vendor' && body.product) {
      const raw = body.product && typeof body.product === 'object' ? body.product : {};
      try {
        draft.product = marketplaceModel.normalizeProduct({
          ...raw,
          weightGrams: raw.weightGrams || 500,
          dimensions: raw.dimensions || { length: 20, width: 15, height: 10 },
          deliveryZones: ['all_india'],
          estimatedDeliveryDays: raw.estimatedDeliveryDays || '3-5 days',
          returnPolicy: raw.returnPolicy || 'No returns on personalised items.',
          images: [],
        });
      } catch (err) {
        throw modelError(err);
      }
    }

    // Task 14B: the wizard's explicit "Send OTP" step. A valid ticket marks the
    // draft verified; an expired/garbage one is refused rather than ignored.
    if (body.phoneTicket !== undefined) {
      const verifiedPhone = applicationOtp.normalize(draft.phone);
      if (!verifiedPhone || !applicationOtp.verifyTicket(body.phoneTicket, { phone: verifiedPhone, journey })) {
        throw new HttpError(400, 'That phone verification expired. Send a fresh OTP and try again.');
      }
      draft.phone = verifiedPhone;
      draft.phoneVerified = true;
      draft.phoneVerifiedAt = now;
    }

    await baseStore.set(ONBOARDING.drafts, draft.id, draft);
    res.status(existing ? 200 : 201).json({
      ok: true,
      application: await applicationPayload(draft),
      message: 'Saved - your profile is coming together.',
    });
  })
);

/**
 * Copies a wizard draft into the application collection the Super Admin already
 * reviews. Idempotent: a retried webhook returns the first application id.
 */
async function submitOnboardingApplication(draft, { phoneVerified = false } = {}) {
  if (!draft) throw new HttpError(404, 'That application draft no longer exists.');
  if (draft.applicationId && draft.status === 'submitted') {
    return { applicationId: draft.applicationId, journey: draft.journey, duplicate: true };
  }
  // Task 14B: no verified phone, no application in the review queue.
  const verified = phoneVerified === true || draft.phoneVerified === true;
  if (!verified) {
    throw new HttpError(
      400,
      'Verify your mobile number with the OTP before submitting your application.'
    );
  }

  const business = draft.business || {};
  const submittedAt = nowIso();
  const applicationId =
    draft.journey === 'vendor' ? marketplaceModel.randomId('vapp') : partnersModel.randomId('papp');

  if (draft.journey === 'vendor') {
    if (!draft.payout || !draft.product) {
      throw new HttpError(400, 'Add your bank details and one test product before going live.');
    }
    const [applications, vendors] = await Promise.all([
      baseStore.list(APPLICATION_COLLECTIONS.vendor),
      baseStore.list('vendors'),
    ]);
    const activeStatuses = ['submitted', 'under_review', 'approved', 'more_info_required'];
    const email = String(business.email || '').toLowerCase();
    if (
      applications.some(
        (row) => activeStatuses.includes(row.status) && String(row.email || '').toLowerCase() === email
      )
    ) {
      throw new HttpError(409, 'An application with this email is already being reviewed.');
    }
    if (vendors.some((vendor) => String(vendor.email || '').toLowerCase() === email)) {
      throw new HttpError(409, 'This email already has a vendor account. Please sign in instead.');
    }

    let input;
    try {
      input = marketplaceModel.normalizeApplication({
        businessName: business.businessName,
        contactName: business.contactName,
        email: business.email,
        phone: draft.phone,
        category: business.category,
        line1: business.line1,
        line2: business.line2,
        city: business.city,
        state: business.state,
        pincode: business.pincode,
        gstNumber: business.gstNumber,
        panNumber: business.panNumber,
        businessRegistration: business.businessRegistration,
        bankDetails: marketplaceModel.decryptBankDetails(draft.payout),
        agreeToTerms: true,
      });
    } catch (err) {
      throw modelError(err);
    }

    await baseStore.set(APPLICATION_COLLECTIONS.vendor, applicationId, {
      id: applicationId,
      businessName: input.businessName,
      contactName: input.contactName,
      email: input.email,
      phone: input.phone,
      address: input.address,
      addressParts: input.addressParts,
      category: input.category,
      gstNumber: input.gstNumber,
      panNumber: input.panNumber,
      businessRegistration: input.businessRegistration,
      bankDetails: marketplaceModel.encryptBankDetails(input.bankDetails),
      bankSummary: marketplaceModel.bankSummary(input.bankDetails),
      profile: draft.profile || null,
      testProduct: draft.product || null,
      status: 'submitted',
      // Task 14B: proof that this number answered an OTP before submission.
      phoneVerified: true,
      phoneVerifiedAt: draft.phoneVerifiedAt || submittedAt,
      submittedAt,
      reviewedAt: null,
      reviewedBy: null,
      reviewNotes: null,
      rejectionReason: null,
      vendorId: null,
      source: 'wizard',
      feePaidAt: draft.feePaidAt || null,
      feeOrderId: draft.feeOrderId || null,
    });

    await notifyApplicationByEmail('vendor', input, applicationId);
  } else {
    if (!draft.payout) throw new HttpError(400, 'Add your payout details before going live.');

    const [applications, partners] = await Promise.all([
      baseStore.list(APPLICATION_COLLECTIONS.partner),
      baseStore.list('partners'),
    ]);
    const email = String(business.email || '').toLowerCase();
    const phone = String(draft.phone || '');
    if (
      applications.some((row) => row.status !== 'rejected' && String(row.email || '').toLowerCase() === email) ||
      partners.some((partner) => String(partner.email || '').toLowerCase() === email)
    ) {
      throw new HttpError(409, 'An application or partner account already exists for this email.');
    }
    if (
      applications.some((row) => row.status !== 'rejected' && String(row.phone || '') === phone) ||
      partners.some((partner) => String(partner.phone || '') === phone)
    ) {
      throw new HttpError(409, 'An application or partner account already exists for this phone number.');
    }

    let input;
    try {
      input = partnersModel.normalizeApplication({
        businessName: business.businessName,
        contactName: business.contactName,
        email: business.email,
        phone: draft.phone,
        businessType: business.businessType,
        address: business.address,
        city: business.city,
        panNumber: business.panNumber,
        gstNumber: business.gstNumber,
        website: business.website,
        agreeToTerms: true,
      });
    } catch (err) {
      throw modelError(err);
    }

    await baseStore.set(APPLICATION_COLLECTIONS.partner, applicationId, {
      id: applicationId,
      ...input,
      profile: draft.profile || null,
      payoutAccount: draft.payout,
      payoutSummary: draft.payoutSummary || null,
      status: 'submitted',
      // Task 14B: proof that this number answered an OTP before submission.
      phoneVerified: true,
      phoneVerifiedAt: draft.phoneVerifiedAt || submittedAt,
      submittedAt,
      reviewedAt: null,
      reviewedBy: null,
      reviewNotes: null,
      rejectionReason: null,
      partnerId: null,
      source: 'wizard',
      feePaidAt: draft.feePaidAt || null,
      feeOrderId: draft.feeOrderId || null,
    });

    await notifyApplicationByEmail('partner', input, applicationId);
  }

  await baseStore.set(ONBOARDING.drafts, draft.id, {
    ...draft,
    status: 'submitted',
    applicationId,
    submittedAt,
    updatedAt: submittedAt,
  });
  return { applicationId, journey: draft.journey, duplicate: false };
}

/** The "we got your application" email. A mail outage never blocks the submit. */
async function notifyApplicationByEmail(journey, input, applicationId) {
  try {
    const send = journey === 'vendor' ? sendVendorApplicationReceived : sendPartnerApplicationReceived;
    await send({
      to: input.email,
      contactName: input.contactName,
      businessName: input.businessName,
      applicationId,
    });
  } catch (err) {
    console.warn(`[onboarding] ${journey} application email failed for ${applicationId}: ${err.message}`);
  }
}

/** A one-off activation fee order for a vendor/partner draft. */
async function createApplicationFeeOrder({ req, draft, fee }) {
  const config = await platform.get(true);
  const currency = config.tax.currency || 'INR';
  const business = draft.business || {};
  const orderId = `${draft.journey}_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
  const returnToken = crypto.randomBytes(24).toString('hex');
  const baseUrl = publicBaseUrl(req);
  const provider = await paymentProviderFor();

  const created = await provider.createOrder({
    orderId,
    amount: fee,
    currency,
    customer: {
      id: draft.phone,
      name: business.contactName || business.businessName,
      email: business.email,
      phone: draft.phone,
    },
    notes: {
      kind: `${draft.journey}-activation`,
      business: business.businessName || '',
      application: draft.id,
    },
    returnUrl: checkoutSuccessUrl(baseUrl, '{order_id}', returnToken),
    notifyUrl: `${baseUrl}${CASHFREE_WEBHOOK_PATH}`,
  });

  const now = nowIso();
  const record = {
    id: orderId,
    kind: `${draft.journey}-activation`,
    provider: 'cashfree',
    applicationId: draft.id,
    journey: draft.journey,
    planId: null,
    plan: null,
    parent: { name: business.contactName || '', phone: draft.phone, email: business.email || '' },
    businessName: business.businessName || '',
    amount: fee,
    currency,
    status: 'created',
    mock: Boolean(created.mock),
    returnTokenHash: hashReturnToken(returnToken),
    returnTokenExpiresAt: new Date(Date.now() + PAYMENT_RETURN_TTL * 1000).toISOString(),
    siteBaseUrl: baseUrl,
    createdAt: now,
    updatedAt: now,
  };
  await baseStore.set(C.payments, orderId, record);

  return {
    record,
    order: {
      id: orderId,
      kind: record.kind,
      provider: 'cashfree',
      amount: fee,
      currency,
      paymentSessionId: created.paymentSessionId || '',
      checkoutUrl: created.checkoutUrl || '',
      environment:
        created.environment ||
        (String(process.env.CASHFREE_ENV).toLowerCase() === 'production' ? 'production' : 'sandbox'),
      mock: Boolean(created.mock),
      ...(created.mock ? { returnToken } : {}),
    },
  };
}

/**
 * The paid activation fee: mark the draft, then submit the application. Runs on
 * the same idempotent path as a tenant order.
 */
async function completeApplicationOrder({ orderId, order }) {
  const draft = await baseStore.get(ONBOARDING.drafts, order.applicationId);
  if (!draft) throw new HttpError(404, 'That application draft no longer exists.');

  const paidAt = nowIso();
  const updated = {
    ...draft,
    feePaidAt: paidAt,
    feeOrderId: orderId,
    feeAmount: order.amount,
    updatedAt: paidAt,
  };
  await baseStore.set(ONBOARDING.drafts, draft.id, updated);
  const result = await submitOnboardingApplication(updated);
  await baseStore.update(C.payments, orderId, {
    status: 'paid',
    provisioned: true,
    provisionedAt: paidAt,
    paidAt,
    applicationId: result.applicationId,
    updatedAt: paidAt,
  });

  return {
    duplicate: Boolean(result.duplicate),
    slug: null,
    tenantId: null,
    applicationId: result.applicationId,
    journey: result.journey,
    siteUrl: '',
    dashboardUrl: startPathForJourney(result.journey),
    welcomeEmailStatus: 'skipped',
  };
}

app.post(
  '/api/start/application/submit',
  requireParent,
  asyncHandler(async (req, res) => {
    limitByIp(req.ip, 12, 60 * 60 * 1000, 'application-submit');
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const journey = String(body.journey || '').toLowerCase();
    if (!APPLICATION_JOURNEYS.includes(journey)) throw new HttpError(400, 'Choose vendor or partner.');

    const draft = await applicationDraftFor(req.parentSession.phone, journey);
    if (!draft) throw new HttpError(404, 'Add your business details before applying.');
    if (draft.status === 'submitted' && draft.applicationId) {
      return res.json({
        ok: true,
        submitted: true,
        applicationId: draft.applicationId,
        journey,
        message: 'Already submitted - we review new applications within 2 working days.',
      });
    }

    const view = await applicationPayload(draft);
    const missing = [
      !view.ready.business ? 'your business details' : '',
      !view.ready.profile ? 'a short profile' : '',
      !view.ready.payout ? 'payout details' : '',
      !view.ready.product ? 'one test product' : '',
    ].filter(Boolean);
    if (missing.length) throw new HttpError(400, `Add ${missing.join(', ')} before applying.`);

    // Task 14B: the phone is verified either by the wizard's OTP ticket or by the
    // signed-in parent session (step 1 of the same wizard is an OTP).
    const ticketVerified = Boolean(
      body.phoneTicket &&
        applicationOtp.verifyTicket(body.phoneTicket, {
          phone: applicationOtp.normalize(draft.phone),
          journey,
        })
    );
    const sessionVerified = Boolean(
      req.parentSession && req.parentSession.phone && req.parentSession.phone === draft.phone
    );
    if (!ticketVerified && !sessionVerified && draft.phoneVerified !== true) {
      throw new HttpError(
        400,
        'Verify your mobile number with the OTP before submitting your application.'
      );
    }
    if (!draft.phoneVerified) {
      draft.phoneVerified = true;
      draft.phoneVerifiedAt = nowIso();
      await baseStore.set(ONBOARDING.drafts, draft.id, draft);
    }

    if (view.fee > 0) {
      const { order } = await createApplicationFeeOrder({ req, draft, fee: view.fee });
      return res.status(201).json({
        ok: true,
        fee: view.fee,
        order,
        message: `Pay the ${journey} activation fee to submit your application.`,
      });
    }

    const result = await submitOnboardingApplication(draft);
    res.status(201).json({
      ok: true,
      submitted: true,
      applicationId: result.applicationId,
      journey,
      message: 'Application received. We review new applications within 2 working days.',
    });
  })
);





/** A theme is usable when it ships with the platform or Super Admin approved it. */
async function draftThemeId(candidate) {
  const id = String(candidate || '').trim().toLowerCase();
  if (!id) return '';
  if (!THEME_IDS.includes(id) && !AI_THEME_ID_RE.test(id)) return '';
  const config = await platform.get(true);
  const row = config.themes && config.themes[id];
  if (row && (row.status === 'hidden' || row.status === 'pending' || themeDeleted(row))) return '';
  if (AI_THEME_ID_RE.test(id) && (!row || typeof row !== 'object')) return '';
  return themeStylesheetExists(id) ? id : '';
}

app.post(
  '/api/start/draft/theme',
  requireParent,
  asyncHandler(async (req, res) => {
    const draft = await draftForPhone(req.parentSession.phone);
    if (!draft) throw new HttpError(404, 'Start by adding your child details first.');

    const theme = await draftThemeId((req.body || {}).theme);
    if (!theme) throw new HttpError(400, 'Pick one of the available themes.');

    const updated = await saveDraft(req, draft, { theme });
    res.json({
      ok: true,
      draft: { ...(await draftPayload(req, updated)), suggestedSlug: suggestedSlugFor(updated) },
      message: 'Theme saved - you can preview it in the next step.',
    });
  })
);

app.post(
  '/api/start/draft/slug',
  requireParent,
  asyncHandler(async (req, res) => {
    const draft = await draftForPhone(req.parentSession.phone);
    if (!draft) throw new HttpError(404, 'Start by adding your child details first.');

    const body = req.body || {};
    const wanted = body.slug !== undefined ? body.slug : suggestedSlugFor(draft);
    const availability = await slugAvailability(wanted);
    const save = body.save !== false;
    const updated =
      availability.available && save
        ? await saveDraft(req, draft, { desiredSlug: availability.slug })
        : draft;

    res.json({
      ok: true,
      ...availability,
      saved: Boolean(availability.available && save),
      draft: { ...(await draftPayload(req, updated)), suggestedSlug: suggestedSlugFor(updated) },
    });
  })
);

app.post(
  '/api/start/draft/media',
  requireParent,
  asyncHandler(async (req, res) => {
    const draft = await draftForPhone(req.parentSession.phone);
    if (!draft) throw new HttpError(404, 'Start by adding your child details first.');

    const body = req.body || {};
    const mode = String(body.mode || '').toLowerCase();
    const media = { ...(draft.media && typeof draft.media === 'object' ? draft.media : {}) };
    media.uploads = Array.isArray(media.uploads) ? media.uploads : [];

    if (mode === 'none') {
      media.mode = 'none';
      media.driveFolder = '';
      media.driveFolderId = '';
      media.lastVerified = null;
    } else if (mode === 'upload' || mode === 'platform') {
      media.mode = 'platform';
      media.lastVerified = nowIso();
    } else if (mode === 'drive') {
      const rawUrl = shortText(body.driveFolder || body.url, 600);
      if (!rawUrl) throw new HttpError(400, 'Paste the link to a Google Drive folder.');
      const folderId = drive.folderIdFrom(rawUrl);
      if (!folderId) {
        throw new HttpError(400, 'That is not a Google Drive folder link. Open the folder, click Share and copy the link.');
      }
      let folder;
      try {
        folder = await drive.listFolder(folderId);
      } catch (err) {
        throw new HttpError(
          400,
          err.message || 'Google Drive would not open that folder. Share it as “Anyone with the link”.'
        );
      }
      const photos = folder.files.filter((file) => file.kind === 'photo' || file.kind === 'gif').length;
      const videos = folder.files.filter((file) => file.kind === 'video').length;
      if (!photos && !videos) {
        throw new HttpError(400, 'That Drive folder has no photos or videos in it. Add some and paste the link again.');
      }
      media.mode = 'drive';
      media.driveFolder = driveFolderUrl(folderId);
      media.driveFolderId = folderId;
      media.folderTitle = shortText(folder.name, 120);
      media.lastVerified = nowIso();
      media.counts = { photos, videos };
    } else {
      throw new HttpError(400, 'Choose Google Drive, our uploader, or skip for now.');
    }

    const updated = await saveDraft(req, draft, { media });
    res.json({
      ok: true,
      media: onboarding.draftDetails(updated).media,
      counts: media.counts || null,
      draft: await draftPayload(req, updated),
      message:
        media.mode === 'drive'
          ? `Drive linked - ${media.counts ? media.counts.photos : 0} photos found.`
          : media.mode === 'platform'
            ? 'Platform uploads selected. Add your photos in the next step.'
            : 'Media step skipped for now.',
    });
  })
);

/** Creates the tenant from the immutable snapshot stored on the paid order. */
async function provisionTenantFromOrder({ orderId, order } = {}) {
  if (!order || !order.parent || !order.plan) throw new Error('The order is missing its tenant details.');
  return provisioning.provisionTenant(
    { ...order.parent, ...(Array.isArray(order.kids) && order.kids.length ? { kids: order.kids } : {}) },
    order.plan,
    {
      store,
      platform,
      hashPassword,
      orderId,
      provider: 'cashfree',
      log: (message) => console.log(message),
    }
  );
}

/**
 * Task 12: the paid order belongs to a wizard draft. The draft is published in
 * place (final slug, own collections) and then removed.
 */
async function provisionDraftFromOrder({ orderId, order } = {}) {
  if (!order || !order.draftSlug || !order.plan) throw new Error('The order is missing its draft details.');
  const draft = await baseStore.get(C.tenants, order.draftSlug);
  if (!draft) throw new Error('This draft no longer exists - it may already have been published.');
  return provisioning.publishDraftTenant(draft, order.plan, {
    store,
    rawStore: baseStore,
    platform,
    hashPassword,
    orderId,
    provider: 'cashfree',
    log: (message) => console.log(message),
  });
}

/**
 * Sends the welcome email and receipt, then records exactly what happened.
 * Never throws: a mail outage must not undo a successful payment.
 */
async function deliverOrderEmails({ order, result, baseUrl } = {}) {
  const slug = result.slug;
  const siteUrl = `${baseUrl}/${slug}`;
  // The console is the same `/admin` page for every parent; it opens the site
  // named by `?site=` (or the hub when the number owns more than one). The
  // one-time token in the email opens it directly.
  const dashboardUrl = `${baseUrl}/admin?site=${encodeURIComponent(slug)}`;
  const loginToken = generateOneTimeToken(slug);
  const email = order.parent && order.parent.email;

  let welcomeStatus = 'missing';
  let welcomeError = '';
  let receiptStatus = 'missing';
  let receiptError = '';

  if (email) {
    try {
      const sent = await sendWelcomeEmail({
        to: email,
        parentName: order.parent.name,
        childName: order.parent.childName,
        siteUrl,
        dashboardUrl,
        password: result.adminPassword,
        loginToken,
      });
      welcomeStatus = sent && sent.ok ? 'sent' : sent && sent.skipped ? 'skipped' : 'failed';
      if (sent && sent.reason) welcomeError = sent.reason;
    } catch (err) {
      welcomeStatus = 'failed';
      welcomeError = err.message;
      console.error(`[email] welcome email failed for ${slug}: ${err.message}`);
    }

    try {
      const receipt = await sendPaymentReceipt({
        to: email,
        parentName: order.parent.name,
        orderId: order.id || '',
        amount: order.amount,
        currency: order.currency,
        planName: order.plan && order.plan.name,
        paidAt: nowIso(),
      });
      receiptStatus = receipt && receipt.ok ? 'sent' : receipt && receipt.skipped ? 'skipped' : 'failed';
      if (receipt && receipt.reason) receiptError = receipt.reason;
    } catch (err) {
      receiptStatus = 'failed';
      receiptError = err.message;
      console.error(`[email] receipt failed for ${slug}: ${err.message}`);
    }
  }

  const emailPatch = {
    welcomeEmailStatus: welcomeStatus,
    welcomeEmailAt: welcomeStatus === 'sent' ? nowIso() : null,
    welcomeEmailError: String(welcomeError || '').slice(0, 300),
    receiptEmailStatus: receiptStatus,
    receiptEmailError: String(receiptError || '').slice(0, 300),
    updatedAt: nowIso(),
  };
  await baseStore.update(C.tenants, slug, emailPatch).catch((err) => {
    console.warn(`[email] could not record email status for ${slug}: ${err.message}`);
  });

  // `lib/email.js` already prints `[email] password: …` when it skips a send
  // because `RESEND_API_KEY` is unset. That fallback cannot help when there was
  // no address on the order at all (`missing`) or Resend rejected the send
  // (`failed`): the only other copy of the first password is the checkout
  // success page, and it expires after `PAYMENT_RETURN_TTL`. Outside production
  // print it once here so the operator can still get in. Production stays quiet:
  // credentials never belong in a log.
  if ((welcomeStatus === 'missing' || welcomeStatus === 'failed') && process.env.NODE_ENV !== 'production') {
    console.log(
      `[provision] ${slug} has no emailed password (${welcomeStatus}${
        welcomeError ? `: ${welcomeError}` : ''
      }). Dev-only first password for /admin?site=${encodeURIComponent(slug)}: ${result.adminPassword}`
    );
  }

  return { ...emailPatch, loginToken, siteUrl, dashboardUrl };
}

/**
 * The one writer that turns a PAID order into a tenant. Cashfree retries, the
 * success page and the mock-pay button all funnel through here, so the same
 * payment can never create two sites.
 */
async function completePaidOrder({ orderId, provider, req } = {}) {
  const claim = await baseStore.transaction(async (tx) => {
    const current = await tx.get(C.payments, orderId);
    if (!current) return { missing: true };
    if ((current.status === 'paid' && current.slug) || (current.provisioned && current.slug)) {
      return { done: true, slug: current.slug, tenantId: current.tenantId, order: current };
    }
    const started = current.provisioningAt ? new Date(current.provisioningAt).getTime() : 0;
    if (current.status === 'provisioning' && started && Date.now() - started < 10 * 60 * 1000) {
      return { busy: true };
    }
    tx.update(C.payments, orderId, {
      status: 'provisioning',
      provisioningAt: nowIso(),
      updatedAt: nowIso(),
    });
    return { order: current };
  });

  if (claim.missing) throw new HttpError(404, 'Unknown order.');
  if (claim.done) {
    // A retried webhook must still finish partner bookkeeping if the first
    // attempt failed after the tenant was created. Both hooks are idempotent.
    if (partnerHooks && claim.order) {
      await partnerHooks
        .delegationAfterProvision({
          orderId,
          order: { ...claim.order, id: orderId },
          result: { tenantId: claim.tenantId || claim.slug, slug: claim.slug },
        })
        .catch((err) => console.warn(`[partner] retry hook failed for ${orderId}: ${err.message}`));
    }
    return { duplicate: true, slug: claim.slug, tenantId: claim.tenantId };
  }
  if (claim.busy) throw new HttpError(409, 'This order is already being provisioned.');

  const order = { ...claim.order, id: orderId };

  // Vendor/partner activation fee: no tenant is created, the application is
  // submitted instead. Same idempotent claim, same webhook retries.
  if (order.applicationId) {
    try {
      return await completeApplicationOrder({ orderId, order });
    } catch (err) {
      await baseStore
        .update(C.payments, orderId, { status: 'created', provisioningAt: null, updatedAt: nowIso() })
        .catch(() => {});
      console.error(`[cashfree] application submit failed for ${orderId}:`, err);
      throw new HttpError(
        500,
        'Payment received but the application could not be submitted. The webhook will retry.'
      );
    }
  }

  let result;
  try {
    result = order.draftSlug
      ? await provisionDraftFromOrder({ orderId, order })
      : await provisionTenantFromOrder({ orderId, order });
  } catch (err) {
    // Release the claim so Cashfree's next retry can try again.
    await baseStore
      .update(C.payments, orderId, { status: 'created', provisioningAt: null, updatedAt: nowIso() })
      .catch(() => {});
    console.error(`[cashfree] provisioning failed for ${orderId}:`, err);
    throw new HttpError(500, 'Payment received but the site could not be created. The webhook will retry.');
  }

  invalidateTenantCache(result.slug);
  if (order.draftSlug) invalidateTenantCache(order.draftSlug);
  const baseUrl = String(order.siteBaseUrl || publicBaseUrl(req)).replace(/\/+$/, '');
  const paidAt = nowIso();

  // Publish the paid state before email runs: the success page must not wait on
  // Resend, and a duplicate webhook should already see the tenant.
  await baseStore.update(C.payments, orderId, {
    status: 'paid',
    provisioned: true,
    provisionedAt: paidAt,
    tenantId: result.tenantId,
    slug: result.slug,
    tenantSlug: result.slug,
    paidAt,
    lastWebhookAt: paidAt,
    credentialCipher: encryptCredential(result.adminPassword),
    credentialExpiresAt: new Date(Date.now() + PAYMENT_RETURN_TTL * 1000).toISOString(),
    updatedAt: paidAt,
  });

  const email = await deliverOrderEmails({ order, result, baseUrl });
  await baseStore
    .update(C.payments, orderId, {
      welcomeEmailStatus: email.welcomeEmailStatus,
      welcomeEmailAt: email.welcomeEmailAt,
      welcomeEmailError: email.welcomeEmailError,
      receiptEmailStatus: email.receiptEmailStatus,
      receiptEmailError: email.receiptEmailError,
      updatedAt: nowIso(),
    })
    .catch(() => {});

  // Partner programme: claim the referral (if any) and create a delegation
  // when this order was placed by a partner after the parent's consent.
  if (partnerHooks) {
    try {
      await partnerHooks.delegationAfterProvision({ orderId, order, result });
    } catch (err) {
      console.warn(`[partner] provision hook failed for ${orderId}: ${err.message}`);
    }
  }

  console.log(`[provision] ${result.slug} is live at ${email.siteUrl}; dashboard email ${email.welcomeEmailStatus}`);
  return {
    duplicate: false,
    slug: result.slug,
    tenantId: result.tenantId,
    siteUrl: email.siteUrl,
    dashboardUrl: email.dashboardUrl,
    welcomeEmailStatus: email.welcomeEmailStatus,
  };
}

/**
 * Super Admin "Retry webhook": re-reads the gateway's current state and runs the
 * same idempotent provisioning path as a real webhook. It never trusts a browser
 * supplied status.
 */
async function retrySubscriptionOrder(orderId) {
  const order = await baseStore.get(C.payments, orderId);
  if (!order) throw new HttpError(404, 'Subscription order not found.');
  const provider = await paymentProviderFor();
  let live;
  try {
    live = await provider.fetchOrder(orderId);
  } catch (err) {
    // Mock orders have no remote state. Re-running the idempotent local
    // provisioner is still useful when a previous email/steps failed.
    if (!provider.usingMock) throw err;
    live = { orderId, status: 'PAID', amount: order.amount, currency: order.currency };
  }
  const status = String(live.status || '').toUpperCase();
  const now = nowIso();
  if (status === 'PAID') {
    const result = await completePaidOrder({ orderId, provider });
    return { status, ...result };
  }
  await baseStore.update(C.payments, orderId, {
    lastWebhookStatus: status || 'UNKNOWN',
    lastWebhookAt: now,
    updatedAt: now,
  });
  return { status: status || 'UNKNOWN', duplicate: false, slug: order.slug || null };
}

app.get(
  ['/api/platform/plans', '/api/plans'],
  asyncHandler(async (req, res) => {
    const [plans, config] = await Promise.all([platform.plans(), platform.get()]);
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json({
      ok: true,
      plans: plans
        .filter((plan) => plan.active)
        .map((plan) => ({
          id: plan.id,
          name: plan.name,
          description: plan.description || '',
          price: plan.price,
          ...planPricingFields(plan),
          currency: plan.currency,
          durationDays: plan.durationDays,
          maxGuests: plan.maxGuests,
          mediaQuota: onboarding.mediaQuotaForPlan(plan),
          premiumThemes: Boolean(plan.premiumThemes),
          aiElements: plan.aiElements || {},
          addToCalendar: plan.addToCalendar !== false,
          trial: Boolean(plan.trial),
          features: plan.features,
        })),
      addons: (config.addons || [])
        .filter((addon) => addon.active !== false)
        .map((addon) => ({
          id: addon.id,
          name: addon.name,
          description: addon.description || '',
          kind: addon.kind,
          amount: Number(addon.amount) || 0,
          price: Number(addon.price) || 0,
          currency: addon.currency || config.tax.currency,
          planIds: Array.isArray(addon.planIds) ? addon.planIds : [],
          elementIds: Array.isArray(addon.elementIds) ? addon.elementIds : [],
        })),
      trial: config.trial,
      currency: config.tax.currency,
      currencySymbol: config.tax.currencySymbol,
    });
  })
);

/**
 * Landing-page coupon preview. The amount is always recomputed from the stored
 * plan price; the browser cannot hand us a cheaper base amount.
 */
app.post(
  '/api/checkout/validate-coupon',
  asyncHandler(async (req, res) => {
    limitByIp(req.ip, 60, 60 * 60 * 1000, 'coupon-preview');

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const planId = shortText(body.planId || body.plan, 80);
    const plan = planId ? await platform.plan(planId) : null;
    if (!plan || !plan.active) throw new HttpError(404, 'That plan is not available.');

    const quote = await coupons.quote(baseStore, {
      code: body.code || body.couponCode,
      planId: plan.id,
      amount: plan.price,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      valid: quote.valid,
      reason: quote.reason,
      code: quote.coupon ? quote.coupon.code : coupons.normalizeCode(body.code || body.couponCode),
      discount: quote.discount,
      originalAmount: Math.round(Number(plan.price) * 100) / 100,
      finalAmount: quote.finalAmount,
      coupon: quote.coupon,
    });
  })
);

/**
 * Task 14E: normalises the children a landing-page checkout collected. The first
 * child is also written to `parentData.childName` so every older reader (slug,
 * emails, config copy) keeps working.
 */
function normalizeCheckoutKids(rawKids, fallbackName = '') {
  const rows = Array.isArray(rawKids) ? rawKids : [];
  const cleaned = rows
    .map((kid) => (kid && typeof kid === 'object' ? kid : { name: kid }))
    .map((kid) => {
      const name = shortText(kid.name, 60);
      const age = Number(kid.turningAge !== undefined ? kid.turningAge : kid.age);
      return {
        name,
        turningAge: Number.isFinite(age) && age >= 1 ? Math.min(99, Math.trunc(age)) : null,
      };
    })
    .filter((kid) => kid.name);
  if (!cleaned.length && fallbackName) cleaned.push({ name: fallbackName, turningAge: null });
  return cleaned.slice(0, 6);
}

/**
 * One writer for subscription orders. Both the public landing checkout and the
 * partner-on-behalf checkout use it, so prices, validation and the Cashfree
 * handoff can never drift apart.
 */
async function createSubscriptionOrder({ req, planId, parent: input = {}, extra = {}, couponCode = '' } = {}) {
  const plan = await platform.plan(planId);
  if (!plan || !plan.active) throw new HttpError(404, 'That plan is not available.');
  if (plan.price <= 0) throw new HttpError(400, 'That plan has no payable amount configured.');

  // A number can buy more than one site (each with its own subscription), so the
  // checkout no longer refuses a phone that already owns one. The order itself is
  // still the only thing that provisions a tenant.

  // The redemption is reserved before Cashfree sees the order, so two parallel
  // checkouts can never both take the last use. A gateway failure gives it back.
  let couponQuote = null;
  let payable = Math.round(Number(plan.price) * 100) / 100;
  const wantedCoupon = coupons.normalizeCode(couponCode);
  if (wantedCoupon) {
    try {
      couponQuote = await coupons.consume(baseStore, wantedCoupon, {
        planId: plan.id,
        amount: plan.price,
      });
    } catch (err) {
      throw new HttpError(Number(err.status) || 400, err.message);
    }
    payable = couponQuote.finalAmount;
    if (!(payable > 0)) {
      await coupons.release(baseStore, couponQuote.coupon && couponQuote.coupon.id);
      throw new HttpError(400, 'This coupon covers the full price. Pick another plan or coupon.');
    }
  }
  const discountAmount = couponQuote ? couponQuote.discount : 0;

  const parentData = {
    name: shortText(input.name, 120),
    phone: normalizePhone(input.phone, input.countryCode),
    email: shortText(input.email, 200).toLowerCase(),
    childName: shortText(input.childName, 60),
    childBirthday: shortText(input.childBirthday, 30),
    partyDate: shortText(input.partyDate, 40),
    venueName: shortText(input.venueName, 120),
    venueAddress: shortText(input.venueAddress, 240),
    accentColor: shortText(input.accentColor, 7),
  };

  // Task 14E: 1, 2 or more children from the landing checkout.
  const kids = normalizeCheckoutKids(input.kids, parentData.childName);
  if (!parentData.childName && kids.length) parentData.childName = kids[0].name;
  if (kids.length && kids[0].turningAge) parentData.turning = kids[0].turningAge;

  if (!parentData.name) throw new HttpError(400, 'Enter the parent or host name.');
  if (!parentData.phone) throw new HttpError(400, 'Enter a valid mobile number with its country code.');
  if (!parentData.childName) throw new HttpError(400, "Enter the birthday child's name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(parentData.email)) {
    throw new HttpError(400, 'Enter a valid email address so we can send your site link and password.');
  }

  const orderId = `bc_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
  const returnToken = crypto.randomBytes(24).toString('hex');
  const baseUrl = publicBaseUrl(req);
  const provider = await paymentProviderFor();

  let created;
  try {
    created = await provider.createOrder({
      orderId,
      amount: payable,
      currency: plan.currency,
      customer: { id: parentData.phone, name: parentData.name, email: parentData.email, phone: parentData.phone },
      notes: {
        planId: plan.id,
        planName: plan.name,
        child: parentData.childName,
        ...(couponQuote ? { coupon: couponQuote.coupon.code, discount: String(discountAmount) } : {}),
      },
      returnUrl: checkoutSuccessUrl(baseUrl, '{order_id}', returnToken),
      notifyUrl: `${baseUrl}${CASHFREE_WEBHOOK_PATH}`,
    });
  } catch (err) {
    await coupons.release(baseStore, couponQuote && couponQuote.coupon && couponQuote.coupon.id);
    throw new HttpError(Number(err.status) || 502, err.message);
  }

  const record = {
    id: orderId,
    provider: 'cashfree',
    planId: plan.id,
    plan: {
      id: plan.id,
      name: plan.name,
      price: plan.price,
      currency: plan.currency,
      durationDays: plan.durationDays,
      maxGuests: plan.maxGuests,
    },
    parent: parentData,
    child: { name: parentData.childName, birthday: parentData.childBirthday },
    // Task 14E: every child the buyer listed, in order.
    kids,
    originalAmount: plan.price,
    discountAmount,
    ...(couponQuote
      ? {
          couponId: couponQuote.coupon.id,
          couponCode: couponQuote.coupon.code,
          couponReservedAt: nowIso(),
        }
      : {}),
    amount: payable,
    currency: plan.currency,
    status: 'created',
    paymentSessionId: created.paymentSessionId || '',
    mock: Boolean(created.mock),
    siteBaseUrl: baseUrl,
    returnTokenHash: hashReturnToken(returnToken),
    returnTokenExpiresAt: new Date(Date.now() + PAYMENT_RETURN_TTL * 1000).toISOString(),
    createdAt: nowIso(),
    updatedAt: nowIso(),
    ...extra,
  };
  await baseStore.set(C.payments, orderId, record);

  return {
    record,
    order: {
      id: orderId,
      provider: 'cashfree',
      planId: plan.id,
      originalAmount: plan.price,
      discountAmount,
      ...(couponQuote ? { couponCode: couponQuote.coupon.code } : {}),
      amount: payable,
      currency: plan.currency,
      paymentSessionId: created.paymentSessionId || '',
      checkoutUrl: created.checkoutUrl || '',
      environment:
        created.environment ||
        (String(process.env.CASHFREE_ENV).toLowerCase() === 'production' ? 'production' : 'sandbox'),
      mock: Boolean(created.mock),
      // Mock mode uses this to open its own success page; the real browser
      // gets the token inside Cashfree's return_url instead.
      ...(created.mock ? { returnToken } : {}),
    },
  };
}

app.post(
  '/api/checkout/create-order',
  asyncHandler(async (req, res) => {
    limitByIp(req.ip, 30, 60 * 60 * 1000, 'checkout-create');

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const parent = body.parent && typeof body.parent === 'object' ? body.parent : {};
    const child = body.child && typeof body.child === 'object' ? body.child : {};

    const created = await createSubscriptionOrder({
      req,
      planId: body.planId || body.plan || body.plan_id,
      couponCode: body.couponCode || body.coupon || '',
      parent: {
        name: body.parentName || parent.name,
        phone: body.phone || parent.phone,
        countryCode: body.countryCode || parent.countryCode,
        email: body.email || parent.email,
        childName: body.childName || child.name,
        childBirthday: body.childBirthday || child.birthday,
        partyDate: body.partyDate,
        venueName: body.venueName,
        venueAddress: body.venueAddress,
        accentColor: body.accentColor,
        // Task 14E: [{ name, turningAge }] from the "How many children?" block.
        ...(Array.isArray(body.kids) && body.kids.length ? { kids: body.kids } : {}),
      },
    });

    // Referral attribution is best-effort: a bad code must never block a sale.
    // The landing page sends the code in the body; the first-party cookie is a
    // fallback for clients that only followed the ?ref= link.
    const referralCode =
      body.referralCode || parseCookieHeader(req.headers.cookie).littlemunchkins_ref || '';
    if (partnerHooks && referralCode) {
      try {
        const referral = await partnerHooks.attachReferral({
          code: referralCode,
          phone: created.record.parent.phone,
          email: created.record.parent.email,
          name: created.record.parent.name,
          clickId: shortText(body.referralClickId, 80),
        });
        if (referral) {
          await baseStore.update(C.payments, created.order.id, {
            referralId: referral.referralId,
            partnerId: referral.partnerId,
            referralCode: referral.referralCode,
          });
        }
      } catch (err) {
        console.warn(`[partner] referral attach failed for ${created.order.id}: ${err.message}`);
      }
    }

    res.status(201).json({ ok: true, order: created.order });
  })
);

app.post(
  CASHFREE_WEBHOOK_PATH,
  asyncHandler(async (req, res) => {
    const provider = await paymentProviderFor();

    let event;
    try {
      event = await provider.verifyWebhook({ rawBody: req.rawBody, body: req.body, headers: req.headers });
    } catch (err) {
      console.warn(`[cashfree] rejected webhook: ${err.message}`);
      throw new HttpError(Number(err.status) || 401, 'Invalid Cashfree webhook.');
    }

    if (!event.orderId) throw new HttpError(400, 'Cashfree webhook has no order id.');

    // Gift-shop checkouts share the Cashfree account but live in their own
    // collection, so they are branched before the tenant-provisioning order.
    const giftShopCheckout = await baseStore.get(
      marketplaceModel.COLLECTIONS.pendingCarts,
      event.orderId
    );
    if (giftShopCheckout) {
      if (event.status !== 'PAID') {
        const failed = /fail|cancel|expire|drop/i.test(String(event.status || ''));
        await baseStore.update(marketplaceModel.COLLECTIONS.pendingCarts, event.orderId, {
          lastWebhookStatus: String(event.status || 'failed'),
          lastWebhookAt: nowIso(),
          updatedAt: nowIso(),
          ...(failed ? { status: 'failed' } : {}),
        });
        if (failed) {
          await releaseMarketplaceCheckoutCoupon({
            ...giftShopCheckout,
            status: 'failed',
            updatedAt: nowIso(),
          }).catch((err) => {
            console.warn(`[marketplace] coupon release failed for ${event.orderId}: ${err.message}`);
          });
        }
        return res.json({ ok: true, ignored: true, status: event.status });
      }
      if (Number(event.amount) > 0 && Number(event.amount) !== Number(giftShopCheckout.amount)) {
        throw new HttpError(409, 'Cashfree reported an amount that does not match the gift-shop checkout.');
      }
      const result = await completeMarketplaceOrder({ checkoutId: event.orderId, provider });
      return res.json({
        ok: true,
        marketplace: true,
        duplicate: Boolean(result.duplicate),
        checkoutId: result.checkoutId,
        orderIds: result.orderIds || [],
      });
    }

    const order = await baseStore.get(C.payments, event.orderId);
    if (!order) throw new HttpError(404, 'Unknown order.');

    // Idempotency: Cashfree retries webhooks, and the browser may also return
    // before the first retry lands. A PAID order must never create a second
    // site. A later REFUND/FAILED event still needs to be processed below.
    if (
      event.status === 'PAID' &&
      ((order.status === 'paid' && order.slug) || (order.provisioned && order.slug))
    ) {
      return res.json({ ok: true, duplicate: true, tenantSlug: order.slug, slug: order.slug });
    }

    if (event.status !== 'PAID') {
      // A refund or reversal must also take back a partner commission that was
      // earned from this subscription.
      if (partnerHooks && /refund|revers|cancel/i.test(String(event.status || ''))) {
        await partnerHooks.reverseCommission({ orderId: event.orderId }).catch((err) => {
          console.warn(`[partner] commission reversal failed for ${event.orderId}: ${err.message}`);
        });
      }
      // Failed or abandoned checkouts give the coupon redemption back. A
      // completed sale that is later refunded keeps its redemption.
      const couponFailed = /fail|cancel|expire|drop/i.test(String(event.status || ''));
      if (couponFailed && order.couponId && !order.couponReleasedAt) {
        await coupons.release(baseStore, order.couponId);
      }
      await baseStore.update(C.payments, event.orderId, {
        status: String(event.status || 'failed').toLowerCase(),
        lastWebhookAt: nowIso(),
        updatedAt: nowIso(),
        ...(couponFailed && order.couponId && !order.couponReleasedAt ? { couponReleasedAt: nowIso() } : {}),
      });
      return res.json({ ok: true, ignored: true, status: event.status });
    }

    if (Number(event.amount) > 0 && Number(event.amount) !== Number(order.amount)) {
      throw new HttpError(409, 'Cashfree reported an amount that does not match the order.');
    }

    // A signature proves who sent the webhook; this proves the gateway really
    // has the money and that the amount matches the order we stored.
    if (provider.configured) {
      let live;
      try {
        live = await provider.fetchOrder(event.orderId);
      } catch (err) {
        throw new HttpError(Number(err.status) || 502, `Cashfree order verification failed: ${err.message}`);
      }
      if (live.status !== 'PAID') {
        throw new HttpError(409, `Cashfree still reports this order as ${live.status || 'unpaid'}.`);
      }
      if (Number(live.amount) > 0 && Number(live.amount) !== Number(order.amount)) {
        throw new HttpError(409, 'Cashfree reported an amount that does not match the order.');
      }
    }

    const result = await completePaidOrder({ orderId: event.orderId, provider, req });
    res.json({
      ok: true,
      duplicate: Boolean(result.duplicate),
      tenantSlug: result.slug,
      slug: result.slug,
      welcomeEmailStatus: result.welcomeEmailStatus || null,
    });
  })
);

/**
 * Local-only "pay now" button. It exercises the exact same provisioning path as
 * the real webhook, which is what the mock-mode test suite calls five times to
 * prove one order can never create two tenants.
 */
app.post(
  '/api/checkout/mock-pay',
  asyncHandler(async (req, res) => {
    const provider = await paymentProviderFor();
    if (!provider.usingMock) throw new HttpError(404, 'Mock checkout is not enabled.');

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const orderId = shortText(body.order_id || body.orderId || req.query.order_id, 100);
    const token = String(body.token || req.query.token || '').trim();
    if (!orderId || !token) throw new HttpError(400, 'An order id and return token are required.');

    const order = await baseStore.get(C.payments, orderId);
    if (!order) throw new HttpError(404, 'Unknown order.');
    if (!returnTokenMatches(token, order.returnTokenHash)) throw new HttpError(403, 'That order link is not valid.');
    if (order.returnTokenExpiresAt && new Date(order.returnTokenExpiresAt).getTime() < Date.now()) {
      throw new HttpError(410, 'That order link has expired.');
    }

    const result = await completePaidOrder({ orderId, provider, req });
    res.json({
      ok: true,
      duplicate: Boolean(result.duplicate),
      slug: result.slug,
      tenantSlug: result.slug,
      mock: true,
    });
  })
);

/**
 * The success page's "waiting room" endpoint. The order id plus the unguessable
 * return token are both required; the page never needs to expose the parent's
 * email, payment payload or webhook body.
 */
app.get(
  '/api/checkout/status/:orderId',
  asyncHandler(async (req, res) => {
    limitByIp(req.ip, 240, 60 * 60 * 1000, 'checkout-status');
    res.setHeader('Cache-Control', 'no-store');

    const orderId = shortText(req.params.orderId, 100);
    const token = String(req.query.token || '').trim();
    const order = await baseStore.get(C.payments, orderId);
    if (!order) throw new HttpError(404, 'We could not find that order.');

    // Real money requires the unguessable return token. Mock orders are local
    // only, so the shorter `?order_id=` form from the task/test checklist works.
    const mockOnly = order.mock && (await paymentProviderFor()).usingMock;
    const tokenOk = returnTokenMatches(token, order.returnTokenHash);
    if (!mockOnly && !tokenOk) throw new HttpError(403, 'That order link is not valid.');
    if (token && !tokenOk) throw new HttpError(403, 'That order link is not valid.');
    if (!mockOnly && order.returnTokenExpiresAt && new Date(order.returnTokenExpiresAt).getTime() < Date.now()) {
      throw new HttpError(410, 'That order link has expired. Please use the sign-in link in your email.');
    }

    const provisioned = Boolean(order.provisioned && order.slug);
    const payload = {
      ok: true,
      orderId,
      status: order.status || 'created',
      provisioned,
      tenantSlug: provisioned ? order.slug : null,
      welcomeEmailStatus: order.welcomeEmailStatus || null,
    };
    // Task 12C: an activation fee submits an application, not a tenant.
    if (order.applicationId) {
      return res.json({
        ...payload,
        applicationId: order.applicationId,
        journey: order.journey || '',
        provisioned: Boolean(order.provisioned),
        submitted: Boolean(order.provisioned),
      });
    }
    if (!provisioned) return res.json(payload);

    const tenant = await findTenantBySlug(order.slug);
    if (!tenant || tenantLiveStatus(tenant) !== 'active') {
      return res.json({ ...payload, provisioned: false, status: 'tenant_unavailable' });
    }

    // This endpoint runs in the buyer's browser: the origin it is talking to now
    // is the right one, even when the order predates a domain/proxy change.
    const baseUrl = String(publicBaseUrl(req) || order.siteBaseUrl || '').replace(/\/+$/, '');
    const credentialValid =
      order.credentialCipher &&
      order.credentialExpiresAt &&
      new Date(order.credentialExpiresAt).getTime() > Date.now();

    res.json({
      ...payload,
      siteUrl: `${baseUrl}/${order.slug}`,
      dashboardUrl: `${baseUrl}/admin?site=${encodeURIComponent(order.slug)}`,
      password: credentialValid ? decryptCredential(order.credentialCipher) : '',
      loginToken: generateOneTimeToken(order.slug),
    });
  })
);

/* -------------------------------------------------------------------------- */
/*                             static files & errors                          */
/* -------------------------------------------------------------------------- */

const publicDir = path.join(__dirname, 'public');
const PUBLIC_PAGE_CACHE = new Map();

function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value).replace(/[&<>"']/g, (ch) => {
    switch (ch) {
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

/** JSON that is safe to place inside a <script> element. */
function inlineJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * First page of the parent's Drive folder for the public invitation. A failure
 * here must never break the site: the caller injects empty arrays and app.js
 * falls back to the tenant's existing config.
 */
async function tenantMediaForPage(tenant) {
  const stored = tenant && tenant.media && typeof tenant.media === 'object' ? tenant.media : {};
  const photoFolderId =
    mediaFolderIdFromUrl(stored.photoFolder || stored.driveFolder) ||
    String(stored.photoFolderId || stored.driveFolderId || '').trim().replace(/[^\w-]/g, '');
  const videoFolderId =
    mediaFolderIdFromUrl(stored.videoFolder || stored.driveVideoFolder) ||
    String(stored.videoFolderId || stored.driveVideoFolderId || '').trim().replace(/[^\w-]/g, '') ||
    photoFolderId;
  const introVideo = shortText(stored.introVideo, 800);
  const uploads = onboarding.mediaItemsFromUploads(tenantUploads(tenant));
  const pageMedia = {
    configured: Boolean(photoFolderId || videoFolderId || uploads.length),
    driveFolderId: photoFolderId || videoFolderId,
    photoFolderId,
    videoFolderId,
    introVideo,
    photos: uploads.filter((item) => item.kind !== 'video'),
    videos: uploads.filter((item) => item.kind === 'video'),
    error: '',
  };
  if (!photoFolderId && !videoFolderId) return pageMedia;

  const folders = new Map();
  for (const id of new Set([photoFolderId, videoFolderId].filter(Boolean))) {
    try {
      folders.set(id, await drive.listFolder(id, { limit: 20, depth: 2 }));
    } catch (err) {
      folders.set(id, { error: err });
      pageMedia.error = MEDIA_FOLDER_ERROR;
      console.warn(`[media] ${tenant.slug} folder ${id} is unavailable: ${err.message}`);
    }
  }

  if (photoFolderId && folders.get(photoFolderId) && !folders.get(photoFolderId).error) {
    const files = Array.isArray(folders.get(photoFolderId).files) ? folders.get(photoFolderId).files : [];
    pageMedia.photos.push(...files.filter(isPhotoMedia).map(mediaItemView).filter(Boolean));
  }
  if (videoFolderId && folders.get(videoFolderId) && !folders.get(videoFolderId).error) {
    const files = Array.isArray(folders.get(videoFolderId).files) ? folders.get(videoFolderId).files : [];
    pageMedia.videos.push(
      ...files.filter((file) => file && file.kind === 'video').map(mediaItemView).filter(Boolean)
    );
  }
  return pageMedia;
}

/**
 * Serves index.html/admin.html with the tenant stamped into <head>.
 * `pageOptions.draft` adds the sticky "this is a preview" banner (Task 12E).
 */
async function tenantPageHtml(file, tenant, pageMedia, themeOverride = '', pageOptions = {}) {
  const abs = path.join(publicDir, file);
  const pageThemeId = themeOverride || tenantThemeId(tenant);
  let template = PUBLIC_PAGE_CACHE.get(abs);
  if (!template) {
    template = await fs.promises.readFile(abs, 'utf8');
    PUBLIC_PAGE_CACHE.set(abs, template);
  }

  // Only public invitation data belongs in the page: never the parent's phone,
  // email, payment row or security document.
  const publicKids = (Array.isArray(tenant.kids) ? tenant.kids : [])
    .map((kid, index) => ({
      id: kid.id || `kid-${index + 1}`,
      name: kid.name || '',
      age: Number(kid.age !== undefined ? kid.age : kid.turningAge) || null,
      turningAge: Number(kid.turningAge !== undefined ? kid.turningAge : kid.age) || null,
      dateOfBirth: kid.dateOfBirth || '',
      partyDate: kid.partyDate || '',
    }))
    .filter((kid) => kid.name);
  // Task 17: the guest page's "Add to calendar" buttons are a plan feature the
  // Super Admin controls under Plans & pricing. A site without a plan (the
  // legacy demo, or a draft being previewed) keeps the buttons on.
  const pagePlan = tenant.planId ? await platform.plan(tenant.planId) : null;
  const addToCalendar = pagePlan ? pagePlan.addToCalendar !== false : true;
  const multipleGuestPhones = pagePlan ? pagePlan.multipleGuestPhones !== false : true;
  const themePolicy = await themePolicyFor(tenant, pageThemeId);

  const publicTenant = {
    slug: tenant.slug,
    // Task 14E: 2+ children means one card per child, so `singleChild` is false.
    singleChild:
      tenant.slug !== DEFAULT_TENANT_ID &&
      tenant.singleChild !== false &&
      (publicKids.length || 1) <= 1,
    kids: publicKids,
    published: tenant.published !== false,
    draft: Boolean(pageOptions.draft),
    // The owner is opening a draft or a signed `?preview=` link. The invitation
    // page uses this to show the site itself instead of asking for an OTP that
    // only real guests need. A public visit never gets this flag.
    preview: Boolean(pageOptions.preview || pageOptions.draft),
    expiryDate: tenant.expiryDate || null,
    theme: pageThemeId,
    child: {
      name: (tenant.child && tenant.child.name) || '',
      birthday: (tenant.child && tenant.child.birthday) || '',
      turning: (tenant.child && tenant.child.turning) || null,
    },
    event: {
      description: (tenant.event && tenant.event.description) || '',
      partyDate: (tenant.event && tenant.event.partyDate) || '',
      venueName: (tenant.event && tenant.event.venueName) || '',
      venueAddress: (tenant.event && tenant.event.venueAddress) || '',
      mapLink: (tenant.event && tenant.event.mapLink) || '',
    },
    // What the page may render for this site. Only plan-controlled switches
    // belong here - never billing details.
    features: { addToCalendar, multipleGuestPhones },
  };
  const tenantJson = JSON.stringify(publicTenant)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  const mediaScript =
    file === 'index.html'
      ? [
          `<script>window.__TENANT_MEDIA__ = ${inlineJson(pageMedia || {
            configured: false,
            introVideo: '',
            photos: [],
            videos: [],
            error: '',
          })};</script>`,
          `<script>window.__TENANT_INTRO_VIDEO__ = ${inlineJson(
            (pageMedia && pageMedia.introVideo) || ''
          )};</script>`,
          `<script>window.__THEME_META__ = ${inlineJson({
            id: themePolicy.id,
            name: themePolicy.name,
            backgroundVideo:
              themePolicy.backgroundVideoEnabled && themePolicy.backgroundVideo
                ? themePolicy.backgroundVideo
                : '',
            backgroundVideoOverlay: themePolicy.backgroundVideoOverlay,
            backgroundVideoFit: themePolicy.backgroundVideoFit,
            appearance: themePolicy.appearance || null,
          })};</script>`,
          pageMedia && pageMedia.warning
            ? `<script>window.__TENANT_MEDIA_WARNING__ = ${inlineJson(pageMedia.warning)};</script>`
            : '',
        ]
          .filter(Boolean)
          .join('\n    ')
      : '';

  // Party HQ only: which sections and elements this site may open. Injected
  // before the module runs, so a hidden tab or card never flashes on screen.
  const adminPanelsScript =
    file === 'admin.html' && pageOptions.adminPanels
      ? `<script>window.__ADMIN_PANELS__ = ${inlineJson(pageOptions.adminPanels)};</script>
    <script>window.__ADMIN_PANEL_ITEMS__ = ${inlineJson(pageOptions.adminPanelItems || {})};</script>`
      : '';

  const head = [
    `<meta name="tenant-slug" content="${escapeHtml(tenant.slug)}" />`,
    `<meta name="tenant-id" content="${escapeHtml(tenant.id || tenant.slug)}" />`,
    `<script>window.__TENANT__ = ${tenantJson};</script>`,
    adminPanelsScript,
    mediaScript,
  ]
    .filter(Boolean)
    .join('\n    ');

  // The preset stylesheet must load after index.html's inline :root block so
  // its variables win. /dashboard and /admin deliberately do not get a theme.
  const themeLink =
    file === 'index.html'
      ? `\n    <link rel="stylesheet" id="theme-css" href="/themes/${pageThemeId}.css" />`
      : '';

  // Task 12E: the owner sees their draft with an unmissable publish banner.
  const draftBanner = pageOptions.draft
    ? `<div id="draft-preview-banner" role="status" style="position:sticky;top:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:.6rem 1rem;padding:.7rem 1rem;background:#2a1a30;color:#fff;font:600 .88rem/1.35 'Nunito','Segoe UI',system-ui,sans-serif;text-align:center">` +
      `<span>👀 This is a preview — your site is not live yet.</span>` +
      `<a href="/start?draft=${encodeURIComponent(tenant.slug)}" style="background:#ff6b9d;color:#2a1a30;text-decoration:none;padding:.35rem .9rem;border-radius:999px;font-weight:800">Publish Now</a>` +
      `</div>`
    : '';

  return template
    .replace(/<head>/i, `<head>\n    ${head}`)
    .replace(/<\/head>/i, `${themeLink}\n  </head>`)
    .replace(/<body([^>]*)>/i, (match) => `${match}${draftBanner}`);
}

function messagePage(title, message, status, link = null) {
  const action =
    link && link.href
      ? `<p style="margin-top:1.1rem"><a href="${escapeHtml(link.href)}">${escapeHtml(
          link.label || 'Continue'
        )}</a></p>`
      : '';
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>${escapeHtml(title)}</title>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #fff7fb;
             color: #2a1a30; font-family: 'Segoe UI', system-ui, sans-serif; text-align: center; }
      main { padding: 2rem; max-width: 32rem; }
      h1 { font-size: 1.6rem; margin: 0 0 .6rem; }
      p { color: #6b5673; line-height: 1.55; margin: 0; }
      a { color: #e9407b; font-weight: 600; text-decoration: none; }
      strong { font-size: 3rem; display: block; margin-bottom: .5rem; }
    </style>
  </head>
  <body>
    <main>
      <strong>${escapeHtml(String(status))}</strong>
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(message)}</p>
      ${action}
    </main>
  </body>
</html>`;
}

/** Serves a standalone marketing page (never tenant-stamped). */
function servePublicPage(file) {
  return (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(publicDir, file));
  };
}

/**
 * Serves a Super Admin-created content page, but only while it is published.
 * The static shell is still page.html; site-content.js fills it from the API.
 */
const CONTENT_SHELLS = {
  privacy: 'privacy.html',
  terms: 'terms.html',
  contact: 'contact.html',
};

const serveContentPage = asyncHandler(async (req, res) => {
  const raw = req.params && req.params.slug ? req.params.slug : req.path.replace(/^\/+/, '');
  const slug = String(raw || '').replace(/\/+$/, '').replace(/\.html$/i, '').toLowerCase();
  const doc = await readContentDoc(baseStore);
  const key = findContentKey(doc, slug);
  if (!key || doc.pages[key].status === 'draft') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).sendFile(path.join(publicDir, '404.html'));
  }
  res.setHeader('Cache-Control', 'no-cache');
  return res.sendFile(path.join(publicDir, CONTENT_SHELLS[key] || 'page.html'));
});

/**
 * Each onboarding journey is a separate service with its own page and URL; the
 * wizard markup (`start.html`) is shared and `public/js/start.js` reads the
 * journey from the path. `?journey=vendor|partner` links from older emails and
 * bookmarks are forwarded to the dedicated page.
 */
const START_PATHS = { parent: '/start', vendor: '/vendor/start', partner: '/partner/start' };

function startPathForJourney(journey) {
  return START_PATHS[String(journey || '').toLowerCase()] || START_PATHS.parent;
}

function serveStartWizard(req, res, next) {
  const query = req.query && typeof req.query === 'object' ? req.query : {};
  const journey = String(query.journey || '').toLowerCase();
  if (journey === 'vendor' || journey === 'partner') {
    const rest = new URLSearchParams(query);
    rest.delete('journey');
    const suffix = rest.toString();
    return res.redirect(302, `${START_PATHS[journey]}${suffix ? `?${suffix}` : ''}`);
  }
  return servePublicPage('start.html')(req, res, next);
}

/**
 * `/` is the marketing page now, but links created before the change used
 * `/?share=`, `/?preview=` and `/?demo=`. Send those to the legacy site
 * without losing the token or flag.
 */
function serveLandingPage(req, res) {
  const query = req.query && typeof req.query === 'object' ? req.query : {};
  if (query.share || query.preview || query.demo) {
    return res.redirect(302, `/default${req.originalUrl}`);
  }
  // A verified custom domain serves that tenant at `/`, not the marketing page.
  if (req.customDomain && req.tenantRecord) {
    return serveTenantPage('index.html')(req, res);
  }
  return servePublicPage('landing.html')(req, res);
}

function serveTenantPage(file) {
  return asyncHandler(async (req, res, next) => {
    const slug = req.params.slug ? cleanSlug(req.params.slug) : DEFAULT_TENANT_ID;
    if (req.params.slug && /\.[a-z0-9]{1,8}$/i.test(req.params.slug)) return next();
    if (req.params.slug && (!TENANT_SLUG_RE.test(slug) || (RESERVED_SLUGS.has(slug) && slug !== DEFAULT_TENANT_ID))) {
      return next();
    }

    const tenant = req.tenantRecord || (await findTenantBySlug(slug));
    if (!tenant) {
      return res
        .status(404)
        .type('html')
        .send(messagePage('Invitation not found', 'There is no birthday site at this address.', 404));
    }

    const status = tenantLiveStatus(tenant);
    const isDraft = status === 'draft';
    if (isDraft && !draftAccessAllowed(req, tenant)) {
      return res.status(404).type('html').send(draftComingSoonPage(tenant));
    }
    if (!isDraft && status !== 'active') {
      const expired = status === 'expired';
      return res
        .status(expired ? 402 : 403)
        .type('html')
        .send(
          messagePage(
            expired ? 'This invitation has expired' : 'This invitation is unavailable',
            expired
              ? 'The party page has finished its run. Ask the host to renew it, or check back later.'
              : 'The hosts have paused this birthday site for now.',
            expired ? 402 : 403
          )
        );
    }

    // Unpublishing hides the guest page, but the parent can still open Preview
    // Site because that URL carries a short-lived signed token. A draft is
    // already owner-only, so this check does not apply to it.
    if (file === 'index.html' && !isDraft && tenant.published === false && !isPreviewAllowed(req, tenant)) {
      return res
        .status(403)
        .type('html')
        .send(
          messagePage(
            'Almost ready 🎈',
            'The hosts are still putting the final touches on this invitation. Please check back soon.',
            403
          )
        );
    }

    let pageMedia = null;
    if (file === 'index.html') {
      pageMedia = isDraft ? await draftPageMedia(tenant) : await tenantMediaForPage(tenant);
      // A guest should never see the host's diagnostics. The owner's signed
      // preview link gets an extra banner when the folder stops being public.
      if (pageMedia.error && (isPreviewAllowed(req, tenant) || isDraft)) {
        pageMedia.warning = `${pageMedia.error} Guests are seeing the default photos until it is public again.`;
      }
    }

    // Marketing demos can preview any published preset without changing the
    // tenant: /default?theme=mission-space renders the same site with that CSS.
    const requestedTheme = String((req.query && req.query.theme) || '').trim().toLowerCase();
    const themeOverride = file === 'index.html' && THEME_IDS.includes(requestedTheme) ? requestedTheme : '';
    // The legacy `/default/admin` page and a direct `/admin.html` are Party HQ
    // too: give them the same section map the console does.
    const pageOptions = { draft: isDraft, preview: isPreviewAllowed(req, tenant) };
    if (file === 'admin.html') {
      const access = await adminPanelAccessFor(tenant.slug);
      pageOptions.adminPanels = access.panels;
      pageOptions.adminPanelItems = access.items;
    }
    const html = await tenantPageHtml(file, tenant, pageMedia, themeOverride, pageOptions);
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(html);
  });
}

/**
 * Exchanges a one-time email/checkout link for the site's admin cookie *and*
 * the parent session it belongs to.
 *
 * The used-token ledger is namespaced per site, so consumption must run inside
 * that tenant's store scope even when the request itself is `/admin`.
 */
async function parentLoginFromOneTimeToken(req, res, token, tenant) {
  const decoded = await tenancy.withTenant(tenant, () => consumeOneTimeToken(token));
  if (decoded.tid !== tenant.slug) {
    throw new HttpError(401, 'This sign-in link belongs to a different site.');
  }

  // One account token carries both the owner identity and this site's admin
  // scope. Writing two cookies would make the last `Set-Cookie` win and drop the
  // other role as soon as Firebase Hosting forwards the request.
  const owner = tenantOwnerIdentity(tenant);
  setParentSessionCookie(req, res, {
    phone: owner.phone,
    name: owner.name,
    adminTenant: tenant.slug,
  });
  return tenant;
}

/**
 * `/slug/dashboard?token=…` exchanges a one-time email/checkout link for an
 * httpOnly session cookie and then redirects to the canonical console
 * (`/admin`) so the token never stays in browser history or Referer headers.
 */
function serveDashboardPage(file) {
  return asyncHandler(async (req, res, next) => {
    // A draft has no dashboard yet: finish building and publishing it first.
    const draftSlug = req.params.slug ? cleanSlug(req.params.slug) : DEFAULT_TENANT_ID;
    const dashboardTenant = req.tenantRecord || (await findTenantBySlug(draftSlug));
    if (dashboardTenant && tenantLiveStatus(dashboardTenant) === 'draft') {
      if (!draftAccessAllowed(req, dashboardTenant)) {
        return res.status(404).type('html').send(draftComingSoonPage(dashboardTenant));
      }
      return res.redirect(303, `/start?draft=${encodeURIComponent(dashboardTenant.slug)}`);
    }

    const token = String((req.query && req.query.token) || '').trim();
    if (!token) return serveTenantPage(file)(req, res, next);

    try {
      const slug = req.params.slug ? cleanSlug(req.params.slug) : DEFAULT_TENANT_ID;
      const tenant = req.tenantRecord || (await findTenantBySlug(slug));
      if (!tenant) throw new HttpError(404, 'This invitation does not exist.');
      if (tenantLiveStatus(tenant) !== 'active') throw new HttpError(403, 'This site is not available right now.');
      await parentLoginFromOneTimeToken(req, res, token, tenant);
      // A one-time link knows its site, so land on that site's console - the
      // hub would only ask the host to pick again.
      const target =
        tenant.slug && tenant.slug !== DEFAULT_TENANT_ID
          ? `/admin?site=${encodeURIComponent(tenant.slug)}`
          : '/admin';
      return res.redirect(303, target);
    } catch (err) {
      console.warn(`[auth] one-time dashboard link rejected: ${err.message}`);
      return res.redirect(303, '/admin?login=expired');
    }
  });
}

/**
 * Which website does a console request open?
 *
 * - `?site=<slug>` names one, and it must belong to the signed-in phone.
 * - No slug and exactly one live site (and no unfinished draft): that site, so a
 *   one-site host never meets a picker.
 * - Anything else: no tenant, and the caller renders the hub below.
 *
 * A phone without any site (`none`) is sent to the wizard, which is both the
 * sign-up and the "build another site" assistant. It is deliberately `/start`
 * without `?next=`: `/admin` can only open once a site exists, so carrying the
 * console target into the wizard would bounce a brand-new host straight back out.
 */
async function consoleSitesFor(req, session) {
  const owned = await ownedSitesForPhone(session.phone);
  const wanted = cleanSlug(req.query && req.query.site);
  if (wanted) {
    const tenant = owned.rows.find((row) => cleanSlug(row.slug) === wanted) || null;
    return { ...owned, tenant, named: true, refused: !tenant };
  }
  if (!owned.rows.length) return { ...owned, tenant: null, none: true };
  if (!owned.active.length) return { ...owned, tenant: owned.drafts[0] || null };
  if (owned.active.length === 1 && !owned.drafts.length) return { ...owned, tenant: owned.active[0] };
  return { ...owned, tenant: null, hub: true };
}

/* --------------------------- Party HQ panel access ------------------------ */
/*
 * Which sections of the parent's Party HQ a site may open. The Super Admin sets
 * one default for every site and may override any single site; the resolved map
 * is stamped into the Party HQ page (`window.__ADMIN_PANELS__`) and served by
 * `/api/admin/panels`, so the dashboard can hide a section it must not show.
 *
 * The catalogue mirrors the tab ids in admin.html (`data-tab` / `data-panel`).
 */
const ADMIN_PANEL_SECTIONS = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Guest, RSVP and gift totals.',
    defaultEnabled: true,
    items: [
      { id: 'stats', label: 'Stat cards' },
      { id: 'food', label: 'Food plan card' },
      { id: 'actions', label: 'Quick actions card' },
    ],
  },
  {
    id: 'guests',
    label: 'Guests',
    description: 'Guest list, phone numbers and spreadsheet imports.',
    defaultEnabled: true,
    items: [
      { id: 'add', label: 'Add one guest' },
      { id: 'import', label: 'Upload a spreadsheet' },
      { id: 'list', label: 'Guest list & export' },
      { id: 'share', label: 'Shared invites' },
    ],
  },
  {
    id: 'rsvps',
    label: 'RSVPs',
    description: 'Answers, the food plan and the RSVP questions.',
    defaultEnabled: true,
    items: [
      { id: 'stats', label: 'Answer totals' },
      { id: 'form', label: 'RSVP form & menu' },
      { id: 'answers', label: 'Answers table' },
    ],
  },
  {
    id: 'gifts',
    label: 'Gifts',
    description: 'Gift registry and guest claims.',
    defaultEnabled: true,
    items: [
      { id: 'form', label: 'Add / edit a gift' },
      { id: 'list', label: 'Registry table' },
    ],
  },
  {
    id: 'content',
    label: 'Invitation',
    description: 'Wording, section switches and the child profiles.',
    defaultEnabled: true,
    items: [
      { id: 'branding', label: 'Branding & hero' },
      { id: 'party', label: 'Party & venue' },
      { id: 'children', label: 'Birthday children' },
      { id: 'video', label: 'Hero video & notes' },
      { id: 'headings', label: 'Section headings' },
      { id: 'toggles', label: 'Visible sections' },
      { id: 'extra', label: 'Extra sections' },
    ],
  },
  {
    id: 'media',
    label: 'Photos',
    description: 'Drive folders and uploaded photos and clips.',
    defaultEnabled: true,
    items: [
      { id: 'form', label: 'Add media' },
      { id: 'list', label: 'Media table' },
    ],
  },
  {
    id: 'ambience',
    label: 'Background',
    description: 'Background slides, music and the intro clip.',
    defaultEnabled: true,
    items: [
      { id: 'slides', label: 'Background slides' },
      { id: 'music', label: 'Background music' },
      { id: 'clips', label: 'Video carousel' },
      { id: 'photos', label: 'Photo gallery' },
    ],
  },
  {
    id: 'fonts',
    label: 'Fonts & colours',
    description: 'Typography and the colour palette.',
    defaultEnabled: true,
    items: [
      { id: 'type', label: 'Type controls' },
      { id: 'colours', label: 'Colour palette' },
      { id: 'preview', label: 'Live preview' },
    ],
  },
  {
    id: 'otp',
    label: 'SMS budget',
    description: 'Guest sign-in codes, the budget and top-up requests.',
    defaultEnabled: true,
    items: [
      { id: 'stats', label: 'Credit totals' },
      { id: 'budget', label: 'Budget & limits' },
      { id: 'requests', label: 'Top-up requests' },
      { id: 'log', label: 'Codes sent log' },
    ],
  },
  {
    id: 'settings',
    label: 'Settings',
    description: 'Admin password, guest link and the activity log.',
    defaultEnabled: true,
    items: [
      { id: 'password', label: 'Admin password' },
      { id: 'connection', label: 'Storage & guest link' },
      { id: 'platform', label: 'Platform settings note' },
      { id: 'activity', label: 'Activity log' },
    ],
  },
];
const ADMIN_PANEL_IDS = ADMIN_PANEL_SECTIONS.map((section) => section.id);
/** Every element inside a Party HQ section, keyed `section.item`. */
const ADMIN_PANEL_ITEMS = ADMIN_PANEL_SECTIONS.flatMap((section) =>
  section.items.map((item) => ({ ...item, panel: section.id, key: `${section.id}.${item.id}` }))
);
const ADMIN_PANEL_ITEM_IDS = ADMIN_PANEL_ITEMS.map((item) => item.key);

/** A stored document always comes back complete, whatever an older row held. */
function normalizeAdminPanelDoc(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const stored = doc.sections && typeof doc.sections === 'object' ? doc.sections : {};
  const sections = {};

  for (const def of ADMIN_PANEL_SECTIONS) {
    const row = stored[def.id] && typeof stored[def.id] === 'object' ? stored[def.id] : {};
    const storedItems = row.items && typeof row.items === 'object' ? row.items : {};
    const items = {};
    for (const item of def.items) {
      items[item.id] = storedItems[item.id] === undefined ? true : Boolean(storedItems[item.id]);
    }
    sections[def.id] = {
      enabled: row.enabled === undefined ? def.defaultEnabled : Boolean(row.enabled),
      items,
    };
  }

  const overrides = {};
  const rawOverrides = doc.overrides && typeof doc.overrides === 'object' ? doc.overrides : {};
  for (const [slug, values] of Object.entries(rawOverrides)) {
    const id = cleanSlug(slug);
    if (!id || !values || typeof values !== 'object') continue;
    const row = {};
    for (const panelId of ADMIN_PANEL_IDS) {
      if (typeof values[panelId] === 'boolean') row[panelId] = values[panelId];
    }
    const storedItems = values.items && typeof values.items === 'object' ? values.items : {};
    const items = {};
    for (const key of ADMIN_PANEL_ITEM_IDS) {
      if (typeof storedItems[key] === 'boolean') items[key] = storedItems[key];
    }
    if (Object.keys(items).length) row.items = items;
    if (Object.keys(row).length) overrides[id] = row;
  }

  return {
    sections,
    overrides,
    updatedAt: doc.updatedAt || null,
    updatedBy: doc.updatedBy || '',
  };
}

async function readAdminPanelDoc() {
  if (!baseStore) return normalizeAdminPanelDoc(null);
  try {
    return normalizeAdminPanelDoc(await baseStore.get(C.config, 'adminPanels'));
  } catch (err) {
    console.warn(`[adminPanels] could not read the panel map (${err.message})`);
    return normalizeAdminPanelDoc(null);
  }
}

/**
 * One site's effective access: a section is on unless the site override or the
 * platform default says off, and each element inside it resolves the same way
 * (`overrides[slug].items['section.item']` > `sections[section].items[item]`).
 */
function resolveAdminPanelAccess(doc, slug, planAccess) {
  const panels = {};
  const items = {};
  const id = cleanSlug(slug);
  const override = (id && doc.overrides[id]) || {};
  const overrideItems = override.items && typeof override.items === 'object' ? override.items : {};
  // A plan is the middle layer: platform default -> plan -> this site's override.
  const plan = planAccess && typeof planAccess === 'object' ? planAccess : {};
  const planSections = plan.sections && typeof plan.sections === 'object' ? plan.sections : plan;
  const planItems = plan.items && typeof plan.items === 'object' ? plan.items : {};
  for (const def of ADMIN_PANEL_SECTIONS) {
    const planSection = typeof planSections[def.id] === 'boolean' ? planSections[def.id] : undefined;
    panels[def.id] =
      override[def.id] !== undefined
        ? override[def.id]
        : planSection !== undefined
          ? planSection
          : doc.sections[def.id].enabled;
    for (const item of def.items) {
      const key = `${def.id}.${item.id}`;
      const planItem = typeof planItems[key] === 'boolean' ? planItems[key] : undefined;
      items[key] =
        overrideItems[key] !== undefined
          ? overrideItems[key]
          : planItem !== undefined
            ? planItem
            : doc.sections[def.id].items[item.id];
    }
  }
  return { panels, items };
}

async function adminPanelAccessFor(slug) {
  const id = cleanSlug(slug);
  let planAccess = null;
  try {
    const tenant = id ? await findTenantBySlug(id) : null;
    const planId = shortText(tenant && tenant.planId, 60).toLowerCase();
    const plan = planId ? await platform.plan(planId, true) : null;
    planAccess = plan && plan.adminPanels ? plan.adminPanels : null;
  } catch (err) {
    console.warn(`[adminPanels] could not read the plan access for ${id} (${err.message})`);
  }
  return resolveAdminPanelAccess(await readAdminPanelDoc(), id, planAccess);
}

/**
 * The look-and-feel policy attached to the tenant's selected theme. It is read
 * by Party HQ (to disable the appearance forms) and by tenantPageHtml (to inject
 * the theme's backdrop video). A missing or malformed record means "editable".
 */
async function themePolicyFor(tenant, overrideId = '') {
  const id = shortText(overrideId, 80).toLowerCase() || tenantThemeId(tenant);
  const fallback = {
    id,
    name: id.replace(/-/g, ' '),
    lockAppearance: false,
    backgroundVideo: '',
    backgroundVideoEnabled: false,
    backgroundVideoOverlay: 0.35,
    backgroundVideoFit: 'cover',
    appearance: null,
  };
  try {
    const config = await platform.get(false);
    const row = config && config.themes && config.themes[id] && typeof config.themes[id] === 'object'
      ? config.themes[id]
      : null;
    if (!row) return fallback;
    const validUrl = (value) => {
      const raw = shortText(value, 800);
      if (!raw) return '';
      return /^https?:\/\/[^\s"'<>]+$/i.test(raw) || /^\/(?:uploads|themes|assets|generated)\/[^\s"'<>]+$/i.test(raw)
        ? raw
        : '';
    };
    return {
      id,
      name: shortText(row.name, 80) || fallback.name,
      lockAppearance: row.lockAppearance === true,
      backgroundVideo: validUrl(row.backgroundVideo),
      backgroundVideoEnabled: row.backgroundVideoEnabled === true,
      backgroundVideoOverlay: Number.isFinite(Number(row.backgroundVideoOverlay))
        ? Math.min(0.9, Math.max(0, Number(row.backgroundVideoOverlay)))
        : 0.35,
      backgroundVideoFit: row.backgroundVideoFit === 'contain' ? 'contain' : 'cover',
      appearance:
        row.appearance && typeof row.appearance === 'object' ? row.appearance : null,
    };
  } catch (err) {
    console.warn(`[themePolicy] could not read ${id} (${err.message})`);
    return fallback;
  }
}

/** The site whose Party HQ is being served or edited by this request. */
function adminTenantSlug(req) {
  return cleanSlug((req.tenant && req.tenant.slug) || req.tenantSlug || DEFAULT_TENANT_ID);
}

/**
 * The site a password sign-in cookie belongs to, if any.
 *
 * Party HQ's password card mints an httpOnly cookie named after the site; until
 * now only the API honoured it, so reloading `/admin/party` bounced a host who
 * had signed in with the site password straight back to `/host`. The page gate
 * checks this cookie first, but only for the site the URL names (`?site=`, or the
 * legacy `default` site) - one site's cookie can never open another.
 */
async function adminCookieTenant(req) {
  const wanted = cleanSlug(req.query && req.query.site) || DEFAULT_TENANT_ID;
  const tenant = await findTenantBySlug(wanted);
  if (!tenant || tenantLiveStatus(tenant) !== 'active') return null;

  for (const token of tenantSessionTokens(req)) {
    const payload = verifyToken(token);
    if (!payload) continue;
    if (tokenAdminTenant(payload) === cleanSlug(tenant.slug)) return tenant;
  }
  return null;
}

/** Drafts finish in the wizard; paused or expired sites have no console. */
async function sendConsolePage(innerRes, tenant, file) {
  const status = tenantLiveStatus(tenant);
  if (status === 'draft') {
    return innerRes.redirect(303, `/start?draft=${encodeURIComponent(tenant.slug)}`);
  }
  if (status !== 'active') {
    return innerRes
      .status(403)
      .type('html')
      .send(
        messagePage(
          'This site is unavailable',
          'Your site is paused or has expired. Please contact Little Munchkins support.',
          403
        )
      );
  }
  // Party HQ hides the sections the Super Admin switched off for this site. The
  // public invitation never needs the map, so it is not read there.
  const pageOptions = {};
  if (file === 'admin.html') {
    const access = await adminPanelAccessFor(tenant.slug);
    pageOptions.adminPanels = access.panels;
    pageOptions.adminPanelItems = access.items;
  }
  const html = await tenantPageHtml(file, tenant, null, '', pageOptions);
  innerRes.setHeader('Cache-Control', 'no-cache');
  return innerRes.type('html').send(html);
}

const CONSOLE_STATUS_LABELS = {
  active: 'Live',
  draft: 'Not published yet',
  expired: 'Expired',
  suspended: 'Paused',
  cancelled: 'Cancelled',
};

function consoleStatusLabel(tenant) {
  const status = tenantLiveStatus(tenant);
  return CONSOLE_STATUS_LABELS[status] || status;
}

function consoleDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * The site picker for a host with more than one website.
 *
 * Server-rendered so the picker works without JavaScript: the `<select>` lives in
 * an ordinary GET form and `public/js/admin-sites.js` only enhances it. `base`
 * keeps the caller's console, so `/admin/party` can show the same hub.
 */
function consoleSitesPage({ session, sites, base, expired }) {
  const consoleBase = base === '/admin/party' ? '/admin/party' : '/admin';
  const name = escapeHtml(session.name || 'Host');
  const last4 = String(session.phone || '').replace(/\D/g, '').slice(-4);
  const childName = (tenant) =>
    (tenant.child && tenant.child.name) ||
    (tenant.kids && tenant.kids[0] && tenant.kids[0].name) ||
    'Birthday site';
  const planName = (tenant) => tenant.planName || (tenant.plan && tenant.plan.name) || 'Birthday site';

  const options = sites
    .map(
      (tenant) =>
        `<option value="${escapeHtml(tenant.slug)}">${escapeHtml(
          `${childName(tenant)} - /${tenant.slug} (${consoleStatusLabel(tenant)})`
        )}</option>`
    )
    .join('\n              ');

  const cards = sites
    .map((tenant) => {
      const status = tenantLiveStatus(tenant);
      const slug = String(tenant.slug || '');
      const consoleUrl = `${consoleBase}?site=${encodeURIComponent(slug)}`;
      const pill =
        status === 'active' ? 'is-live' : status === 'draft' ? 'is-draft' : 'is-off';
      const actions =
        status === 'draft'
          ? `<a class="btn btn-primary" href="/start?draft=${encodeURIComponent(slug)}">Finish setup</a>`
          : `<a class="btn btn-primary" href="${escapeHtml(consoleUrl)}">Open dashboard</a>
            <a class="btn" href="/admin/party?site=${encodeURIComponent(slug)}">Party HQ</a>
            <a class="btn btn-ghost" href="/${escapeHtml(slug)}" target="_blank" rel="noopener">View site</a>`;
      const payment = status === 'draft' ? 'Not paid yet' : consoleDate(tenant.expiryDate) || 'No expiry';
      return `<article class="card site">
          <div class="site-head">
            <h2>${escapeHtml(childName(tenant))}</h2>
            <span class="pill ${pill}">${escapeHtml(consoleStatusLabel(tenant))}</span>
          </div>
          <p class="site-url">/${escapeHtml(slug)}</p>
          <dl class="site-facts">
            <div><dt>Plan</dt><dd>${escapeHtml(planName(tenant))}</dd></div>
            <div><dt>${status === 'draft' ? 'Payment' : 'Renews / expires'}</dt><dd>${escapeHtml(payment)}</dd></div>
          </dl>
          <div class="site-actions">${actions}</div>
        </article>`;
    })
    .join('\n        ');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>Your sites · Little Munchkins</title>
    <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml" />
    <link rel="preload" href="/fonts/fredoka-latin.woff2" as="font" type="font/woff2" crossorigin />
    <link rel="preload" href="/fonts/nunito-latin.woff2" as="font" type="font/woff2" crossorigin />
    <link rel="stylesheet" href="/host/host.css" />
  </head>
  <body>
    <header class="topbar">
      <a class="brand" href="/"><span aria-hidden="true">🎂</span> Little Munchkins</a>
      <div class="topbar-actions">
        <span class="chip">Signed in as <strong>${name}</strong>${last4 ? ` · ••••${escapeHtml(last4)}` : ''}</span>
        <a class="btn btn-ghost" href="/">Home</a>
        <button class="btn btn-ghost" id="host-signout" type="button">Sign out</button>
      </div>
    </header>

    <main class="wrap">
      <p class="eyebrow">Host console</p>
      <h1>Your sites</h1>
      <p class="sub">
        Each site has its own plan, dashboard and Party HQ. Pick one to edit it, or build another
        site with the assistant.
      </p>

      ${
        expired
          ? '<div class="alert" role="alert">That sign-in link has expired. Choose a site below, or sign out and ask for a new code.</div>'
          : ''
      }

      <form class="card picker" method="get" action="${escapeHtml(consoleBase)}">
        <label for="site-select"><span>Choose a site</span>
          <select id="site-select" name="site" aria-label="Choose which site to manage">
              ${options}
          </select>
        </label>
        <button class="btn btn-primary" type="submit">Open</button>
      </form>

      <div class="grid">
        ${cards}
      </div>

      <section class="card wizard-card">
        <h2>Add another site</h2>
        <p>
          Every site is its own subscription. The assistant walks through the child's details,
          photos, theme and web address, and charges only when you publish.
        </p>
        <button class="btn btn-primary" id="wizard-toggle" type="button" aria-expanded="false" aria-controls="wizard-panel">
          Build another site with the assistant
        </button>
        <div class="wizard-panel" id="wizard-panel" hidden>
          <p class="hint">
            You will be asked for the new site's details first. Your existing sites stay exactly as
            they are - nothing is replaced.
          </p>
          <a class="btn btn-block" href="/start" id="wizard-start">
            Start the assistant
          </a>
        </div>
      </section>
    </main>

    <script type="module" src="/js/admin-sites.js"></script>
  </body>
</html>`;
}

/**
 * The console URL a host should land on after signing in at `/host`.
 *
 * `?site=` must survive the bounce: a host who asked for one website and gets the
 * picker (or the wrong site) thinks the console ignored the link. The legacy
 * `default` site is the only one without a slug, so it keeps the bare path.
 */
function consolePathForRequest(req, base) {
  const site = cleanSlug(req.query && req.query.site);
  return site && site !== DEFAULT_TENANT_ID ? `${base}?site=${encodeURIComponent(site)}` : base;
}

/**
 * `/admin` - the console for the signed-in host.
 *
 * The session picks the website, never the URL alone: `?site=<slug>` must be one
 * of the host's own sites. A host with a single live site lands straight in that
 * console (the old behaviour); a host with two or more subscriptions gets the
 * site hub, which links each site to `/admin?site=…`.
 *
 * A visitor without a session is sent to the host sign-in page (`/host`) and a
 * host with no site at all to the assistant (`/start`), which is both the sign-up
 * and the "build another site" flow. The redirect keeps `?site=` in `next`, and a
 * site password cookie for the named site opens the console without the host
 * session (see `adminCookieTenant`).
 */
function serveAdminConsole(req, res, next) {


  return asyncHandler(async (innerReq, innerRes) => {
    const token = String((innerReq.query && innerReq.query.token) || '').trim();
    if (token) {
      const payload = verifyToken(token);
      const tenant = payload && payload.tid ? await findTenantBySlug(cleanSlug(payload.tid)) : null;
      if (!tenant) return innerRes.redirect(303, '/admin?login=expired');
      try {
        await parentLoginFromOneTimeToken(innerReq, innerRes, token, tenant);
        // The token names its site: go straight there instead of the hub.
        const target =
          tenant.slug && tenant.slug !== DEFAULT_TENANT_ID
            ? `/admin?site=${encodeURIComponent(tenant.slug)}`
            : '/admin';
        return innerRes.redirect(303, target);
      } catch (err) {
        console.warn(`[auth] one-time console link rejected: ${err.message}`);
        return innerRes.redirect(303, '/admin?login=expired');
      }
    }

    const session = parentSession(innerReq);
    if (!session) {
      // A site password sign-in is a real credential too: with `?site=` it names
      // exactly which console to open instead of bouncing back to `/host`.
      const adminTenant = await adminCookieTenant(innerReq);
      if (adminTenant) return sendConsolePage(innerRes, adminTenant, 'dashboard.html');
      return innerRes.redirect(
        303,
        `/host?next=${encodeURIComponent(consolePathForRequest(innerReq, '/admin'))}`
      );
    }

    const resolved = await consoleSitesFor(innerReq, session);
    if (resolved.refused) {
      const adminTenant = await adminCookieTenant(innerReq);
      if (adminTenant) return sendConsolePage(innerRes, adminTenant, 'dashboard.html');
      return innerRes
        .status(403)
        .type('html')
        .send(
          messagePage(
            'Not your site',
            'That website belongs to a different account. Sign in with the number that bought it.',
            403,
            {
              href: `/host?next=${encodeURIComponent(consolePathForRequest(innerReq, '/admin'))}`,
              label: 'Sign in with another number',
            }
          )
        );
    }
    if (resolved.none) return innerRes.redirect(303, '/start');
    if (resolved.tenant) return sendConsolePage(innerRes, resolved.tenant, 'dashboard.html');

    const expired = String((innerReq.query && innerReq.query.login) || '') === 'expired';
    innerRes.setHeader('Cache-Control', 'no-cache');
    return innerRes
      .type('html')
      .send(consoleSitesPage({ session, sites: resolved.rows, base: '/admin', expired }));
  })(req, res, next);
}

/**
 * `/admin/party` - Party HQ (`admin.html`) for the same signed-in owner.
 *
 * The phone/account session is the usual credential, so no admin password is
 * needed. The site's own admin password also works: `adminCookieTenant` accepts
 * its cookie for the site named by `?site=` (or the legacy `default` site), which
 * is what makes a password sign-in survive a reload.
 */
function serveAdminPartyPage(req, res, next) {
  return asyncHandler(async (innerReq, innerRes) => {
    const session = parentSession(innerReq);
    if (!session) {
      const adminTenant = await adminCookieTenant(innerReq);
      if (adminTenant) return sendConsolePage(innerRes, adminTenant, 'admin.html');
      return innerRes.redirect(
        303,
        `/host?next=${encodeURIComponent(consolePathForRequest(innerReq, '/admin/party'))}`
      );
    }

    const resolved = await consoleSitesFor(innerReq, session);
    if (resolved.refused) {
      const adminTenant = await adminCookieTenant(innerReq);
      if (adminTenant) return sendConsolePage(innerRes, adminTenant, 'admin.html');
      return innerRes
        .status(403)
        .type('html')
        .send(
          messagePage(
            'Not your site',
            'That website belongs to a different account. Sign in with the number that bought it.',
            403,
            {
              href: `/host?next=${encodeURIComponent(consolePathForRequest(innerReq, '/admin/party'))}`,
              label: 'Sign in with another number',
            }
          )
        );
    }
    if (resolved.none) return innerRes.redirect(303, '/start');
    if (resolved.tenant) return sendConsolePage(innerRes, resolved.tenant, 'admin.html');

    innerRes.setHeader('Cache-Control', 'no-cache');
    return innerRes
      .type('html')
      .send(consoleSitesPage({ session, sites: resolved.rows, base: '/admin/party' }));
  })(req, res, next);
}

/**
 * The old slug-scoped URLs stay reachable but are canonicalised: `/admin` and
 * `/admin/party` are the only addresses a parent needs. A one-time `?token=`
 * link is still handed to the legacy exchange so old emails keep working.
 */
function redirectLegacyAdminPage(party) {
  return asyncHandler(async (req, res, next) => {
    const token = String((req.query && req.query.token) || '').trim();
    const loginFlag = String((req.query && req.query.login) || '').trim();
    if (token || loginFlag) return serveDashboardPage('dashboard.html')(req, res, next);

    const slug = cleanSlug(req.params.slug);
    const tenant = req.tenantRecord || (await findTenantBySlug(slug));
    if (!tenant) return next();
    if (tenant.slug === DEFAULT_TENANT_ID) {
      return serveTenantPage(party ? 'admin.html' : 'dashboard.html')(req, res, next);
    }

    const session = parentSession(req);
    const owner = Boolean(session && tenantOwnedByPhone(tenant, session.phone));
    if (owner) {
      // `?site=` keeps the intent of the old `/slug/admin` link, which matters
      // for a host with more than one site.
      const site = `?site=${encodeURIComponent(tenant.slug)}`;
      return res.redirect(302, party ? `/admin/party${site}` : `/admin${site}`);
    }

    // A party organiser with an active delegation manages this site from its
    // dashboard (their own `/admin` is a different site). Keep the old link
    // working exactly as before.
    if (!party) {
      const partnerId = partnerIdForRequest(req);
      if (partnerId && partnerHooks && (await partnerHooks.canManageTenant(partnerId, tenant.slug))) {
        return serveDashboardPage('dashboard.html')(req, res, next);
      }
    }

    if (!session && !partnerIdForRequest(req)) {
      const next = party ? `/admin/party?site=${encodeURIComponent(tenant.slug)}` : '/admin';
      return res.redirect(302, `/host?next=${encodeURIComponent(next)}`);
    }
    return res
      .status(403)
      .type('html')
      .send(
        messagePage(
          'Not your site',
          'This website belongs to a different account. Sign in with the number that bought it.',
          403
        )
      );
  });
}

// Pages first, so `/aarav-birthday` never reaches the static 404. Anything that
// is a real file still falls through to express.static below.
//
// `/` is the public marketing site. The reference birthday site keeps its old
// URL at `/default`; `/index.html` stays as a compatibility alias for the
// default tenant so existing bookmarks and the smoke test keep working.

/**
 * Task 12B: platform uploads. Static hosting cannot know whether a file belongs
 * to a draft, so the files are streamed here: a draft's photos answer only to
 * its owner (cookie/preview token), a live site's photos are public.
 */
app.get(
  '/uploads/:tenantId/:file',
  asyncHandler(async (req, res, next) => {
    const tenantId = cleanSlug(req.params.tenantId);
    const fileName = String(req.params.file || '');
    if (!tenantId || !/^[\w.-]{1,120}$/.test(fileName) || fileName.includes('..')) return next();

    // A published site's uploads still live in the folder they were created in
    // (its old `temp-…` slug), so the folder name is also a lookup key.
    let tenant = await findTenantBySlug(tenantId);
    if (!tenant) {
      tenant = (await baseStore.list(C.tenants)).find((row) => row && row.uploadDir === tenantId) || null;
    }
    if (!tenant) return res.status(404).end();
    const status = tenantLiveStatus(tenant);
    if (status === 'draft') {
      if (!draftAccessAllowed(req, tenant)) return res.status(404).end();
    } else if (status !== 'active') {
      return res.status(404).end();
    }

    const root = path.resolve(publicDir, 'uploads');
    const abs = path.resolve(uploadDirFor(tenantId), fileName);
    if (!abs.startsWith(root + path.sep)) return next();
    res.setHeader('Cache-Control', status === 'draft' ? 'no-store' : 'public, max-age=86400');
    res.sendFile(abs);
  })
);

app.get('/', serveLandingPage);
// One wizard, one page per service: `/start` (birthday sites), `/vendor/start`
// (vendor storefronts) and `/partner/start` (partner programme).
app.get(
  ['/start', '/start/', '/vendor/start', '/vendor/start/', '/partner/start', '/partner/start/'],
  serveStartWizard
);
// The three original legal pages keep their tailored shells but now respect the
// Super Admin's publish state. The shell is chosen from the page key; the copy is
// still hydrated by site-content.js.
app.get(['/privacy', '/privacy.html'], serveContentPage);
app.get(['/terms', '/terms.html'], serveContentPage);
app.get(['/contact', '/contact.html'], serveContentPage);
// The footer's "Support ticket" link lands directly on the existing ticket form.
app.get('/support', (req, res) => res.redirect(302, '/contact#contact-form'));
// New policies and any page created in Super Admin -> Content. The page slug is
// read from the URL by site-content.js, so one template serves every policy.
app.get(['/vendor-policy', '/shipping-policy'], serveContentPage);
app.get(['/p/:slug', '/p/:slug/'], serveContentPage);
app.get('/checkout-success', servePublicPage('checkout-success.html'));
// Vendor marketplace pages and the public gift shop are platform pages, never
// tenant-stamped. They must be registered before the `/:slug` tenant route.
app.get(['/gift-shop', '/gift-shop/', '/gift-shop.html'], servePublicPage('gift-shop.html'));
// Task 14A/14B: `/vendor` is now the portal itself (sign-in), and the classic
// signup form redirects to the wizard, which verifies the phone by OTP before an
// application can be submitted.
app.get(['/vendor', '/vendor/'], servePublicPage('vendor/dashboard.html'));
app.get(['/vendor/signup', '/vendor/signup.html'], (req, res) => res.redirect(302, '/vendor/start'));
app.get(
  ['/vendor/dashboard', '/vendor/dashboard.html', '/vendor/login', '/vendor/login.html'],
  servePublicPage('vendor/dashboard.html')
);
// Partner portal: public signup, the partner dashboard, and the parent's
// consent page (the token in the URL is the parent's authentication).
app.get(['/partner', '/partner/'], servePublicPage('partner/dashboard.html'));
app.get(['/partner/signup', '/partner/signup.html'], (req, res) => res.redirect(302, '/partner/start'));
app.get(
  ['/partner/dashboard', '/partner/dashboard.html', '/partner/login', '/partner/login.html'],
  servePublicPage('partner/dashboard.html')
);
app.get(['/partner/consent', '/partner/consent.html'], servePublicPage('partner/consent.html'));
app.get('/consent/:token', servePublicPage('partner/consent.html'));
// Platform control centre. Registered before `/:slug` so "super" is never
// mistaken for a tenant slug.
app.get(
  ['/super', '/super/', '/super/login', '/super/login.html'],
  servePublicPage('super/login.html')
);
app.get(
  ['/super/dashboard', '/super/dashboard.html'],
  servePublicPage('super/dashboard.html')
);
// The host portal. `/host` is the sign-in page a signed-out `/admin` visitor is
// sent to; `/host/login` is an alias, and `/host/start` is the sign-up half of
// the pair, which is simply the assistant (publishing returns to
// `/admin?site=<slug>`). Registered before `/:slug` so "host" is never a tenant.
app.get(['/host', '/host/', '/host/login', '/host/login.html'], servePublicPage('host/login.html'));
app.get(['/host/start', '/host/start/'], (req, res) => res.redirect(302, '/start'));
app.get(['/index.html'], serveTenantPage('index.html'));
// One console for the signed-in host. `/admin` opens the only live site directly
// or the site hub when the number owns several; `/admin?site=<slug>` names one.
// `/admin.html` stays the legacy reference site's password page.
app.get(['/admin', '/admin/'], serveAdminConsole);
app.get(['/admin/party', '/admin/party/'], serveAdminPartyPage);
app.get(['/admin.html'], serveTenantPage('admin.html'));
app.get(['/dashboard', '/dashboard.html'], (req, res) => res.redirect(302, '/admin'));
app.get('/:slug', serveTenantPage('index.html'));
app.get(['/:slug/admin', '/:slug/admin.html'], redirectLegacyAdminPage(true));
app.get(['/:slug/dashboard', '/:slug/dashboard.html'], redirectLegacyAdminPage(false));

app.use(
  express.static(publicDir, {
    extensions: ['html'],
    maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  })
);

/* Vendor marketplace + public gift shop. The handlers only run after main()
   boots the store, so the proxy keeps this registration ahead of /api 404. */
const marketplaceStorage = {
  get: (...args) => baseStore.get(...args),
  list: (...args) => baseStore.list(...args),
  set: (...args) => baseStore.set(...args),
  update: (...args) => baseStore.update(...args),
  delete: (...args) => baseStore.delete(...args),
  transaction: (...args) => baseStore.transaction(...args),
};
/**
 * Task 14B/14D: phone verification for vendor/partner applications and phone
 * sign-in. `DEV_OTP` short-circuits SMS delivery exactly like the parent flow.
 */
const applicationOtp = applicationOtpLib.createApplicationOtp({
  store: marketplaceStorage,
  signToken,
  verifyToken,
  hashCode,
  normalizePhone,
  sendSms: (phone, code) => sendOtpSms(phone, code),
  getLoginMode: async () => (await readSettings()).otp.login,
  devOtp: DEV_OTP_VALUE,
  HttpError,
  nowIso,
  log: (message) => console.log(message),
});
/**
 * A single RBAC gate in front of the whole platform API. Login/logout must stay
 * reachable without a session; everything else (including the vendor/partner
 * approval routes registered below) passes through requireSuperAdmin first.
 */
app.use('/api/super', (req, res, next) => {
  if (req.method === 'OPTIONS') return next();
  if (req.path === '/auth/login' || req.path === '/auth/logout') return next();
  return requireSuperAdmin(req, res, next);
});

/**
 * Task 15: is platform-managed Drive storage live, and where do uploads land?
 * Read-only, so support can check the deployment without opening the shell.
 */
app.get(
  '/api/super/storage',
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, storage: { platformDrive: platformDrive.status() } });
  })
);

/* ------------------------- Super Admin: Party HQ access ------------------- */
/*
 * The Super Admin chooses what parents can see in Party HQ. A default applies to
 * every site; a per-site override wins where it exists. The parent dashboard gets
 * the resolved map from the server and hides the sections that are off.
 */

function panelFlag(value, fallback = true) {
  if (value === true || value === 'true' || value === 1 || value === '1' || value === 'on') return true;
  if (value === false || value === 'false' || value === 0 || value === '0' || value === 'off') return false;
  return fallback;
}

function adminPanelPayload(doc, tenants = []) {
  return {
    ok: true,
    sections: ADMIN_PANEL_SECTIONS.map((def) => ({
      id: def.id,
      label: def.label,
      description: def.description,
      defaultEnabled: def.defaultEnabled,
      enabled: doc.sections[def.id].enabled,
      items: def.items.map((item) => ({
        id: item.id,
        key: `${def.id}.${item.id}`,
        label: item.label,
        enabled: doc.sections[def.id].items[item.id],
      })),
    })),
    overrides: doc.overrides,
    tenants,
    updatedAt: doc.updatedAt,
    updatedBy: doc.updatedBy,
  };
}

/**
 * Merge the item half of an incoming patch into `row.items`. Item ids may be
 * bare (`share`) or fully qualified (`guests.share`), and `'inherit'`/`null`
 * removes the stored value so the row follows whatever sits below it.
 * `qualified` picks the storage style: true for site overrides, false for the
 * platform default row.
 */
function mergePanelItems(row, patch, fallbackItems, itemDefs, panelId, qualified) {
  if (!patch || typeof patch !== 'object' || !patch.items || typeof patch.items !== 'object') return;
  if (!row.items || typeof row.items !== 'object') row.items = {};
  const incoming = patch.items;
  for (const item of itemDefs) {
    const value =
      incoming[item.id] !== undefined ? incoming[item.id] : incoming[`${panelId}.${item.id}`];
    if (value === undefined) continue;
    const storedKey = qualified ? `${panelId}.${item.id}` : item.id;
    if (value === 'inherit' || value === null) delete row.items[storedKey];
    else row.items[storedKey] = panelFlag(value, fallbackItems[item.id]);
  }
}

/** A patch may be a bare boolean (old shape) or `{ enabled: boolean|'inherit' }`. */
function panelPatchFlag(patch) {
  if (patch && typeof patch === 'object') return patch.enabled;
  return patch;
}

/** Every site, for the override picker - never billing or personal data. */
async function adminPanelTenants() {
  const rows = await baseStore.list(C.tenants);
  return rows
    .map((tenant) => {
      const slug = cleanSlug(tenant && tenant.slug);
      const name =
        slug === DEFAULT_TENANT_ID
          ? 'Little Munchkins (reference site)'
          : shortText(
              (tenant && tenant.childName) ||
                (tenant && tenant.child && tenant.child.name) ||
                (tenant && tenant.name) ||
                '',
              80
            ) || slug;
      return { slug, name, status: tenantLiveStatus(tenant) };
    })
    .filter((row) => row.slug)
    .sort((a, b) => a.name.localeCompare(b.name));
}

app.get(
  '/api/super/admin-panels',
  asyncHandler(async (req, res) => {
    const doc = await readAdminPanelDoc();
    res.setHeader('Cache-Control', 'no-store');
    res.json(adminPanelPayload(doc, await adminPanelTenants()));
  })
);

app.put(
  '/api/super/admin-panels/defaults',
  asyncHandler(async (req, res) => {
    const doc = await readAdminPanelDoc();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const incoming = body.sections && typeof body.sections === 'object' ? body.sections : body;
    const flatItems = body.items && typeof body.items === 'object' ? body.items : {};
    const sections = {};

    for (const def of ADMIN_PANEL_SECTIONS) {
      const current = doc.sections[def.id];
      const row = { enabled: current.enabled, items: { ...current.items } };
      const patch = incoming[def.id];
      const flag = panelPatchFlag(patch);
      if (flag !== undefined && flag !== null && flag !== 'inherit') {
        row.enabled = panelFlag(flag, current.enabled);
      }
      mergePanelItems(row, patch, current.items, def.items, def.id, false);
      // Flat `{ "guests.share": false }` keys are accepted too.
      for (const item of def.items) {
        const key = `${def.id}.${item.id}`;
        const value = flatItems[key];
        if (value === undefined) continue;
        if (value === 'inherit' || value === null) delete row.items[item.id];
        else row.items[item.id] = panelFlag(value, current.items[item.id]);
      }
      sections[def.id] = row;
    }

    const next = normalizeAdminPanelDoc({
      ...doc,
      sections,
      updatedAt: nowIso(),
      updatedBy: (req.superAdmin && req.superAdmin.email) || '',
    });
    await baseStore.set(C.config, 'adminPanels', next);
    await audit.logAudit(req, 'admin_panels.defaults.update', 'admin_panels', 'defaults', doc.sections, next.sections, {});
    res.json(adminPanelPayload(next, await adminPanelTenants()));
  })
);

app.put(
  '/api/super/admin-panels/overrides/:tenant',
  asyncHandler(async (req, res) => {
    const tenantRecord = await findTenantBySlug(cleanSlug(req.params.tenant));
    if (!tenantRecord) throw new HttpError(404, 'That site does not exist.');
    const tenant = cleanSlug(tenantRecord.slug);
    const doc = await readAdminPanelDoc();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const incoming = body.panels && typeof body.panels === 'object' ? body.panels : body;
    const flatItems = body.items && typeof body.items === 'object' ? body.items : {};
    const row = { ...(doc.overrides[tenant] || {}) };
    if (row.items) row.items = { ...row.items };

    for (const def of ADMIN_PANEL_SECTIONS) {
      const defaults = doc.sections[def.id];
      const patch = incoming[def.id];
      const flag = panelPatchFlag(patch);
      if (flag !== undefined) {
        if (flag === null || flag === 'inherit') delete row[def.id];
        else row[def.id] = panelFlag(flag, defaults.enabled);
      }
      mergePanelItems(row, patch, defaults.items, def.items, def.id, true);
      for (const item of def.items) {
        const key = `${def.id}.${item.id}`;
        const value = flatItems[key];
        if (value === undefined) continue;
        if (value === 'inherit' || value === null) delete row.items[key];
        else row.items[key] = panelFlag(value, defaults.items[item.id]);
      }
    }
    if (!Object.keys(row.items || {}).length) delete row.items;

    const overrides = { ...doc.overrides };
    if (Object.keys(row).length) overrides[tenant] = row;
    else delete overrides[tenant];

    const next = normalizeAdminPanelDoc({
      ...doc,
      overrides,
      updatedAt: nowIso(),
      updatedBy: (req.superAdmin && req.superAdmin.email) || '',
    });
    await baseStore.set(C.config, 'adminPanels', next);
    await audit.logAudit(
      req,
      'admin_panels.override.update',
      'admin_panels',
      tenant,
      doc.overrides[tenant] || null,
      next.overrides[tenant] || null,
      {}
    );
    res.json({ ...adminPanelPayload(next, await adminPanelTenants()), tenant });
  })
);

app.delete(
  '/api/super/admin-panels/overrides/:tenant',
  asyncHandler(async (req, res) => {
    const tenant = cleanSlug(req.params.tenant);
    const doc = await readAdminPanelDoc();
    if (!tenant || !doc.overrides[tenant]) throw new HttpError(404, 'That site has no override.');
    const overrides = { ...doc.overrides };
    delete overrides[tenant];
    const next = normalizeAdminPanelDoc({
      ...doc,
      overrides,
      updatedAt: nowIso(),
      updatedBy: (req.superAdmin && req.superAdmin.email) || '',
    });
    await baseStore.set(C.config, 'adminPanels', next);
    await audit.logAudit(req, 'admin_panels.override.delete', 'admin_panels', tenant, doc.overrides[tenant], null, {});
    res.json(adminPanelPayload(next, await adminPanelTenants()));
  })
);

/* --------------------- Super Admin: sign-in & demo per site ---------------- */
/*
 * Demo mode, the SMS provider and the Firebase web config are platform settings
 * that used to sit in the parent's Party HQ. `config/siteSettings` holds the
 * global default and any per-site overrides; the resolved values are copied
 * into each tenant's own `settings/app`, so all existing sign-in paths keep
 * reading the same document. Parents still cannot switch any of it themselves.
 */

const SITE_SETTINGS_DOC = 'siteSettings';

function normalizeSiteSettingsValues(raw, fallback = DEFAULT_SETTINGS) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_SETTINGS;
  const baseSms = base.sms && typeof base.sms === 'object' ? base.sms : DEFAULT_SETTINGS.sms;
  const baseFirebase = base.firebase && typeof base.firebase === 'object' ? base.firebase : DEFAULT_SETTINGS.firebase;
  const baseWeb =
    baseFirebase.webConfig && typeof baseFirebase.webConfig === 'object'
      ? baseFirebase.webConfig
      : DEFAULT_SETTINGS.firebase.webConfig;
  const sourceSms = source.sms && typeof source.sms === 'object' ? source.sms : {};
  const sourceFirebase = source.firebase && typeof source.firebase === 'object' ? source.firebase : {};
  const sourceWeb =
    sourceFirebase.webConfig && typeof sourceFirebase.webConfig === 'object'
      ? sourceFirebase.webConfig
      : {};
  const provider = String(
    sourceSms.provider !== undefined ? sourceSms.provider : baseSms.provider || DEFAULT_SETTINGS.sms.provider
  )
    .trim()
    .toLowerCase();
  const webConfig = {};
  FIREBASE_WEB_KEYS.forEach((key) => {
    const value = sourceWeb[key] !== undefined ? sourceWeb[key] : baseWeb[key];
    webConfig[key] = typeof value === 'string' ? value.trim().slice(0, 300) : '';
  });
  return {
    demoEnabled: source.demoEnabled === undefined ? Boolean(base.demoEnabled) : Boolean(source.demoEnabled),
    sms: { provider: SMS_PROVIDERS.includes(provider) ? provider : DEFAULT_SETTINGS.sms.provider },
    firebase: { webConfig },
  };
}

/** Only the fields a site explicitly overrides; inherited fields stay absent. */
function normalizeSiteSettingsOverride(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  if (hasOwn(source, 'demoEnabled')) out.demoEnabled = Boolean(source.demoEnabled);
  if (source.sms && typeof source.sms === 'object' && hasOwn(source.sms, 'provider')) {
    const provider = String(source.sms.provider || '').trim().toLowerCase();
    if (!SMS_PROVIDERS.includes(provider)) {
      throw new HttpError(400, `SMS provider must be one of ${SMS_PROVIDERS.join(' or ')}.`);
    }
    out.sms = { provider };
  }
  if (
    source.firebase &&
    typeof source.firebase === 'object' &&
    source.firebase.webConfig &&
    typeof source.firebase.webConfig === 'object'
  ) {
    const webConfig = {};
    FIREBASE_WEB_KEYS.forEach((key) => {
      if (hasOwn(source.firebase.webConfig, key)) {
        webConfig[key] = shortText(source.firebase.webConfig[key], 300).trim();
      }
    });
    if (Object.keys(webConfig).length) out.firebase = { webConfig };
  }
  return out;
}

function normalizeSiteSettingsDoc(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const defaults = normalizeSiteSettingsValues(doc.defaults || doc.global || {});
  const overrides = {};
  const rawOverrides = doc.overrides && typeof doc.overrides === 'object' ? doc.overrides : {};
  for (const [slug, value] of Object.entries(rawOverrides)) {
    const id = cleanSlug(slug);
    if (!id || !value || typeof value !== 'object') continue;
    try {
      const row = normalizeSiteSettingsOverride(value);
      if (Object.keys(row).length) overrides[id] = row;
    } catch {
      /* A corrupt legacy row must not hide the rest of the settings. */
    }
  }
  return {
    defaults,
    overrides,
    updatedAt: doc.updatedAt || null,
    updatedBy: shortText(doc.updatedBy, 160),
  };
}

async function readSiteSettingsDoc() {
  if (!baseStore) return normalizeSiteSettingsDoc(null);
  try {
    return normalizeSiteSettingsDoc(await baseStore.get(C.config, SITE_SETTINGS_DOC));
  } catch (err) {
    console.warn(`[siteSettings] could not read the global defaults (${err.message})`);
    return normalizeSiteSettingsDoc(null);
  }
}

async function siteTenantOrThrow(slug) {
  const id = cleanSlug(slug);
  if (!id) throw new HttpError(400, 'Choose a site.');
  const tenant = await findTenantBySlug(id);
  if (!tenant) throw new HttpError(404, 'That site does not exist.');
  return tenant;
}

/** Reads a site's settings inside that site's store scope (not the default one). */
async function readSiteSettings(tenant) {
  return tenancy.withTenant(tenant, () => readSettings());
}

async function writeSiteSettings(tenant, body) {
  return tenancy.withTenant(tenant, async () => {
    const stored = await store.get(C.settings, 'app');
    const next = sanitizeSettings(body, stored);
    await store.set(C.settings, 'app', next);
    return next;
  });
}

/** Copies one resolved options bundle into a tenant's own settings document. */
async function applySiteSettingsToTenant(tenant, values) {
  return tenancy.withTenant(tenant, async () => {
    const stored = await store.get(C.settings, 'app');
    const current = stored && typeof stored === 'object' ? stored : {};
    const stamp = nowIso();
    const next = {
      ...current,
      demoEnabled: values.demoEnabled,
      sms: {
        ...(current.sms && typeof current.sms === 'object' ? current.sms : {}),
        provider: values.sms.provider,
      },
      firebase: {
        ...(current.firebase && typeof current.firebase === 'object' ? current.firebase : {}),
        webConfig: { ...values.firebase.webConfig },
        updatedAt: stamp,
      },
      updatedAt: stamp,
    };
    await store.set(C.settings, 'app', next);
    return next;
  });
}

/** Global defaults with one site's explicit override layered on top. */
function resolveSiteSettings(defaults, override) {
  const row = override && typeof override === 'object' ? override : {};
  const web = {
    ...defaults.firebase.webConfig,
    ...((row.firebase && row.firebase.webConfig) || {}),
  };
  return {
    demoEnabled: row.demoEnabled === undefined ? defaults.demoEnabled : Boolean(row.demoEnabled),
    sms: {
      provider:
        (row.sms && row.sms.provider) || defaults.sms.provider || DEFAULT_SETTINGS.sms.provider,
    },
    firebase: { webConfig: web },
  };
}

/** Where the values actually came from, so the console can explain its badges. */
function siteSettingsSource(settings, defaults, override) {
  if (override) return 'site';
  const web = (settings.firebase && settings.firebase.webConfig) || {};
  const defaultWeb = (defaults.firebase && defaults.firebase.webConfig) || {};
  const sameWeb = FIREBASE_WEB_KEYS.every((key) => (web[key] || '') === (defaultWeb[key] || ''));
  if (
    settings.demoEnabled === defaults.demoEnabled &&
    settings.sms.provider === defaults.sms.provider &&
    sameWeb
  ) {
    return 'global';
  }
  return 'legacy-site';
}

function siteSettingsResponseDoc(doc) {
  return {
    defaults: doc.defaults,
    overrides: doc.overrides,
    updatedAt: doc.updatedAt,
    updatedBy: doc.updatedBy,
  };
}

app.get(
  '/api/super/site-settings',
  asyncHandler(async (req, res) => {
    const tenants = await adminPanelTenants();
    const doc = await readSiteSettingsDoc();
    const requested = cleanSlug(req.query && req.query.site);
    let site = null;
    let settings = null;
    let override = null;
    let source = 'global';

    if (requested) {
      const tenant = await siteTenantOrThrow(requested);
      site = tenant.slug;
      settings = safeSettings(await readSiteSettings(tenant));
      override = doc.overrides[site] || null;
      source = siteSettingsSource(settings, doc.defaults, override);
    }

    const fast2smsKey = String(process.env.FAST2SMS_API_KEY || '').trim();
    const account = serviceAccountFor();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      tenants,
      site,
      settings,
      override,
      source,
      ...siteSettingsResponseDoc(doc),
      meta: {
        store: store.mode,
        devOtp: /^\d{4,8}$/.test(String(process.env.DEV_OTP || '').trim()),
        fast2sms: Boolean(fast2smsKey && fast2smsKey !== 'your_key_here'),
        firebase: {
          configured: Boolean(account),
          projectId: account ? account.project_id : '',
          clientEmail: account ? account.client_email : '',
        },
      },
    });
  })
);

app.put(
  '/api/super/site-settings/defaults',
  asyncHandler(async (req, res) => {
    const body =
      req.body && req.body.settings && typeof req.body.settings === 'object'
        ? req.body.settings
        : req.body || {};
    const current = await readSiteSettingsDoc();
    const defaults = normalizeSiteSettingsValues({ ...current.defaults, ...body }, current.defaults);
    const next = normalizeSiteSettingsDoc({
      ...current,
      defaults,
      updatedAt: nowIso(),
      updatedBy: (req.superAdmin && req.superAdmin.email) || '',
    });
    await baseStore.set(C.config, SITE_SETTINGS_DOC, next);

    const tenants = await adminPanelTenants();
    const applied = [];
    const keptOverrides = [];
    const failed = [];
    for (const row of tenants) {
      try {
        const tenant = await siteTenantOrThrow(row.slug);
        const values = resolveSiteSettings(next.defaults, next.overrides[row.slug] || null);
        await applySiteSettingsToTenant(tenant, values);
        applied.push(row.slug);
        if (next.overrides[row.slug]) keptOverrides.push(row.slug);
      } catch (err) {
        failed.push({ site: row.slug, error: err.message });
      }
    }
    await audit.logAudit(
      req,
      'site_settings.defaults.update',
      'config',
      SITE_SETTINGS_DOC,
      current.defaults,
      next.defaults,
      { applied: applied.length, keptOverrides: keptOverrides.length, failed: failed.length }
    );
    res.json({
      ok: true,
      ...siteSettingsResponseDoc(next),
      applied,
      keptOverrides,
      failed,
      message: `Global defaults saved. Applied to ${applied.length} site${
        applied.length === 1 ? '' : 's'
      }; ${keptOverrides.length} site override${keptOverrides.length === 1 ? '' : 's'} kept.`,
    });
  })
);

app.post(
  '/api/super/site-settings',
  asyncHandler(async (req, res) => {
    const tenant = await siteTenantOrThrow(req.body && req.body.site);
    const body = req.body && req.body.settings && typeof req.body.settings === 'object' ? req.body.settings : {};
    const before = safeSettings(await readSiteSettings(tenant));
    const saved = await writeSiteSettings(tenant, body);
    const doc = await readSiteSettingsDoc();
    const patch = normalizeSiteSettingsOverride(body);
    const overrides = { ...doc.overrides };
    if (Object.keys(patch).length) {
      overrides[tenant.slug] = { ...(overrides[tenant.slug] || {}), ...patch };
    }
    const next = normalizeSiteSettingsDoc({
      ...doc,
      overrides,
      updatedAt: nowIso(),
      updatedBy: (req.superAdmin && req.superAdmin.email) || '',
    });
    await baseStore.set(C.config, SITE_SETTINGS_DOC, next);
    await audit.logAudit(req, 'site_settings.update', 'tenant', tenant.slug, before, safeSettings(saved), {
      override: Boolean(next.overrides[tenant.slug]),
    });
    res.json({
      ok: true,
      site: tenant.slug,
      settings: safeSettings(saved),
      ...siteSettingsResponseDoc(next),
      override: next.overrides[tenant.slug] || null,
      source: 'site',
    });
  })
);

app.delete(
  '/api/super/site-settings/overrides/:tenant',
  asyncHandler(async (req, res) => {
    const tenant = await siteTenantOrThrow(req.params.tenant);
    const doc = await readSiteSettingsDoc();
    if (!doc.overrides[tenant.slug]) throw new HttpError(404, 'That site has no override.');
    const overrides = { ...doc.overrides };
    delete overrides[tenant.slug];
    const next = normalizeSiteSettingsDoc({
      ...doc,
      overrides,
      updatedAt: nowIso(),
      updatedBy: (req.superAdmin && req.superAdmin.email) || '',
    });
    await baseStore.set(C.config, SITE_SETTINGS_DOC, next);
    await applySiteSettingsToTenant(tenant, next.defaults);
    await audit.logAudit(
      req,
      'site_settings.override.delete',
      'tenant',
      tenant.slug,
      doc.overrides[tenant.slug],
      null,
      {}
    );
    res.json({
      ok: true,
      site: tenant.slug,
      settings: safeSettings(await readSiteSettings(tenant)),
      ...siteSettingsResponseDoc(next),
      override: null,
      source: 'global',
      message: `${tenant.slug} now follows the global sign-in and Firebase settings.`,
    });
  })
);

/* ------------------- Super Admin: invitee session & cookie life ------------ */
/*
 * An invitee types a code once; this decides how long that browser may keep
 * using the session before it asks for a new OTP. One platform document
 * (`config/sessionPolicy`) holds the whole ladder:
 *
 *   default  { days, remember }   every site, unless ...
 *   tenants  { [slug]: rule }     this one site, else ...
 *   partners { [pid]:  rule }     every site that partner currently manages
 *
 * Precedence is site > partner > platform. `remember:false` keeps the token in
 * sessionStorage, so closing the tab signs the invitee out even inside the day
 * window (a session cookie instead of a remembered one). The token is minted
 * with the resolved lifetime when the code is verified, so changing a rule
 * never shortens a session that is already open.
 */

const GUEST_SESSION_DEFAULT = { days: Math.max(1, Math.round(GUEST_TOKEN_TTL / 86400)), remember: true };
const GUEST_SESSION_MIN_DAYS = 1;
const GUEST_SESSION_MAX_DAYS = 365;

/** A partial rule from a request/older row, or null when it says nothing. */
function guestSessionRule(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const hasDays = raw.days !== undefined && raw.days !== null && String(raw.days).trim() !== '';
  const hasRemember = raw.remember !== undefined && raw.remember !== null && String(raw.remember).trim() !== '';
  if (!hasDays && !hasRemember) return null;

  const rule = {};
  if (hasDays) {
    const days = Number(raw.days);
    rule.days = Number.isFinite(days)
      ? clamp(Math.round(days), GUEST_SESSION_MIN_DAYS, GUEST_SESSION_MAX_DAYS)
      : GUEST_SESSION_DEFAULT.days;
  }
  if (hasRemember) rule.remember = panelFlag(raw.remember, GUEST_SESSION_DEFAULT.remember);
  return rule;
}

function normalizeSessionPolicyDoc(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};

  const tenants = {};
  const rawTenants = doc.tenants && typeof doc.tenants === 'object' ? doc.tenants : {};
  for (const [slug, value] of Object.entries(rawTenants)) {
    const id = cleanSlug(slug);
    const rule = guestSessionRule(value);
    if (id && rule) tenants[id] = rule;
  }

  const partners = {};
  const rawPartners = doc.partners && typeof doc.partners === 'object' ? doc.partners : {};
  for (const [partnerId, value] of Object.entries(rawPartners)) {
    const id = shortText(partnerId, 120);
    const rule = guestSessionRule(value);
    if (id && rule) partners[id] = rule;
  }

  return {
    default: { ...GUEST_SESSION_DEFAULT, ...(guestSessionRule(doc.default) || {}) },
    tenants,
    partners,
    updatedAt: doc.updatedAt || null,
    updatedBy: doc.updatedBy || '',
  };
}

async function readSessionPolicyDoc() {
  if (!baseStore) return normalizeSessionPolicyDoc(null);
  try {
    return normalizeSessionPolicyDoc(await baseStore.get(C.config, 'sessionPolicy'));
  } catch (err) {
    console.warn(`[sessionPolicy] could not read the invitee session rules (${err.message})`);
    return normalizeSessionPolicyDoc(null);
  }
}

/** The partner that currently manages a site, if any (delegatedTenants). */
async function partnerForTenant(slug) {
  const tenantId = cleanSlug(slug);
  if (!baseStore || !tenantId) return '';
  try {
    const rows = await baseStore.list('delegatedTenants');
    const row = rows.find(
      (entry) =>
        String(
          (entry && (entry.tenantSlug || entry.tenantId || entry.slug)) || ''
        ).toLowerCase() === tenantId &&
        String((entry && entry.status) || 'active').toLowerCase() === 'active' &&
        (!entry || !entry.expiresAt || new Date(entry.expiresAt).getTime() > Date.now())
    );
    return row ? String(row.partnerId || '') : '';
  } catch {
    return '';
  }
}

/** Effective rule: this site's override, then its partner, then the default. */
function resolveGuestSession(doc, slug, partnerId) {
  let rule = { ...doc.default, source: 'platform' };
  const partner = String(partnerId || '');
  if (partner && doc.partners[partner]) {
    rule = { ...rule, ...doc.partners[partner], source: 'partner' };
  }
  const tenantId = cleanSlug(slug);
  if (tenantId && doc.tenants[tenantId]) {
    rule = { ...rule, ...doc.tenants[tenantId], source: 'tenant' };
  }
  return rule;
}

/** What a request for this site should mint, and where the rule came from. */
async function guestSessionFor(tenant) {
  const doc = await readSessionPolicyDoc();
  const slug = cleanSlug((tenant && tenant.slug) || (tenant && tenant.id) || '');
  const partnerId = await partnerForTenant(slug);
  const rule = resolveGuestSession(doc, slug, partnerId);
  return { days: rule.days, remember: rule.remember, source: rule.source, partnerId };
}

/**
 * Mints the invitee token with this site's rule. Every guest sign-in path uses
 * it, so `expiresIn` in the response always matches the token it handed out.
 */
async function mintGuestSession(req, guest, matchedPhone) {
  const tenant = (req && req.tenant) || tenancy.currentTenant() || null;
  const policy = await guestSessionFor(tenant);
  const ttlSeconds = Math.round(policy.days * 24 * 60 * 60);
  const token = signToken(
    { role: 'guest', phone: guest.phone, name: guest.name, invitedBy: guest.invitedBy, tid: tenantClaim() },
    ttlSeconds
  );
  return {
    token,
    expiresIn: ttlSeconds,
    remember: policy.remember !== false,
    sessionDays: policy.days,
    sessionSource: policy.source,
    matchedPhone,
  };
}

/** Partner picker for the override forms - never contact or bank details. */
async function sessionPartnerOptions() {
  if (!baseStore) return [];
  try {
    const rows = await baseStore.list('partners');
    return rows
      .map((row) => ({
        partnerId: String((row && (row.id || row.partnerId)) || ''),
        businessName: shortText((row && (row.businessName || row.name)) || '', 120),
        status: String((row && row.status) || ''),
      }))
      .filter((row) => row.partnerId)
      .sort((a, b) => (a.businessName || a.partnerId).localeCompare(b.businessName || b.partnerId));
  } catch {
    return [];
  }
}

function sessionPolicyPayload(doc, tenants, partners, extra = {}) {
  return {
    ok: true,
    policy: doc,
    tenants,
    partners,
    limits: { minDays: GUEST_SESSION_MIN_DAYS, maxDays: GUEST_SESSION_MAX_DAYS },
    ...extra,
  };
}

app.get(
  '/api/super/session-policy',
  asyncHandler(async (req, res) => {
    const doc = await readSessionPolicyDoc();
    const site = cleanSlug(req.query && req.query.site);
    let effective = null;
    if (site) {
      const tenant = await siteTenantOrThrow(site);
      effective = await guestSessionFor(tenant);
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(
      sessionPolicyPayload(doc, await adminPanelTenants(), await sessionPartnerOptions(), {
        site: site || '',
        effective,
      })
    );
  })
);

app.put(
  '/api/super/session-policy/default',
  asyncHandler(async (req, res) => {
    const doc = await readSessionPolicyDoc();
    const incoming = guestSessionRule(req.body || {});
    if (!incoming) throw new HttpError(400, 'Set a session length in days (1-365), or whether to remember it.');
    const next = normalizeSessionPolicyDoc({
      ...doc,
      default: { ...doc.default, ...incoming },
      updatedAt: nowIso(),
      updatedBy: (req.superAdmin && req.superAdmin.email) || '',
    });
    await baseStore.set(C.config, 'sessionPolicy', next);
    await audit.logAudit(req, 'session_policy.default.update', 'session_policy', 'default', doc.default, next.default, {});
    res.json(sessionPolicyPayload(next, await adminPanelTenants(), await sessionPartnerOptions()));
  })
);

app.put(
  '/api/super/session-policy/tenants/:tenant',
  asyncHandler(async (req, res) => {
    const tenant = await siteTenantOrThrow(req.params.tenant);
    const doc = await readSessionPolicyDoc();
    const incoming = guestSessionRule(req.body || {});
    const inherit = Boolean(req.body && (req.body.inherit === true || req.body.inherit === 'true'));
    const tenants = { ...doc.tenants };
    if (inherit || !incoming) delete tenants[tenant.slug];
    else tenants[tenant.slug] = { ...(doc.tenants[tenant.slug] || {}), ...incoming };

    const next = normalizeSessionPolicyDoc({
      ...doc,
      tenants,
      updatedAt: nowIso(),
      updatedBy: (req.superAdmin && req.superAdmin.email) || '',
    });
    await baseStore.set(C.config, 'sessionPolicy', next);
    await audit.logAudit(
      req,
      'session_policy.tenant.update',
      'session_policy',
      tenant.slug,
      doc.tenants[tenant.slug] || null,
      next.tenants[tenant.slug] || null,
      {}
    );
    res.json(
      sessionPolicyPayload(next, await adminPanelTenants(), await sessionPartnerOptions(), {
        site: tenant.slug,
        effective: await guestSessionFor(tenant),
      })
    );
  })
);

app.delete(
  '/api/super/session-policy/tenants/:tenant',
  asyncHandler(async (req, res) => {
    const tenant = await siteTenantOrThrow(req.params.tenant);
    const doc = await readSessionPolicyDoc();
    if (!doc.tenants[tenant.slug]) throw new HttpError(404, 'That site has no session override.');
    const tenants = { ...doc.tenants };
    delete tenants[tenant.slug];
    const next = normalizeSessionPolicyDoc({
      ...doc,
      tenants,
      updatedAt: nowIso(),
      updatedBy: (req.superAdmin && req.superAdmin.email) || '',
    });
    await baseStore.set(C.config, 'sessionPolicy', next);
    await audit.logAudit(
      req,
      'session_policy.tenant.delete',
      'session_policy',
      tenant.slug,
      doc.tenants[tenant.slug],
      null,
      {}
    );
    res.json(
      sessionPolicyPayload(next, await adminPanelTenants(), await sessionPartnerOptions(), {
        site: tenant.slug,
        effective: await guestSessionFor(tenant),
      })
    );
  })
);

app.put(
  '/api/super/session-policy/partners/:partnerId',
  asyncHandler(async (req, res) => {
    const partnerId = shortText(req.params.partnerId, 120);
    const partner = (await sessionPartnerOptions()).find((row) => row.partnerId === partnerId);
    if (!partner) throw new HttpError(404, 'That partner does not exist.');
    const doc = await readSessionPolicyDoc();
    const incoming = guestSessionRule(req.body || {});
    const inherit = Boolean(req.body && (req.body.inherit === true || req.body.inherit === 'true'));
    const partners = { ...doc.partners };
    if (inherit || !incoming) delete partners[partnerId];
    else partners[partnerId] = { ...(doc.partners[partnerId] || {}), ...incoming };

    const next = normalizeSessionPolicyDoc({
      ...doc,
      partners,
      updatedAt: nowIso(),
      updatedBy: (req.superAdmin && req.superAdmin.email) || '',
    });
    await baseStore.set(C.config, 'sessionPolicy', next);
    await audit.logAudit(
      req,
      'session_policy.partner.update',
      'session_policy',
      partnerId,
      doc.partners[partnerId] || null,
      next.partners[partnerId] || null,
      {}
    );
    res.json(sessionPolicyPayload(next, await adminPanelTenants(), await sessionPartnerOptions(), { partnerId }));
  })
);

app.delete(
  '/api/super/session-policy/partners/:partnerId',
  asyncHandler(async (req, res) => {
    const partnerId = shortText(req.params.partnerId, 120);
    const doc = await readSessionPolicyDoc();
    if (!doc.partners[partnerId]) throw new HttpError(404, 'That partner has no session override.');
    const partners = { ...doc.partners };
    delete partners[partnerId];
    const next = normalizeSessionPolicyDoc({
      ...doc,
      partners,
      updatedAt: nowIso(),
      updatedBy: (req.superAdmin && req.superAdmin.email) || '',
    });
    await baseStore.set(C.config, 'sessionPolicy', next);
    await audit.logAudit(
      req,
      'session_policy.partner.delete',
      'session_policy',
      partnerId,
      doc.partners[partnerId],
      null,
      {}
    );
    res.json(sessionPolicyPayload(next, await adminPanelTenants(), await sessionPartnerOptions(), { partnerId }));
  })
);

app.post(
  '/api/super/firebase-test',
  asyncHandler(async (req, res) => {
    const credentials = serviceAccountFor();
    if (!credentials) {
      throw new HttpError(400, 'Set FIREBASE_SERVICE_ACCOUNT in the server environment first.');
    }
    try {
      const result = await testCredentials(credentials);
      res.json({ ok: true, ...result });
    } catch (err) {
      throw new HttpError(502, `Firebase refused the credentials: ${err.message}`);
    }
  })
);

app.use(
  '/api',
  registerSuperRoutes({
    baseStore: marketplaceStorage,
    HttpError,
    asyncHandler,
    auth: { signToken, verifyToken, parseCookieHeader },
    audit,
    superEmail: SUPER_ADMIN_EMAIL,
    superPassword: SUPER_ADMIN_PASSWORD,
    verifyAdminPassword,
    rateTelemetry,
    platform: platformProxy,
    marketplaceModel,
    invalidateTenantCache,
    createImpersonationToken: (slug) => generateOneTimeToken(slug, 15 * 60),
    paymentProviderFor,
    retrySubscriptionOrder,
    reversePartnerCommission: (orderId) =>
      partnerHooks ? partnerHooks.reverseCommission({ orderId }) : null,
  })
);

// User directory + groups: admins, vendors and partners in one place. Mounted
// after the `/api/super` gate, so every route inherits requireSuperAdmin.
registerSuperUserRoutes({
  app,
  baseStore: marketplaceStorage,
  HttpError,
  asyncHandler,
  audit,
  invalidateTenantCache,
  // Tenant admin passwords use the platform's own SHA-256 + JWT-secret scheme,
  // not the scrypt envelope the vendor and partner portals use.
  hashTenantAdminPassword: hashPassword,
});

// Phase 3 commercial APIs. They sit behind the same `/api/super` gate because
// every path starts with `/super`; mounting them after the gate means there is
// exactly one place that can accidentally drop the authentication check.
registerCommercialRoutes({
  app,
  baseStore: marketplaceStorage,
  HttpError,
  asyncHandler,
  audit,
  platform: platformProxy,
  paymentProviderFor,
  invalidateTenant: invalidateTenantCache,
});

// Task 9D: Super Admin custom-domain queue. Mounted after the /api/super gate.
registerSuperDomainRoutes({
  app,
  baseStore: marketplaceStorage,
  HttpError,
  asyncHandler,
  audit,
  invalidateTenant: invalidateTenantCache,
});

// Phase 4 platform operations: payment routing, provider credentials, editable
// public content, AI themes, flags, maintenance and the support inbox. `/super`
// handlers are behind the gate above; `/content`, `/flags` and
// `/support/tickets` are public on purpose.
registerPhase4Routes({
  app,
  baseStore: marketplaceStorage,
  HttpError,
  asyncHandler,
  audit,
  platform: platformProxy,
  rateTelemetry,
  runtimeConfig,
  invalidateTenant: invalidateTenantCache,
  paymentProviderFor,
});

// Global and per-site banners, pop-ups, notifications and the header ticker.
// `/api/super/announcements` is behind the gate; `/api/announcements` is public.
registerAnnouncementRoutes({
  app,
  baseStore: marketplaceStorage,
  HttpError,
  asyncHandler,
  audit,
});

// Shipping master controls. Mounted behind the /api/super gate; the same
// config/shipping document is read by the public gift-shop quote endpoint and
// by every marketplace checkout.
registerShippingRoutes({
  app,
  baseStore: marketplaceStorage,
  HttpError,
  asyncHandler,
  audit,
});

// Product-photo destination. The same config document is read by the vendor
// upload route, so changing it here takes effect on the next upload.
registerProductStorageRoutes({
  app,
  baseStore: marketplaceStorage,
  HttpError,
  asyncHandler,
  audit,
});

// Task 8: parent-facing AI theme generation. Mounted after the admin auth
// helpers exist, but before the final /api 404 handler.
registerAiThemeRoutes({
  app,
  baseStore: marketplaceStorage,
  platform: platformProxy,
  HttpError,
  asyncHandler,
  requireTenantOwnership,
  invalidateTenant: invalidateTenantCache,
  paymentProviderFor,
  publicBaseUrl,
  logEvent,
});

// AI Elements: the plan-aware suite that contains AI themes plus invitation,
// cutout, video, menu, special-touch, background, song and status generators.
registerAiElementRoutes({
  app,
  baseStore: marketplaceStorage,
  platform: platformProxy,
  HttpError,
  asyncHandler,
  requireTenantOwnership,
  logEvent,
});

// Task 9B: parent-facing custom-domain request + DNS verification.
registerDomainRoutes({
  app,
  baseStore: marketplaceStorage,
  platform: platformProxy,
  HttpError,
  asyncHandler,
  requireTenantOwnership,
  invalidateTenant: invalidateTenantCache,
  logEvent,
});

const { completeMarketplaceOrder, releaseMarketplaceCheckoutCoupon } = registerMarketplaceRoutes({
  app,
  baseStore: marketplaceStorage,
  HttpError,
  asyncHandler,
  auth: { signToken, verifyToken, parseCookieHeader, publicBaseUrl },
  accounts,
  paymentProviderFor,
  limitByIp,
  verifyAdminPassword,
  // Vendor commission policy lives in config/platform.commission.vendor.
  platform: platformProxy,
  // Task 14B/14D: phone verification for applications and phone sign-in.
  applicationOtp,
  audit,
});

/**
 * Partner portal + referral attribution. `platform` is a proxy because the
 * config reader is created in main(), after this module is evaluated.
 */
partnerHooks = registerPartnerRoutes({
  app,
  baseStore: marketplaceStorage,
  HttpError,
  asyncHandler,
  auth: { signToken, verifyToken, parseCookieHeader, publicBaseUrl },
  accounts,
  platform: {
    plan: (...args) => platform.plan(...args),
    get: (...args) => platform.get(...args),
  },
  limitByIp,
  verifyAdminPassword,
  sendConsentSms: (phone, code) => sendOtpSms(phone, code),
  logEvent,
  createCheckoutOrder: createSubscriptionOrder,
  // Task 14B/14D: phone verification for applications and phone sign-in.
  applicationOtp,
});

app.use('/api', (req, res) => {
  res.status(404).json({ ok: false, error: `Unknown API route: ${req.method} ${req.originalUrl}` });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const isHttp = err instanceof HttpError;
  const status = Number(err.status) || 500;
  const message = isHttp ? err.message : 'Something went wrong on our side. Please try again.';

  if (!isHttp || status >= 500) console.error('[error]', `${req.method} ${req.originalUrl}`, err);

  const payload = { ok: false, error: message };
  if (err.details) payload.details = err.details;
  res.status(status).json(payload);
});

/* -------------------------------------------------------------------------- */
/*                                  bootstrap                                 */
/* -------------------------------------------------------------------------- */

async function main() {
  baseStore = await createStore({ serviceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT });
  store = tenancy.createTenantStore(baseStore);
  platform = createPlatformConfig(() => baseStore);
  // Transactional email follows the active provider saved in Super Admin.
  emailModule.setProviderResolver(async () => baseStore.get(C.config, 'providers'));

  // Backward compatibility: an existing deployment boots straight into the
  // `default` tenant, reading the same collections littlemunchkins.in uses.
  const { tenant: defaultTenant } = await provisioning.ensureDefaultTenant({
    store: baseStore,
    log: (message) => console.log(message),
  });
  platform.invalidate();
  invalidateTenantCache();

  // Task 9C: retry pending custom domains every fifteen minutes. The timer is
  // unref'd so it never keeps a dev process alive on its own.
  const domainSweeper = domains.startDomainSweeper({
    baseStore,
    intervalMs: Number(process.env.DOMAIN_SWEEP_MS) || 15 * 60 * 1000,
    log: (message) => console.log(message),
  });

  if (String(process.env.SEED || '').toLowerCase() === 'true') {
    try {
      const { seed } = require('./scripts/seed');
      await seed({ store: baseStore, log: (message) => console.log(message) });
    } catch (err) {
      console.warn(`[seed] auto-seed skipped: ${err.message}`);
    }
  }

  const server = app.listen(PORT, async () => {
    const devOtp = String(process.env.DEV_OTP || '').trim();
    console.log('');
    console.log('  🎂  Birthday invitation server is up');
    console.log(`      store      : ${baseStore.mode}${baseStore.target ? ` (${baseStore.target})` : ''}`);
    console.log(`      landing    : http://localhost:${PORT}/`);
    console.log(`      invitation : http://localhost:${PORT}/${defaultTenant.slug}  (legacy site)`);
    console.log(`      new site   : http://localhost:${PORT}/<slug>`);
    console.log(`      demo mode  : http://localhost:${PORT}/${defaultTenant.slug}?demo=1  (toggle in Settings)`);
    console.log(`      admin      : http://localhost:${PORT}/admin`);
    console.log(`      health     : http://localhost:${PORT}/health`);
    const payments = await paymentProviderFor();
    console.log(
      `      checkout   : ${
        payments.usingMock
          ? 'CASHFREE MOCK (no money taken)'
          : payments.configured
            ? `Cashfree ${payments.env}`
            : 'not configured'
      }`
    );
    console.log(
      `      email      : ${
        String(process.env.RESEND_API_KEY || '').trim()
          ? `${process.env.EMAIL_FROM_NAME || 'Little Munchkins'} <${process.env.EMAIL_FROM || 'hello@littlemunchkins.in'}>`
          : 'console fallback (RESEND_API_KEY missing)'
      }`
    );
    if (/^\d{4,8}$/.test(devOtp)) {
      console.log(`      DEV_OTP    : ${devOtp}  (SMS sending bypassed - dev only!)`);
    }
    readSettings()
      .then((settings) => {
        const mode = smsMode(settings);
        const account = serviceAccountFor();
        console.log(
          `      sms        : ${mode}${mode === 'firebase' && account ? ` (project ${account.project_id})` : ''}`
        );
        console.log('');
      })
      .catch(() => console.log(''));
  });

  const shutdown = (signal) => {
    console.log(`\n[server] ${signal} received, closing...`);
    domainSweeper.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[server] failed to start:', err);
  process.exit(1);
});









