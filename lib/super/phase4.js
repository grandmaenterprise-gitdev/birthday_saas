'use strict';

/**
 * Phase 4 platform controls: payment gateways, email/SMS providers, editable
 * content, AI theme review, feature flags, maintenance mode, the support inbox
 * and system-health diagnostics.
 *
 * Everything is mounted under /api/super (already protected by the RBAC gate in
 * server.js) except the public content, feature and contact-form endpoints,
 * which are intentionally safe to read/write without a session.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const runtimeConfig = require('../runtime-config');
const sitePresence = require('../site-presence');
const email = require('../email');
const { sendSupportReply: deliverSupportReply } = email;
const {
  PROVIDER_DEFS,
  PROVIDER_BY_ID,
  providerDefinition,
  providerDefaultConfig,
  providerConfigured,
} = require('../provider-catalog');
const { verifySmtp } = require('../smtp-client');
const {
  PROVIDER_IDS: AI_PROVIDER_IDS,
  PROVIDER_DEFS: AI_PROVIDER_DEFS,
  IMAGE_PROVIDER_IDS: AI_IMAGE_PROVIDER_IDS,
  AiThemeError,
  aiSettingsView,
  normalizeAiSettings,
  normalizeTheme,
  resolveApiKey,
  generateTheme,
} = require('../ai-themes');
const { compileTheme } = require('../theme-compiler');
const {
  AI_ELEMENTS,
  AI_ELEMENT_BY_ID,
  ELEMENT_ID_RE,
  elementCatalogue,
  normalizeElementDefinition,
} = require('../ai-elements');

const THEMES_DIR = path.join(__dirname, '..', '..', 'public', 'themes');
const MAX_CSS_BYTES = 120 * 1024;
const nowIso = () => new Date().toISOString();

const clean = (value, max = 500) =>
  String(value === undefined || value === null ? '' : value).trim().slice(0, max);

const cleanMultiline = (value, max = 20000) =>
  String(value === undefined || value === null ? '' : value)
    .replace(/\r\n?/g, '\n')
    .trim()
    .slice(0, max);

const asBool = (value, fallback = false) => {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'string') return ['1', 'true', 'on', 'yes', 'enabled'].includes(value.toLowerCase());
  return Boolean(value);
};

const asInt = (value, fallback = 0) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const money = (value) => {
  const number = Number(value);
  return Math.round((Number.isFinite(number) ? number : 0) * 100) / 100;
};

function dateValue(value) {
  const time = new Date(value || 0).getTime();
  return Number.isFinite(time) ? time : 0;
}

function actorEmail(req) {
  return req?.superAdmin?.email || 'super-admin';
}

function slugify(value, fallback = 'theme') {
  const slug = clean(value, 80)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || fallback;
}

function maskSecret(value) {
  const secret = clean(value, 4000);
  if (!secret) return '';
  if (secret.length <= 4) return '••••';
  return `••••••••${secret.slice(-4)}`;
}

function sortNewest(rows, field = 'createdAt') {
  return rows.slice().sort((a, b) => dateValue(b[field] || b.at) - dateValue(a[field] || a.at));
}

function paginate(rows, query, defaultLimit = 25) {
  const page = Math.max(1, asInt(query?.page, 1));
  const limit = clamp(asInt(query?.limit, defaultLimit), 1, 100);
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, pages);
  const start = (safePage - 1) * limit;
  return {
    rows: rows.slice(start, start + limit),
    pagination: { page: safePage, limit, total, pages, hasNext: safePage < pages, hasPrev: safePage > 1 },
  };
}

async function withTimeout(work, ms = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------ payment gateways --------------------------- */

const GATEWAY_DEFS = [
  {
    id: 'cashfree',
    name: 'Cashfree',
    description: 'Primary INR processor used by the subscription checkout.',
    defaultEnabled: true,
    priority: 1,
    fields: [
      { key: 'clientId', label: 'Client ID' },
      { key: 'clientSecret', label: 'Client secret' },
      { key: 'webhookSecret', label: 'Webhook secret' },
    ],
    required: ['clientId', 'clientSecret'],
    docs: 'https://docs.cashfree.com/docs/payments',
  },
  {
    id: 'razorpay',
    name: 'Razorpay',
    description: 'Staged adapter for cards, UPI and net-banking.',
    defaultEnabled: false,
    priority: 2,
    fields: [
      { key: 'keyId', label: 'Key ID' },
      { key: 'keySecret', label: 'Key secret' },
      { key: 'webhookSecret', label: 'Webhook secret' },
    ],
    required: ['keyId', 'keySecret'],
    docs: 'https://razorpay.com/docs/api/',
  },
  {
    id: 'payu',
    name: 'PayU',
    description: 'Staged adapter for PayU India merchant accounts.',
    defaultEnabled: false,
    priority: 3,
    fields: [
      { key: 'merchantKey', label: 'Merchant key' },
      { key: 'salt', label: 'Salt' },
    ],
    required: ['merchantKey', 'salt'],
    docs: 'https://devguide.payu.in/',
  },
  {
    id: 'stripe',
    name: 'Stripe',
    description: 'International cards and wallets (staged adapter).',
    defaultEnabled: false,
    priority: 4,
    fields: [
      { key: 'publishableKey', label: 'Publishable key' },
      { key: 'secretKey', label: 'Secret key' },
      { key: 'webhookSecret', label: 'Webhook secret' },
    ],
    required: ['publishableKey', 'secretKey'],
    docs: 'https://stripe.com/docs/api',
  },
];

const GATEWAY_BY_ID = Object.fromEntries(GATEWAY_DEFS.map((def) => [def.id, def]));

function gatewayDefinition(id) {
  return GATEWAY_BY_ID[clean(id, 40).toLowerCase()] || null;
}

function normalizeGatewayRecord(def, raw) {
  const row = raw && typeof raw === 'object' ? raw : {};
  const source = row.credentials && typeof row.credentials === 'object' ? row.credentials : row;
  const credentials = {};
  for (const field of def.fields) credentials[field.key] = clean(source[field.key], 4000);
  const environment = /^(live|production)$/i.test(clean(row.environment || row.mode, 20)) ? 'live' : 'test';
  return {
    enabled: row.enabled === undefined ? def.defaultEnabled : asBool(row.enabled, def.defaultEnabled),
    priority: clamp(asInt(row.priority, def.priority), 1, 99),
    environment,
    credentials,
    lastTest: row.lastTest && typeof row.lastTest === 'object' ? row.lastTest : null,
  };
}

function normalizeGatewayDoc(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const source = doc.gateways && typeof doc.gateways === 'object' ? doc.gateways : doc;
  const gateways = {};
  for (const def of GATEWAY_DEFS) gateways[def.id] = normalizeGatewayRecord(def, source[def.id]);
  const routing = doc.routing && typeof doc.routing === 'object' ? doc.routing : {};
  const hours = clamp(asInt(routing.hours, 24), 1, 72);
  const expiresAt = routing.expiresAt && dateValue(routing.expiresAt) > Date.now() ? routing.expiresAt : null;
  const manual = routing.mode === 'manual' && Boolean(expiresAt);
  return {
    gateways,
    routing: {
      mode: manual ? 'manual' : 'auto',
      gatewayId: manual ? clean(routing.gatewayId, 40).toLowerCase() : '',
      hours,
      expiresAt: manual ? expiresAt : null,
      reason: clean(routing.reason, 240),
      updatedAt: routing.updatedAt || null,
      updatedBy: clean(routing.updatedBy, 160),
    },
    updatedAt: doc.updatedAt || null,
    updatedBy: clean(doc.updatedBy, 160),
  };
}

async function readGatewayDoc(baseStore) {
  try {
    return normalizeGatewayDoc(await baseStore.get('config', 'gateways'));
  } catch {
    return normalizeGatewayDoc(null);
  }
}

function gatewayConfigured(def, record) {
  return def.required.every((key) => Boolean(clean(record?.credentials?.[key], 4000)));
}

function effectiveGatewayId(doc) {
  const enabled = GATEWAY_DEFS.map((def) => ({ def, record: doc.gateways[def.id] }))
    .filter((row) => row.record.enabled)
    .sort((a, b) => a.record.priority - b.record.priority);
  if (!enabled.length) return null;
  if (doc.routing.mode === 'manual' && doc.routing.gatewayId && doc.routing.expiresAt) {
    const manual = enabled.find((row) => row.def.id === doc.routing.gatewayId);
    if (manual) return manual.def.id;
  }
  return enabled[0].def.id;
}

function gatewayView(def, record, doc) {
  const configured = gatewayConfigured(def, record);
  const activeId = effectiveGatewayId(doc);
  return {
    id: def.id,
    name: def.name,
    description: def.description,
    docs: def.docs,
    enabled: record.enabled,
    priority: record.priority,
    environment: record.environment,
    fields: def.fields,
    required: def.required,
    configured,
    missing: def.required.filter((key) => !record.credentials[key]),
    credentials: Object.fromEntries(def.fields.map((field) => [field.key, maskSecret(record.credentials[field.key])])),
    credentialState: Object.fromEntries(def.fields.map((field) => [field.key, Boolean(record.credentials[field.key])])),
    lastTest: record.lastTest,
    active: activeId === def.id,
  };
}

async function probeGateway(def, record) {
  let probe = record;
  // Checkout falls back to the Cashfree environment variables when no saved
  // credentials exist. Test the same credentials so the console cannot say
  // "keys missing" while checkout is actually live.
  if (
    def.id === 'cashfree' &&
    (!record.credentials.clientId || !record.credentials.clientSecret) &&
    clean(process.env.CASHFREE_CLIENT_ID, 400) &&
    clean(process.env.CASHFREE_CLIENT_SECRET, 400)
  ) {
    probe = {
      ...record,
      environment: /^(production|live)$/i.test(clean(process.env.CASHFREE_ENV, 30)) ? 'live' : 'test',
      credentials: {
        ...record.credentials,
        clientId: clean(process.env.CASHFREE_CLIENT_ID, 400),
        clientSecret: clean(process.env.CASHFREE_CLIENT_SECRET, 400),
        webhookSecret: clean(process.env.CASHFREE_WEBHOOK_SECRET, 400),
      },
    };
  }
  const missing = def.required.filter((key) => !probe.credentials[key]);
  if (missing.length) {
    return { success: false, message: `Add ${missing.join(', ')} before testing this gateway.` };
  }
  if (def.id === 'payu') {
    return {
      success: true,
      message: 'Credentials are saved. PayU has no safe key-only probe; run a ₹1 test order.',
    };
  }
  try {
    if (def.id === 'cashfree') {
      // Cashfree has no `GET /orders` collection endpoint. Probe a single,
      // deliberately nonexistent order instead: 401/403 means the keys are bad,
      // while 404 means authentication succeeded but the order does not exist.
      const probeOrderId = 'lm-connection-probe-000001';
      const bases = {
        live: 'https://api.cashfree.com/pg',
        test: 'https://sandbox.cashfree.com/pg',
      };
      const tryEnvironment = async (environment) => {
        const response = await withTimeout((signal) =>
          fetch(`${bases[environment]}/orders/${encodeURIComponent(probeOrderId)}`, {
            headers: {
              'x-client-id': probe.credentials.clientId,
              'x-client-secret': probe.credentials.clientSecret,
              'x-api-version': '2023-08-01',
              accept: 'application/json',
            },
            signal,
          })
        );
        let detail = '';
        try {
          detail = (await response.text()).replace(/\s+/g, ' ').trim().slice(0, 240);
        } catch {
          detail = '';
        }
        return { environment, status: response.status, ok: response.ok, detail };
      };

      const configured = probe.environment === 'live' ? 'live' : 'test';
      const first = await tryEnvironment(configured);
      const accepted = (result) => result.ok || result.status === 404;
      if (accepted(first)) {
        return {
          success: true,
          message:
            first.status === 404
              ? `Cashfree accepted the ${configured} credentials (no such test order, HTTP 404).`
              : `Cashfree accepted the ${configured} credentials (HTTP ${first.status}).`,
          details: { environment: configured, status: first.status },
        };
      }

      if (first.status === 401 || first.status === 403) {
        // A very common cause is mixing a test key with Live (or vice versa).
        // Probe the other environment so the message can name the mismatch.
        const otherEnvironment = configured === 'live' ? 'test' : 'live';
        let other = null;
        try {
          other = await tryEnvironment(otherEnvironment);
        } catch {
          other = null;
        }
        if (other && accepted(other)) {
          return {
            success: false,
            message: `These credentials work in Cashfree ${otherEnvironment.toUpperCase()}, but this gateway is set to ${configured.toUpperCase()}. Change Environment to ${otherEnvironment} and test again.`,
            details: {
              configured,
              configuredStatus: first.status,
              acceptedEnvironment: otherEnvironment,
              acceptedStatus: other.status,
            },
          };
        }
        const suffix = first.detail ? ` Cashfree said: ${first.detail}` : '';
        return {
          success: false,
          message: `Cashfree rejected the credentials (HTTP ${first.status}) in ${configured.toUpperCase()}. Check that the Client ID and secret belong to this environment and that the app is activated.${suffix}`,
          details: { configured, status: first.status, body: first.detail },
        };
      }

      return {
        success: false,
        message: `Cashfree responded HTTP ${first.status} in ${configured.toUpperCase()}. Check the credentials and environment.${
          first.detail ? ` ${first.detail}` : ''
        }`,
        details: { configured, status: first.status, body: first.detail },
      };
    }
    if (def.id === 'razorpay') {
      const auth = Buffer.from(`${record.credentials.keyId}:${record.credentials.keySecret}`).toString('base64');
      const response = await withTimeout((signal) =>
        fetch('https://api.razorpay.com/v1/orders?count=1', {
          headers: { authorization: `Basic ${auth}`, accept: 'application/json' },
          signal,
        })
      );
      return { success: response.ok, message: `Razorpay responded HTTP ${response.status}.` };
    }
    if (def.id === 'stripe') {
      const response = await withTimeout((signal) =>
        fetch('https://api.stripe.com/v1/balance', {
          headers: { authorization: `Bearer ${record.credentials.secretKey}`, accept: 'application/json' },
          signal,
        })
      );
      return { success: response.ok, message: `Stripe responded HTTP ${response.status}.` };
    }
    return { success: false, message: 'No probe is implemented for this gateway.' };
  } catch (err) {
    return {
      success: false,
      message: err?.name === 'AbortError' ? 'The gateway did not respond in time.' : `Gateway probe failed: ${err.message}`,
    };
  }
}

/* -------------------------------- providers -------------------------------- */

function normalizeProviderRecord(def, raw) {
  const row = raw && typeof raw === 'object' ? raw : {};
  const source = row.credentials && typeof row.credentials === 'object' ? row.credentials : row;
  const configSource = row.config && typeof row.config === 'object' ? row.config : row;
  const credentials = {};
  for (const field of def.fields) credentials[field.key] = clean(source[field.key], 4000);
  const defaults = providerDefaultConfig(def);
  const config = {};
  for (const field of def.configFields) {
    config[field.key] = clean(configSource[field.key], 240) || clean(defaults[field.key], 240);
  }
  return {
    enabled: row.enabled === undefined ? def.defaultEnabled : asBool(row.enabled, def.defaultEnabled),
    credentials,
    config,
    lastTest: row.lastTest && typeof row.lastTest === 'object' ? row.lastTest : null,
  };
}

function normalizeProviderDoc(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const source = doc.providers && typeof doc.providers === 'object' ? doc.providers : doc;
  const providers = {};
  for (const def of PROVIDER_DEFS) providers[def.id] = normalizeProviderRecord(def, source[def.id]);
  const active = doc.active && typeof doc.active === 'object' ? doc.active : {};
  const pick = (channel, fallbackId) => {
    const candidate = clean(active[channel], 40).toLowerCase();
    const def = PROVIDER_BY_ID[candidate];
    return def && def.channel === channel ? candidate : fallbackId;
  };
  return {
    providers,
    active: { email: pick('email', 'resend'), sms: pick('sms', 'fast2sms') },
    updatedAt: doc.updatedAt || null,
    updatedBy: clean(doc.updatedBy, 160),
  };
}

async function readProviderDoc(baseStore) {
  try {
    return normalizeProviderDoc(await baseStore.get('config', 'providers'));
  } catch {
    return normalizeProviderDoc(null);
  }
}

/** Resend can also be configured from the server environment (legacy deploy). */
function providerEnvironmentConfigured(def) {
  return def.id === 'resend' && Boolean(clean(process.env.RESEND_API_KEY, 200));
}

function providerView(def, record, doc) {
  const environmentConfigured = providerEnvironmentConfigured(def);
  return {
    id: def.id,
    channel: def.channel,
    transport: def.transport || 'http',
    name: def.name,
    description: def.description,
    enabled: record.enabled,
    fields: def.fields,
    configFields: def.configFields,
    configured: providerConfigured(def, record) || environmentConfigured,
    environmentConfigured,
    credentials: Object.fromEntries(def.fields.map((field) => [field.key, maskSecret(record.credentials[field.key])])),
    credentialState: Object.fromEntries(
      def.fields.map((field) => [
        field.key,
        Boolean(record.credentials[field.key]) || (environmentConfigured && field.key === 'apiKey'),
      ])
    ),
    config: record.config,
    lastTest: record.lastTest,
    active: doc.active[def.channel] === def.id,
  };
}

/* --------------------------------- content --------------------------------- */

const CONTENT_PAGES = ['landing', 'contact', 'privacy', 'terms', 'vendor-policy', 'shipping-policy'];
const CONTENT_PAGE_META = {
  landing: { label: 'Landing page', kind: 'landing', placement: 'none', order: 0 },
  contact: { label: 'Contact', navLabel: 'Contact', kind: 'page', placement: 'footer', order: 60 },
  privacy: { label: 'Privacy', navLabel: 'Privacy', kind: 'page', placement: 'footer', order: 80 },
  terms: { label: 'Terms', navLabel: 'Terms', kind: 'page', placement: 'footer', order: 90 },
  'vendor-policy': { label: 'Vendor policy', navLabel: 'Vendor policy', kind: 'page', placement: 'footer', order: 100 },
  'shipping-policy': { label: 'Shipping policy', navLabel: 'Shipping policy', kind: 'page', placement: 'footer', order: 110 },
};
const CONTENT_PLACEMENTS = ['none', 'footer', 'header', 'both'];
const CONTENT_STATUSES = ['published', 'draft'];
const CONTENT_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/;
const CONTENT_PUBLIC_HREFS = { privacy: '/privacy', terms: '/terms', contact: '/contact' };
const CONTENT_RESERVED_SLUGS = new Set([
  'admin', 'api', 'host', 'vendor', 'partner', 'super', 'gift-shop', 'start', 'preview',
  'consent', 'uploads', 'checkout', 'checkout-success', 'health', 'p', 'default', 'landing',
  'support',
]);

function contentSlug(value, fallback = 'page') {
  const slug = clean(value, 80)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return CONTENT_SLUG_RE.test(slug) ? slug : fallback;
}

function contentLabelForSlug(page) {
  return String(page || '')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ') || 'Page';
}

function normalizeContentMeta(page, raw) {
  const base = CONTENT_PAGE_META[page] || {};
  const row = raw && typeof raw === 'object' ? raw : {};
  const label = clean(row.label || row.navLabel, 80) || base.label || contentLabelForSlug(page);
  const fixed = Boolean(CONTENT_PAGE_META[page]);
  const slug = fixed ? page : contentSlug(row.slug || page, page);
  const placement = CONTENT_PLACEMENTS.includes(String(row.placement || '').toLowerCase())
    ? String(row.placement).toLowerCase()
    : base.placement || 'footer';
  const status = CONTENT_STATUSES.includes(String(row.status || '').toLowerCase())
    ? String(row.status).toLowerCase()
    : 'published';
  return {
    label,
    navLabel: clean(row.navLabel, 80) || base.navLabel || label,
    slug,
    kind: base.kind || 'page',
    status,
    placement: page === 'landing' ? 'none' : placement,
    order: clamp(asInt(row.order, base.order === undefined ? 100 : base.order), 0, 999),
    seoTitle: clean(row.seoTitle, 160),
    seoDescription: cleanMultiline(row.seoDescription, 320),
  };
}

function contentNavigation(pages) {
  const rows = Object.entries(pages || {})
    .filter(([key, page]) => key !== 'landing' && page && page.slug && page.status !== 'draft')
    .map(([key, page]) => ({
      key,
      slug: page.slug,
      label: page.label || page.navLabel || contentLabelForSlug(page.slug),
      href: CONTENT_PUBLIC_HREFS[key] || `/p/${page.slug}`,
      placement: page.placement,
      order: Number(page.order) || 100,
    }))
    .sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
  const visible = (placement) => rows.filter((row) => row.placement === placement || row.placement === 'both');
  return { footer: visible('footer'), header: visible('header') };
}

function defaultContent() {
  return {
    landing: {
      heroEyebrow: '🎉 Birthday websites, made simple',
      heroTitle: "Your child's celebration deserves its own website",
      heroSubtitle:
        'Create a stunning, personalized birthday site in minutes. Add photos from your Google Drive. Share with guests. Track RSVPs.',
      primaryCtaLabel: 'Create Your Site',
      primaryCtaHref: '#pricing',
      secondaryCtaLabel: 'See Live Demo',
      secondaryCtaHref: '/default',
      trustLine: 'Loved by parents across India 🎉',
      storiesHeading: 'What parents are saying',
      storiesIntro: 'Early reviews from real birthday chaos — the good kind.',
      testimonials: [
        { quote: 'We got 47 RSVPs in 2 days. This saved us so much WhatsApp chaos!', name: 'Priya S.', detail: 'Bengaluru' },
        { quote: 'The Drive integration is magic. My photos were on the site in seconds.', name: 'Rahul M.', detail: 'Delhi' },
        { quote: 'Beautiful, simple, and my daughter loved picking her theme.', name: 'Anita K.', detail: 'Mumbai' },
      ],
      faqHeading: 'Everything you might be wondering',
      faqIntro: 'Still unsure? Write to us at hello@littlemunchkins.in.',
      faqs: [
        { question: 'How long does it take to set up?', answer: 'About 5 minutes. Pick a theme, paste your Drive link, share the URL.' },
        { question: 'Do guests need to install an app?', answer: 'No. It works in any browser. Guests verify via OTP or a secret code.' },
        {
          question: 'What happens to my photos after the subscription ends?',
          answer: "Your site stays read-only for 90 days so you can download memories. Then it's archived.",
        },
        {
          question: 'Can I customize the theme?',
          answer: 'Yes. Choose colors, fonts, and rearrange sections. Premium plans include AI-generated custom themes.',
        },
        {
          question: 'How do guests RSVP?',
          answer: 'They verify their phone number, then fill out a form. You see responses in your dashboard in real-time.',
        },
        {
          question: 'What if I need more guests than my plan allows?',
          answer: 'You can upgrade anytime. Any guest limit increase kicks in immediately.',
        },
      ],
    },
    contact: {
      heading: 'We are here to help',
      intro: 'A real human reads every message — usually within one working day.',
      email: 'hello@littlemunchkins.in',
      privacyEmail: 'privacy@littlemunchkins.in',
      partnersEmail: 'partners@littlemunchkins.in',
      whatsapp: 'Use the WhatsApp number in your booking confirmation for party-week help.',
      responseTime: 'Usually within one working day',
      notice: 'We never ask for your dashboard password.',
    },
    privacy: {
      heading: 'Privacy Policy',
      updatedAt: '14 November 2026',
      intro:
        'Little Munchkins exists to share a happy day with invited guests — not to build advertising profiles. Birthday sites are unlisted and we do not sell personal data.',
      sections: [
        {
          heading: 'The short version',
          body: 'Birthday sites are unlisted, guest pages are protected by OTP or a secret code, and we do not sell personal data.',
        },
        {
          heading: 'What we collect',
          body: "Parent details you give us at checkout, the birthday child's first name and party details you choose to publish, guest RSVP responses, and photos you connect from your own Google Drive.",
        },
        {
          heading: 'Your choices',
          body: 'You can unpublish a site, remove guests, change the guest sign-in method, or ask us to export or delete your data.',
        },
        {
          heading: 'Questions',
          body: 'Write to privacy@littlemunchkins.in and we will answer within a reasonable time. Please include the site URL.',
        },
      ],
    },
    terms: {
      heading: 'Terms of Service',
      updatedAt: '14 November 2026',
      intro: 'These terms explain how Little Munchkins birthday websites work and what we expect from each other.',
      sections: [
        {
          heading: 'Your birthday website',
          body: 'A subscription keeps one birthday website online for the period shown at checkout. You are responsible for the content you publish.',
        },
        {
          heading: 'Content and photos',
          body: 'Only upload photos you have permission to share. We may remove content that infringes rights or breaks the law.',
        },
        {
          heading: 'Guests and privacy',
          body: 'Share guest links only with invited guests. Do not use RSVP data for unrelated marketing.',
        },
        {
          heading: 'Payments and access',
          body: 'Payments are processed by our payment partner. Plans renew only when you choose to renew; expired sites become read-only.',
        },
        {
          heading: 'Questions',
          body: 'Write to hello@littlemunchkins.in and include your site URL or order reference.',
        },
      ],
    },
    'vendor-policy': {
      heading: 'Vendor policy',
      updatedAt: '2 December 2026',
      intro:
        'These rules apply to every business that applies to sell return gifts, cakes, decorations or party services through Little Munchkins.',
      sections: [
        {
          heading: 'Applications and approval',
          body: 'A vendor account is created only after the business phone is verified and the application is reviewed. We may ask for GSTIN, PAN, bank details and sample product photos before approval.',
        },
        {
          heading: 'Products and listings',
          body: 'Listings must use accurate photos, prices, stock counts and delivery timelines. Products that are unsafe, counterfeit, restricted or misleading are removed without notice.',
        },
        {
          heading: 'Orders and fulfilment',
          body: 'Vendors accept or decline an order within the window shown in the vendor dashboard. Accepted orders must be packed and handed to the listed shipping partner before the promised dispatch date.',
        },
        {
          heading: 'Commission, returns and payouts',
          body: 'The commission shown in the vendor dashboard applies to each delivered sale. Refunds and returns follow the marketplace policy; commission is adjusted when an order is refunded. Payouts are released after the hold period and minimum payout threshold shown in the dashboard.',
        },
        {
          heading: 'Questions',
          body: 'Write to partners@littlemunchkins.in with your business name and application reference.',
        },
      ],
    },
    'shipping-policy': {
      heading: 'Shipping policy',
      updatedAt: '2 December 2026',
      intro:
        'Little Munchkins is a digital birthday-website service. Physical return gifts and party products are fulfilled by independent vendors and their shipping partners.',
      sections: [
        {
          heading: 'Digital products',
          body: 'Birthday websites, invitations, RSVP pages and AI design elements are delivered online immediately after payment. There is nothing to ship and no delivery charge applies.',
        },
        {
          heading: 'Marketplace orders',
          body: 'Delivery estimates, shipping charges and serviceable pin codes are shown before checkout. Vendors dispatch accepted orders using the shipping option selected at checkout.',
        },
        {
          heading: 'Tracking and delays',
          body: 'Tracking details appear in the parent dashboard after dispatch. Weather, festival demand, address issues and courier disruptions can delay delivery; the vendor remains responsible for keeping the order status updated.',
        },
        {
          heading: 'Damaged or missing items',
          body: 'Report a damaged, incomplete or missing item within 48 hours of delivery from the order card in the dashboard. Include photographs and the order reference so the vendor and support team can investigate.',
        },
        {
          heading: 'Questions',
          body: 'Write to hello@littlemunchkins.in with your order reference and the delivery pin code.',
        },
      ],
    },
  };
}

function normalizeTestimonial(raw, index) {
  const row = raw && typeof raw === 'object' ? raw : {};
  const quote = cleanMultiline(row.quote, 500);
  const name = clean(row.name, 80);
  if (!quote || !name) return null;
  return {
    id: clean(row.id, 40) || `story-${index + 1}`,
    quote,
    name,
    detail: clean(row.detail || row.location, 80),
    stars: clamp(asInt(row.stars, 5), 1, 5),
  };
}

function normalizeFaq(raw, index) {
  const row = raw && typeof raw === 'object' ? raw : {};
  const question = clean(row.question || row.q, 240);
  const answer = cleanMultiline(row.answer || row.a, 2000);
  if (!question || !answer) return null;
  return { id: clean(row.id, 40) || `faq-${index + 1}`, question, answer };
}

function normalizeSection(raw, index) {
  const row = raw && typeof raw === 'object' ? raw : {};
  const heading = clean(row.heading || row.title, 160);
  const body = cleanMultiline(row.body, 12000);
  if (!heading) return null;
  return { id: clean(row.id, 40) || `section-${index + 1}`, heading, body };
}

function normalizeContentPage(page, raw) {
  const defaults = defaultContent();
  const base = defaults[page] || {
    heading: contentLabelForSlug(page),
    updatedAt: '',
    intro: '',
    sections: [],
  };
  const doc = raw && typeof raw === 'object' ? raw : {};
  const meta = normalizeContentMeta(page, doc);
  if (page === 'landing') {
    return {
      ...meta,
      heroEyebrow: clean(doc.heroEyebrow, 160) || base.heroEyebrow,
      heroTitle: clean(doc.heroTitle, 200) || base.heroTitle,
      heroSubtitle: cleanMultiline(doc.heroSubtitle, 600) || base.heroSubtitle,
      primaryCtaLabel: clean(doc.primaryCtaLabel, 60) || base.primaryCtaLabel,
      primaryCtaHref: clean(doc.primaryCtaHref, 300) || base.primaryCtaHref,
      secondaryCtaLabel: clean(doc.secondaryCtaLabel, 60) || base.secondaryCtaLabel,
      secondaryCtaHref: clean(doc.secondaryCtaHref, 300) || base.secondaryCtaHref,
      trustLine: clean(doc.trustLine, 160) || base.trustLine,
      storiesHeading: clean(doc.storiesHeading, 160) || base.storiesHeading,
      storiesIntro: cleanMultiline(doc.storiesIntro, 400) || base.storiesIntro,
      testimonials: Array.isArray(doc.testimonials)
        ? doc.testimonials.map(normalizeTestimonial).filter(Boolean).slice(0, 12)
        : base.testimonials,
      faqHeading: clean(doc.faqHeading, 160) || base.faqHeading,
      faqIntro: cleanMultiline(doc.faqIntro, 400) || base.faqIntro,
      faqs: Array.isArray(doc.faqs) ? doc.faqs.map(normalizeFaq).filter(Boolean).slice(0, 30) : base.faqs,
    };
  }
  if (page === 'contact') {
    return {
      ...meta,
      heading: clean(doc.heading, 160) || base.heading,
      intro: cleanMultiline(doc.intro, 600) || base.intro,
      email: clean(doc.email, 160) || base.email,
      privacyEmail: clean(doc.privacyEmail, 160) || base.privacyEmail,
      partnersEmail: clean(doc.partnersEmail, 160) || base.partnersEmail,
      whatsapp: cleanMultiline(doc.whatsapp, 400) || base.whatsapp,
      responseTime: clean(doc.responseTime, 120) || base.responseTime,
      notice: cleanMultiline(doc.notice, 400) || base.notice,
    };
  }
  return {
    ...meta,
    heading: clean(doc.heading, 160) || base.heading,
    updatedAt: clean(doc.updatedAt, 60) || base.updatedAt,
    intro: cleanMultiline(doc.intro, 1200) || base.intro,
    sections: Array.isArray(doc.sections)
      ? doc.sections.map(normalizeSection).filter(Boolean).slice(0, 40)
      : base.sections,
  };
}

function normalizeContentDoc(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const source = doc.pages && typeof doc.pages === 'object' ? doc.pages : doc;
  const pages = Object.fromEntries(CONTENT_PAGES.map((page) => [page, normalizeContentPage(page, source[page])]));
  const used = new Set(Object.values(pages).map((page) => page.slug));
  for (const [key, value] of Object.entries(source)) {
    if (['pages', 'navigation', 'updatedAt', 'updatedBy'].includes(key)) continue;
    if (CONTENT_PAGES.includes(key) || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    if (!['heading', 'intro', 'sections', 'heroTitle'].some((field) => value[field] !== undefined)) continue;
    const slug = contentSlug(value.slug || key, '');
    if (!slug || CONTENT_RESERVED_SLUGS.has(slug) || used.has(slug)) continue;
    pages[slug] = normalizeContentPage(slug, { ...value, slug });
    used.add(slug);
  }
  return {
    pages,
    navigation: contentNavigation(pages),
    updatedAt: doc.updatedAt || null,
    updatedBy: clean(doc.updatedBy, 160),
  };
}

async function readContentDoc(baseStore) {
  try {
    return normalizeContentDoc(await baseStore.get('config', 'content'));
  } catch {
    return normalizeContentDoc(null);
  }
}

function findContentKey(doc, page) {
  const wanted = String(page || '').trim().toLowerCase();
  if (!wanted) return '';
  if (doc.pages[wanted]) return wanted;
  return Object.keys(doc.pages).find((key) => doc.pages[key].slug === wanted) || '';
}

function publicContentPages(doc) {
  return Object.fromEntries(Object.entries(doc.pages).filter(([, page]) => page.status !== 'draft'));
}

/* -------------------------------- ai themes -------------------------------- */

const AI_THEME_STATUSES = new Set(['pending', 'approved', 'rejected']);
const AI_THEME_CSS_BLOCKLIST = [/<\/?style/i, /javascript\s*:/i, /expression\s*\(/i, /behavior\s*:/i];
// Only the Google Fonts import emitted by lib/theme-compiler.js is allowed.
const AI_THEME_IMPORT_RE = /@import\s+url\((['"])https:\/\/fonts\.googleapis\.com\/css2\?[^'"]+\1\)\s*;/gi;

function normalizeAiTheme(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const css = cleanMultiline(doc.css, MAX_CSS_BYTES);
  const generated =
    doc.generatedTheme && typeof doc.generatedTheme === 'object' && !Array.isArray(doc.generatedTheme)
      ? doc.generatedTheme
      : null;
  const payment =
    doc.payment && typeof doc.payment === 'object'
      ? {
          orderId: clean(doc.payment.orderId || doc.payment.id, 80),
          amount: money(doc.payment.amount),
          currency: clean(doc.payment.currency, 8) || 'INR',
          status: clean(doc.payment.status, 20) || 'pending',
          provider: clean(doc.payment.provider, 20),
          refundedAt: doc.payment.refundedAt || null,
          refundAmount: doc.payment.refundAmount === undefined ? null : money(doc.payment.refundAmount),
          refundStatus: clean(doc.payment.refundStatus, 40),
        }
      : null;
  return {
    id: clean(doc.id, 80),
    name: clean(doc.name || (generated && generated.name), 80) || 'Untitled theme',
    slug: slugify(doc.slug || doc.name || doc.id),
    tenantSlug: clean(doc.tenantSlug || doc.tenant, 80),
    tenantId: clean(doc.tenantId, 80),
    description: clean(doc.description || (generated && generated.description), 200),
    prompt: cleanMultiline(doc.prompt || doc.parentPrompt, 2000),
    notes: cleanMultiline(doc.notes, 1000),
    css,
    cssBytes: Buffer.byteLength(css),
    palette: doc.palette && typeof doc.palette === 'object' ? doc.palette : {},
    generatedTheme: generated,
    provider: clean(doc.provider, 20),
    model: clean(doc.model, 80),
    mock: Boolean(doc.mock),
    cost: money(doc.cost),
    payment,
    status: AI_THEME_STATUSES.has(doc.status) ? doc.status : 'pending',
    submittedBy: clean(doc.submittedBy, 160),
    reviewedBy: clean(doc.reviewedBy, 160),
    reviewedAt: doc.reviewedAt || null,
    reviewNote: cleanMultiline(doc.reviewNote, 1000),
    approvedThemeId: clean(doc.approvedThemeId, 80),
    approvedAt: doc.approvedAt || null,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function ensureAiThemeCss(rawTheme) {
  const theme = rawTheme && typeof rawTheme === 'object' ? rawTheme : {};
  if (theme.css || !theme.generatedTheme) return theme;
  try {
    const validated = normalizeTheme(theme.generatedTheme);
    if (!validated.ok) return theme;
    const css = compileTheme(validated.theme);
    return {
      ...theme,
      css,
      cssBytes: Buffer.byteLength(css),
      palette: {
        primary: validated.theme.colors.primary,
        secondary: validated.theme.colors.secondary,
        background: validated.theme.colors.background,
        text: validated.theme.colors.text,
      },
    };
  } catch {
    return theme;
  }
}

function cssSafetyError(css) {
  if (!css) return 'Add the generated CSS before approving this theme.';
  if (Buffer.byteLength(css) > MAX_CSS_BYTES) {
    return `The stylesheet is larger than ${Math.round(MAX_CSS_BYTES / 1024)} KB.`;
  }
  const withoutFontImports = css.replace(AI_THEME_IMPORT_RE, '');
  if (/@import/i.test(withoutFontImports)) {
    return 'The stylesheet may only import Google Fonts. Other @import rules are rejected.';
  }
  const unsafe = AI_THEME_CSS_BLOCKLIST.find((pattern) => pattern.test(withoutFontImports));
  return unsafe ? 'The stylesheet contains an unsafe construct (style tags, javascript: or expressions).' : '';
}

/* ------------------------------ feature flags ------------------------------ */

const FLAG_DEFS = [
  { key: 'signups', label: 'New signups', description: 'Allow new parents to create a birthday site.', defaultEnabled: true, risk: 'high' },
  { key: 'checkout', label: 'Paid checkout', description: 'Show paid plans and open the payment gateway.', defaultEnabled: true, risk: 'high' },
  { key: 'trials', label: 'Free trials', description: 'Offer the trial plan configured under Plans & pricing.', defaultEnabled: true, risk: 'medium' },
  { key: 'aiThemeGenerator', label: 'AI theme generator', description: 'Mirror of config/platform.ai.enabled (edit under AI themes).', defaultEnabled: true, risk: 'medium' },
  { key: 'giftMarketplace', label: 'Gift marketplace', description: 'Show the vendor gift shop and checkout.', defaultEnabled: true, risk: 'medium' },
  { key: 'rsvp', label: 'RSVP collection', description: 'Accept guest RSVPs on published birthday sites.', defaultEnabled: true, risk: 'low' },
  { key: 'photoGallery', label: 'Drive photo gallery', description: 'Show photos and videos connected from Google Drive.', defaultEnabled: true, risk: 'low' },
  { key: 'partnerProgram', label: 'Partner programme', description: 'Accept partner applications and track referrals.', defaultEnabled: true, risk: 'low' },
];

const FLAG_BY_KEY = Object.fromEntries(FLAG_DEFS.map((def) => [def.key, def]));

function normalizeFlagRecord(def, raw) {
  const row = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: row.enabled === undefined ? def.defaultEnabled : asBool(row.enabled, def.defaultEnabled),
    note: clean(row.note, 300),
    updatedAt: row.updatedAt || null,
    updatedBy: clean(row.updatedBy, 160),
  };
}

function normalizeFlagDoc(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const source = doc.flags && typeof doc.flags === 'object' ? doc.flags : doc;
  const overrides = {};
  const rawOverrides = doc.overrides && typeof doc.overrides === 'object' ? doc.overrides : {};
  for (const [tenant, values] of Object.entries(rawOverrides)) {
    const slug = clean(tenant, 80).toLowerCase();
    if (!slug || !values || typeof values !== 'object') continue;
    const flags = {};
    for (const def of FLAG_DEFS) if (values[def.key] !== undefined) flags[def.key] = asBool(values[def.key]);
    if (Object.keys(flags).length) overrides[slug] = flags;
  }
  return {
    flags: Object.fromEntries(FLAG_DEFS.map((def) => [def.key, normalizeFlagRecord(def, source[def.key])])),
    overrides,
    updatedAt: doc.updatedAt || null,
    updatedBy: clean(doc.updatedBy, 160),
  };
}

function resolveFlags(doc, tenantSlug = '') {
  const slug = clean(tenantSlug, 80).toLowerCase();
  const overrides = (slug && doc.overrides[slug]) || {};
  const flags = {};
  for (const def of FLAG_DEFS) flags[def.key] = overrides[def.key] !== undefined ? overrides[def.key] : doc.flags[def.key].enabled;
  return flags;
}

async function readFlagDoc(baseStore) {
  try {
    return normalizeFlagDoc(await baseStore.get('config', 'flags'));
  } catch {
    return normalizeFlagDoc(null);
  }
}

function normalizeMaintenance(raw) {
  return sitePresence.normalizePresence(raw);
}

/* ------------------------------ provider probes ---------------------------- */

function smtpOptionsFor(record) {
  const config = record.config || {};
  const flag = String(config.secure || '').toLowerCase();
  return {
    host: clean(config.host, 300),
    port: Number(config.port) || (['true', '1', 'yes', 'on'].includes(flag) ? 465 : 587),
    secure: ['true', '1', 'yes', 'on'].includes(flag),
    user: clean(record.credentials.user, 500),
    password: String(record.credentials.password || ''),
  };
}

async function probeProvider(def, record) {
  let probe = record;
  if (def.id === 'resend' && !record.credentials.apiKey && clean(process.env.RESEND_API_KEY, 4000)) {
    probe = { ...record, credentials: { ...record.credentials, apiKey: clean(process.env.RESEND_API_KEY, 4000) } };
  }
  if (!providerConfigured(def, probe)) {
    return { success: false, message: `Add the ${def.fields.map((field) => field.label).join(', ')} first.` };
  }
  if (def.id === 'firebase') {
    return { success: true, message: 'Firebase SMS uses the server service account; no key probe is needed.' };
  }
  if (def.transport === 'smtp') {
    try {
      const result = await verifySmtp(smtpOptionsFor(probe));
      return { success: true, message: result.message };
    } catch (err) {
      return { success: false, message: `SMTP probe failed: ${err.message}` };
    }
  }
  try {
    const response = await withTimeout((signal) => {
      if (def.id === 'resend') {
        return fetch('https://api.resend.com/domains', {
          headers: { authorization: `Bearer ${probe.credentials.apiKey}`, accept: 'application/json' },
          signal,
        });
      }
      if (def.id === 'brevo') {
        return fetch('https://api.brevo.com/v3/account', {
          headers: { 'api-key': probe.credentials.apiKey, accept: 'application/json' },
          signal,
        });
      }
      if (def.id === 'sendgrid') {
        return fetch('https://api.sendgrid.com/v3/scopes', {
          headers: { authorization: `Bearer ${probe.credentials.apiKey}`, accept: 'application/json' },
          signal,
        });
      }
      if (def.id === 'postmark') {
        return fetch('https://api.postmarkapp.com/server', {
          headers: { 'x-postmark-server-token': probe.credentials.serverToken, accept: 'application/json' },
          signal,
        });
      }
      if (def.id === 'mailgun') {
        const host = /^(eu|europe)$/i.test(probe.config.region || '') ? 'api.eu.mailgun.net' : 'api.mailgun.net';
        const auth = Buffer.from(`api:${probe.credentials.apiKey}`).toString('base64');
        return fetch(`https://${host}/v3/domains`, {
          headers: { authorization: `Basic ${auth}`, accept: 'application/json' },
          signal,
        });
      }
      return fetch('https://www.fast2sms.com/dev/wallet', {
        headers: { authorization: probe.credentials.apiKey, accept: 'application/json' },
        signal,
      });
    });
    return { success: response.ok, message: `${def.name} responded HTTP ${response.status}.` };
  } catch (err) {
    return {
      success: false,
      message: err?.name === 'AbortError' ? `${def.name} did not respond in time.` : `Provider probe failed: ${err.message}`,
    };
  }
}

/* --------------------------------- routes ---------------------------------- */

function registerPhase4Routes(ctx) {
  const { app, baseStore, HttpError, asyncHandler, audit, platform, invalidateTenant, paymentProviderFor } = ctx;
  const router = require('express').Router();
  const sendSupportReply = typeof ctx.sendSupportReply === 'function' ? ctx.sendSupportReply : null;

  async function saveConfig(collection, id, doc, auditReq, action, targetType, targetId, before, meta = {}) {
    await baseStore.set(collection, id, doc);
    runtimeConfig.invalidate(collection, id);
    runtimeConfig.invalidate(collection);
    if (platform && typeof platform.invalidate === 'function') platform.invalidate();
    if (auditReq) await audit.logAudit(auditReq, action, targetType, targetId || id, before, doc, meta);
    return doc;
  }

  /* ------------------------------ gateways ------------------------------- */

  router.get(
    '/super/gateways',
    asyncHandler(async (req, res) => {
      const doc = await readGatewayDoc(baseStore);
      res.json({
        ok: true,
        gateways: GATEWAY_DEFS.map((def) => gatewayView(def, doc.gateways[def.id], doc)),
        routing: doc.routing,
        activeGatewayId: effectiveGatewayId(doc),
        updatedAt: doc.updatedAt,
        updatedBy: doc.updatedBy,
        environments: ['test', 'live'],
      });
    })
  );

  router.put(
    '/super/gateways/routing',
    asyncHandler(async (req, res) => {
      const current = await baseStore.get('config', 'gateways');
      const before = normalizeGatewayDoc(current);
      const body = req.body || {};
      const mode = body.mode === 'manual' ? 'manual' : 'auto';
      let expiresAt = null;
      if (mode === 'manual') {
        const gateway = gatewayDefinition(body.gatewayId);
        if (!gateway) throw new HttpError(400, 'Choose a gateway to route payments through.');
        if (!before.gateways[gateway.id].enabled) throw new HttpError(400, `${gateway.name} must be enabled first.`);
        const requested = body.expiresAt ? new Date(body.expiresAt) : null;
        const hours = clamp(asInt(body.hours, 24), 1, 72);
        expiresAt =
          requested && Number.isFinite(requested.getTime())
            ? requested.toISOString()
            : new Date(Date.now() + hours * 3600000).toISOString();
      }
      const next = normalizeGatewayDoc({
        ...before,
        routing: {
          mode,
          gatewayId: mode === 'manual' ? clean(body.gatewayId, 40).toLowerCase() : '',
          hours: clamp(asInt(body.hours, 24), 1, 72),
          expiresAt,
          reason: clean(body.reason, 240),
          updatedAt: nowIso(),
          updatedBy: actorEmail(req),
        },
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      });
      await saveConfig('config', 'gateways', next, req, 'gateway.routing.update', 'payments', 'gateways', before, {
        mode: next.routing.mode,
        gatewayId: next.routing.gatewayId,
      });
      res.json({ ok: true, routing: next.routing, activeGatewayId: effectiveGatewayId(next) });
    })
  );

  router.put(
    '/super/gateways/:id',
    asyncHandler(async (req, res) => {
      const def = gatewayDefinition(req.params.id);
      if (!def) throw new HttpError(404, 'Unknown payment gateway.');
      const current = await baseStore.get('config', 'gateways');
      const before = normalizeGatewayDoc(current);
      const record = { ...before.gateways[def.id], credentials: { ...before.gateways[def.id].credentials } };
      const body = req.body || {};
      if (body.enabled !== undefined) record.enabled = asBool(body.enabled);
      if (body.priority !== undefined) record.priority = clamp(asInt(body.priority, record.priority), 1, 99);
      if (body.environment !== undefined) {
        record.environment = /^(live|production)$/i.test(clean(body.environment, 20)) ? 'live' : 'test';
      }
      const incoming = body.credentials && typeof body.credentials === 'object' ? body.credentials : body;
      for (const field of def.fields) {
        const value = clean(incoming[field.key], 4000);
        if (!value || value.startsWith('•')) continue;
        record.credentials[field.key] = value;
      }
      const next = normalizeGatewayDoc({
        ...before,
        gateways: { ...before.gateways, [def.id]: record },
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      });
      await saveConfig('config', 'gateways', next, req, 'gateway.update', 'payments', def.id, before.gateways[def.id], {
        enabled: next.gateways[def.id].enabled,
        environment: next.gateways[def.id].environment,
      });
      res.json({
        ok: true,
        gateway: gatewayView(def, next.gateways[def.id], next),
        activeGatewayId: effectiveGatewayId(next),
      });
    })
  );

  router.post(
    '/super/gateways/:id/test',
    asyncHandler(async (req, res) => {
      const def = gatewayDefinition(req.params.id);
      if (!def) throw new HttpError(404, 'Unknown payment gateway.');
      const doc = await readGatewayDoc(baseStore);
      const result = await probeGateway(def, doc.gateways[def.id]);
      doc.gateways[def.id].lastTest = {
        success: result.success,
        message: result.message,
        details: result.details || null,
        at: nowIso(),
        by: actorEmail(req),
      };
      doc.updatedAt = nowIso();
      doc.updatedBy = actorEmail(req);
      await saveConfig('config', 'gateways', doc, req, 'gateway.test', 'payments', def.id, null, {
        success: result.success,
        message: result.message,
      });
      res.json({ ok: true, result: doc.gateways[def.id].lastTest });
    })
  );

  /* ------------------------------ providers ------------------------------ */

  router.get(
    '/super/providers',
    asyncHandler(async (req, res) => {
      const doc = await readProviderDoc(baseStore);
      res.json({
        ok: true,
        providers: PROVIDER_DEFS.map((def) => providerView(def, doc.providers[def.id], doc)),
        active: doc.active,
        updatedAt: doc.updatedAt,
        updatedBy: doc.updatedBy,
      });
    })
  );

  router.put(
    '/super/providers/active',
    asyncHandler(async (req, res) => {
      const current = await baseStore.get('config', 'providers');
      const before = normalizeProviderDoc(current);
      const channel = clean(req.body?.channel, 20).toLowerCase();
      const def = PROVIDER_DEFS.find((row) => row.id === clean(req.body?.id, 40).toLowerCase());
      if (!def || def.channel !== channel) throw new HttpError(400, 'Choose a provider for this delivery channel.');
      if (
        !before.providers[def.id].enabled ||
        (!providerConfigured(def, before.providers[def.id]) && !providerEnvironmentConfigured(def))
      ) {
        throw new HttpError(400, `Enable ${def.name} and save its credentials first.`);
      }
      const next = normalizeProviderDoc({
        ...before,
        active: { ...before.active, [channel]: def.id },
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      });
      await saveConfig('config', 'providers', next, req, 'provider.active.update', 'providers', def.id, before.active, {
        channel,
        providerId: def.id,
      });
      res.json({ ok: true, active: next.active });
    })
  );

  router.put(
    '/super/providers/:id',
    asyncHandler(async (req, res) => {
      const def = providerDefinition(req.params.id);
      if (!def) throw new HttpError(404, 'Unknown provider.');
      const current = await baseStore.get('config', 'providers');
      const before = normalizeProviderDoc(current);
      const record = { ...before.providers[def.id], credentials: { ...before.providers[def.id].credentials } };
      const body = req.body || {};
      if (body.enabled !== undefined) record.enabled = asBool(body.enabled);
      const incoming = body.credentials && typeof body.credentials === 'object' ? body.credentials : body;
      for (const field of def.fields) {
        const value = clean(incoming[field.key], 4000);
        if (value === '__clear' && field.optional) {
          record.credentials[field.key] = '';
          continue;
        }
        if (!value || value.startsWith('•')) continue;
        record.credentials[field.key] = value;
      }
      // Sender addresses / sender IDs live in `config`, not credentials, so they
      // are saved separately from the masked secret fields.
      record.config = { ...record.config };
      const configSource = body.config && typeof body.config === 'object' ? body.config : body;
      for (const field of def.configFields) {
        const value = clean(configSource[field.key], 240);
        if (value === '__clear') {
          record.config[field.key] = '';
          continue;
        }
        if (value) record.config[field.key] = value;
      }
      const next = normalizeProviderDoc({
        ...before,
        providers: { ...before.providers, [def.id]: record },
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      });
      await saveConfig('config', 'providers', next, req, 'provider.update', 'providers', def.id, before.providers[def.id], {
        enabled: next.providers[def.id].enabled,
      });
      res.json({ ok: true, provider: providerView(def, next.providers[def.id], next) });
    })
  );

  router.post(
    '/super/providers/:id/test',
    asyncHandler(async (req, res) => {
      const def = providerDefinition(req.params.id);
      if (!def) throw new HttpError(404, 'Unknown provider.');
      const doc = await readProviderDoc(baseStore);
      const result = await probeProvider(def, doc.providers[def.id]);
      doc.providers[def.id].lastTest = {
        success: result.success,
        message: result.message,
        at: nowIso(),
        by: actorEmail(req),
      };
      doc.updatedAt = nowIso();
      doc.updatedBy = actorEmail(req);
      await saveConfig('config', 'providers', doc, req, 'provider.test', 'providers', def.id, null, {
        success: result.success,
        message: result.message,
      });
      res.json({ ok: true, result: doc.providers[def.id].lastTest });
    })
  );

  /* ------------------------------- content ------------------------------- */

  router.get(
    '/super/content',
    asyncHandler(async (req, res) => {
      const doc = await readContentDoc(baseStore);
      res.json({
        ok: true,
        pages: doc.pages,
        navigation: doc.navigation,
        updatedAt: doc.updatedAt,
        updatedBy: doc.updatedBy,
      });
    })
  );

  router.post(
    '/super/content',
    asyncHandler(async (req, res) => {
      const body = req.body || {};
      const slug = contentSlug(body.slug || body.label || body.heading, '');
      if (!slug) throw new HttpError(400, 'Give the page a URL slug (letters, numbers and dashes).');
      if (CONTENT_RESERVED_SLUGS.has(slug)) throw new HttpError(409, 'That slug is reserved for a platform page.');
      const current = await baseStore.get('config', 'content');
      const before = normalizeContentDoc(current);
      if (findContentKey(before, slug)) throw new HttpError(409, 'A page with that slug already exists.');
      const next = normalizeContentDoc({
        ...before,
        pages: {
          ...before.pages,
          [slug]: normalizeContentPage(slug, {
            ...body,
            slug,
            kind: 'page',
            label: clean(body.label || body.heading, 80) || contentLabelForSlug(slug),
          }),
        },
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      });
      await saveConfig('config', 'content', next, req, 'content.create', 'content', slug, null, next.pages[slug]);
      res.status(201).json({ ok: true, page: next.pages[slug], updatedAt: next.updatedAt });
    })
  );

  router.put(
    '/super/content/:page',
    asyncHandler(async (req, res) => {
      const requested = clean(req.params.page, 80).toLowerCase();
      const current = await baseStore.get('config', 'content');
      const before = normalizeContentDoc(current);
      const key = findContentKey(before, requested);
      if (!key) throw new HttpError(404, 'Unknown content page.');
      const body = req.body || {};
      const custom = !CONTENT_PAGES.includes(key);
      const target = custom ? contentSlug(body.slug || key, key) : key;
      if (custom && target !== key) {
        if (CONTENT_RESERVED_SLUGS.has(target)) throw new HttpError(409, 'That slug is reserved for a platform page.');
        if (findContentKey(before, target)) throw new HttpError(409, 'A page with that slug already exists.');
      }
      const pages = { ...before.pages };
      if (custom && target !== key) delete pages[key];
      pages[target] = normalizeContentPage(target, { ...before.pages[key], ...body, slug: target });
      const next = normalizeContentDoc({
        ...before,
        pages,
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      });
      await saveConfig('config', 'content', next, req, 'content.update', 'content', target, before.pages[key], next.pages[target]);
      res.json({ ok: true, page: next.pages[target], updatedAt: next.updatedAt });
    })
  );

  router.delete(
    '/super/content/:page',
    asyncHandler(async (req, res) => {
      const requested = clean(req.params.page, 80).toLowerCase();
      const current = await baseStore.get('config', 'content');
      const before = normalizeContentDoc(current);
      const key = findContentKey(before, requested);
      if (!key) throw new HttpError(404, 'Unknown content page.');
      if (CONTENT_PAGES.includes(key)) {
        throw new HttpError(400, 'Built-in legal pages can be hidden with “Placement: hidden” instead of deleted.');
      }
      const pages = { ...before.pages };
      delete pages[key];
      const next = normalizeContentDoc({
        ...before,
        pages,
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      });
      await saveConfig('config', 'content', next, req, 'content.delete', 'content', key, before.pages[key], null);
      res.json({ ok: true, deleted: key });
    })
  );

  router.post(
    '/super/content/:page/reset',
    asyncHandler(async (req, res) => {
      const requested = clean(req.params.page, 80).toLowerCase();
      const current = await baseStore.get('config', 'content');
      const before = normalizeContentDoc(current);
      const key = findContentKey(before, requested);
      if (!key) throw new HttpError(404, 'Unknown content page.');
      if (!CONTENT_PAGES.includes(key)) {
        throw new HttpError(400, 'This page was created by your team; edit it or delete it instead.');
      }
      const defaults = defaultContent()[key] || {};
      const next = normalizeContentDoc({
        ...before,
        pages: { ...before.pages, [key]: { ...defaults, ...normalizeContentMeta(key, before.pages[key]) } },
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      });
      await saveConfig('config', 'content', next, req, 'content.reset', 'content', key, before.pages[key], next.pages[key]);
      res.json({ ok: true, page: next.pages[key] });
    })
  );

  router.get(
    '/content',
    asyncHandler(async (req, res) => {
      const doc = await readContentDoc(baseStore);
      const page = clean(req.query.page, 80).toLowerCase();
      const publicPages = publicContentPages(doc);
      res.setHeader('Cache-Control', 'public, max-age=60');
      if (page) {
        const key = findContentKey({ pages: publicPages }, page);
        if (!key) throw new HttpError(404, 'Unknown content page.');
        return res.json({
          ok: true,
          page: publicPages[key],
          navigation: contentNavigation(publicPages),
          updatedAt: doc.updatedAt,
        });
      }
      res.json({
        ok: true,
        pages: publicPages,
        navigation: contentNavigation(publicPages),
        updatedAt: doc.updatedAt,
      });
    })
  );

  /* ------------------------------ ai settings ---------------------------- */

  async function readAiConfig() {
    const raw = (await baseStore.get('config', 'platform')) || {};
    return { raw, ai: normalizeAiSettings(raw.ai), view: aiSettingsView(raw.ai) };
  }

  router.get(
    '/super/ai-settings',
    asyncHandler(async (req, res) => {
      const { raw, view } = await readAiConfig();
      res.json({
        ok: true,
        ai: view,
        providers: AI_PROVIDER_IDS.map((id) => ({ id, label: AI_PROVIDER_DEFS[id].label, envVar: AI_PROVIDER_DEFS[id].envKey })),
        updatedAt: raw.updatedAt || null,
        updatedBy: raw.updatedBy || '',
      });
    })
  );

  router.put(
    '/super/ai-settings',
    asyncHandler(async (req, res) => {
      const body = req.body || {};
      const currentRaw = (await baseStore.get('config', 'platform')) || {};
      const before = normalizeAiSettings(currentRaw.ai);
      const incoming = body.providers && typeof body.providers === 'object' ? body.providers : {};

      const providers = {};
      for (const id of AI_PROVIDER_IDS) {
        const existing = before.providers[id];
        const next = incoming[id] && typeof incoming[id] === 'object' ? incoming[id] : {};
        const apiKey = clean(next.apiKey, 400);
        providers[id] = {
          // A blank field means "keep the key that is already saved".
          apiKey: apiKey || existing.apiKey,
          model: next.model !== undefined ? clean(next.model, 80) : existing.model,
          imageModel:
            next.imageModel !== undefined ? clean(next.imageModel, 80) : existing.imageModel,
          enabled: next.enabled !== undefined ? asBool(next.enabled) : existing.enabled,
        };
      }

      const merged = normalizeAiSettings({
        enabled: body.enabled !== undefined ? asBool(body.enabled) : before.enabled,
        activeProvider: body.activeProvider !== undefined ? body.activeProvider : before.activeProvider,
        activeImageProvider:
          body.activeImageProvider !== undefined ? body.activeImageProvider : before.activeImageProvider,
        costToParent: body.costToParent !== undefined ? body.costToParent : before.costToParent,
        providers,
      });
      if (!merged.providers[merged.activeProvider].enabled) {
        throw new HttpError(400, `${AI_PROVIDER_DEFS[merged.activeProvider].label} must stay enabled while it is the active provider.`);
      }

      const now = nowIso();
      const nextPlatform = {
        ...currentRaw,
        ai: merged,
        updatedAt: now,
        updatedBy: actorEmail(req),
      };
      await saveConfig('config', 'platform', nextPlatform, req, 'ai_settings.update', 'platform', 'ai', currentRaw.ai || null, {
        enabled: merged.enabled,
        activeProvider: merged.activeProvider,
        costToParent: merged.costToParent,
      });

      // Keep the public feature flag in step with the AI master switch.
      try {
        const flagRaw = await baseStore.get('config', 'flags');
        const flags = normalizeFlagDoc(flagRaw);
        flags.flags.aiThemeGenerator = {
          ...flags.flags.aiThemeGenerator,
          enabled: merged.enabled,
          updatedAt: now,
          updatedBy: actorEmail(req),
        };
        flags.updatedAt = now;
        flags.updatedBy = actorEmail(req);
        await baseStore.set('config', 'flags', flags);
        runtimeConfig.invalidate('config', 'flags');
        await audit.logAudit(req, 'flags.update', 'flag', 'aiThemeGenerator', flagRaw, flags, {
          source: 'ai_settings.update',
        });
      } catch (err) {
        console.warn(`[ai] could not sync the aiThemeGenerator flag: ${err.message}`);
      }

      res.json({ ok: true, ai: aiSettingsView(nextPlatform.ai), updatedAt: now, updatedBy: actorEmail(req) });
    })
  );

  router.post(
    '/super/ai-settings/reveal',
    asyncHandler(async (req, res) => {
      const provider = clean(req.body && req.body.provider, 40).toLowerCase();
      if (!AI_PROVIDER_IDS.includes(provider)) throw new HttpError(400, 'Unknown AI provider.');
      const { ai } = await readAiConfig();
      const key = resolveApiKey(ai, provider);
      if (!key) throw new HttpError(404, `${AI_PROVIDER_DEFS[provider].label} has no API key saved.`);
      await audit.logAudit(
        req,
        'ai_settings.reveal',
        'platform',
        'ai',
        null,
        { provider, source: ai.providers[provider].apiKey ? 'config' : 'env' },
        { provider }
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, provider, apiKey: key });
    })
  );

  router.post(
    '/super/ai-themes/test',
    asyncHandler(async (req, res) => {
      const { ai } = await readAiConfig();
      const provider = clean(req.body && req.body.provider, 40).toLowerCase() || ai.activeProvider;
      const prompt =
        clean(req.body && req.body.prompt, 400) ||
        'A playful underwater mermaid party with teal water, coral and bubbles.';
      try {
        const generated = await generateTheme({ prompt, provider, settings: ai });
        const css = compileTheme(generated.theme);
        res.json({
          ok: true,
          theme: generated.theme,
          css,
          cssBytes: Buffer.byteLength(css),
          provider: generated.provider,
          model: generated.model,
          mock: generated.mock,
          attempts: generated.attempts,
        });
      } catch (err) {
        if (err instanceof AiThemeError) throw new HttpError(err.status, err.message, err.details);
        throw err;
      }
    })
  );

  /* --------------------------- ai element catalogue ---------------------- */

  async function readAiElementConfig() {
    const raw = (await baseStore.get('config', 'platform')) || {};
    const stored = raw.aiElements && typeof raw.aiElements === 'object' ? raw.aiElements : {};
    const definitions =
      stored.definitions && typeof stored.definitions === 'object' ? { ...stored.definitions } : {};
    const deleted = Array.isArray(stored.deleted) ? stored.deleted.slice(0, 200) : [];
    // Super Admin must still see a disabled element so it can be switched back
    // on; deleted built-ins remain recoverable through the PUT route.
    const catalogue = elementCatalogue(stored, { includeDisabled: true });
    return { raw, stored, definitions, deleted, catalogue };
  }

  async function saveAiElementConfig(req, before, stored, action, targetId, meta = {}) {
    const nextPlatform = {
      ...before.raw,
      aiElements: stored,
      updatedAt: nowIso(),
      updatedBy: actorEmail(req),
    };
    return saveConfig(
      'config',
      'platform',
      nextPlatform,
      req,
      action,
      'ai_element',
      targetId,
      before.stored,
      meta
    );
  }

  router.get(
    '/super/ai-elements',
    asyncHandler(async (req, res) => {
      const config = await readAiElementConfig();
      let elementRows = [];
      let themeRows = [];
      try {
        elementRows = await baseStore.list('aiElements');
      } catch {
        elementRows = [];
      }
      try {
        themeRows = await baseStore.list('aiThemes');
      } catch {
        themeRows = [];
      }
      const tenants = await baseStore.list('tenants').catch(() => []);
      const nameFor = (slug) => {
        const row = tenants.find((tenant) => clean(tenant.slug, 80) === slug);
        return clean(row && ((row.childName || (row.child && row.child.name) || row.name) || slug), 80) || slug;
      };
      const byElement = {};
      const byTenant = {};
      const add = (row, kind) => {
        const slug = clean(row.tenantSlug, 80) || 'unknown';
        const elementId = clean(row.elementId, 40) || (kind === 'theme' ? 'theme' : 'custom');
        const tokens = Math.max(0, Number(row.tokensUsed) || 0);
        byElement[elementId] = byElement[elementId] || { id: elementId, requests: 0, tokens: 0, images: 0 };
        byElement[elementId].requests += 1;
        byElement[elementId].tokens += tokens;
        if (row.imageUrl || elementId === 'image') byElement[elementId].images += 1;
        const tenant = tenants.find((item) => clean(item.slug, 80) === slug) || {};
        byTenant[slug] = byTenant[slug] || {
          slug,
          name: nameFor(slug),
          planId: clean(tenant.planId, 40),
          requests: 0,
          tokens: 0,
          images: 0,
        };
        byTenant[slug].requests += 1;
        byTenant[slug].tokens += tokens;
        if (row.imageUrl || elementId === 'image') byTenant[slug].images += 1;
      };
      elementRows.forEach((row) => add(row, 'element'));
      themeRows.forEach((row) => add(row, 'theme'));

      res.json({
        ok: true,
        elements: config.catalogue.map((row) => ({
          ...row,
          usage: byElement[row.id] || { requests: 0, tokens: 0, images: 0 },
        })),
        deleted: config.deleted,
        usage: {
          requests: elementRows.length + themeRows.length,
          tokens: [...elementRows, ...themeRows].reduce(
            (sum, row) => sum + Math.max(0, Number(row.tokensUsed) || 0),
            0
          ),
          images: [...elementRows, ...themeRows].filter((row) => row.imageUrl || row.elementId === 'image')
            .length,
          byElement: Object.values(byElement).sort((a, b) => b.requests - a.requests),
          byTenant: Object.values(byTenant).sort((a, b) => b.tokens - a.tokens),
        },
        builtinCount: AI_ELEMENTS.length,
        updatedAt: config.raw.updatedAt || null,
        updatedBy: config.raw.updatedBy || '',
      });
    })
  );

  router.post(
    '/super/ai-elements',
    asyncHandler(async (req, res) => {
      const before = await readAiElementConfig();
      const body = req.body || {};
      const id = clean(body.id, 40).toLowerCase();
      if (!ELEMENT_ID_RE.test(id)) {
        throw new HttpError(400, 'Element id must start with a letter and use 2-40 lowercase characters.');
      }
      if (AI_ELEMENT_BY_ID[id] || before.catalogue.some((row) => row.id === id)) {
        throw new HttpError(409, 'An AI element with that id already exists.');
      }
      const definition = normalizeElementDefinition(body, id, {
        custom: true,
        builtin: false,
        name: id.replace(/[-_]/g, ' '),
        icon: '✨',
        tagline: 'A custom AI element',
        outputLabel: 'AI element',
        dailyLimit: 8,
        fields: [],
        outputKind: body.outputKind || 'text',
      });
      if (!definition.name) throw new HttpError(400, 'Give the AI element a name.');
      const definitions = {
        ...before.definitions,
        [id]: { ...definition, createdAt: nowIso(), updatedAt: nowIso() },
      };
      const deleted = before.deleted.filter((row) => row !== id);
      await saveAiElementConfig(req, before, { definitions, deleted }, 'ai_element.create', id, {
        name: definition.name,
      });
      res.status(201).json({ ok: true, element: definition });
    })
  );

  router.put(
    '/super/ai-elements/:id',
    asyncHandler(async (req, res) => {
      const before = await readAiElementConfig();
      const id = clean(req.params.id, 40).toLowerCase();
      const existing = before.catalogue.find((row) => row.id === id) || AI_ELEMENT_BY_ID[id] || null;
      if (!existing) throw new HttpError(404, 'AI element not found.');
      const body = req.body || {};
      if (body.id !== undefined && clean(body.id, 40).toLowerCase() !== id) {
        throw new HttpError(400, 'An AI element id cannot be changed.');
      }
      const definition = normalizeElementDefinition(
        { ...existing, ...body },
        id,
        { ...existing, builtin: Boolean(AI_ELEMENT_BY_ID[id]), custom: !AI_ELEMENT_BY_ID[id] }
      );
      const definitions = {
        ...before.definitions,
        [id]: {
          ...definition,
          createdAt: (before.definitions[id] && before.definitions[id].createdAt) || nowIso(),
          updatedAt: nowIso(),
        },
      };
      const deleted = before.deleted.filter((row) => row !== id);
      await saveAiElementConfig(req, before, { definitions, deleted }, 'ai_element.update', id, {
        name: definition.name,
        enabled: definition.enabled,
      });
      res.json({ ok: true, element: definition });
    })
  );

  router.delete(
    '/super/ai-elements/:id',
    asyncHandler(async (req, res) => {
      const before = await readAiElementConfig();
      const id = clean(req.params.id, 40).toLowerCase();
      const existing = before.catalogue.find((row) => row.id === id) || AI_ELEMENT_BY_ID[id] || null;
      if (!existing) throw new HttpError(404, 'AI element not found.');
      const definitions = { ...before.definitions };
      delete definitions[id];
      const deleted = AI_ELEMENT_BY_ID[id]
        ? [...new Set([...before.deleted, id])]
        : before.deleted.filter((row) => row !== id);
      await saveAiElementConfig(req, before, { definitions, deleted }, 'ai_element.delete', id, {
        name: existing.name,
        builtin: Boolean(AI_ELEMENT_BY_ID[id]),
      });
      res.json({ ok: true, deleted: id });
    })
  );

  /* ------------------------------ ai themes ------------------------------ */

  async function aiThemeDoc() {
    const rows = await baseStore.list('aiThemes');
    return {
      rows: sortNewest(rows.map((raw) => ensureAiThemeCss(normalizeAiTheme(raw)))).filter((row) => row.id),
    };
  }

  router.get(
    '/super/ai-themes',
    asyncHandler(async (req, res) => {
      const { rows } = await aiThemeDoc();
      const status = clean(req.query.status, 20).toLowerCase();
      const filtered = status && status !== 'all' ? rows.filter((row) => row.status === status) : rows;
      const counts = rows.reduce(
        (acc, row) => {
          acc.all += 1;
          acc[row.status] = (acc[row.status] || 0) + 1;
          return acc;
        },
        { all: 0, pending: 0, approved: 0, rejected: 0 }
      );
      const tenants = (await baseStore.list('tenants')).map((tenant) => ({
        slug: clean(tenant.slug, 80),
        name: clean(tenant.childName || tenant.name || tenant.slug, 80),
      }));
      res.json({ ok: true, themes: filtered, counts, tenants });
    })
  );

  router.post(
    '/super/ai-themes',
    asyncHandler(async (req, res) => {
      const id = `aitheme_${crypto.randomBytes(6).toString('hex')}`;
      const theme = ensureAiThemeCss(
        normalizeAiTheme({
          ...(req.body || {}),
          id,
          status: 'pending',
          approvedThemeId: '',
          createdAt: nowIso(),
          updatedAt: nowIso(),
        })
      );
      if (!theme.name || theme.name === 'Untitled theme') throw new HttpError(400, 'Give the submitted theme a name.');
      await baseStore.set('aiThemes', id, theme);
      await audit.logAudit(req, 'ai_theme.create', 'ai_theme', id, null, theme, {});
      res.status(201).json({ ok: true, theme });
    })
  );

  router.put(
    '/super/ai-themes/:id',
    asyncHandler(async (req, res) => {
      const id = clean(req.params.id, 80);
      const before = await baseStore.get('aiThemes', id);
      if (!before) throw new HttpError(404, 'Submitted theme not found.');
      const body = req.body || {};
      const merged = ensureAiThemeCss(
        normalizeAiTheme({
          ...normalizeAiTheme(before),
          ...body,
          id,
          status: body.status ? normalizeAiTheme(body).status : normalizeAiTheme(before).status,
          updatedAt: nowIso(),
        })
      );
      await baseStore.set('aiThemes', id, merged);
      await audit.logAudit(req, 'ai_theme.update', 'ai_theme', id, before, merged, {});
      res.json({ ok: true, theme: merged });
    })
  );

  async function refundAiThemePayment(req, payment, reason) {
    if (!payment || !payment.orderId) return { ok: false, skipped: true, reason: 'No AI theme charge to refund.' };
    if (payment.status !== 'paid') return { ok: false, skipped: true, reason: `The charge is ${payment.status || 'not paid'}.` };
    if (payment.refundedAt) {
      return { ok: true, skipped: true, amount: payment.refundAmount || payment.amount, refundedAt: payment.refundedAt };
    }

    const refundId = `rf_ai_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    let providerResult = null;
    if (payment.provider !== 'mock' && typeof paymentProviderFor === 'function') {
      try {
        const provider = await paymentProviderFor();
        if (provider && !provider.usingMock) {
          providerResult = await provider.refundOrder({
            orderId: payment.orderId,
            refundId,
            amount: payment.amount,
            note: reason,
          });
        }
      } catch (err) {
        return { ok: false, amount: payment.amount, error: err.message };
      }
    }

    const now = nowIso();
    await baseStore
      .update('payments', payment.orderId, {
        status: 'refunded',
        refundedAt: now,
        refundAmount: payment.amount,
        refundReason: reason,
        refundId: providerResult ? providerResult.refundId : refundId,
        refundStatus: providerResult ? providerResult.status : 'MOCK_PROCESSED',
        updatedAt: now,
      })
      .catch((err) => console.warn(`[ai] could not mark payment ${payment.orderId} refunded: ${err.message}`));

    return {
      ok: true,
      amount: payment.amount,
      refundId: providerResult ? providerResult.refundId : refundId,
      status: providerResult ? providerResult.status : 'MOCK_PROCESSED',
      refundedAt: now,
    };
  }

  async function emailAiThemeResult(tenantSlug, theme, outcome, extra = {}) {
    const slug = clean(tenantSlug, 80);
    if (!slug) return 'missing';
    let tenant = null;
    try {
      tenant = await baseStore.get('tenants', slug);
    } catch {
      tenant = null;
    }
    const to = tenant && tenant.parent && tenant.parent.email;
    if (!to) return 'missing';
    const base = clean(process.env.PUBLIC_URL, 300).replace(/\/+$/, '');
    const siteUrl = base ? `${base}/${slug}` : `/${slug}`;
    try {
      const sent =
        outcome === 'approved'
          ? await email.sendAiThemeApproved({
              to,
              parentName: tenant.parent.name,
              childName: tenant.child && tenant.child.name,
              themeName: theme.name,
              siteUrl,
            })
          : await email.sendAiThemeRejected({
              to,
              parentName: tenant.parent.name,
              childName: tenant.child && tenant.child.name,
              themeName: theme.name,
              reason: extra.reason,
              refundAmount: extra.refundAmount,
              siteUrl,
            });
      return sent && sent.ok ? 'sent' : sent && sent.skipped ? 'skipped' : 'failed';
    } catch (err) {
      console.warn(`[email] AI theme ${outcome} email failed for ${slug}: ${err.message}`);
      return 'failed';
    }
  }

  router.post(
    '/super/ai-themes/:id/approve',
    asyncHandler(async (req, res) => {
      const id = clean(req.params.id, 80);
      const before = await baseStore.get('aiThemes', id);
      if (!before) throw new HttpError(404, 'Submitted theme not found.');
      const current = normalizeAiTheme(before);
      const body = req.body || {};

      let compiledTheme = null;
      let css = current.css;
      if (current.generatedTheme) {
        const validated = normalizeTheme(current.generatedTheme);
        if (!validated.ok) {
          throw new HttpError(400, `The generated theme is invalid: ${validated.errors.join(' ')}`);
        }
        compiledTheme = validated.theme;
        css = compileTheme(compiledTheme);
      }
      const cssError = cssSafetyError(css);
      if (cssError) throw new HttpError(400, cssError);

      let slug = slugify(body.slug || current.slug || current.name);
      if (compiledTheme && !slug.startsWith('ai-')) slug = `ai-${slug}`.slice(0, 64);
      const claimedByAnother = (await aiThemeDoc()).rows.find(
        (row) => row.id !== id && row.approvedThemeId === slug
      );
      if (claimedByAnother) slug = `${slug}-${id.slice(-4)}`;
      const file = path.join(THEMES_DIR, `${slug}.css`);
      if (fs.existsSync(file) && current.approvedThemeId !== slug) slug = `${slug}-${id.slice(-4)}`;

      try {
        fs.mkdirSync(THEMES_DIR, { recursive: true });
        fs.writeFileSync(path.join(THEMES_DIR, `${slug}.css`), css);
      } catch (err) {
        throw new HttpError(500, `Could not write the theme stylesheet: ${err.message}`);
      }

      const now = nowIso();
      const platformDoc = (await baseStore.get('config', 'platform')) || {};
      const themes = platformDoc.themes && typeof platformDoc.themes === 'object' ? platformDoc.themes : {};
      themes[slug] = {
        name: clean(body.name || current.name, 80),
        status: 'published',
        tier: body.tier === 'free' ? 'free' : 'premium',
        tags: compiledTheme ? ['ai', 'custom', 'generated'] : ['ai', 'custom'],
        source: compiledTheme ? 'ai' : 'manual',
        tenantSlug: clean(body.tenantSlug || current.tenantSlug, 80),
        colors: compiledTheme ? compiledTheme.colors : current.palette,
        fonts: compiledTheme ? compiledTheme.fonts : undefined,
        decorations: compiledTheme ? compiledTheme.decorations : undefined,
        backgrounds: compiledTheme ? compiledTheme.backgrounds : undefined,
        animations: compiledTheme ? compiledTheme.animations : undefined,
        borderRadius: compiledTheme ? compiledTheme.borderRadius : undefined,
        buttonStyle: compiledTheme ? compiledTheme.buttonStyle : undefined,
        updatedAt: now,
      };
      const nextPlatform = {
        ...platformDoc,
        themes,
        updatedAt: now,
        updatedBy: actorEmail(req),
      };
      await saveConfig('config', 'platform', nextPlatform, req, 'ai_theme.approve', 'ai_theme', id, null, {
        slug,
        name: current.name,
      });

      // Point the tenant at the freshly compiled stylesheet immediately.
      const tenantSlug = clean(body.tenantSlug || current.tenantSlug, 80);
      if (tenantSlug) {
        try {
          const tenant = await baseStore.get('tenants', tenantSlug);
          if (tenant) {
            await baseStore.set('tenants', tenantSlug, {
              ...tenant,
              theme: slug,
              aiThemeId: id,
              updatedAt: now,
            });
            if (typeof invalidateTenant === 'function') invalidateTenant(tenantSlug);
          }
        } catch (err) {
          console.warn(`[ai] could not apply theme ${slug} to ${tenantSlug}: ${err.message}`);
        }
      }

      const approved = normalizeAiTheme({
        ...current,
        name: compiledTheme ? compiledTheme.name : current.name,
        description: compiledTheme ? compiledTheme.description : current.description,
        css,
        cssBytes: Buffer.byteLength(css),
        palette: compiledTheme
          ? {
              primary: compiledTheme.colors.primary,
              secondary: compiledTheme.colors.secondary,
              background: compiledTheme.colors.background,
              text: compiledTheme.colors.text,
            }
          : current.palette,
        status: 'approved',
        approvedThemeId: slug,
        reviewedBy: actorEmail(req),
        reviewedAt: now,
        approvedAt: now,
        reviewNote: cleanMultiline(body.note, 1000),
        updatedAt: now,
      });
      await baseStore.set('aiThemes', id, approved);
      await audit.logAudit(req, 'ai_theme.approve', 'ai_theme', id, before, approved, { slug });
      const emailStatus = await emailAiThemeResult(tenantSlug, approved, 'approved');
      res.json({ ok: true, theme: approved, slug, tenantSlug, emailStatus });
    })
  );

  router.post(
    '/super/ai-themes/:id/reject',
    asyncHandler(async (req, res) => {
      const id = clean(req.params.id, 80);
      const before = await baseStore.get('aiThemes', id);
      if (!before) throw new HttpError(404, 'Submitted theme not found.');
      const current = normalizeAiTheme(before);
      const reason = cleanMultiline(req.body && req.body.note, 1000) || 'Rejected without a note.';

      const refund = await refundAiThemePayment(req, current.payment, reason);
      const now = nowIso();
      const rejected = normalizeAiTheme({
        ...current,
        status: 'rejected',
        reviewedBy: actorEmail(req),
        reviewedAt: now,
        reviewNote: reason,
        payment: current.payment
          ? {
              ...current.payment,
              status: refund.ok ? 'refunded' : current.payment.status,
              refundedAt: refund.refundedAt || current.payment.refundedAt,
              refundAmount: refund.amount !== undefined ? refund.amount : current.payment.refundAmount,
              refundStatus: refund.status || current.payment.refundStatus,
            }
          : null,
        updatedAt: now,
      });
      await baseStore.set('aiThemes', id, rejected);
      await audit.logAudit(req, 'ai_theme.reject', 'ai_theme', id, before, rejected, {
        refund: refund.ok ? { amount: refund.amount, refundId: refund.refundId } : { error: refund.error || refund.reason },
      });
      const emailStatus = await emailAiThemeResult(current.tenantSlug, rejected, 'rejected', {
        reason,
        refundAmount: refund.ok ? refund.amount : 0,
      });
      res.json({ ok: true, theme: rejected, refund, emailStatus });
    })
  );

  /* ----------------------------- feature flags ---------------------------- */

  router.get(
    '/super/flags',
    asyncHandler(async (req, res) => {
      const doc = await readFlagDoc(baseStore);
      const tenants = (await baseStore.list('tenants')).map((tenant) => ({
        slug: clean(tenant.slug, 80),
        name: clean(tenant.childName || tenant.name || tenant.slug, 80),
      }));
      res.json({
        ok: true,
        flags: FLAG_DEFS.map((def) => ({ ...def, ...doc.flags[def.key], key: def.key })),
        overrides: doc.overrides,
        tenants,
        updatedAt: doc.updatedAt,
        updatedBy: doc.updatedBy,
      });
    })
  );

  router.put(
    '/super/flags/overrides/:tenant',
    asyncHandler(async (req, res) => {
      const tenant = slugify(req.params.tenant, '');
      if (!tenant) throw new HttpError(400, 'Choose a tenant.');
      const current = await baseStore.get('config', 'flags');
      const before = normalizeFlagDoc(current);
      const incoming = req.body?.flags && typeof req.body.flags === 'object' ? req.body.flags : req.body || {};
      const flags = {};
      for (const def of FLAG_DEFS) {
        if (incoming[def.key] === undefined || incoming[def.key] === null || incoming[def.key] === 'inherit') continue;
        flags[def.key] = asBool(incoming[def.key]);
      }
      const overrides = { ...before.overrides };
      if (Object.keys(flags).length) overrides[tenant] = flags;
      else delete overrides[tenant];
      const next = normalizeFlagDoc({
        ...before,
        overrides,
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      });
      await saveConfig('config', 'flags', next, req, 'flags.override.update', 'flags', tenant, before.overrides[tenant] || null, next.overrides[tenant] || null, {});
      res.json({ ok: true, tenant, flags: next.overrides[tenant] || null, overrides: next.overrides });
    })
  );

  router.delete(
    '/super/flags/overrides/:tenant',
    asyncHandler(async (req, res) => {
      const tenant = slugify(req.params.tenant, '');
      const current = await baseStore.get('config', 'flags');
      const before = normalizeFlagDoc(current);
      const overrides = { ...before.overrides };
      delete overrides[tenant];
      const next = normalizeFlagDoc({ ...before, overrides, updatedAt: nowIso(), updatedBy: actorEmail(req) });
      await saveConfig('config', 'flags', next, req, 'flags.override.delete', 'flags', tenant, before.overrides[tenant] || null, null, {});
      res.json({ ok: true, overrides: next.overrides });
    })
  );

  router.put(
    '/super/flags/:key',
    asyncHandler(async (req, res) => {
      const key = clean(req.params.key, 60);
      const def = FLAG_BY_KEY[key];
      if (!def) throw new HttpError(404, 'Unknown feature flag.');
      const current = await baseStore.get('config', 'flags');
      const before = normalizeFlagDoc(current);
      const record = normalizeFlagRecord(def, {
        ...before.flags[key],
        enabled: req.body?.enabled === undefined ? before.flags[key].enabled : asBool(req.body.enabled),
        note: req.body?.note === undefined ? before.flags[key].note : req.body.note,
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      });
      const next = normalizeFlagDoc({
        ...before,
        flags: { ...before.flags, [key]: record },
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      });
      await saveConfig('config', 'flags', next, req, 'flags.update', 'flags', key, before.flags[key], record, {
        enabled: record.enabled,
      });

      // The AI master switch lives in config/platform.ai; keep it in step when
      // the same flag is toggled from the Feature flags section.
      if (key === 'aiThemeGenerator') {
        try {
          const platformDoc = (await baseStore.get('config', 'platform')) || {};
          const ai = normalizeAiSettings(platformDoc.ai);
          const nextPlatform = {
            ...platformDoc,
            ai: { ...ai, enabled: record.enabled },
            updatedAt: nowIso(),
            updatedBy: actorEmail(req),
          };
          await saveConfig('config', 'platform', nextPlatform, req, 'ai_settings.sync', 'platform', 'ai', platformDoc.ai || null, {
            enabled: record.enabled,
            source: 'feature_flag',
          });
        } catch (err) {
          console.warn(`[ai] could not sync the aiThemeGenerator flag to platform.ai: ${err.message}`);
        }
      }

      res.json({ ok: true, flag: { ...def, ...record, key } });
    })
  );

  router.get(
    '/flags',
    asyncHandler(async (req, res) => {
      const doc = await readFlagDoc(baseStore);
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.json({ ok: true, flags: resolveFlags(doc, req.query.tenant), updatedAt: doc.updatedAt });
    })
  );

  /* ----------------------------- site presence --------------------------- */

  const PAGE_WRITE_HREFS = ['primaryCtaHref', 'secondaryCtaHref'];
  const SAFE_WRITE_HREF_RE = /^(https?:\/\/|\/|mailto:|tel:)/i;
  const HEX_WRITE_RE = /^#[0-9a-f]{6}$/i;

  function pageWrite(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new HttpError(400, 'Send the holding page copy as an object.');
    }
    if (raw.title !== undefined && !clean(raw.title, 140)) {
      throw new HttpError(400, 'The holding page needs a headline.');
    }
    if (clean(raw.countdownAt, 40) && !Number.isFinite(Date.parse(raw.countdownAt))) {
      throw new HttpError(400, 'The countdown date is not a valid date and time.');
    }
    for (const key of PAGE_WRITE_HREFS) {
      const href = clean(raw[key], 500);
      if (href && (href.startsWith('//') || !SAFE_WRITE_HREF_RE.test(href))) {
        throw new HttpError(400, 'Button links must start with https://, http://, a slash, mailto: or tel:.');
      }
    }
    if (clean(raw.accent, 7) && !HEX_WRITE_RE.test(clean(raw.accent, 7))) {
      throw new HttpError(400, 'Choose the accent colour as a six-digit hex value, for example #ff5c93.');
    }
  }

  function supportWrite(raw, before) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new HttpError(400, 'Send the support link as an object.');
    }
    const incoming = { ...before, ...raw };
    const url = clean(incoming.url, 500);
    if (url && (url.startsWith('//') || !SAFE_WRITE_HREF_RE.test(url))) {
      throw new HttpError(400, 'The coffee link must start with https://, http://, a slash, mailto: or tel:.');
    }
    if (asBool(incoming.enabled) && !url) {
      throw new HttpError(400, 'Add the coffee link URL before switching it on.');
    }
    return sitePresence.normalizeSupport(incoming);
  }

  function nextModeFor(body, before) {
    if (body.mode !== undefined) {
      const mode = clean(body.mode, 20).toLowerCase();
      if (!sitePresence.MODES.includes(mode)) {
        throw new HttpError(400, 'Choose Live, Maintenance or Coming soon.');
      }
      return mode;
    }
    if (body.enabled !== undefined) {
      if (!asBool(body.enabled)) return 'live';
      return before.mode === 'live' ? 'maintenance' : before.mode;
    }
    return before.mode;
  }

  router.get(
    '/super/maintenance',
    asyncHandler(async (req, res) => {
      const raw = await baseStore.get('config', 'maintenance');
      const maintenance = normalizeMaintenance(raw);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        maintenance,
        previewUrls: {
          maintenance: {
            draft: '/api/super/maintenance/preview?kind=maintenance&draft=1',
            published: '/api/super/maintenance/preview?kind=maintenance&draft=0',
          },
          upcoming: {
            draft: '/api/super/maintenance/preview?kind=upcoming&draft=1',
            published: '/api/super/maintenance/preview?kind=upcoming&draft=0',
          },
        },
      });
    })
  );

  router.put(
    '/super/maintenance',
    asyncHandler(async (req, res) => {
      const before = normalizeMaintenance(await baseStore.get('config', 'maintenance'));
      const body = req.body || {};
      const mode = nextModeFor(body, before);
      const modeChanged = mode !== before.mode;
      const pages = { ...before.pages };
      if (body.message !== undefined) {
        pages.maintenance = sitePresence.normalizePage(
          'maintenance',
          { ...before.pages.maintenance, message: cleanMultiline(body.message, 1200) },
          before.pages.maintenance
        );
      }
      const support = body.support === undefined ? before.support : supportWrite(body.support, before.support);
      const next = normalizeMaintenance({
        ...before,
        mode,
        enabled: mode !== 'live',
        pages,
        support,
        allowAdminIps:
          body.allowAdminIps === undefined ? before.allowAdminIps : asBool(body.allowAdminIps, true),
        startsAt:
          mode === 'live' ? null : before.enabled && !modeChanged ? before.startsAt || nowIso() : nowIso(),
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      });
      await saveConfig('config', 'maintenance', next, req, 'maintenance.update', 'maintenance', 'global', before, next, {
        enabled: next.enabled,
        mode: next.mode,
      });
      res.json({ ok: true, maintenance: next });
    })
  );

  function presenceKind(value) {
    const kind = clean(value, 20).toLowerCase();
    if (!sitePresence.PAGE_KINDS.includes(kind)) {
      throw new HttpError(404, 'Choose the Maintenance or Coming soon template.');
    }
    return kind;
  }

  router.put(
    '/super/maintenance/draft/:kind',
    asyncHandler(async (req, res) => {
      const kind = presenceKind(req.params.kind);
      const current = normalizeMaintenance(await baseStore.get('config', 'maintenance'));
      const body = req.body || {};
      const input = body.page && typeof body.page === 'object' ? body.page : body;
      pageWrite(input);
      const page = sitePresence.normalizePage(
        kind,
        { ...current.pages[kind], ...input },
        current.pages[kind]
      );
      const next = normalizeMaintenance({
        ...current,
        drafts: { ...current.drafts, [kind]: page },
        draftUpdatedAt: nowIso(),
        draftUpdatedBy: actorEmail(req),
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      });
      await saveConfig(
        'config',
        'maintenance',
        next,
        req,
        'maintenance.draft.update',
        'maintenance',
        kind,
        current.drafts[kind],
        next.drafts[kind],
        { kind }
      );
      res.json({ ok: true, maintenance: next, page: next.drafts[kind] });
    })
  );

  router.post(
    '/super/maintenance/publish/:kind',
    asyncHandler(async (req, res) => {
      const kind = presenceKind(req.params.kind);
      const current = normalizeMaintenance(await baseStore.get('config', 'maintenance'));
      const draft = current.drafts[kind];
      if (!draft) {
        throw new HttpError(400, 'Save a draft before publishing this holding page.');
      }
      const activate = asBool(req.body?.activate, false);
      const mode = activate ? kind : current.mode;
      const modeChanged = mode !== current.mode;
      const next = normalizeMaintenance({
        ...current,
        mode,
        enabled: mode !== 'live',
        pages: { ...current.pages, [kind]: draft },
        drafts: { ...current.drafts, [kind]: null },
        startsAt:
          mode === 'live' ? null : current.enabled && !modeChanged ? current.startsAt || nowIso() : nowIso(),
        publishedAt: nowIso(),
        publishedBy: actorEmail(req),
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      });
      await saveConfig(
        'config',
        'maintenance',
        next,
        req,
        'maintenance.publish',
        'maintenance',
        kind,
        current.pages[kind],
        next.pages[kind],
        { kind, activated: activate, mode: next.mode }
      );
      res.json({ ok: true, maintenance: next });
    })
  );

  router.post(
    '/super/maintenance/reset/:kind',
    asyncHandler(async (req, res) => {
      const kind = presenceKind(req.params.kind);
      const current = normalizeMaintenance(await baseStore.get('config', 'maintenance'));
      const page = sitePresence.normalizePage(kind, sitePresence.DEFAULT_PAGES[kind], {});
      const next = normalizeMaintenance({
        ...current,
        pages: { ...current.pages, [kind]: page },
        drafts: { ...current.drafts, [kind]: null },
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      });
      await saveConfig(
        'config',
        'maintenance',
        next,
        req,
        'maintenance.reset',
        'maintenance',
        kind,
        current.pages[kind],
        next.pages[kind],
        { kind }
      );
      res.json({ ok: true, maintenance: next });
    })
  );

  router.get(
    '/super/maintenance/preview',
    asyncHandler(async (req, res) => {
      const kind = presenceKind(req.query?.kind);
      const presence = normalizeMaintenance(await baseStore.get('config', 'maintenance'));
      const draft = !['0', 'false', 'no', 'published'].includes(
        String(req.query?.draft || '').toLowerCase()
      );
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.type('html').send(
        sitePresence.renderHoldingPage(presence, kind, { preview: true, draft })
      );
    })
  );

  /* ------------------------------ support inbox --------------------------- */

  const TICKET_STATUSES = new Set(['new', 'open', 'waiting', 'resolved', 'closed']);
  const TICKET_PRIORITIES = new Set(['low', 'normal', 'high', 'urgent']);
  const supportSend = sendSupportReply || deliverSupportReply;
  const supportHits = new Map();

  function supportLimited(ip) {
    const key = String(ip || 'unknown');
    const now = Date.now();
    const window = 60 * 60 * 1000;
    const hits = (supportHits.get(key) || []).filter((at) => now - at < window);
    hits.push(now);
    supportHits.set(key, hits);
    return hits.length > 8;
  }

  function ticketView(raw) {
    const doc = raw && typeof raw === 'object' ? raw : {};
    return {
      id: clean(doc.id, 60),
      subject: clean(doc.subject, 160),
      name: clean(doc.name, 120),
      email: clean(doc.email, 200),
      phone: clean(doc.phone, 40),
      topic: clean(doc.topic, 60) || 'General',
      message: cleanMultiline(doc.message, 6000),
      status: TICKET_STATUSES.has(doc.status) ? doc.status : 'new',
      priority: TICKET_PRIORITIES.has(doc.priority) ? doc.priority : 'normal',
      tenantSlug: clean(doc.tenantSlug, 80),
      source: clean(doc.source, 40) || 'contact-form',
      planRequest:
        doc.planRequest && typeof doc.planRequest === 'object'
          ? {
              requestType: clean(doc.planRequest.requestType, 20) || 'change',
              planId: clean(doc.planRequest.planId, 60),
              planName: clean(doc.planRequest.planName, 80),
              planPrice: Number(doc.planRequest.planPrice) || 0,
              currency: clean(doc.planRequest.currency, 8) || 'INR',
              durationDays: asInt(doc.planRequest.durationDays, 30),
              periods: asInt(doc.planRequest.periods, 1),
              days: asInt(doc.planRequest.days, 0),
              currentPlanId: clean(doc.planRequest.currentPlanId, 60),
              currentPlanName: clean(doc.planRequest.currentPlanName, 80),
              currentExpiry: doc.planRequest.currentExpiry || null,
              note: cleanMultiline(doc.planRequest.note, 600),
              requestedAt: doc.planRequest.requestedAt || null,
            }
          : null,
      replies: Array.isArray(doc.replies)
        ? doc.replies.map((reply) => ({
            id: clean(reply.id, 60),
            at: reply.at || null,
            by: clean(reply.by, 160),
            channel: reply.channel === 'email' ? 'email' : 'note',
            body: cleanMultiline(reply.body, 6000),
            emailStatus: reply.emailStatus || null,
          }))
        : [],
      createdAt: doc.createdAt || null,
      updatedAt: doc.updatedAt || null,
      lastReplyAt: doc.lastReplyAt || null,
    };
  }

  router.post(
    '/support/tickets',
    asyncHandler(async (req, res) => {
      const body = req.body || {};
      // A hidden field that only bots fill. Answer exactly like a real success so
      // the bot does not learn to try again differently.
      if (clean(body.website, 200)) return res.json({ ok: true, submitted: true });
      const ip = runtimeConfig.requestIp(req);
      if (supportLimited(ip)) throw new HttpError(429, 'Too many messages from this connection. Try again later.');
      const name = clean(body.name, 120);
      const email = clean(body.email, 200).toLowerCase();
      const message = cleanMultiline(body.message, 6000);
      if (!name) throw new HttpError(400, 'Please tell us your name.');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Please enter a valid email address.');
      if (message.length < 10) throw new HttpError(400, 'Please add a little more detail so we can help.');
      const id = `TKT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const ticket = ticketView({
        id,
        name,
        email,
        phone: body.phone,
        topic: body.topic,
        subject: clean(body.subject, 160) || `${clean(body.topic, 60) || 'Support'} request from ${name}`,
        message,
        tenantSlug: clean(body.tenantSlug || body.site, 80),
        source: clean(body.source, 40) || 'contact-form',
        status: 'new',
        priority: /urgent|down|refund|payment|charged|failed/i.test(`${body.topic} ${message}`) ? 'high' : 'normal',
        createdAt: nowIso(),
        updatedAt: nowIso(),
      });
      await baseStore.set('supportTickets', id, ticket);
      console.log(`[support] ticket ${id} from ${email}`);
      res.status(201).json({ ok: true, reference: id, ticket: { id, status: ticket.status, createdAt: ticket.createdAt } });
    })
  );

  router.get(
    '/super/support/tickets',
    asyncHandler(async (req, res) => {
      const rows = sortNewest((await baseStore.list('supportTickets')).map(ticketView), 'updatedAt');
      const status = clean(req.query.status, 20).toLowerCase();
      const search = clean(req.query.search, 120).toLowerCase();
      const filtered = rows.filter((row) => {
        if (status === 'inbox' && ['resolved', 'closed'].includes(row.status)) return false;
        if (status && status !== 'all' && status !== 'inbox' && row.status !== status) return false;
        if (!search) return true;
        return `${row.id} ${row.name} ${row.email} ${row.subject} ${row.message} ${row.tenantSlug}`.toLowerCase().includes(search);
      });
      const counts = rows.reduce(
        (acc, row) => {
          acc.all += 1;
          acc[row.status] = (acc[row.status] || 0) + 1;
          return acc;
        },
        { all: 0, new: 0, open: 0, waiting: 0, resolved: 0, closed: 0 }
      );
      const page = paginate(filtered, req.query, 20);
      res.json({ ok: true, tickets: page.rows, counts, pagination: page.pagination });
    })
  );

  router.post(
    '/super/support/tickets/:id/reply',
    asyncHandler(async (req, res) => {
      const id = clean(req.params.id, 60);
      const before = await baseStore.get('supportTickets', id);
      if (!before) throw new HttpError(404, 'Ticket not found.');
      const body = req.body || {};
      const text = cleanMultiline(body.body || body.message, 6000);
      if (!text) throw new HttpError(400, 'Write a reply before sending.');
      const channel = body.channel === 'note' ? 'note' : 'email';
      const current = ticketView(before);
      let emailStatus = null;
      if (channel === 'email') {
        try {
          const result = await supportSend({
            to: current.email,
            name: current.name,
            ticketId: current.id,
            subject: clean(body.subject, 160) || `Re: ${current.subject}`,
            body: text,
            agentName: actorEmail(req),
          });
          emailStatus = result && result.ok ? 'sent' : result?.skipped ? 'skipped' : 'failed';
        } catch (err) {
          emailStatus = 'failed';
          console.warn(`[support] reply email failed for ${id}: ${err.message}`);
        }
      }
      const next = ticketView({
        ...current,
        status: channel === 'email' ? 'waiting' : 'open',
        replies: [
          ...current.replies,
          {
            id: `reply_${crypto.randomBytes(4).toString('hex')}`,
            at: nowIso(),
            by: actorEmail(req),
            channel,
            body: text,
            emailStatus,
          },
        ],
        lastReplyAt: nowIso(),
        updatedAt: nowIso(),
      });
      await baseStore.set('supportTickets', id, next);
      await audit.logAudit(req, 'support.reply', 'support_ticket', id, before, next, { channel, emailStatus });
      res.json({ ok: true, ticket: next, emailStatus });
    })
  );

  router.patch(
    '/super/support/tickets/:id',
    asyncHandler(async (req, res) => {
      const id = clean(req.params.id, 60);
      const before = await baseStore.get('supportTickets', id);
      if (!before) throw new HttpError(404, 'Ticket not found.');
      const current = ticketView(before);
      const body = req.body || {};
      const status = clean(body.status, 20).toLowerCase();
      const priority = clean(body.priority, 20).toLowerCase();
      const next = ticketView({
        ...current,
        status: TICKET_STATUSES.has(status) ? status : current.status,
        priority: TICKET_PRIORITIES.has(priority) ? priority : current.priority,
        updatedAt: nowIso(),
      });
      await baseStore.set('supportTickets', id, next);
      await audit.logAudit(req, 'support.ticket.update', 'support_ticket', id, before, next, { status: next.status });
      res.json({ ok: true, ticket: next });
    })
  );

  /* ------------------------------ system health --------------------------- */

  async function dbProbe() {
    const started = Date.now();
    try {
      await baseStore.get('config', 'platform');
      return { ok: true, latencyMs: Date.now() - started };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - started, error: err.message };
    }
  }

  router.get(
    '/super/health',
    asyncHandler(async (req, res) => {
      const snapshot = ctx.rateTelemetry && typeof ctx.rateTelemetry.snapshot === 'function'
        ? ctx.rateTelemetry.snapshot()
        : { uptimeSeconds: Math.round(process.uptime()), totalRequests: 0, totalErrors: 0, errorRate: 0, p95Ms: 0, memory: process.memoryUsage(), node: process.version };
      const violations = ctx.rateTelemetry && typeof ctx.rateTelemetry.getViolations === 'function'
        ? ctx.rateTelemetry.getViolations().slice(0, 20)
        : [];
      const topIps = ctx.rateTelemetry && typeof ctx.rateTelemetry.topIps === 'function' ? ctx.rateTelemetry.topIps(8) : [];
      const hourly = ctx.rateTelemetry && typeof ctx.rateTelemetry.hourlySeries === 'function'
        ? ctx.rateTelemetry.hourlySeries(24)
        : [];
      const db = await dbProbe();
      const collections = ['tenants', 'payments', 'auditLogs', 'supportTickets', 'aiThemes', 'backups'];
      const counts = {};
      await Promise.all(
        collections.map(async (name) => {
          try {
            counts[name] = (await baseStore.list(name)).length;
          } catch {
            counts[name] = null;
          }
        })
      );
      let latestAudit = [];
      try {
        latestAudit = sortNewest(await baseStore.list('auditLogs'), 'at').slice(0, 8).map((row) => ({
          id: row.id,
          action: row.action,
          targetType: row.targetType,
          targetId: row.targetId,
          actor: row.actor,
          at: row.at,
        }));
      } catch {
        latestAudit = [];
      }
      const maintenance = normalizeMaintenance(await baseStore.get('config', 'maintenance'));
      const providers = await readProviderDoc(baseStore);
      const gateways = await readGatewayDoc(baseStore);
      const checks = [
        {
          id: 'database',
          label: 'Database round-trip',
          status: db.ok ? (db.latencyMs < 1500 ? 'operational' : 'degraded') : 'down',
          detail: db.ok ? `${db.latencyMs} ms` : db.error,
        },
        {
          id: 'maintenance',
          label: 'Public traffic',
          status: maintenance.enabled ? 'maintenance' : 'operational',
          detail: maintenance.enabled
            ? `Site mode: ${maintenance.modeLabel || maintenance.mode}`
            : 'Serving normally',
        },
        {
          id: 'payments',
          label: 'Payment gateway',
          status: gateways.gateways[effectiveGatewayId(gateways)]?.configured ? 'operational' : 'degraded',
          detail: `${gateways.gateways[effectiveGatewayId(gateways)]?.name || 'No gateway'} selected`,
        },
        {
          id: 'email',
          label: 'Email delivery',
          status: providerConfigured(providerDefinition(providers.active.email), providers.providers[providers.active.email])
            ? 'operational'
            : 'degraded',
          detail: `${providerDefinition(providers.active.email)?.name || 'No provider'} selected`,
        },
        {
          id: 'sms',
          label: 'SMS delivery',
          status: providerConfigured(providerDefinition(providers.active.sms), providers.providers[providers.active.sms])
            ? 'operational'
            : 'degraded',
          detail: `${providerDefinition(providers.active.sms)?.name || 'No provider'} selected`,
        },
        {
          id: 'errors',
          label: 'Server errors',
          status: snapshot.errorRate < 1 ? 'operational' : snapshot.errorRate < 5 ? 'degraded' : 'down',
          detail: `${snapshot.errorRate}% of requests`,
        },
      ];

      res.json({
        ok: true,
        at: nowIso(),
        snapshot,
        checks,
        db,
        topIps,
        violations,
        hourly,
        counts,
        latestAudit,
        maintenance,
        environment: {
          node: process.version,
          uptimeSeconds: Math.round(process.uptime()),
          memoryMb: Math.round((snapshot.memory?.rss || 0) / 1024 / 1024),
          env: process.env.NODE_ENV || 'development',
          version: clean(process.env.APP_VERSION || process.env.npm_package_version, 40) || 'dev',
        },
      });
    })
  );

  router.get(
    '/super/health/backups',
    asyncHandler(async (req, res) => {
      const rows = sortNewest(await baseStore.list('backups'), 'createdAt').map((row) => ({
        id: row.id,
        label: clean(row.label, 120),
        createdAt: row.createdAt || null,
        createdBy: clean(row.createdBy, 160),
        sizeBytes: asInt(row.sizeBytes, 0),
        collections: row.stats && typeof row.stats === 'object' ? row.stats : {},
      }));
      res.json({ ok: true, backups: rows, retention: 'Config snapshots only. Tenant media and Firestore exports live in the provider console.' });
    })
  );

  router.post(
    '/super/health/backups',
    asyncHandler(async (req, res) => {
      const configs = {};
      const stats = {};
      for (const id of ['platform', 'providers', 'gateways', 'content', 'flags', 'maintenance']) {
        try {
          const value = await baseStore.get('config', id);
          if (value) configs[id] = value;
        } catch {
          // A missing collection must not prevent the snapshot of the rest.
        }
      }
      for (const name of ['tenants', 'payments', 'auditLogs', 'supportTickets', 'aiThemes']) {
        try {
          stats[name] = (await baseStore.list(name)).length;
        } catch {
          stats[name] = null;
        }
      }
      const serialized = JSON.stringify(configs);
      const backup = {
        id: `backup_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        label: clean(req.body?.label, 120) || `Pre-change snapshot ${nowIso().slice(0, 16).replace('T', ' ')}`,
        createdAt: nowIso(),
        createdBy: actorEmail(req),
        sizeBytes: Buffer.byteLength(serialized),
        stats,
        configs,
      };
      await baseStore.set('backups', backup.id, backup);
      await audit.logAudit(req, 'health.backup.create', 'backup', backup.id, null, {
        label: backup.label,
        sizeBytes: backup.sizeBytes,
        stats,
      }, {});
      res.status(201).json({
        ok: true,
        backup: { id: backup.id, label: backup.label, createdAt: backup.createdAt, sizeBytes: backup.sizeBytes, stats },
      });
    })
  );

  // The router owns both `/super/*` (behind the RBAC gate) and the deliberately
  // public `/content`, `/flags` and `/support/tickets` routes. Mounting at /api
  // keeps the URLs the dashboard and public pages expect.
  app.use('/api', router);
  return router;
}

module.exports = {
  registerPhase4Routes,
  readGatewayDoc,
  probeGateway,
  resolveFlags,
  readFlagDoc,
  normalizeFlagDoc,
  readContentDoc,
  findContentKey,
  CONTENT_PAGES,
  defaultContent,
};
