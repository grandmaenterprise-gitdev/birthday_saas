'use strict';

/**
 * Shipping configuration and rate calculation.
 *
 * The platform owns one `config/shipping` document. Providers are adapters:
 * `manual` always works (flat or free rates), while carrier adapters
 * (Shiprocket, Shippo, EasyPost, Delhivery and a generic HTTP adapter) can be
 * enabled and prioritised from the Super Admin console. Checkout never talks to
 * a carrier directly; it asks this module for a quote and records the result on
 * the vendor order.
 */

const crypto = require('crypto');

const MODES = Object.freeze(['flat', 'free', 'live']);
const PROVIDER_DEFS = Object.freeze([
  {
    id: 'manual',
    name: 'Manual flat rate',
    description: 'Use the platform table below. No carrier account is needed.',
    docs: '',
    defaultEnabled: true,
    priority: 1,
    fields: [],
    settings: [],
    requiredAny: [],
  },
  {
    id: 'shiprocket',
    name: 'Shiprocket',
    description: 'Indian multi-carrier rates and shipments. Uses a saved token or email + password.',
    docs: 'https://apidocs.shiprocket.in/',
    defaultEnabled: false,
    priority: 2,
    fields: [
      { key: 'token', label: 'API token', secret: true },
      { key: 'email', label: 'Account email' },
      { key: 'password', label: 'Password', secret: true },
    ],
    settings: [
      { key: 'pickupLocation', label: 'Pickup location name' },
      { key: 'pickupPincode', label: 'Pickup PIN code' },
      { key: 'channelId', label: 'Channel / sales channel ID' },
    ],
    requiredAny: [['token'], ['email', 'password']],
  },
  {
    id: 'shippo',
    name: 'Shippo',
    description: 'Global multi-carrier rates for US, EU and international parcels.',
    docs: 'https://docs.goshippo.com/',
    defaultEnabled: false,
    priority: 3,
    fields: [{ key: 'apiToken', label: 'API token', secret: true }],
    settings: [{ key: 'carrierAccount', label: 'Preferred carrier account (optional)' }],
    requiredAny: [['apiToken']],
  },
  {
    id: 'easypost',
    name: 'EasyPost',
    description: 'Global carrier aggregation with a single EasyPost key.',
    docs: 'https://www.easypost.com/docs/api',
    defaultEnabled: false,
    priority: 4,
    fields: [{ key: 'apiKey', label: 'API key', secret: true }],
    settings: [{ key: 'carrierAccount', label: 'Preferred carrier (optional)' }],
    requiredAny: [['apiKey']],
  },
  {
    id: 'delhivery',
    name: 'Delhivery',
    description: 'India-first carrier API. Save the token and run a test before going live.',
    docs: 'https://dev.delhivery.com/',
    defaultEnabled: false,
    priority: 5,
    fields: [
      { key: 'token', label: 'API token', secret: true },
      { key: 'clientName', label: 'Client name' },
    ],
    settings: [{ key: 'pickupPincode', label: 'Pickup PIN code' }],
    requiredAny: [['token']],
  },
  {
    id: 'custom',
    name: 'Custom / regional carrier',
    description: 'Connect any regional or global carrier through your own quote and booking endpoint.',
    docs: '',
    defaultEnabled: false,
    priority: 6,
    fields: [{ key: 'token', label: 'Bearer token', secret: true }],
    settings: [
      { key: 'quoteUrl', label: 'Quote endpoint (HTTPS)' },
      { key: 'shipmentUrl', label: 'Shipment endpoint (HTTPS, optional)' },
    ],
    requiredAny: [['quoteUrl']],
  },
]);

const PROVIDER_BY_ID = Object.freeze(Object.fromEntries(PROVIDER_DEFS.map((def) => [def.id, def])));
const DEFAULT_FEE = 50;

const clean = (value, max = 500) =>
  String(value === undefined || value === null ? '' : value)
    .trim()
    .slice(0, max);

const money = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 100) / 100 : 0;
};

const asInt = (value, fallback = 0) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
};

const asBool = (value, fallback = false) => {
  if (value === true || value === 'true' || value === 1 || value === '1' || value === 'on') return true;
  if (value === false || value === 'false' || value === 0 || value === '0' || value === 'off') return false;
  return fallback;
};

function providerConfigured(def, record) {
  if (!def || !record) return false;
  if (!def.requiredAny || !def.requiredAny.length) return true;
  return def.requiredAny.some((group) =>
    group.every((key) => Boolean(clean(record.credentials && record.credentials[key], 4000)))
  );
}

function normalizeStringList(value, { upper = false, digits = false, max = 40 } = {}) {
  const source = Array.isArray(value) ? value : String(value || '').split(',');
  return [
    ...new Set(
      source
        .map((item) => clean(item, max))
        .filter(Boolean)
        .map((item) => (digits ? item.replace(/\D/g, '') : upper ? item.toUpperCase() : item))
    ),
  ].slice(0, 40);
}

function normalizeOrigin(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    name: clean(source.name, 120),
    line1: clean(source.line1, 200),
    line2: clean(source.line2, 200),
    city: clean(source.city, 80),
    state: clean(source.state, 80),
    pincode: clean(source.pincode, 10).replace(/\D/g, ''),
    country: clean(source.country, 2).toUpperCase() || 'IN',
    phone: clean(source.phone, 30),
    email: clean(source.email, 160).toLowerCase(),
  };
}

function normalizeZones(raw) {
  const rows = Array.isArray(raw) ? raw : [];
  return rows
    .map((row, index) => {
      const zone = row && typeof row === 'object' ? row : {};
      return {
        id: clean(zone.id, 60) || `zone-${index + 1}`,
        name: clean(zone.name, 100) || `Zone ${index + 1}`,
        countries: normalizeStringList(zone.countries, { upper: true, max: 2 }),
        pincodes: normalizeStringList(zone.pincodes, { digits: true, max: 6 }),
        fee: Math.max(0, money(zone.fee)),
        freeAbove: Math.max(0, money(zone.freeAbove)),
        eta: clean(zone.eta, 80),
      };
    })
    .slice(0, 20);
}

function normalizeProviderRecord(def, raw) {
  const row = raw && typeof raw === 'object' ? raw : {};
  const credentialSource = row.credentials && typeof row.credentials === 'object' ? row.credentials : row;
  const settingsSource = row.settings && typeof row.settings === 'object' ? row.settings : row;
  const credentials = {};
  for (const field of def.fields || []) credentials[field.key] = clean(credentialSource[field.key], 4000);
  const settings = {};
  for (const field of def.settings || []) settings[field.key] = clean(settingsSource[field.key], 500);
  return {
    enabled: row.enabled === undefined ? def.defaultEnabled : asBool(row.enabled, def.defaultEnabled),
    priority: Math.max(1, Math.min(99, asInt(row.priority, def.priority))),
    credentials,
    settings,
    lastTest: row.lastTest && typeof row.lastTest === 'object' ? row.lastTest : null,
  };
}

function normalizeShipping(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const providers = {};
  for (const def of PROVIDER_DEFS) {
    const source = doc.providers && typeof doc.providers === 'object' ? doc.providers[def.id] : null;
    providers[def.id] = normalizeProviderRecord(def, source);
  }
  const requested = clean(doc.activeProviderId, 40).toLowerCase();
  const enabled = PROVIDER_DEFS.map((def) => ({ def, record: providers[def.id] }))
    .filter((row) => row.record.enabled)
    .sort((a, b) => a.record.priority - b.record.priority || a.def.id.localeCompare(b.def.id));
  const active = enabled.find((row) => row.def.id === requested) || enabled[0] || null;
  return {
    enabled: doc.enabled === undefined ? true : asBool(doc.enabled, true),
    mode: MODES.includes(clean(doc.mode, 20).toLowerCase()) ? clean(doc.mode, 20).toLowerCase() : 'flat',
    currency: clean(doc.currency, 3).toUpperCase() || 'INR',
    defaultFee: Math.max(
      0,
      money(doc.defaultFee === undefined ? process.env.MARKETPLACE_SHIPPING_FEE || DEFAULT_FEE : doc.defaultFee)
    ),
    freeAbove: Math.max(0, money(doc.freeAbove)),
    handlingFee: Math.max(0, money(doc.handlingFee)),
    codEnabled: asBool(doc.codEnabled, false),
    codFee: Math.max(0, money(doc.codFee)),
    origin: normalizeOrigin(doc.origin),
    zones: normalizeZones(doc.zones),
    providers,
    activeProviderId: active ? active.def.id : 'manual',
    fallbackProviderId: clean(doc.fallbackProviderId, 40).toLowerCase(),
    requireSelection: doc.requireSelection === undefined ? true : asBool(doc.requireSelection, true),
    updatedAt: doc.updatedAt || null,
    updatedBy: clean(doc.updatedBy, 160),
  };
}

function providerView(def, record, doc) {
  return {
    id: def.id,
    name: def.name,
    description: def.description,
    docs: def.docs || '',
    fields: def.fields || [],
    settings: def.settings || [],
    enabled: record.enabled,
    priority: record.priority,
    configured: providerConfigured(def, record),
    credentials: Object.fromEntries(
      (def.fields || []).map((field) => [field.key, record.credentials[field.key] ? '••••••••' : ''])
    ),
    credentialState: Object.fromEntries(
      (def.fields || []).map((field) => [field.key, Boolean(record.credentials[field.key])])
    ),
    settingsState: record.settings,
    lastTest: record.lastTest,
    active: doc.activeProviderId === def.id,
  };
}


function zoneFor(doc, country, pincode) {
  const wantedCountry = clean(country, 2).toUpperCase();
  const wantedPin = clean(pincode, 10).replace(/\D/g, '');
  return (
    doc.zones.find((zone) => {
      if (zone.countries.length && !zone.countries.includes(wantedCountry)) return false;
      if (zone.pincodes.length && !zone.pincodes.some((prefix) => wantedPin.startsWith(prefix))) return false;
      return true;
    }) || null
  );
}

function baseRate(doc, zone) {
  if (!doc.enabled) return { fee: 0, freeShipping: true, reason: 'Shipping is disabled by the platform.' };
  if (doc.mode === 'free') return { fee: 0, freeShipping: true, reason: 'This store offers free shipping.' };
  const fee = zone && zone.fee > 0 ? zone.fee : doc.defaultFee;
  return { fee: money(fee + doc.handlingFee), freeShipping: false, reason: '' };
}

function quoteFromTable(doc, { subtotal = 0, country = 'IN', pincode = '', weightGrams = 500, deliveryType = 'invitee' } = {}) {
  const zone = zoneFor(doc, country, pincode);
  const base = baseRate(doc, zone);
  const threshold = zone && zone.freeAbove > 0 ? zone.freeAbove : doc.freeAbove;
  const freeByThreshold = threshold > 0 && money(subtotal) >= threshold;
  const provider = PROVIDER_BY_ID[doc.activeProviderId] || PROVIDER_BY_ID.manual;
  const record = doc.providers[doc.activeProviderId] || doc.providers.manual;
  return {
    ok: true,
    fee: freeByThreshold ? 0 : base.fee,
    baseFee: base.fee,
    freeShipping: base.freeShipping || freeByThreshold,
    threshold: threshold || 0,
    providerId: provider.id,
    providerName: provider.name,
    configured: providerConfigured(provider, record),
    mode: doc.mode,
    currency: doc.currency,
    zone: zone ? { id: zone.id, name: zone.name, eta: zone.eta } : null,
    eta: (zone && zone.eta) || '',
    deliveryType: deliveryType === 'host' ? 'host' : 'invitee',
    weightGrams: Math.max(1, asInt(weightGrams, 500)),
    reason: base.reason,
    source: doc.enabled ? (doc.mode === 'live' ? 'table' : doc.mode) : 'disabled',
  };
}

/* ------------------------------- carrier rates ---------------------------- */

const tokenCache = new Map();
const TOKEN_TTL_MS = 8 * 60 * 60 * 1000;

function cacheKey(provider, credentials) {
  return `${provider}:${crypto.createHash('sha256').update(JSON.stringify(credentials || {})).digest('hex')}`;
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

async function shiprocketToken(record) {
  const credentials = record.credentials || {};
  if (credentials.token) return credentials.token;
  if (!credentials.email || !credentials.password) return '';
  const key = cacheKey('shiprocket', credentials);
  const hit = tokenCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.token;
  const response = await withTimeout((signal) =>
    fetch('https://apiv2.shiprocket.in/v1/external/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ email: credentials.email, password: credentials.password }),
      signal,
    })
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.token) {
    throw new Error(payload.message || `Shiprocket sign-in returned HTTP ${response.status}.`);
  }
  tokenCache.set(key, { token: payload.token, expiresAt: Date.now() + TOKEN_TTL_MS });
  return payload.token;
}

async function shiprocketQuote(doc, record, { origin, pincode, weightGrams }) {
  const token = await shiprocketToken(record);
  if (!token) throw new Error('Shiprocket needs an API token or account email/password.');
  const pickup = clean(record.settings.pickupPincode || origin.pincode, 10).replace(/\D/g, '');
  const delivery = clean(pincode, 10).replace(/\D/g, '');
  if (pickup.length !== 6 || delivery.length !== 6) {
    throw new Error('Shiprocket live rates need six-digit pickup and delivery PIN codes.');
  }
  const response = await withTimeout((signal) =>
    fetch('https://apiv2.shiprocket.in/v1/external/courier/serviceability/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        pickup_postcode: pickup,
        delivery_postcode: delivery,
        weight: Math.max(0.1, Number(weightGrams || 500) / 1000),
        cod: 0,
      }),
      signal,
    })
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message || `Shiprocket returned HTTP ${response.status}.`);
  const companies =
    payload && payload.data && Array.isArray(payload.data.available_courier_companies)
      ? payload.data.available_courier_companies
      : [];
  const rates = companies
    .map((row) => ({
      fee: money(row.freight_charge !== undefined ? row.freight_charge : row.published_charge),
      courier: clean(row.courier_name, 120),
      eta: row.estimated_delivery_days ? `${row.estimated_delivery_days} days` : '',
    }))
    .filter((row) => row.fee >= 0)
    .sort((a, b) => a.fee - b.fee);
  if (!rates.length) throw new Error('Shiprocket found no serviceable courier for that PIN code.');
  return { fee: rates[0].fee, courier: rates[0].courier, eta: rates[0].eta, source: 'live' };
}


async function customQuote(doc, record, { origin, pincode, weightGrams, subtotal }) {
  const url = clean(record.settings.quoteUrl, 500);
  if (!/^https:\/\//i.test(url)) throw new Error('Set an HTTPS quote endpoint for the custom carrier.');
  const response = await withTimeout((signal) =>
    fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...(record.credentials.token ? { authorization: `Bearer ${record.credentials.token}` } : {}),
      },
      body: JSON.stringify({
        pickup: origin,
        destination: { pincode, country: 'IN' },
        weightGrams: Math.max(1, asInt(weightGrams, 500)),
        subtotal: money(subtotal),
        currency: doc.currency,
      }),
      signal,
    })
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message || `Custom carrier returned HTTP ${response.status}.`);
  const hasFee = payload.fee !== undefined || payload.rate !== undefined || payload.amount !== undefined;
  const fee = money(payload.fee !== undefined ? payload.fee : payload.rate !== undefined ? payload.rate : payload.amount);
  if (!hasFee || !(fee >= 0)) throw new Error('The custom carrier quote did not include a numeric fee.');
  return {
    fee,
    courier: clean(payload.courier || payload.carrier, 120),
    eta: clean(payload.eta || payload.estimatedDeliveryDays, 80),
    source: 'live',
  };
}

async function liveQuote(doc, record, input) {
  if (doc.activeProviderId === 'shiprocket') return shiprocketQuote(doc, record, input);
  if (doc.activeProviderId === 'custom') return customQuote(doc, record, input);
  return null;
}

async function quoteShipping(raw, input = {}) {
  const doc = normalizeShipping(raw);
  const table = quoteFromTable(doc, input);
  if (!doc.enabled || doc.mode !== 'live') return table;
  const provider = PROVIDER_BY_ID[doc.activeProviderId] || PROVIDER_BY_ID.manual;
  const record = doc.providers[doc.activeProviderId] || doc.providers.manual;
  if (!providerConfigured(provider, record)) {
    return {
      ...table,
      source: 'fallback',
      reason: `${provider.name} is not configured; the platform rate table was used.`,
    };
  }
  try {
    const live = await liveQuote(doc, record, {
      ...input,
      origin: doc.origin,
      weightGrams: Math.max(1, asInt(input.weightGrams, 500)),
    });
    if (!live) {
      return {
        ...table,
        source: 'fallback',
        reason: `${provider.name} does not expose live rates yet; the platform rate table was used.`,
      };
    }
    const threshold = table.threshold;
    const freeByThreshold = threshold > 0 && money(input.subtotal) >= threshold;
    return {
      ...table,
      fee: freeByThreshold ? 0 : money(live.fee + doc.handlingFee),
      baseFee: money(live.fee + doc.handlingFee),
      freeShipping: freeByThreshold,
      providerId: provider.id,
      providerName: provider.name,
      source: live.source || 'live',
      courier: live.courier || '',
      eta: live.eta || table.eta,
      reason: '',
    };
  } catch (err) {
    return {
      ...table,
      source: 'fallback',
      reason: `${provider.name} live rate failed: ${err.message} The platform rate table was used.`,
    };
  }
}

async function testProvider(def, record) {
  if (!providerConfigured(def, record)) return { success: false, message: 'Save the required credentials first.' };
  try {
    if (def.id === 'manual') return { success: true, message: 'Manual rates are ready — no carrier account needed.' };
    if (def.id === 'shiprocket') {
      const token = await shiprocketToken(record);
      return {
        success: Boolean(token),
        message: token ? 'Shiprocket authentication succeeded.' : 'Shiprocket did not return a token.',
      };
    }
    if (def.id === 'shippo') {
      const response = await withTimeout((signal) =>
        fetch('https://api.goshippo.com/addresses?results=1', {
          headers: { authorization: `ShippoToken ${record.credentials.apiToken}`, accept: 'application/json' },
          signal,
        })
      );
      return { success: response.ok, message: `Shippo responded HTTP ${response.status}.` };
    }
    if (def.id === 'easypost') {
      const auth = Buffer.from(`${record.credentials.apiKey}:`).toString('base64');
      const response = await withTimeout((signal) =>
        fetch('https://api.easypost.com/v2/users', {
          headers: { authorization: `Basic ${auth}`, accept: 'application/json' },
          signal,
        })
      );
      return { success: response.ok, message: `EasyPost responded HTTP ${response.status}.` };
    }
    if (def.id === 'custom') {
      return {
        success: Boolean(record.settings.quoteUrl && record.credentials.token),
        message: record.settings.quoteUrl
          ? 'Custom quote endpoint saved. Run a real checkout to verify its rate response.'
          : 'Add an HTTPS quote endpoint first.',
      };
    }
    return {
      success: true,
      message: `${def.name} credentials are saved. Run a live quote to verify the account.`,
    };
  } catch (err) {
    return {
      success: false,
      message:
        err && err.name === 'AbortError'
          ? `${def.name} did not respond in time.`
          : `${def.name} test failed: ${err.message}`,
    };
  }
}

module.exports = {
  MODES,
  PROVIDER_DEFS,
  PROVIDER_BY_ID,
  DEFAULT_FEE,
  normalizeShipping,
  providerConfigured,
  providerView,
  quoteFromTable,
  quoteShipping,
  testProvider,
};

