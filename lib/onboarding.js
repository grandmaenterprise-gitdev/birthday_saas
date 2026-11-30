'use strict';

/**
 * Task 12: "try-before-you-buy" onboarding.
 *
 * This module holds the *pure* half of the unified wizard: field normalisation,
 * the draft-site view, media-quota maths and the upload sniffing rules. The
 * route handlers live in server.js because they need the session/JWT helpers,
 * the payment provider and the tenant provisioner.
 *
 * Nothing here touches a store, so every rule can be unit-tested directly.
 */

const crypto = require('crypto');

/** Platform collections owned by the wizard (never namespaced per tenant). */
const ONBOARDING_COLLECTIONS = Object.freeze({
  parents: 'parentUsers',
  otps: 'parentOtps',
  drafts: 'onboardingDrafts',
});

const JOURNEYS = Object.freeze(['parent', 'vendor', 'partner']);

/**
 * Names a wizard may never hand to a tenant. `temp-` is reserved for drafts so a
 * published site can never look like an unfinished one.
 */
const RESERVED_HANDLES = new Set([
  'api',
  'admin',
  'dashboard',
  'assets',
  'js',
  'css',
  'fonts',
  'themes',
  'uploads',
  'start',
  'preview',
  'health',
  'login',
  'logout',
  'signup',
  'register',
  'checkout',
  'checkout-success',
  'billing',
  'pricing',
  'plans',
  'super',
  'vendor',
  'partner',
  'consent',
  'gift-shop',
  'contact',
  'privacy',
  'terms',
  'support',
  'help',
  'docs',
  'www',
  'app',
  'platform',
  'temp',
]);

const MAX_KIDS = 6;
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const DEFAULT_MEDIA_QUOTA = 20;

const badRequest = (message) => {
  const err = new Error(message);
  err.status = 400;
  return err;
};

const clean = (value, max = 160) =>
  String(value === undefined || value === null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

function clampInt(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

/** Normalises the slug a parent picks, or returns '' when it is not usable. */
function normalizeSlug(value) {
  const slug = clean(value, 64)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  if (!slug || slug.length < 2 || slug.length > 60) return '';
  if (RESERVED_HANDLES.has(slug)) return '';
  if (slug.startsWith('temp-')) return '';
  return slug;
}

function isValidDateOnly(value) {
  const raw = clean(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const date = new Date(`${raw}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === raw;
}

/**
 * The party date implied by a birthday: the next occurrence of the day/month at
 * 4 PM IST, or the year the child actually turns `turningAge` when that is later.
 */
function partyDateFromDob(dateOfBirth, turningAge, now = new Date()) {
  if (!isValidDateOnly(dateOfBirth)) return '';
  const dob = new Date(`${dateOfBirth}T00:00:00Z`);
  const nowDate = now instanceof Date ? now : new Date(now);
  const thisYear = nowDate.getUTCFullYear();
  const wantedYear = dob.getUTCFullYear() + clampInt(turningAge, 1, 99, 1);
  let year = Math.max(thisYear, wantedYear);

  const build = (targetYear) => {
    const month = String(dob.getUTCMonth() + 1).padStart(2, '0');
    const day = String(dob.getUTCDate()).padStart(2, '0');
    return `${targetYear}-${month}-${day}T16:00:00+05:30`;
  };

  // A birthday that already passed this year rolls to the next one.
  const candidate = build(year);
  if (new Date(candidate).getTime() < nowDate.getTime() - 24 * 60 * 60 * 1000) year += 1;
  return build(year);
}

/** One kid: name, the age being turned, and the date of birth. */
function normalizeKid(raw, index) {
  const kid = raw && typeof raw === 'object' ? raw : {};
  const name = clean(kid.name, 60);
  if (!name) throw badRequest(`Enter the name of child ${index + 1}.`);

  const turningAge = clampInt(kid.turningAge !== undefined ? kid.turningAge : kid.turning, 1, 99, 0);
  if (!turningAge) throw badRequest(`Enter the age ${name} is turning.`);

  const dateOfBirth = clean(kid.dateOfBirth || kid.dob, 10);
  if (!isValidDateOnly(dateOfBirth)) throw badRequest(`Enter ${name}'s date of birth as YYYY-MM-DD.`);
  const dob = new Date(`${dateOfBirth}T00:00:00Z`);
  if (dob.getTime() > Date.now()) throw badRequest('A date of birth cannot be in the future.');
  if (Date.now() - dob.getTime() > 25 * 365 * 24 * 60 * 60 * 1000) {
    throw badRequest(`Check ${name}'s date of birth - that looks too long ago.`);
  }

  return {
    id: clean(kid.id, 40) || `kid-${index + 1}`,
    name,
    turningAge,
    dateOfBirth,
    partyDate: partyDateFromDob(dateOfBirth, turningAge),
  };
}

/** Step 2 of the wizard: the parent and every birthday child. */
function normalizeDraftDetails(body) {
  const raw = body && typeof body === 'object' ? body : {};
  const parentName = clean(raw.parentName || raw.name, 80);
  if (parentName.length < 2) throw badRequest('Enter your name.');

  const parentEmail = clean(raw.parentEmail || raw.email, 200).toLowerCase();
  if (parentEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(parentEmail)) {
    throw badRequest('Enter a valid email address (or leave it blank).');
  }

  const rawKids = Array.isArray(raw.kids) ? raw.kids : [];
  if (!rawKids.length) throw badRequest('Add at least one birthday child.');
  if (rawKids.length > MAX_KIDS) throw badRequest(`Add at most ${MAX_KIDS} children.`);
  const kids = rawKids.map(normalizeKid);

  return {
    parentName,
    parentEmail,
    kids,
    venueName: clean(raw.venueName, 120),
    venueAddress: clean(raw.venueAddress, 240),
    accentColor: /^#[0-9a-f]{6}$/i.test(clean(raw.accentColor, 7)) ? clean(raw.accentColor, 7) : '',
  };
}

/** One upload row, in the shape both the wizard and the gallery expect. */
function uploadView(upload) {
  const row = upload && typeof upload === 'object' ? upload : {};
  const url = row.url || '';
  // Task 15: an absolute URL is stored outside this server (the platform Drive).
  // Keeping the kind on the row lets the dashboard show where a photo lives.
  const storage = row.storage === 'platform-drive' || /^https?:\/\//i.test(url) ? 'platform-drive' : 'local';
  return {
    id: row.id || '',
    url,
    name: row.name || '',
    kind: row.kind === 'video' ? 'video' : 'photo',
    size: Number(row.size) || 0,
    at: row.at || null,
    // The renderer reads `driveId` first, then parses the URL, so a Drive row
    // still works if Google changes the share-link shape again.
    driveId: row.driveId || '',
    storage,
  };
}

/** The wizard's own view of a draft tenant (never leaks payment/security rows). */
function draftDetails(tenant) {
  const row = tenant && typeof tenant === 'object' ? tenant : {};
  const draft = row.draft && typeof row.draft === 'object' ? row.draft : {};
  const parent = row.parent && typeof row.parent === 'object' ? row.parent : {};
  const kids = Array.isArray(row.kids) ? row.kids : [];
  const media = row.media && typeof row.media === 'object' ? row.media : {};
  const uploads = Array.isArray(media.uploads) ? media.uploads : [];

  return {
    slug: row.slug || row.id || '',
    status: String(row.status || 'draft').toLowerCase(),
    parentName: parent.name || draft.parentName || '',
    parentPhone: parent.phone || draft.parentPhone || '',
    parentEmail: parent.email || draft.parentEmail || '',
    kids: kids.map((kid) => ({
      id: kid.id || '',
      name: kid.name || '',
      turningAge: Number(kid.turningAge) || null,
      dateOfBirth: kid.dateOfBirth || '',
      partyDate: kid.partyDate || '',
    })),
    venueName: draft.venueName || '',
    venueAddress: draft.venueAddress || '',
    accentColor: draft.accentColor || '',
    theme: row.theme || '',
    desiredSlug: row.desiredSlug || '',
    planId: row.planId || '',
    media: {
      mode: String(media.mode || 'none'),
      driveFolder: media.driveFolder || '',
      driveFolderId: media.driveFolderId || '',
      uploads: uploads.map(uploadView),
      introVideo: media.introVideo || '',
    },
    updatedAt: row.updatedAt || null,
    createdAt: row.createdAt || null,
  };
}

function draftChecklist(tenant) {
  const view = draftDetails(tenant);
  return {
    details: Boolean(view.parentName && view.kids.length),
    media:
      view.media.mode === 'drive' ? Boolean(view.media.driveFolderId) : view.media.uploads.length > 0,
    theme: Boolean(view.theme),
    slug: Boolean(view.desiredSlug),
  };
}

/** Media quota a plan grants. Older plan documents never had the field. */
function mediaQuotaForPlan(plan, fallback = DEFAULT_MEDIA_QUOTA) {
  const configured = plan && plan.mediaQuota !== undefined ? Number(plan.mediaQuota) : NaN;
  if (Number.isFinite(configured) && configured > 0) return Math.min(5000, Math.trunc(configured));
  return fallback;
}

/**
 * While a site is still a draft no plan has been paid for. Uploads are capped at
 * the most generous live plan so a Premium buyer is never blocked early; the
 * chosen plan's own quota is enforced again at checkout.
 */
function draftMediaQuota(plans, fallback = DEFAULT_MEDIA_QUOTA) {
  const rows = Array.isArray(plans) ? plans.filter((plan) => plan && plan.active !== false) : [];
  if (!rows.length) return fallback;
  return rows.reduce((max, plan) => Math.max(max, mediaQuotaForPlan(plan, fallback)), fallback);
}

function uploadKind(contentType) {
  const type = clean(contentType, 80).split(';')[0].toLowerCase();
  if (type === 'image/jpeg' || type === 'image/jpg') return { kind: 'photo', ext: 'jpg', mime: 'image/jpeg' };
  if (type === 'image/png') return { kind: 'photo', ext: 'png', mime: 'image/png' };
  if (type === 'image/webp') return { kind: 'photo', ext: 'webp', mime: 'image/webp' };
  if (type === 'image/gif') return { kind: 'photo', ext: 'gif', mime: 'image/gif' };
  if (type === 'video/mp4') return { kind: 'video', ext: 'mp4', mime: 'video/mp4' };
  if (type === 'video/webm') return { kind: 'video', ext: 'webm', mime: 'video/webm' };
  return null;
}

/**
 * Trusts the bytes more than the Content-Type header for images. Videos are
 * accepted on their declared type because the supported containers are harder
 * to sniff reliably.
 */
function verifyUpload(buffer, contentType) {
  const declared = uploadKind(contentType);
  if (!declared) {
    throw badRequest('Upload a photo (JPG, PNG, WEBP, GIF) or a clip (MP4, WEBM).');
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw badRequest('That file is empty.');
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw badRequest('That file is larger than 12 MB. Please use a smaller photo or clip.');
  }

  if (declared.kind === 'photo') {
    const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isPng = buffer.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const isWebp =
      buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP';
    const isGif = buffer.slice(0, 4).toString('ascii') === 'GIF8';
    if (!isJpeg && !isPng && !isWebp && !isGif) {
      throw badRequest('That file is not a real image. Please upload a JPG, PNG, WEBP or GIF.');
    }
  }
  return declared;
}

function safeFileName(value) {
  return clean(value, 160)
    .replace(/[^\w.\- ]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120);
}

function newUploadId() {
  return `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

/** The parent-data object `buildTenantConfig()` expects, built from a draft. */
function draftConfigInput(tenant) {
  const view = draftDetails(tenant);
  const first = view.kids[0] || {};
  return {
    name: view.parentName,
    phone: view.parentPhone,
    email: view.parentEmail,
    childName: first.name || '',
    turning: first.turningAge || null,
    childBirthday: first.dateOfBirth || '',
    partyDate: first.partyDate || '',
    venueName: view.venueName || 'Venue to be announced',
    venueAddress: view.venueAddress || 'We will share the address soon.',
    accentColor: view.accentColor,
  };
}

/** Upload rows become photo/clip items the invitation already knows how to show. */
function mediaItemsFromUploads(uploads, { limit = 60 } = {}) {
  return (Array.isArray(uploads) ? uploads : [])
    .map(uploadView)
    .filter((row) => row.url)
    .slice(0, limit)
    .map((row, index) => ({
      id: row.id || `upload-${index + 1}`,
      url: row.url,
      title: row.name || '',
      kind: row.kind === 'video' ? 'video' : 'photo',
      driveId: row.driveId || '',
      order: index,
    }));
}

/** Upload rows as `media` documents the invitation's gallery reads. */
function mediaDocsFromUploads(uploads, { limit = 60 } = {}) {
  return (Array.isArray(uploads) ? uploads : [])
    .map(uploadView)
    .filter((row) => row.url)
    .slice(0, limit)
    .map((row, index) => ({
      id: `upload-${row.id || index + 1}`,
      kidId: 'shivani',
      type: row.kind === 'video' ? 'video' : 'photo',
      url: row.url,
      driveId: row.driveId || '',
      caption: row.name || `Memory ${index + 1}`,
      order: index,
      uploaded: true,
      updatedAt: row.at || null,
    }));
}

/** `{ vendor: 999, partner: 0 }` from `config/platform.onboarding`, safely. */
function onboardingFees(config) {
  const doc = config && config.onboarding && typeof config.onboarding === 'object' ? config.onboarding : {};
  const amount = (value, fallback = 0) => {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? Math.round(number * 100) / 100 : fallback;
  };
  return {
    vendor: amount(doc.vendorFee !== undefined ? doc.vendorFee : doc.vendor, 0),
    partner: amount(doc.partnerFee !== undefined ? doc.partnerFee : doc.partner, 0),
  };
}


/**
 * Business details for the vendor/partner journeys. Addresses stay flat because
 * the existing application forms take them that way.
 */
function normalizeBusinessDetails(journey, body) {
  const raw = body && typeof body === 'object' ? body : {};
  const value = (key, max = 160) => clean(raw[key], max);

  const businessName = value('businessName', 120);
  if (businessName.length < 2) throw badRequest('Enter your business name.');
  const contactName = value('contactName', 120);
  if (contactName.length < 2) throw badRequest('Enter the contact person name.');
  const email = value('email', 200).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest('Enter a valid business email address.');

  if (journey === 'partner') {
    const businessType = value('businessType', 40).toLowerCase();
    if (!businessType) throw badRequest('Choose the kind of business you run.');
    const address = value('address', 300);
    if (address.length < 5) throw badRequest('Enter your business address.');
    const city = value('city', 80);
    if (city.length < 2) throw badRequest('Enter your city.');
    return {
      businessName,
      contactName,
      email,
      businessType,
      address,
      city,
      website: value('website', 200),
      gstNumber: value('gstNumber', 40).toUpperCase(),
      panNumber: value('panNumber', 20).toUpperCase(),
    };
  }

  const category = value('category', 60).toLowerCase();
  if (!category) throw badRequest('Choose a business category.');
  const line1 = value('line1', 160);
  if (line1.length < 3) throw badRequest('Enter the street address.');
  const city = value('city', 80);
  if (city.length < 2) throw badRequest('Enter your city.');
  const state = value('state', 80);
  if (state.length < 2) throw badRequest('Enter your state.');
  const pincode = value('pincode', 10).replace(/\D/g, '');
  if (!/^\d{6}$/.test(pincode)) throw badRequest('Enter a valid 6-digit PIN code.');

  return {
    businessName,
    contactName,
    email,
    category,
    line1,
    line2: value('line2', 160),
    city,
    state,
    pincode,
    gstNumber: value('gstNumber', 40).toUpperCase(),
    panNumber: value('panNumber', 20).toUpperCase(),
    businessRegistration: value('businessRegistration', 500),
  };
}

module.exports = {
  ONBOARDING_COLLECTIONS,
  JOURNEYS,
  RESERVED_HANDLES,
  MAX_KIDS,
  MAX_UPLOAD_BYTES,
  DEFAULT_MEDIA_QUOTA,
  clean,
  badRequest,
  normalizeSlug,
  isValidDateOnly,
  partyDateFromDob,
  normalizeKid,
  normalizeDraftDetails,
  uploadView,
  draftDetails,
  draftChecklist,
  mediaQuotaForPlan,
  draftMediaQuota,
  uploadKind,
  verifyUpload,
  safeFileName,
  newUploadId,
  draftConfigInput,
  mediaItemsFromUploads,
  mediaDocsFromUploads,
  onboardingFees,
  normalizeBusinessDetails,
};
