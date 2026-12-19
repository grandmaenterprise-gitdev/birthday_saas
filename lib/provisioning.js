'use strict';

/**
 * Tenant lifecycle: the legacy migration and the checkout provisioner.
 *
 * `ensureDefaultTenant()` is idempotent and runs at boot, so an existing
 * single-tenant deployment keeps serving the moment the new code ships.
 * `provisionTenant()` is the only writer of new `tenants` documents.
 */

const crypto = require('crypto');
const { DEFAULT_TENANT_ID, withTenant } = require('./tenancy');
const { defaultPlatformDocument } = require('./platform');

const RESERVED_SLUGS = new Set([
  'default',
  'api',
  'admin',
  'admin.html',
  'index.html',
  'assets',
  'js',
  'css',
  'fonts',
  'themes',
  'uploads',
  'start',
  'preview',
  'health',
  'favicon.ico',
  'robots.txt',
  'www',
  'app',
  'platform',
  'checkout',
  'checkout-success',
  'billing',
  'pricing',
  'plans',
  'docs',
  'login',
  'logout',
  'signup',
  'register',
  'support',
  'help',
  'super',
  'host',
  'vendor',
  'partner',
  'consent',
  'dashboard',
  'gift-shop',
]);

const nowIso = () => new Date().toISOString();

const FIREBASE_WEB_KEYS = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId'];
const SITE_SETTINGS_DOC = 'siteSettings';
const DEFAULT_SITE_SETTINGS = {
  demoEnabled: false,
  sms: { provider: 'fast2sms' },
  firebase: {
    webConfig: Object.fromEntries(FIREBASE_WEB_KEYS.map((key) => [key, ''])),
  },
};

/**
 * New sites inherit the Super Admin's global Sign-in & demo defaults. Reading
 * this from the raw store keeps provisioning independent of the tenant scope.
 */
async function globalSiteSettings(rawStore, override = null) {
  if (override && typeof override === 'object') return override;
  let doc = null;
  try {
    doc = rawStore ? await rawStore.get('config', SITE_SETTINGS_DOC) : null;
  } catch {
    doc = null;
  }
  const source = doc && doc.defaults && typeof doc.defaults === 'object' ? doc.defaults : {};
  const provider = String(
    (source.sms && source.sms.provider) || DEFAULT_SITE_SETTINGS.sms.provider
  )
    .trim()
    .toLowerCase();
  const incomingWeb =
    source.firebase && source.firebase.webConfig && typeof source.firebase.webConfig === 'object'
      ? source.firebase.webConfig
      : {};
  const webConfig = Object.fromEntries(
    FIREBASE_WEB_KEYS.map((key) => [key, String(incomingWeb[key] || '').trim().slice(0, 300)])
  );
  return {
    demoEnabled:
      source.demoEnabled === undefined
        ? DEFAULT_SITE_SETTINGS.demoEnabled
        : Boolean(source.demoEnabled),
    sms: { provider: provider === 'firebase' ? 'firebase' : 'fast2sms' },
    firebase: { webConfig },
  };
}

/** The initial tenant settings document, using global defaults when available. */
function startingSiteSettings(siteDefaults, updatedAt) {
  return {
    demoEnabled: Boolean(siteDefaults.demoEnabled),
    sms: { provider: siteDefaults.sms.provider },
    firebase: {
      webConfig: { ...siteDefaults.firebase.webConfig },
      updatedAt,
    },
    updatedAt,
  };
}

function slugify(value, max = 48) {
  return String(value === undefined || value === null ? '' : value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}

function baseSlug(parentData = {}) {
  const child = slugify(parentData.childName || parentData.child || parentData.name, 34);
  const candidate = `${child || 'little'}-birthday`;
  return RESERVED_SLUGS.has(candidate) ? `${candidate}-party` : candidate;
}

/** `aarav-birthday`, `aarav-birthday-2`, ... - collides only inside `tenants`. */
async function uniqueSlug(rawStore, parentData) {
  const base = baseSlug(parentData);
  for (let attempt = 1; attempt <= 500; attempt += 1) {
    const candidate = attempt === 1 ? base : `${base}-${attempt}`;
    if (RESERVED_SLUGS.has(candidate)) continue;
    const existing = await rawStore.get('tenants', candidate);
    if (!existing) return candidate;
  }
  throw new Error('Could not allocate a free birthday slug - please try again.');
}

function validDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function expiryFromPlan(plan, from = new Date()) {
  if (plan && plan.expiryDate) {
    const explicit = validDate(plan.expiryDate);
    if (explicit) return explicit.toISOString();
  }
  const days = Number(plan && plan.durationDays);
  if (!Number.isFinite(days) || days <= 0) return null;
  return new Date(from.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}

function generatedPassword() {
  // 16 hex characters: easy to type from an email or WhatsApp message, ~64 bits.
  return crypto.randomBytes(8).toString('hex');
}

/**
 * Creates the legacy tenant + the platform business-rules document.
 * Safe to call on every boot and from the migration script.
 */
async function ensureDefaultTenant({ store, log = console.log } = {}) {
  if (!store) throw new Error('ensureDefaultTenant() needs a store');
  const now = nowIso();

  let tenant = await store.get('tenants', DEFAULT_TENANT_ID);
  let created = false;
  if (!tenant) {
    tenant = {
      id: DEFAULT_TENANT_ID,
      slug: DEFAULT_TENANT_ID,
      ownerId: 'superadmin',
      status: 'active',
      published: true,
      singleChild: false,
      expiryDate: null,
      planId: 'legacy',
      planName: 'Legacy (littlemunchkins.in)',
      limits: { guests: null },
      createdAt: now,
      updatedAt: now,
      migratedAt: now,
      source: 'migration',
    };
    await store.set('tenants', DEFAULT_TENANT_ID, tenant);
    created = true;
    log('[tenants] default tenant created - existing data stays in the legacy collections');
  }

  // Backfill the fields the parent dashboard introduced, so a deployment upgraded
  // from the pre-dashboard code does not need a manual migration. The legacy site
  // keeps the three-child layout; every SaaS tenant is single-child.
  let backfilled = 0;
  const tenants = await store.list('tenants');
  for (const row of tenants) {
    if (!row || !row.slug) continue;
    const patch = {};
    if (row.published === undefined) patch.published = true;
    if (row.singleChild === undefined) patch.singleChild = row.slug !== DEFAULT_TENANT_ID;
    if (!Object.keys(patch).length) continue;

    const next = { ...row, ...patch, updatedAt: nowIso() };
    await store.set('tenants', row.slug, next);
    if (row.slug === DEFAULT_TENANT_ID) tenant = next;
    backfilled += 1;
  }
  if (backfilled) log(`[tenants] backfilled published/singleChild on ${backfilled} tenant(s)`);

  const platformDoc = await store.get('config', 'platform');
  if (!platformDoc) {
    await store.set('config', 'platform', defaultPlatformDocument(now));
    log('[platform] config/platform created with default plans and rate limits');
  }

  return { tenant, created, platformCreated: !platformDoc };
}

const cleanText = (value, max) =>
  String(value === undefined || value === null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * The starting point for a brand-new site. Only a partial document is written;
 * mergeConfig() fills every other field with the normal defaults.
 */
function buildTenantConfig(parentData = {}, plan = {}) {
  const childName = cleanText(parentData.childName || parentData.child || 'the birthday star', 60);
  const hostName = cleanText(parentData.name, 80);
  const age = Number(parentData.childAge);
  const turning = Number(parentData.turning) || (Number.isFinite(age) && age > 0 ? Math.trunc(age) + 1 : null);
  const party = validDate(parentData.partyDate) || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  const venueName = cleanText(parentData.venueName || (parentData.venue && parentData.venue.name), 120);
  const venueAddress = cleanText(parentData.venueAddress || (parentData.venue && parentData.venue.address), 240);
  const venueQuery =
    cleanText(parentData.venueMapQuery || (parentData.venue && parentData.venue.mapQuery), 240) ||
    [venueName, venueAddress].filter(Boolean).join(', ');

  const copy = {
    notesTitle: `${childName}'s birthday 🎉`,
    notesBullets: [
      'Kindly reply even if you cannot make it - it makes the catering plan much easier.',
      'Gifts are absolutely optional. The wishlist only stops three people buying the same thing.',
      'Photos and clips from earlier birthdays are in the cards below 👇',
    ],
    journeyEyebrow: 'The birthday star',
    journeyTitle: childName,
    journeyLede: 'A few of our favourite moments.',
    venueEyebrow: 'Where the magic happens',
    venueTitle: 'Venue & directions',
    giftsEyebrow: 'Gift wishlist',
    giftsTitle: 'Small gifts, big smiles',
    giftsLede: 'Claim a gift so nobody buys the same thing twice. Changed your mind? You can always un-claim it.',
    clipsEyebrow: 'Party clips',
    clipsTitle: 'Little moments, big laughs',
    clipsLede: 'Swipe through the clips we have collected so far.',
    photosEyebrow: 'Photo album',
    photosTitle: 'Snapshots we love',
    photosLede: 'Every photo from the last few birthdays, all in one place.',
    rsvpEyebrow: 'RSVP',
    rsvpTitle: 'Will you be there?',
    rsvpHint: 'Please reply so we can plan the food properly.',
    gateIntro:
      'Enter the mobile number your invitation was sent to. We will text you a one-time code - no password to remember.',
    gateNotFound:
      'Double-check the digits you typed, or ask the host to add your number to the guest list. We will save you a slice 🍰',
  };

  const config = {
    heroTitle: turning ? `${childName} is turning ${turning}!` : `${childName}'s birthday`,
    heroSubtitle: `Cake, balloons and a whole lot of giggles - we would love for you to be there when ${childName} blows out the candles.`,
    heroEyebrow: "You're invited 🎈",
    brandName: childName,
    footerNote: hostName ? `With love, ${hostName}` : `With love, ${childName}'s family`,
    partyDate: party.toISOString(),
    venue: {
      name: venueName,
      address: venueAddress,
      mapQuery: venueQuery,
      mapLink: cleanText(parentData.mapLink, 600),
    },
    introVideoUrl: '',
    introNotes: 'Please RSVP before the party so we can plan the food properly.',
    dressCode: '',
    parking: '',
    copy,
    // The template ships three persona cards; a new site starts with one child.
    sections: { journey: false },
    kids: {
      shivani: {
        name: childName,
        ...(Number.isFinite(age) && age > 0 ? { age: Math.trunc(age), turning: Math.trunc(age) + 1 } : {}),
      },
    },
    planId: plan.id || 'custom',
    updatedAt: nowIso(),
  };

  const accent = cleanText(parentData.accentColor, 7);
  if (/^#[0-9a-f]{6}$/i.test(accent)) config.theme = { accentColor: accent };

  return config;
}

/**
 * Atomically claims a slug and writes the tenant document. Two simultaneous
 * checkouts for "Aarav" therefore become `aarav-birthday` and
 * `aarav-birthday-2`, never the same document.
 *
 * `preferredSlug` (Task 12) is the slug a parent picked in the wizard. It wins
 * when it is valid and free; otherwise the usual generated slug is used.
 */
async function reserveTenantSlug(rawStore, tenantBase, parentData, preferredSlug = '') {
  const wanted = slugify(preferredSlug, 60);
  const base = wanted && !RESERVED_SLUGS.has(wanted) && !wanted.startsWith('temp-') ? wanted : baseSlug(parentData);
  for (let attempt = 1; attempt <= 500; attempt += 1) {
    const suffix = attempt === 1 ? '' : `-${attempt}`;
    const candidate = `${base.slice(0, 62 - suffix.length)}${suffix}`;
    if (RESERVED_SLUGS.has(candidate)) continue;

    const reserved = await rawStore.transaction(async (tx) => {
      const existing = await tx.get('tenants', candidate);
      if (existing) return null;
      const doc = { ...tenantBase, id: candidate, slug: candidate };
      tx.set('tenants', candidate, doc);
      return doc;
    });
    if (reserved) return reserved;
  }
  throw new Error('Could not allocate a free birthday slug - please try again.');
}

/**
 * Creates the tenant document and its private config/security in one go.
 *
 * @param {object} parentData buyer + child details (never trusted blindly)
 * @param {object|string} planData a plan object or a plan id from config/platform.plans
 * @param {{ store: object, rawStore?: object, platform?: object, hashPassword: (pw: string) => string,
 *           orderId?: string, provider?: string, log?: (msg: string) => void }} options
 */
async function provisionTenant(parentData = {}, planData = {}, options = {}) {
  const store = options.store;
  const platform = options.platform;
  const rawStore =
    options.rawStore || (platform && typeof platform.rawStore === 'function' ? platform.rawStore() : null);
  if (!store || !rawStore) throw new Error('provisionTenant() needs the tenant store and the raw store');
  if (typeof options.hashPassword !== 'function') throw new Error('provisionTenant() needs hashPassword');

  let plan = planData;
  if (!plan || typeof plan !== 'object' || !Number.isFinite(Number(plan.durationDays))) {
    const planId = typeof planData === 'string' ? planData : planData && (planData.id || planData.planId);
    plan = planId && platform ? await platform.plan(planId, true) : null;
  }
  if (!plan || !plan.id) throw new Error('Unknown plan - cannot provision a site.');

  const createdAt = nowIso();
  const expiryDate = expiryFromPlan(plan);
  const password = cleanText(parentData.adminPassword, 200);
  const adminPassword = password.length >= 6 ? password : generatedPassword();
  const startingConfig = buildTenantConfig(parentData, plan);

  // Task 14E: a checkout may list more than one birthday child.
  const rawKids = Array.isArray(parentData.kids) ? parentData.kids.filter(Boolean) : [];
  const kids = (
    rawKids.length
      ? rawKids
      : [
          {
            name: parentData.childName,
            turningAge: parentData.turning || parentData.childAge,
            dateOfBirth: parentData.childBirthday,
          },
        ]
  )
    .map((kid, index) => ({
      id: cleanText(kid.id, 40) || `kid-${index + 1}`,
      name: cleanText(kid.name, 60),
      age: Number(kid.age || kid.turningAge) || null,
      turningAge: Number(kid.turningAge || kid.age) || null,
      dateOfBirth: cleanText(kid.dateOfBirth, 30),
      partyDate: cleanText(kid.partyDate, 40) || startingConfig.partyDate,
    }))
    .filter((kid) => kid.name);
  if (!kids.length) kids.push({ id: 'kid-1', name: cleanText(parentData.childName, 60), age: null, turningAge: null, dateOfBirth: '', partyDate: startingConfig.partyDate });

  const tenantBase = {
    ownerId: cleanText(parentData.ownerId, 120) || cleanText(parentData.phone, 30) || null,
    status: 'active',
    // The guest page is live from the moment the webhook provisions it; the parent
    // can hide it from the dashboard later.
    published: true,
    // One child keeps the classic single-star layout; 2+ turns on the kid cards.
    singleChild: kids.length <= 1,
    expiryDate,
    planId: plan.id,
    planName: plan.name || plan.id,
    price: Number(plan.price) || 0,
    currency: plan.currency || 'INR',
    limits: { guests: Number(plan.maxGuests) || null },
    parent: {
      name: cleanText(parentData.name, 120),
      phone: cleanText(parentData.phone, 30),
      email: cleanText(parentData.email, 200),
    },
    child: {
      name: cleanText(parentData.childName, 60),
      birthday: cleanText(parentData.childBirthday, 30),
      turning: startingConfig.kids.shivani.turning || null,
    },
    // Task 14E: every child, so the invitation and RSVP can list them all.
    kids,
    event: {
      description: cleanText(parentData.eventDescription, 600) || startingConfig.heroSubtitle,
      partyDate: startingConfig.partyDate,
      venueName: startingConfig.venue.name,
      venueAddress: startingConfig.venue.address,
      mapLink: startingConfig.venue.mapLink || '',
    },
    payment: {
      provider: options.provider || 'cashfree',
      orderId: options.orderId || null,
    },
    source: options.orderId ? 'checkout' : 'manual',
    createdAt,
    updatedAt: createdAt,
  };

  const tenant = await reserveTenantSlug(rawStore, tenantBase, parentData);
  const slug = tenant.slug;
  const siteDefaults = await globalSiteSettings(rawStore, options.siteSettings);

  try {
    await withTenant(tenant, async () => {
      await store.set('config', 'main', startingConfig);
      await store.set('config', 'security', {
        passwordHash: options.hashPassword(adminPassword),
        createdAt,
        updatedAt: createdAt,
      });
      await store.set('settings', 'app', startingSiteSettings(siteDefaults, createdAt));
    });
  } catch (err) {
    // Never leave a tenant document pointing at half-written collections.
    await rawStore.delete('tenants', slug).catch(() => {});
    throw err;
  }

  if (typeof options.log === 'function') {
    options.log(`[provision] ${slug} created (plan ${plan.id}, expires ${expiryDate || 'never'})`);
  }

  return { tenantId: slug, slug, tenant, adminPassword, expiryDate };
}

/**
 * Task 12: turns a paid wizard draft into the real, live tenant.
 *
 * The draft already holds everything the parent entered (children, venue,
 * theme, slug preference and uploaded media). This is the one writer that
 * copies those into the tenant's own collections, so a draft never has to be
 * renamed (and no collection ever has to be moved): everything is written under
 * the final slug in one go, then the `temp-…` document is deleted.
 */
async function publishDraftTenant(draft, planData = {}, options = {}) {
  const store = options.store;
  const rawStore =
    options.rawStore || (options.platform && typeof options.platform.rawStore === 'function'
      ? options.platform.rawStore()
      : null);
  if (!draft || !draft.slug) throw new Error('publishDraftTenant() needs a draft tenant');
  if (!store || !rawStore) throw new Error('publishDraftTenant() needs the tenant store and the raw store');
  if (typeof options.hashPassword !== 'function') throw new Error('publishDraftTenant() needs hashPassword');

  let plan = planData;
  if (!plan || typeof plan !== 'object' || !Number.isFinite(Number(plan.durationDays))) {
    const planId = typeof planData === 'string' ? planData : planData && (planData.id || planData.planId);
    plan = planId && options.platform ? await options.platform.plan(planId, true) : null;
  }
  if (!plan || !plan.id) throw new Error('Unknown plan - cannot publish a draft.');

  const details = draft.draft && typeof draft.draft === 'object' ? draft.draft : {};
  const parent = draft.parent && typeof draft.parent === 'object' ? draft.parent : {};
  const kids = Array.isArray(draft.kids) ? draft.kids.filter(Boolean) : [];
  const first = kids[0] || {};

  const parentData = {
    name: cleanText(parent.name || details.parentName, 120),
    phone: cleanText(parent.phone, 30),
    email: cleanText(parent.email || details.parentEmail, 200),
    childName: cleanText(first.name, 60),
    turning: Number(first.turningAge) || null,
    childBirthday: cleanText(first.dateOfBirth, 30),
    partyDate: cleanText(first.partyDate, 40),
    venueName: cleanText(details.venueName, 120) || 'Venue to be announced',
    venueAddress: cleanText(details.venueAddress, 240) || 'We will share the address soon.',
    accentColor: cleanText(details.accentColor, 7),
  };

  const createdAt = nowIso();
  const expiryDate = expiryFromPlan(plan);
  const adminPassword = generatedPassword();
  const startingConfig = buildTenantConfig(parentData, plan);
  const media = draft.media && typeof draft.media === 'object' ? { ...draft.media } : { uploads: [] };

  const tenantBase = {
    ownerId: parentData.phone || null,
    ownerPhone: parentData.phone || null,
    status: 'active',
    published: true,
    // Task 14E: one child keeps the single-star layout, 2+ shows one card each.
    singleChild: kids.length <= 1,
    expiryDate,
    planId: plan.id,
    planName: plan.name || plan.id,
    price: Number(plan.price) || 0,
    currency: plan.currency || 'INR',
    limits: {
      guests: Number(plan.maxGuests) || null,
      mediaQuota: Number(plan.mediaQuota) || null,
    },
    parent: { name: parentData.name, phone: parentData.phone, email: parentData.email },
    child: {
      name: parentData.childName,
      birthday: parentData.childBirthday,
      turning: parentData.turning,
    },
    kids: kids.map((kid, index) => ({
      id: cleanText(kid.id, 40) || `kid-${index + 1}`,
      name: cleanText(kid.name, 60),
      // `age` and `turningAge` are the same number; both names are kept because
      // the dashboard, the renderer and older exports each read one of them.
      age: Number(kid.turningAge || kid.age) || null,
      turningAge: Number(kid.turningAge || kid.age) || null,
      dateOfBirth: cleanText(kid.dateOfBirth, 30),
      partyDate: cleanText(kid.partyDate, 40),
    })),
    event: {
      description: startingConfig.heroSubtitle,
      partyDate: startingConfig.partyDate,
      venueName: startingConfig.venue.name,
      venueAddress: startingConfig.venue.address,
      mapLink: '',
    },
    theme: cleanText(draft.theme, 80) || null,
    media,
    // Kept for support/audit: exactly what the wizard collected, even after the
    // draft document itself disappears.
    draftDetails: draft.draftDetails || null,
    // Uploaded files keep the folder they were created in (`temp-…`). Recording
    // it lets the /uploads guard keep serving them after the slug changes.
    uploadDir: media.uploads && media.uploads.length ? draft.slug : null,
    payment: {
      provider: options.provider || 'cashfree',
      orderId: options.orderId || null,
    },
    source: 'wizard',
    publishedAt: createdAt,
    createdAt,
    updatedAt: createdAt,
  };

  const tenant = await reserveTenantSlug(rawStore, tenantBase, parentData, draft.desiredSlug);
  const slug = tenant.slug;
  const siteDefaults = await globalSiteSettings(rawStore, options.siteSettings);

  try {
    await withTenant(tenant, async () => {
      await store.set('config', 'main', startingConfig);
      await store.set('config', 'security', {
        passwordHash: options.hashPassword(adminPassword),
        createdAt,
        updatedAt: createdAt,
      });
      await store.set('settings', 'app', startingSiteSettings(siteDefaults, createdAt));
    });
  } catch (err) {
    await rawStore.delete('tenants', slug).catch(() => {});
    throw err;
  }

  // The draft document must never survive the paid site, or the guard would
  // keep answering "not live yet" on the temp URL.
  await rawStore.delete('tenants', draft.slug).catch(() => {});

  if (typeof options.log === 'function') {
    options.log(`[provision] draft ${draft.slug} published as ${slug} (plan ${plan.id})`);
  }

  return { tenantId: slug, slug, tenant, adminPassword, expiryDate, draftSlug: draft.slug };
}

module.exports = {
  RESERVED_SLUGS,
  slugify,
  baseSlug,
  uniqueSlug,
  expiryFromPlan,
  generatedPassword,
  ensureDefaultTenant,
  buildTenantConfig,
  provisionTenant,
  publishDraftTenant,
};
