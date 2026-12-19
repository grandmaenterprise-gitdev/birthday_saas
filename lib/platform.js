'use strict';

const { DEFAULT_AI, normalizeAiSettings } = require('./ai-themes');
const { AI_ELEMENT_IDS, normalizeAiElements } = require('./ai-elements');
const { normalizePlanAccess } = require('./party-panels');

/**
 * Business rules live in Firestore `config/platform` - never in code.
 *
 *   {
 *     "security": { "checkGuestLimitPerHour": 20, "otpLimitPerHour": 5, ... },
 *     "plans":    [ { "id": "starter", "price": 1499, "durationDays": 30, ... } ],
 *     "trial":    { "enabled": true, "durationDays": 7, "maxGuests": 50 }
 *   }
 *
 * The document is cached in memory for five minutes so a rate-limited route
 * does not read Firestore on every request. A missing document falls back to
 * the defaults below, so a fresh local store still works.
 */

const DEFAULT_SECURITY = {
  checkGuestLimitPerHour: 20,
  otpLimitPerHour: 5,
  verifyOtpLimitPerHour: 40,
  adminLoginLimitPerHour: 20,
};

const DEFAULT_TRIAL = {
  enabled: true,
  durationDays: 7,
  maxGuests: 50,
};

/**
 * Commercial terms that are reviewed by finance. Partners earn a share of the
 * subscription revenue they refer; vendors pay a share of every product sale.
 * The partner programme defaults are also what a fresh local store runs with,
 * so a new deployment needs no extra configuration to accept referrals.
 */
const DEFAULT_COMMISSION = {
  vendor: {
    mode: 'percentage',
    percentage: 0.15,
    flatPerOrder: 0,
    flatPerUnit: 0,
    minOrderValue: 0,
    minQty: 0,
    subscriptionAmount: 0,
    subscriptionIntervalDays: 30,
    holdDays: 15,
  },
  partner: {
    percentage: 0.1, // share of the subscription price for percentage partners
    fixedPerReferral: 500, // ₹ paid for a fixed_per_referral partner
    fixedPerConversion: 1000, // ₹ paid for a fixed_per_conversion partner
    holdDays: 15, // commission becomes payable after this hold
    payoutMinAmount: 1000, // minimum partner payout request
    attributionDays: 30, // how long a ?ref= link may be claimed
  },
};

const DEFAULT_TAX = {
  gstRate: 18,
  gstInclusive: true,
  gstNumber: '',
  currency: 'INR',
  currencySymbol: '₹',
};

/**
 * Task 12C: one-off "go live" fees for the vendor and partner journeys. Both
 * default to 0, which means the wizard submits the application for review
 * without taking money - a new deployment never invents a charge.
 */
const DEFAULT_ONBOARDING = {
  vendorFee: 0,
  partnerFee: 0,
};

/**
 * Plan ladder. Prices are one-time, GST-inclusive, in rupees.
 * `scripts/sync-plans.js` applies this catalogue to an existing store without
 * touching security limits or payment history.
 */
const aiElementFlags = (enabled) =>
  Object.fromEntries(AI_ELEMENT_IDS.map((id) => [id, enabled.includes(id)]));

const DEFAULT_PLANS = [
  {
    id: 'starter',
    name: 'Starter',
    price: 999,
    compareAtPrice: 0,
    offerLabel: '',
    currency: 'INR',
    durationDays: 30,
    maxGuests: 50,
    mediaQuota: 20,
    aiTokens: 25000,
    aiDailyRequests: 20,
    aiImageCredits: 4,
    active: true,
    premiumThemes: false,
    aiTheme: false,
    aiElements: aiElementFlags(['invitation', 'image', 'menu', 'status']),
    customDomain: false,
    addToCalendar: false,
    trial: false,
    features: [
      '1 birthday website',
      'Up to 50 guests',
      '30 days online',
      'RSVP tracking',
      'Google Drive photo gallery',
      'AI Invitation Pack, Image Card, Menu Planner & WhatsApp Status',
    ],
  },
  {
    id: 'classic',
    name: 'Classic',
    price: 1999,
    compareAtPrice: 0,
    offerLabel: '',
    currency: 'INR',
    durationDays: 90,
    maxGuests: 100,
    mediaQuota: 50,
    aiTokens: 80000,
    aiDailyRequests: 35,
    aiImageCredits: 10,
    active: true,
    premiumThemes: false,
    aiTheme: false,
    aiElements: aiElementFlags(['invitation', 'image', 'menu', 'special', 'background', 'song', 'status']),
    customDomain: false,
    addToCalendar: false,
    trial: false,
    features: [
      '1 birthday website',
      'Up to 100 guests',
      '90 days online',
      'RSVP tracking',
      'Google Drive photo gallery',
      'WhatsApp sharing',
      '7 AI Elements including Image Card and Website Song',
    ],
  },
  {
    id: 'premium',
    name: 'Premium',
    price: 3499,
    compareAtPrice: 0,
    offerLabel: '',
    currency: 'INR',
    durationDays: 180,
    maxGuests: 200,
    mediaQuota: 100,
    aiTokens: 200000,
    aiDailyRequests: 60,
    aiImageCredits: 25,
    active: true,
    premiumThemes: true,
    aiTheme: true,
    aiElements: aiElementFlags([
      'invitation',
      'image',
      'cutout',
      'video',
      'menu',
      'special',
      'theme',
      'background',
      'song',
      'status',
    ]),
    customDomain: false,
    addToCalendar: true,
    trial: false,
    features: [
      '1 birthday website',
      'Up to 200 guests',
      '180 days online',
      'RSVP tracking',
      'Photo & video galleries',
      'Add to calendar',
      'Music, animations & gift registry',
      'Custom colours and fonts',
      '10 AI Elements including AI Themes, Image Card and Party Reel',
    ],
  },
  {
    id: 'grand',
    name: 'Grand',
    price: 6999,
    compareAtPrice: 0,
    offerLabel: '',
    currency: 'INR',
    durationDays: 365,
    maxGuests: 500,
    mediaQuota: 250,
    aiTokens: 600000,
    aiDailyRequests: 120,
    aiImageCredits: 75,
    active: true,
    premiumThemes: true,
    aiTheme: true,
    aiElements: aiElementFlags(AI_ELEMENT_IDS),
    customDomain: true,
    addToCalendar: true,
    trial: false,
    features: [
      '1 birthday website',
      'Up to 500 guests',
      'Custom domain',
      '365 days online',
      'Everything in Premium',
      'Add to calendar',
      'Priority WhatsApp support',
      'Early access to new themes',
      'All 11 AI Elements including Image Card, Party Reel and Intro Video',
    ],
  },
];

/**
 * Top-up products sold beside a plan. An add-on changes one dimension:
 * extra days, extra AI tokens, extra daily AI requests, extra image credits or
 * one or more AI Elements. Prices are one-off and GST-inclusive, like plans.
 */
const DEFAULT_ADDONS = [
  {
    id: 'extra-30-days',
    name: 'Extra 30 days',
    description: 'Keep the invitation live for another month.',
    kind: 'days',
    amount: 30,
    price: 499,
    currency: 'INR',
    active: true,
    planIds: [],
    elementIds: [],
  },
  {
    id: 'ai-token-boost',
    name: 'AI token boost',
    description: 'Add 50,000 AI tokens to this site.',
    kind: 'ai_tokens',
    amount: 50000,
    price: 299,
    currency: 'INR',
    active: true,
    planIds: [],
    elementIds: [],
  },
  {
    id: 'ai-request-boost',
    name: 'AI request boost',
    description: 'Add 50 extra AI requests to today’s allowance.',
    kind: 'ai_requests',
    amount: 50,
    price: 199,
    currency: 'INR',
    active: true,
    planIds: [],
    elementIds: [],
  },
  {
    id: 'ai-picture-pack',
    name: 'AI picture pack',
    description: 'Add 20 invitation picture credits.',
    kind: 'ai_images',
    amount: 20,
    price: 249,
    currency: 'INR',
    active: true,
    planIds: [],
    elementIds: [],
  },
];

const ADDON_KINDS = ['days', 'ai_tokens', 'ai_requests', 'ai_images', 'ai_element'];

function normalizeAddon(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const id = asText(raw.id || raw.slug, 40)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(id)) return null;
  const kind = ADDON_KINDS.includes(asText(raw.kind, 30)) ? asText(raw.kind, 30) : 'ai_tokens';
  const amount = Math.max(
    1,
    Math.min(10000000, asInt(raw.amount !== undefined ? raw.amount : raw.value, kind === 'days' ? 30 : 10000))
  );
  return {
    id,
    name: asText(raw.name, 80) || `Add-on ${index + 1}`,
    description: asText(raw.description, 240),
    kind,
    amount,
    price: Math.max(0, asInt(raw.price, 0)),
    currency: asText(raw.currency, 8).toUpperCase() || 'INR',
    active: raw.active === undefined ? true : Boolean(raw.active),
    planIds: Array.isArray(raw.planIds)
      ? raw.planIds.map((value) => asText(value, 40).toLowerCase()).filter(Boolean).slice(0, 40)
      : [],
    elementIds: Array.isArray(raw.elementIds)
      ? raw.elementIds.map((value) => asText(value, 40)).filter(Boolean).slice(0, 40)
      : [],
    createdAt: raw.createdAt || null,
    updatedAt: raw.updatedAt || null,
  };
}

function normalizeAddonList(raw) {
  const source = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? Object.entries(raw).map(([id, value]) => ({ id, ...(value && typeof value === 'object' ? value : {}) }))
      : [];
  const seen = new Set();
  return source
    .map(normalizeAddon)
    .filter((row) => {
      if (!row || seen.has(row.id)) return false;
      seen.add(row.id);
      return true;
    });
}

const CACHE_TTL_MS = 5 * 60 * 1000;

const asInt = (value, fallback = 0) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
};

const asText = (value, max = 120) => String(value === undefined || value === null ? '' : value).trim().slice(0, max);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Public sale view of a plan. `price` is always what checkout charges; the
 * optional `compareAtPrice` is the higher regular/original price shown struck
 * through on the pricing page. A compare price that is not actually higher is
 * ignored so a stale offer can never advertise a fake discount.
 */
function planOffer(raw) {
  const plan = raw && typeof raw === 'object' ? raw : {};
  const price = Math.max(0, Number(plan.price !== undefined ? plan.price : plan.amount) || 0);
  const regular = Math.max(
    0,
    Number(plan.compareAtPrice !== undefined ? plan.compareAtPrice : plan.originalPrice) || 0
  );
  const compareAtPrice = regular > price ? Math.round(regular * 100) / 100 : 0;
  const savings = compareAtPrice ? Math.round((compareAtPrice - price) * 100) / 100 : 0;
  const discountPercent = compareAtPrice ? Math.max(1, Math.round((savings / compareAtPrice) * 100)) : 0;
  return {
    price: Math.round(price * 100) / 100,
    compareAtPrice,
    offerLabel: compareAtPrice ? asText(plan.offerLabel, 40) : '',
    savings,
    discountPercent,
  };
}

function normalizePlan(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const id = asText(raw.id || raw.planId || raw.slug, 60)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!id) return null;
  const currency = asText(raw.currency, 8).toUpperCase() || 'INR';
  const offer = planOffer(raw);
  const price = Math.max(0, Math.round(offer.price));
  const compareAtPrice = Math.max(0, Math.round(offer.compareAtPrice));
  const durationDays = Math.max(1, asInt(raw.durationDays || raw.days, 30));
  const maxGuests = Math.max(1, asInt(raw.maxGuests || raw.guestLimit, 150));
  const mediaQuota = Math.max(1, Math.min(5000, asInt(raw.mediaQuota !== undefined ? raw.mediaQuota : raw.photoQuota, 20)));
  const premiumThemes = Boolean(raw.premiumThemes);
  // A plan saved before AI budgets existed still inherits its tier's defaults
  // when it keeps a known id. Explicit zeroes (for unlimited tokens) survive.
  const tierDefaults = DEFAULT_PLANS.find((plan) => plan.id === id) || null;
  const legacyAiTheme =
    raw.aiTheme === undefined
      ? undefined
      : raw.aiTheme === true || ['true', '1', 'on', 'yes'].includes(String(raw.aiTheme).toLowerCase());
  // AI Elements supersede the single aiTheme switch. Known plans fall back to
  // their bundled AI Element pack; custom plans keep the old premium ladder
  // behaviour. `aiTheme` is derived from the `theme` element so existing theme
  // endpoints and the Super Admin table stay in sync.
  const aiElements = normalizeAiElements(raw.aiElements, {
    id,
    premiumThemes,
    aiTheme: legacyAiTheme,
  });
  return {
    id,
    name: asText(raw.name, 80) || `Plan ${index + 1}`,
    price,
    compareAtPrice,
    offerLabel: offer.offerLabel,
    currency,
    durationDays,
    maxGuests,
    mediaQuota,
    // AI spend controls. 0 tokens means "no token cap" and is kept for older
    // plans and unlimited/trial arrangements; request and image caps still apply.
    aiTokens: Math.max(
      0,
      asInt(raw.aiTokens !== undefined ? raw.aiTokens : raw.aiTokenBudget, tierDefaults ? tierDefaults.aiTokens : 25000)
    ),
    aiDailyRequests: Math.max(
      1,
      Math.min(100000, asInt(raw.aiDailyRequests, tierDefaults ? tierDefaults.aiDailyRequests : 40))
    ),
    aiImageCredits: Math.max(
      0,
      Math.min(100000, asInt(raw.aiImageCredits, tierDefaults ? tierDefaults.aiImageCredits : 10))
    ),
    active: raw.active === undefined ? true : Boolean(raw.active),
    premiumThemes,
    aiTheme: aiElements.theme,
    aiElements,
    adminPanels: normalizePlanAccess(raw.adminPanels),
    // Extra numbers on one invitation are a subscription entitlement. Older
    // plans predate the switch and keep today's behaviour until a Super Admin
    // explicitly turns it off.
    multipleGuestPhones:
      raw.multipleGuestPhones === undefined
        ? true
        : raw.multipleGuestPhones === true ||
          ['true', '1', 'on', 'yes'].includes(String(raw.multipleGuestPhones).toLowerCase()),
    customDomain:
      raw.customDomain === true || ['true', '1', 'on', 'yes'].includes(String(raw.customDomain).toLowerCase()),
    // Task 17: the guest page's "Add to calendar" buttons are part of the plan.
    // A stored plan that predates the setting keeps the feature (default on), so
    // an existing catalogue only has to untick plans that should not sell it.
    addToCalendar:
      raw.addToCalendar === undefined
        ? true
        : raw.addToCalendar === true || ['true', '1', 'on', 'yes'].includes(String(raw.addToCalendar).toLowerCase()),
    trial: Boolean(raw.trial),
    description: asText(raw.description, 240),
    features: Array.isArray(raw.features)
      ? raw.features.map((item) => asText(item, 120)).filter(Boolean).slice(0, 20)
      : [],
  };
}

function normalizePlanList(rawPlans) {
  const source = Array.isArray(rawPlans)
    ? rawPlans
    : rawPlans && typeof rawPlans === 'object'
      ? Object.entries(rawPlans).map(([id, value]) => ({ id, ...(value && typeof value === 'object' ? value : {}) }))
      : [];
  const plans = source.map(normalizePlan).filter(Boolean);
  return plans.length ? plans : DEFAULT_PLANS.map((plan) => ({ ...plan, features: plan.features.slice() }));
}

function normalizeSecurityOverrides(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const overrides = {};
  for (const [tenant, values] of Object.entries(source)) {
    const slug = asText(tenant, 80).toLowerCase();
    if (!slug || !values || typeof values !== 'object' || Array.isArray(values)) continue;
    const row = {};
    Object.keys(DEFAULT_SECURITY).forEach((key) => {
      const value = asInt(values[key], NaN);
      if (Number.isFinite(value)) row[key] = Math.max(1, Math.min(100000, value));
    });
    if (Object.keys(row).length) overrides[slug] = row;
  }
  return overrides;
}

function mergePlatform(stored) {
  const doc = stored && typeof stored === 'object' ? stored : {};
  // The spec allows the limits either under `security` or at the document root.
  const rawSecurity = doc.security && typeof doc.security === 'object' ? doc.security : doc;
  const security = { ...DEFAULT_SECURITY };
  Object.keys(DEFAULT_SECURITY).forEach((key) => {
    const value = asInt(rawSecurity[key], NaN);
    if (Number.isFinite(value)) security[key] = Math.max(1, Math.min(100000, value));
  });

  const rawTrial = doc.trial && typeof doc.trial === 'object' ? doc.trial : {};
  const trial = {
    enabled: rawTrial.enabled === undefined ? DEFAULT_TRIAL.enabled : Boolean(rawTrial.enabled),
    durationDays: Math.max(1, asInt(rawTrial.durationDays, DEFAULT_TRIAL.durationDays)),
    maxGuests: Math.max(1, asInt(rawTrial.maxGuests, DEFAULT_TRIAL.maxGuests)),
  };

  return {
    security,
    securityOverrides: normalizeSecurityOverrides(doc.securityOverrides),
    trial,
    plans: normalizePlanList(doc.plans),
    addons:
      doc.addons === undefined
        ? DEFAULT_ADDONS.map((row) => ({ ...row }))
        : normalizeAddonList(doc.addons),
    commission: normalizeCommission(doc.commission),
    tax: normalizeTax(doc.tax || doc.gst || (doc.currencySymbol ? doc : null)),
    onboarding: normalizeOnboarding(doc.onboarding),
    themes: doc.themes && typeof doc.themes === 'object' && !Array.isArray(doc.themes) ? doc.themes : {},
    aiElements: doc.aiElements && typeof doc.aiElements === 'object' ? doc.aiElements : {},
    ai: normalizeAiSettings(doc.ai),
    updatedAt: doc.updatedAt || null,
  };
}

/** Vendor/partner activation fees are money: never trust a hand-edited string. */
function normalizeOnboarding(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const amount = (value, fallback) => {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? Math.min(1000000, Math.round(number * 100) / 100) : fallback;
  };
  return {
    vendorFee: amount(doc.vendorFee !== undefined ? doc.vendorFee : doc.vendor, DEFAULT_ONBOARDING.vendorFee),
    partnerFee: amount(doc.partnerFee !== undefined ? doc.partnerFee : doc.partner, DEFAULT_ONBOARDING.partnerFee),
  };
}

/** Commission terms are never trusted blindly: a bad percentage must not pay out 10x. */
function normalizeCommission(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const rawVendor = doc.vendor && typeof doc.vendor === 'object' ? doc.vendor : {};
  const rawPartner = doc.partner && typeof doc.partner === 'object' ? doc.partner : {};

  const percentage = (value, fallback) => {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 && number < 1 ? number : fallback;
  };
  const amount = (value, fallback) => {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? Math.min(1000000, number) : fallback;
  };

  const vendorMode = ['percentage', 'flat_per_order', 'flat_per_unit', 'subscription'].includes(
    asText(rawVendor.mode, 30).toLowerCase()
  )
    ? asText(rawVendor.mode, 30).toLowerCase()
    : DEFAULT_COMMISSION.vendor.mode;

  return {
    vendor: {
      mode: vendorMode,
      percentage: percentage(rawVendor.percentage, DEFAULT_COMMISSION.vendor.percentage),
      flatPerOrder: amount(rawVendor.flatPerOrder, DEFAULT_COMMISSION.vendor.flatPerOrder),
      flatPerUnit: amount(rawVendor.flatPerUnit, DEFAULT_COMMISSION.vendor.flatPerUnit),
      minOrderValue: amount(rawVendor.minOrderValue, DEFAULT_COMMISSION.vendor.minOrderValue),
      minQty: clamp(asInt(rawVendor.minQty, DEFAULT_COMMISSION.vendor.minQty), 0, 100000),
      subscriptionAmount: amount(rawVendor.subscriptionAmount, DEFAULT_COMMISSION.vendor.subscriptionAmount),
      subscriptionIntervalDays: clamp(
        asInt(rawVendor.subscriptionIntervalDays, DEFAULT_COMMISSION.vendor.subscriptionIntervalDays),
        1,
        365
      ),
      holdDays: clamp(asInt(rawVendor.holdDays, DEFAULT_COMMISSION.vendor.holdDays), 0, 180),
    },
    partner: {
      percentage: percentage(rawPartner.percentage, DEFAULT_COMMISSION.partner.percentage),
      fixedPerReferral: amount(rawPartner.fixedPerReferral, DEFAULT_COMMISSION.partner.fixedPerReferral),
      fixedPerConversion: amount(
        rawPartner.fixedPerConversion,
        DEFAULT_COMMISSION.partner.fixedPerConversion
      ),
      holdDays: clamp(asInt(rawPartner.holdDays, DEFAULT_COMMISSION.partner.holdDays), 0, 180),
      payoutMinAmount: amount(
        rawPartner.payoutMinAmount,
        DEFAULT_COMMISSION.partner.payoutMinAmount
      ),
      attributionDays: clamp(
        asInt(rawPartner.attributionDays, DEFAULT_COMMISSION.partner.attributionDays),
        1,
        180
      ),
    },
  };
}

/** GST/currency settings shown on invoices and in the plan editor. */
function normalizeTax(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const gstRate = Number(doc.gstRate);
  return {
    gstRate: Number.isFinite(gstRate) ? clamp(gstRate, 0, 50) : DEFAULT_TAX.gstRate,
    gstInclusive: doc.gstInclusive === undefined ? DEFAULT_TAX.gstInclusive : Boolean(doc.gstInclusive),
    gstNumber: asText(doc.gstNumber, 40),
    currency: asText(doc.currency, 8).toUpperCase() || DEFAULT_TAX.currency,
    currencySymbol: asText(doc.currencySymbol, 8) || DEFAULT_TAX.currencySymbol,
  };
}

/**
 * @param {() => any} getStore returns the raw store (or null before boot)
 * @param {{ ttlMs?: number, log?: (msg: string) => void }} options
 */
function createPlatformConfig(getStore, options = {}) {
  const ttlMs = Number.isFinite(options.ttlMs) ? options.ttlMs : CACHE_TTL_MS;
  const log = options.log || ((message) => console.warn(message));
  let cachedAt = 0;
  let cached = null;
  let pending = null;

  function store() {
    return typeof getStore === 'function' ? getStore() : getStore;
  }

  async function load() {
    const base = store();
    if (!base) return mergePlatform(null);
    try {
      return mergePlatform(await base.get('config', 'platform'));
    } catch (err) {
      log(`[platform] could not read config/platform (${err.message}) - using defaults`);
      return mergePlatform(null);
    }
  }

  async function get(force = false) {
    const now = Date.now();
    if (!force && cached && now - cachedAt < ttlMs) return cached;
    if (!pending) {
      pending = load()
        .then((doc) => {
          cached = doc;
          cachedAt = Date.now();
          return doc;
        })
        .finally(() => {
          pending = null;
        });
    }
    return pending;
  }

  async function security(force = false) {
    return (await get(force)).security;
  }

  async function plans(force = false) {
    return (await get(force)).plans;
  }

  async function plan(planId, force = false) {
    const wanted = asText(planId, 60).toLowerCase();
    if (!wanted) return null;
    const list = await plans(force);
    return list.find((item) => item.id === wanted) || null;
  }

  function invalidate() {
    cachedAt = 0;
    cached = null;
  }

  return {
    get,
    security,
    plans,
    plan,
    invalidate,
    defaults: {
      security: DEFAULT_SECURITY,
      securityOverrides: {},
      trial: DEFAULT_TRIAL,
      plans: DEFAULT_PLANS,
      addons: DEFAULT_ADDONS,
      commission: DEFAULT_COMMISSION,
      ai: DEFAULT_AI,
    },
    rawStore: store,
  };
}

/** Shape written by the migration when config/platform does not exist yet. */
function defaultPlatformDocument(nowIso = new Date().toISOString()) {
  return {
    security: { ...DEFAULT_SECURITY },
    securityOverrides: {},
    trial: { ...DEFAULT_TRIAL },
    plans: DEFAULT_PLANS.map((plan) => ({ ...plan, features: plan.features.slice() })),
    addons: DEFAULT_ADDONS.map((row) => ({ ...row })),
    commission: JSON.parse(JSON.stringify(DEFAULT_COMMISSION)),
    tax: { ...DEFAULT_TAX },
    onboarding: { ...DEFAULT_ONBOARDING },
    themes: {},
    aiElements: {},
    ai: normalizeAiSettings(DEFAULT_AI),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

module.exports = {
  DEFAULT_SECURITY,
  DEFAULT_TRIAL,
  DEFAULT_PLANS,
  DEFAULT_ADDONS,
  ADDON_KINDS,
  normalizeAddon,
  normalizeAddonList,
  DEFAULT_COMMISSION,
  DEFAULT_TAX,
  DEFAULT_ONBOARDING,
  DEFAULT_AI,
  mergePlatform,
  normalizeSecurityOverrides,
  normalizeCommission,
  normalizeTax,
  normalizeOnboarding,
  normalizePlanList,
  planOffer,
  createPlatformConfig,
  defaultPlatformDocument,
  CACHE_TTL_MS,
};
