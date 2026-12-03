'use strict';

/**
 * Marketplace domain model: validation, money maths, encryption and the public
 * views shared by vendor routes, the parent checkout and the admin APIs.
 *
 * Everything in this file is deliberately side-effect free (apart from reading
 * environment configuration) so it can be exercised by scripts/tests directly.
 */

const crypto = require('crypto');

const COLLECTIONS = Object.freeze({
  vendors: 'vendors',
  applications: 'vendorApplications',
  products: 'products',
  orders: 'marketplaceOrders',
  ledger: 'commissionLedger',
  payouts: 'payoutRequests',
  pendingCarts: 'pendingCarts',
  images: 'marketplaceImages',
  returns: 'marketplaceReturns',
});

const CATEGORIES = Object.freeze([
  'toys',
  'stationery',
  'party_supplies',
  'personalized_gifts',
  'decor',
  'activity_kits',
  'other',
]);

const CATEGORY_LABELS = Object.freeze({
  toys: 'Toys',
  stationery: 'Stationery',
  party_supplies: 'Party Supplies',
  personalized_gifts: 'Personalized Gifts',
  decor: 'Décor',
  activity_kits: 'Activity Kits',
  other: 'Other',
});

const CATEGORY_ALIASES = Object.freeze({
  toy: 'toys',
  toys: 'toys',
  stationery: 'stationery',
  'party supplies': 'party_supplies',
  party_supplies: 'party_supplies',
  partysupplies: 'party_supplies',
  'personalized gifts': 'personalized_gifts',
  personalized_gifts: 'personalized_gifts',
  personalised_gifts: 'personalized_gifts',
  decor: 'decor',
  'décor': 'decor',
  decoration: 'decor',
  'activity kits': 'activity_kits',
  activity_kits: 'activity_kits',
  other: 'other',
});

/**
 * States and union territories the vendor/super-admin region picker offers.
 * A product can also restrict itself to PIN-code prefixes; both controls are
 * optional and an empty list means "all India".
 */
const INDIAN_STATES = Object.freeze([
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chhattisgarh',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
  'Andaman and Nicobar Islands',
  'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Jammu and Kashmir',
  'Ladakh',
  'Lakshadweep',
  'Puducherry',
]);

const STATE_CODES = Object.freeze({
  AP: 'Andhra Pradesh',
  AR: 'Arunachal Pradesh',
  AS: 'Assam',
  BR: 'Bihar',
  CG: 'Chhattisgarh',
  GA: 'Goa',
  GJ: 'Gujarat',
  HR: 'Haryana',
  HP: 'Himachal Pradesh',
  JH: 'Jharkhand',
  KA: 'Karnataka',
  KL: 'Kerala',
  MP: 'Madhya Pradesh',
  MH: 'Maharashtra',
  MN: 'Manipur',
  ML: 'Meghalaya',
  MZ: 'Mizoram',
  NL: 'Nagaland',
  OD: 'Odisha',
  OR: 'Odisha',
  PB: 'Punjab',
  RJ: 'Rajasthan',
  SK: 'Sikkim',
  TN: 'Tamil Nadu',
  TS: 'Telangana',
  TG: 'Telangana',
  TR: 'Tripura',
  UP: 'Uttar Pradesh',
  UK: 'Uttarakhand',
  UA: 'Uttarakhand',
  WB: 'West Bengal',
  AN: 'Andaman and Nicobar Islands',
  CH: 'Chandigarh',
  DD: 'Dadra and Nagar Haveli and Daman and Diu',
  DN: 'Dadra and Nagar Haveli and Daman and Diu',
  DL: 'Delhi',
  JK: 'Jammu and Kashmir',
  LA: 'Ladakh',
  LD: 'Lakshadweep',
  PY: 'Puducherry',
});

const STATE_LOOKUP = new Map(
  INDIAN_STATES.map((name) => [name.toLowerCase().replace(/[^a-z0-9]+/g, ''), name])
);

const PRODUCT_STATUSES = Object.freeze([
  'draft',
  'pending_moderation',
  'published',
  'suspended',
  'rejected',
  'archived',
]);
const ORDER_STATUSES = Object.freeze([
  'pending_payment',
  'paid',
  'processing',
  'shipped',
  'delivered',
  'cancelled',
  'refunded',
]);
const DELIVERY_TYPES = Object.freeze(['invitee', 'host']);
const DELIVERY_TYPE_LABELS = Object.freeze({
  invitee: 'Order placer / invitee',
  host: 'Birthday host premises',
});
const APPLICATION_STATUSES = Object.freeze([
  'submitted',
  'under_review',
  'approved',
  'rejected',
  'more_info_required',
]);

const PAYOUT_MIN_AMOUNT = 1000;
const PAYOUT_HOLD_DAYS = 15;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_PRODUCT_IMAGES = 5;
const DEFAULT_COMMISSION_RATE = 0.15;
const DEFAULT_SHIPPING_FEE = 50;

const clean = (value, max = 500) =>
  String(value === undefined || value === null ? '' : value)
    .trim()
    .slice(0, max);

const lower = (value, max = 200) => clean(value, max).toLowerCase();

function money(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(number * 100) / 100;
}

function asInt(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

function nowIso() {
  return new Date().toISOString();
}

function randomId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
}

function normalizeEmail(value) {
  const email = lower(value, 200);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

/** Indian mobile numbers are stored E.164 so vendor SMS/emails are consistent. */
function normalizePhone(value) {
  const raw = clean(value, 40);
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `+91${digits.slice(1)}`;
  if (raw.startsWith('+') && digits.length >= 8 && digits.length <= 15) return `+${digits}`;
  return '';
}

function normalizeCategory(value) {
  const key = lower(value, 60).replace(/-/g, ' ').replace(/\s+/g, ' ');
  return CATEGORY_ALIASES[key] || CATEGORY_ALIASES[key.replace(/ /g, '_')] || '';
}

function stateKey(value) {
  return clean(value, 80).toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** A state code (KA) or a name (Karnataka) becomes the display name. */
function normalizeStateName(value) {
  const raw = clean(value, 80);
  if (!raw) return '';
  if (/^all(\s+india)?$/i.test(raw)) return '';
  const code = raw.toUpperCase().replace(/[^A-Z]/g, '');
  if (STATE_CODES[code]) return STATE_CODES[code];
  return STATE_LOOKUP.get(stateKey(raw)) || raw;
}

function normalizeSellStates(value) {
  const rows = Array.isArray(value) ? value : String(value || '').split(',');
  return [...new Set(rows.map((state) => normalizeStateName(state)).filter(Boolean))].slice(0, 36);
}

/**
 * A pincode may be exact (`560038`) or a prefix (`560*` / `56`). Prefixes let
 * a vendor describe a city or circle without listing every PIN.
 */
function normalizeSellPincodes(value) {
  const rows = Array.isArray(value) ? value : String(value || '').split(',');
  const out = [];
  for (const row of rows) {
    const raw = clean(row, 20).replace(/\s+/g, '');
    if (!raw) continue;
    const prefix = raw.endsWith('*');
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 3 || digits.length > 6) {
      throw badRequest('Use a 3-6 digit PIN code or prefix (for example 560038 or 560*).');
    }
    out.push(prefix || digits.length < 6 ? `${digits}*` : digits);
    if (out.length >= 100) break;
  }
  return [...new Set(out)];
}

function pincodeMatches(pincode, rule) {
  const pin = clean(pincode, 10).replace(/\D/g, '');
  const target = clean(rule, 20).replace(/\D/g, '');
  if (!pin || !target) return false;
  if (String(rule).endsWith('*') || target.length < 6) return pin.startsWith(target);
  return pin === target;
}

/**
 * Region rule used by the marketplace, host gift picker and checkout guard.
 * No state/PIN on a product means all India. A missing buyer location is not a
 * reason to hide a product; the storefront simply shows every product until a
 * PIN is entered.
 */
function productServes(product, { state = '', pincode = '' } = {}) {
  const row = product && typeof product === 'object' ? product : {};
  if (row.sellAllIndia === true) return true;
  const states = Array.isArray(row.sellStates) ? row.sellStates : [];
  const pincodes = Array.isArray(row.sellPincodes) ? row.sellPincodes : [];
  if (!states.length && !pincodes.length) return true;

  const wantedState = stateKey(state);
  const pin = clean(pincode, 10).replace(/\D/g, '');
  if (!wantedState && !pin) return true;

  if (wantedState && states.length) {
    const stateOk = states.some((name) => stateKey(name) === wantedState);
    if (!stateOk) return false;
  }
  if (pin && pincodes.length) {
    const pinOk = pincodes.some((rule) => pincodeMatches(pin, rule));
    if (!pinOk) return false;
  }
  return true;
}

/** Short label for cards: "All India" or "Karnataka, Maharashtra · PIN 560*". */
function availabilityLabel(product) {
  const row = product && typeof product === 'object' ? product : {};
  if (row.sellAllIndia === true) return 'All India';
  const states = Array.isArray(row.sellStates) ? row.sellStates : [];
  const pincodes = Array.isArray(row.sellPincodes) ? row.sellPincodes : [];
  if (!states.length && !pincodes.length) return 'All India';
  const statePart = states.length ? states.slice(0, 3).join(', ') + (states.length > 3 ? '…' : '') : '';
  const pinPart = pincodes.length ? pincodes.slice(0, 3).join(', ') + (pincodes.length > 3 ? '…' : '') : '';
  return [statePart, pinPart ? `PIN ${pinPart}` : ''].filter(Boolean).join(' · ');
}

function effectivePrice(product) {
  const row = product && typeof product === 'object' ? product : {};
  const price = money(row.price);
  const sale = row.salePrice === null || row.salePrice === undefined ? null : money(row.salePrice);
  return sale && sale < price ? sale : price;
}

function normalizeReturnGift(raw, current = null) {
  const source =
    raw !== undefined && raw !== null && typeof raw === 'object'
      ? raw
      : current !== undefined && current !== null && typeof current === 'object'
        ? current
        : {};
  const enabled = Boolean(source.enabled);

  let unitPrice = source.unitPrice;
  unitPrice = unitPrice === '' || unitPrice === null || unitPrice === undefined ? null : money(unitPrice);
  if (unitPrice !== null && (unitPrice < 1 || unitPrice > 1000000)) {
    if (enabled) throw badRequest('Return-gift unit price must be between ₹1 and ₹10,00,000, or left blank.');
    unitPrice = null;
  }

  let minQty = asInt(source.minQty, 1);
  if (minQty < 1 || minQty > 1000) {
    if (enabled) throw badRequest('Return-gift minimum quantity must be between 1 and 1,000 pieces.');
    minQty = 1;
  }

  let bundleQty = source.bundleQty === '' || source.bundleQty === null || source.bundleQty === undefined
    ? 0
    : asInt(source.bundleQty, 0);
  if (bundleQty < 0 || bundleQty > 1000) {
    if (enabled) throw badRequest('Return-gift bundle size must be between 0 and 1,000 pieces.');
    bundleQty = 0;
  }
  if (bundleQty === 1) {
    if (enabled) throw badRequest('A return-gift bundle needs at least 2 pieces.');
    bundleQty = 0;
  }

  let bundlePrice = source.bundlePrice;
  bundlePrice = bundlePrice === '' || bundlePrice === null || bundlePrice === undefined ? null : money(bundlePrice);
  if (bundlePrice !== null && (bundlePrice < 1 || bundlePrice > 1000000)) {
    if (enabled) throw badRequest('Return-gift bundle price must be between ₹1 and ₹10,00,000, or left blank.');
    bundlePrice = null;
  }
  if (bundleQty > 1 && (bundlePrice === null || bundlePrice <= 0)) {
    if (enabled) throw badRequest('Add a bundle price when you offer a return-gift bundle.');
    bundlePrice = null;
  }
  if (bundleQty <= 1) {
    bundleQty = 0;
    bundlePrice = null;
  }

  return {
    enabled,
    unitPrice,
    minQty,
    bundleQty,
    bundlePrice,
    note: clean(source.note, 240),
  };
}

/**
 * One line's price. A return-gift line can use a special unit price and can be
 * bought as a bundle (`12 for ₹500`): complete bundles use the bundle price and
 * any remainder uses the unit price. A minimum quantity is enforced here so the
 * cart, coupon preview and checkout can never disagree.
 */
function priceLine(product, qty, purpose = 'gift') {
  const row = product && typeof product === 'object' ? product : {};
  const quantity = Math.max(1, asInt(qty, 1));
  const regularUnit = effectivePrice(row);
  if (purpose !== 'return-gift') {
    return {
      purpose: 'gift',
      quantity,
      unitPrice: regularUnit,
      lineTotal: money(regularUnit * quantity),
      bundleQty: 0,
      bundlePrice: null,
      bundleCount: 0,
    };
  }

  const rg = row.returnGift && typeof row.returnGift === 'object' ? row.returnGift : {};
  if (!rg.enabled) throw badRequest(`${row.name || 'This gift'} is not available for return gifts.`);
  const minQty = Math.max(1, asInt(rg.minQty, 1));
  if (quantity < minQty) {
    throw badRequest(`${row.name || 'This gift'} needs at least ${minQty} pieces for a return-gift order.`);
  }
  const unitPrice = rg.unitPrice !== null && rg.unitPrice !== undefined && money(rg.unitPrice) > 0
    ? money(rg.unitPrice)
    : regularUnit;
  const bundleQty = Math.max(0, Math.min(1000, asInt(rg.bundleQty, 0)));
  const bundlePrice = rg.bundlePrice === null || rg.bundlePrice === undefined ? null : money(rg.bundlePrice);
  const useBundle = bundleQty > 1 && bundlePrice !== null && bundlePrice > 0;
  const bundleCount = useBundle ? Math.floor(quantity / bundleQty) : 0;
  const remainder = useBundle ? quantity % bundleQty : quantity;
  return {
    purpose: 'return-gift',
    quantity,
    unitPrice,
    lineTotal: money((useBundle ? bundleCount * bundlePrice : 0) + remainder * unitPrice),
    bundleQty: useBundle ? bundleQty : 0,
    bundlePrice: useBundle ? bundlePrice : null,
    bundleCount,
  };
}

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

function conflict(message) {
  const err = new Error(message);
  err.status = 409;
  return err;
}

function normalizePan(value, { required = false } = {}) {
  const pan = clean(value, 10).toUpperCase();
  if (!pan && !required) return '';
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) {
    throw badRequest('Enter a valid PAN number (for example ABCDE1234F).');
  }
  return pan;
}

function normalizeGst(value) {
  const gst = clean(value, 15).toUpperCase();
  if (!gst) return '';
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gst)) {
    throw badRequest('Enter a valid 15-character GSTIN, or leave it blank.');
  }
  return gst;
}

function bankSecret() {
  const configured = clean(process.env.BANK_ENCRYPTION_KEY, 1000);
  if (configured) return configured;
  if (process.env.NODE_ENV === 'production') {
    const err = new Error(
      'Bank encryption is not configured. Set BANK_ENCRYPTION_KEY before accepting vendor applications.'
    );
    err.status = 503;
    throw err;
  }
  // Local/dev convenience only. Production refuses to encrypt without a real key.
  return `dev-bank-key:${clean(process.env.JWT_SECRET, 1000) || 'little-munchkins-local'}`;
}

function encryptionKey() {
  return crypto.createHash('sha256').update(bankSecret()).digest();
}

/**
 * AES-256-GCM. The ciphertext object is safe to store in Firestore; the account
 * number never appears in a list response or an application email.
 */
function encryptBankDetails(bank) {
  const payload = bank && typeof bank === 'object' ? bank : {};
  const plaintext = JSON.stringify({
    accountNumber: clean(payload.accountNumber, 30).replace(/\s/g, ''),
    ifsc: clean(payload.ifsc, 11).toUpperCase(),
    accountName: clean(payload.accountName, 120),
  });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    v: 1,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: encrypted.toString('base64'),
  };
}

function decryptBankDetails(payload) {
  if (!payload || typeof payload !== 'object' || !payload.data) {
    throw new Error('Encrypted bank details are missing.');
  }
  if (Number(payload.v) !== 1 || payload.alg !== 'aes-256-gcm') {
    throw new Error('Unsupported bank detail format.');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(payload.data, 'base64')), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8'));
}

function normalizeBankDetails(value, { existingSummary = null } = {}) {
  const bank = value && typeof value === 'object' ? value : {};
  const accountNumber = clean(bank.accountNumber, 30).replace(/[\s-]/g, '');
  const ifsc = clean(bank.ifsc, 11).toUpperCase();
  const accountName = clean(bank.accountName, 120);

  // Settings may omit bank details; in that case nothing is changed.
  if (!accountNumber && !ifsc && !accountName && existingSummary) return null;

  if (!/^\d{9,18}$/.test(accountNumber)) {
    throw badRequest('Enter a valid bank account number (9 to 18 digits).');
  }
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
    throw badRequest('Enter a valid 11-character IFSC code (for example HDFC0001234).');
  }
  if (accountName.length < 3) throw badRequest('Enter the name on the bank account.');
  return { accountNumber, ifsc, accountName };
}

function bankSummary(bank) {
  const accountNumber = clean(bank && bank.accountNumber, 30).replace(/\D/g, '');
  return {
    accountLast4: accountNumber ? accountNumber.slice(-4) : '',
    ifsc: clean(bank && bank.ifsc, 11).toUpperCase(),
    accountName: clean(bank && bank.accountName, 120),
  };
}

function normalizeAddress(value, parts = {}) {
  const raw =
    value && typeof value === 'object' && value.address !== undefined ? value.address : value;
  const composed = [
    clean(parts.line1, 160),
    clean(parts.line2, 160),
    clean(parts.city, 80),
    clean(parts.state, 80),
    clean(parts.pincode, 10),
  ]
    .filter(Boolean)
    .join(', ');
  const address = clean(raw, 500) || composed;
  if (address.length < 10) throw badRequest('Enter the full business address.');
  return address;
}

function normalizePostalAddress(value, { required = true } = {}) {
  const raw = value && typeof value === 'object' ? value : {};
  const address = {
    name: clean(raw.name, 120),
    phone: normalizePhone(raw.phone),
    line1: clean(raw.line1, 200),
    line2: clean(raw.line2, 200),
    city: clean(raw.city, 80),
    state: normalizeStateName(raw.state) || clean(raw.state, 80),
    pincode: clean(raw.pincode, 10).replace(/\D/g, ''),
    country: clean(raw.country, 2).toUpperCase() || 'IN',
  };
  if (!required && !Object.values(address).some(Boolean)) return address;
  if (!address.name) throw badRequest('Enter the recipient name.');
  if (!address.phone) throw badRequest('Enter a valid delivery phone number.');
  if (!address.line1) throw badRequest('Enter the delivery address.');
  if (!address.city) throw badRequest('Enter the delivery city.');
  if (!address.state) throw badRequest('Enter the delivery state.');
  if (!/^\d{6}$/.test(address.pincode)) throw badRequest('Enter a valid 6-digit PIN code.');
  return address;
}


function normalizeApplication(body) {
  const raw = body && typeof body === 'object' ? body : {};
  const businessName = clean(raw.businessName, 120);
  if (businessName.length < 2) throw badRequest('Enter your business name.');

  const contactName = clean(raw.contactName, 120);
  if (contactName.length < 2) throw badRequest('Enter the contact person name.');

  const email = normalizeEmail(raw.email);
  if (!email) throw badRequest('Enter a valid business email address.');

  const phone = normalizePhone(raw.phone);
  if (!phone) throw badRequest('Enter a valid mobile number with +91.');

  const category = normalizeCategory(raw.category);
  if (!category) throw badRequest('Choose a business category.');

  const address = normalizeAddress(raw.address || raw.businessAddress, {
    line1: raw.line1,
    line2: raw.line2,
    city: raw.city,
    state: raw.state,
    pincode: raw.pincode,
  });

  const gstNumber = normalizeGst(raw.gstNumber);
  const panNumber = normalizePan(raw.panNumber, { required: true });
  const bank = normalizeBankDetails(raw.bankDetails || raw.bank);
  if (!bank) throw badRequest('Enter your bank account details.');

  if (raw.agreeToTerms !== true) throw badRequest('Please agree to the Little Munchkins vendor terms.');

  return {
    businessName,
    contactName,
    email,
    phone,
    address,
    addressParts: {
      line1: clean(raw.line1, 160),
      line2: clean(raw.line2, 160),
      city: clean(raw.city, 80),
      state: clean(raw.state, 80),
      pincode: clean(raw.pincode, 10).replace(/\D/g, ''),
    },
    category,
    gstNumber,
    panNumber,
    bankDetails: bank,
    businessRegistration: clean(raw.businessRegistration, 500),
    agreeToTerms: true,
  };
}

function normalizeVendorSettings(body) {
  const raw = body && typeof body === 'object' ? body : {};
  const out = {};
  if (raw.businessName !== undefined) {
    const businessName = clean(raw.businessName, 120);
    if (businessName.length < 2) throw badRequest('Enter your business name.');
    out.businessName = businessName;
  }
  if (raw.contactName !== undefined) {
    const contactName = clean(raw.contactName, 120);
    if (contactName.length < 2) throw badRequest('Enter the contact person name.');
    out.contactName = contactName;
  }
  if (raw.phone !== undefined) {
    const phone = normalizePhone(raw.phone);
    if (!phone) throw badRequest('Enter a valid mobile number with +91.');
    out.phone = phone;
  }
  if (raw.address !== undefined || raw.line1 !== undefined) {
    out.address = normalizeAddress(raw.address, raw);
  }
  if (raw.category !== undefined) {
    const category = normalizeCategory(raw.category);
    if (!category) throw badRequest('Choose a business category.');
    out.category = category;
  }
  if (raw.gstNumber !== undefined) out.gstNumber = normalizeGst(raw.gstNumber);
  return out;
}


function normalizeTags(value) {
  const rows = Array.isArray(value) ? value : String(value || '').split(',');
  return [...new Set(rows.map((tag) => clean(tag, 40).toLowerCase()).filter(Boolean))].slice(0, 12);
}

function normalizeProduct(body, { existing = null } = {}) {
  const raw = body && typeof body === 'object' ? body : {};
  const current = existing && typeof existing === 'object' ? existing : {};

  const name = raw.name !== undefined ? clean(raw.name, 160) : clean(current.name, 160);
  if (name.length < 2) throw badRequest('Enter a product name.');

  const description = raw.description !== undefined ? clean(raw.description, 4000) : clean(current.description, 4000);
  if (description.length < 10) throw badRequest('Add a description of at least 10 characters.');

  const category = raw.category !== undefined ? normalizeCategory(raw.category) : normalizeCategory(current.category);
  if (!category) throw badRequest('Choose a product category.');

  const price = money(raw.price !== undefined ? raw.price : current.price);
  if (price < 1 || price > 1000000) throw badRequest('Enter a price between ₹1 and ₹10,00,000.');

  let salePrice = raw.salePrice !== undefined ? raw.salePrice : current.salePrice;
  salePrice = salePrice === '' || salePrice === null || salePrice === undefined ? null : money(salePrice);
  if (salePrice !== null && (salePrice < 1 || salePrice >= price)) {
    throw badRequest('The sale price must be lower than the regular price.');
  }

  const stock = asInt(raw.stock !== undefined ? raw.stock : current.stock, 0);
  if (stock < 0 || stock > 1000000) throw badRequest('Stock must be between 0 and 10,00,000.');

  const sku = clean(raw.sku !== undefined ? raw.sku : current.sku, 60).toUpperCase();
  if (!sku) throw badRequest('Enter a SKU for this product.');

  const weightGrams = asInt(raw.weightGrams !== undefined ? raw.weightGrams : current.weightGrams, 0);
  if (weightGrams <= 0 || weightGrams > 50000) throw badRequest('Enter a product weight between 1 and 50,000 grams.');

  const rawDimensions = raw.dimensions !== undefined ? raw.dimensions : current.dimensions || {};
  const dimensions = {
    length: money(rawDimensions.length),
    width: money(rawDimensions.width),
    height: money(rawDimensions.height),
  };
  if (Object.values(dimensions).some((n) => n <= 0 || n > 1000)) {
    throw badRequest('Enter product dimensions in cm (each side between 0 and 1000).');
  }

  const rawZones = raw.deliveryZones !== undefined ? raw.deliveryZones : current.deliveryZones;
  const zones = (Array.isArray(rawZones) ? rawZones : [])
    .map((zone) => clean(zone, 80))
    .filter(Boolean)
    .slice(0, 20);
  if (!zones.length) zones.push('all_india');

  const rawStates = raw.sellStates !== undefined ? raw.sellStates : current.sellStates;
  const rawPincodes = raw.sellPincodes !== undefined ? raw.sellPincodes : current.sellPincodes;
  let sellStates = normalizeSellStates(rawStates);
  let sellPincodes = normalizeSellPincodes(rawPincodes);
  const rawAllIndia = raw.sellAllIndia !== undefined ? raw.sellAllIndia : current.sellAllIndia;
  const sellAllIndia =
    rawAllIndia === undefined ? !sellStates.length && !sellPincodes.length : Boolean(rawAllIndia);
  if (sellAllIndia) {
    sellStates = [];
    sellPincodes = [];
  } else if (!sellStates.length && !sellPincodes.length) {
    throw badRequest('Choose at least one state or PIN code, or mark the product available across India.');
  }

  const estimatedDeliveryDays = clean(
    raw.estimatedDeliveryDays !== undefined ? raw.estimatedDeliveryDays : current.estimatedDeliveryDays,
    40
  );
  if (!estimatedDeliveryDays) throw badRequest('Enter the estimated delivery time (for example 3-5 days).');

  const returnPolicy = clean(raw.returnPolicy !== undefined ? raw.returnPolicy : current.returnPolicy, 500);
  if (!returnPolicy) throw badRequest('Enter a return policy.');

  const lowStockThreshold = asInt(
    raw.lowStockThreshold !== undefined ? raw.lowStockThreshold : current.lowStockThreshold,
    5
  );
  if (lowStockThreshold < 0 || lowStockThreshold > 100000) {
    throw badRequest('Low-stock alert must be between 0 and 1,00,000 units.');
  }

  const tags = normalizeTags(raw.tags !== undefined ? raw.tags : current.tags);
  const hsnCode = clean(raw.hsnCode !== undefined ? raw.hsnCode : current.hsnCode, 12).toUpperCase();
  if (hsnCode && !/^[0-9A-Z]{4,12}$/.test(hsnCode)) {
    throw badRequest('Enter a valid 4-12 character HSN/SAC code, or leave it blank.');
  }
  const returnGift = normalizeReturnGift(
    raw.returnGift !== undefined ? raw.returnGift : current.returnGift,
    current.returnGift
  );

  const rawImages = raw.images !== undefined ? raw.images : current.images;
  const images = (Array.isArray(rawImages) ? rawImages : []).map((image) => clean(image, 600)).filter(Boolean);
  if (images.length > MAX_PRODUCT_IMAGES) throw badRequest('Add at most 5 product images.');
  for (const image of images) {
    if (!/^(\/api\/marketplace\/images\/[\w.-]+|\/assets\/[\w./-]+|https:\/\/[^\s"'<>]+)$/i.test(image)) {
      throw badRequest('One of the product images is not a valid marketplace image URL.');
    }
  }

  return {
    name,
    description,
    category,
    price,
    salePrice,
    stock,
    sku,
    weightGrams,
    dimensions,
    deliveryZones: zones,
    sellAllIndia,
    sellStates,
    sellPincodes,
    estimatedDeliveryDays,
    returnPolicy,
    lowStockThreshold,
    tags,
    hsnCode,
    returnGift,
    images,
  };
}


function commissionRate() {
  const configured = Number(process.env.MARKETPLACE_COMMISSION_RATE);
  return Number.isFinite(configured) && configured > 0 && configured < 1 ? configured : DEFAULT_COMMISSION_RATE;
}

function shippingFee() {
  const configured = Number(process.env.MARKETPLACE_SHIPPING_FEE);
  return Number.isFinite(configured) && configured >= 0 ? money(configured) : DEFAULT_SHIPPING_FEE;
}

/** Money is calculated in paise, then converted back, so 15% never drifts. */
function splitPayment(subtotal, rate = commissionRate()) {
  const grossPaise = Math.round(money(subtotal) * 100);
  const commissionPaise = Math.round(grossPaise * Number(rate || DEFAULT_COMMISSION_RATE));
  const safeCommission = Math.min(grossPaise, Math.max(0, commissionPaise));
  return {
    platformCommission: safeCommission / 100,
    vendorPayable: (grossPaise - safeCommission) / 100,
  };
}

/* --------------------------- vendor commission --------------------------- */

const VENDOR_COMMISSION_MODES = Object.freeze([
  'percentage',
  'flat_per_order',
  'flat_per_unit',
  'subscription',
]);

const VENDOR_COMMISSION_MODE_LABELS = Object.freeze({
  percentage: 'Percentage of each sale',
  flat_per_order: 'Flat fee per order',
  flat_per_unit: 'Flat fee per unit sold',
  subscription: 'Fixed subscription (not charged per order)',
});

const clampMoney = (value, max = 1000000) => {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? money(Math.min(max, number)) : 0;
};

/** One policy shape for both the platform default and a vendor override. */
function normalizeVendorCommissionPolicy(raw, fallback = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const base = fallback && typeof fallback === 'object' ? fallback : {};
  const percent = (value, fallbackValue) => {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) return Number(fallbackValue) || 0;
    return Math.min(0.99, number >= 1 ? number / 100 : number);
  };
  const mode = VENDOR_COMMISSION_MODES.includes(String(source.mode || '').toLowerCase())
    ? String(source.mode).toLowerCase()
    : VENDOR_COMMISSION_MODES.includes(String(base.mode || '').toLowerCase())
      ? String(base.mode).toLowerCase()
      : 'percentage';
  return {
    mode,
    percentage: percent(source.percentage, base.percentage || DEFAULT_COMMISSION_RATE),
    flatPerOrder: clampMoney(
      source.flatPerOrder !== undefined ? source.flatPerOrder : base.flatPerOrder
    ),
    flatPerUnit: clampMoney(
      source.flatPerUnit !== undefined ? source.flatPerUnit : base.flatPerUnit
    ),
    minOrderValue: clampMoney(
      source.minOrderValue !== undefined ? source.minOrderValue : base.minOrderValue
    ),
    minQty: Math.max(
      0,
      Math.min(100000, asInt(source.minQty !== undefined ? source.minQty : base.minQty, 0))
    ),
    subscriptionAmount: clampMoney(
      source.subscriptionAmount !== undefined ? source.subscriptionAmount : base.subscriptionAmount
    ),
    subscriptionIntervalDays: Math.max(
      1,
      Math.min(
        365,
        asInt(
          source.subscriptionIntervalDays !== undefined
            ? source.subscriptionIntervalDays
            : base.subscriptionIntervalDays,
          30
        )
      )
    ),
    holdDays: Math.max(
      0,
      Math.min(180, asInt(source.holdDays !== undefined ? source.holdDays : base.holdDays, 15))
    ),
  };
}

/**
 * A vendor may override the platform policy. Empty fields fall back to the
 * global policy, so a single Super Admin change applies to every vendor that
 * has not been given its own deal.
 */
function effectiveVendorCommissionPolicy(globalPolicy, vendor) {
  const global = normalizeVendorCommissionPolicy(globalPolicy);
  const raw =
    vendor && vendor.commissionPolicy && typeof vendor.commissionPolicy === 'object'
      ? vendor.commissionPolicy
      : {};
  const hasOverride = Object.values(raw).some((value) => value !== '' && value !== null && value !== undefined);
  if (!hasOverride) return global;
  return normalizeVendorCommissionPolicy(raw, global);
}

/** What the platform keeps from one vendor order, according to the policy. */
function vendorCommissionForSale(policy, { subtotal = 0, quantity = 0 } = {}) {
  const normalized = normalizeVendorCommissionPolicy(policy);
  const gross = Math.max(0, money(subtotal));
  const units = Math.max(0, asInt(quantity, 0));
  if (normalized.minOrderValue > 0 && gross < normalized.minOrderValue) {
    return { amount: 0, mode: normalized.mode, policy: normalized, waived: 'below_min_order_value' };
  }
  if (normalized.minQty > 0 && units < normalized.minQty) {
    return { amount: 0, mode: normalized.mode, policy: normalized, waived: 'below_min_qty' };
  }

  let amount = 0;
  if (normalized.mode === 'percentage') amount = gross * normalized.percentage;
  else if (normalized.mode === 'flat_per_order') amount = normalized.flatPerOrder;
  else if (normalized.mode === 'flat_per_unit') amount = normalized.flatPerUnit * units;
  else amount = 0;

  return {
    amount: money(Math.min(gross, Math.max(0, amount))),
    mode: normalized.mode,
    policy: normalized,
    waived: '',
  };
}

/** Same split shape as `splitPayment`, plus the policy snapshot to store. */
function vendorSaleSplit(subtotal, policy, quantity) {
  const gross = money(subtotal);
  const commission = vendorCommissionForSale(policy, { subtotal: gross, quantity });
  return {
    platformCommission: commission.amount,
    vendorPayable: money(gross - commission.amount),
    commissionMode: commission.mode,
    commissionPolicy: commission.policy,
    commissionWaived: commission.waived,
  };
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password || ''), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const expected = Buffer.from(parts[2], 'hex');
    const actual = crypto.scryptSync(String(password || ''), parts[1], expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function generatePassword() {
  return `Lm${crypto.randomBytes(6).toString('base64url')}!${crypto.randomBytes(2).toString('hex')}`;
}

function publicVendor(vendor) {
  const bank = vendor && vendor.bankSummary && typeof vendor.bankSummary === 'object' ? vendor.bankSummary : {};
  return {
    id: vendor.id,
    businessName: vendor.businessName || '',
    contactName: vendor.contactName || '',
    email: vendor.email || '',
    phone: vendor.phone || '',
    address: vendor.address || '',
    category: vendor.category || 'other',
    categoryLabel: CATEGORY_LABELS[vendor.category] || 'Other',
    gstNumber: vendor.gstNumber || '',
    panNumber: vendor.panNumber || '',
    status: vendor.status || 'approved',
    commissionRate: Number(vendor.commissionRate) || commissionRate(),
    bank: {
      accountLast4: clean(bank.accountLast4, 4),
      ifsc: clean(bank.ifsc, 11),
      accountName: clean(bank.accountName, 120),
      changePending: Boolean(vendor.bankChangeRequest && vendor.bankChangeRequest.status === 'pending'),
    },
    createdAt: vendor.createdAt || null,
    approvedAt: vendor.approvedAt || null,
    approvedBy: vendor.approvedBy || null,
  };
}

function publicProduct(product, { includeStock = true } = {}) {
  const price = money(product.price);
  const salePrice = product.salePrice === null || product.salePrice === undefined ? null : money(product.salePrice);
  const effectivePrice = salePrice && salePrice < price ? salePrice : price;
  const stock = asInt(product.stock, 0);
  const lowStockThreshold = asInt(product.lowStockThreshold, 5);
  const sellStates = Array.isArray(product.sellStates) ? product.sellStates : [];
  const sellPincodes = Array.isArray(product.sellPincodes) ? product.sellPincodes : [];
  const sellAllIndia =
    product.sellAllIndia === true ||
    (product.sellAllIndia === undefined && !sellStates.length && !sellPincodes.length);
  const rawReturnGift = product.returnGift && typeof product.returnGift === 'object' ? product.returnGift : {};
  const returnGift = {
    enabled: Boolean(rawReturnGift.enabled),
    unitPrice:
      rawReturnGift.unitPrice === null || rawReturnGift.unitPrice === undefined
        ? null
        : money(rawReturnGift.unitPrice),
    minQty: Math.max(1, asInt(rawReturnGift.minQty, 1)),
    bundleQty: Math.max(0, asInt(rawReturnGift.bundleQty, 0)),
    bundlePrice:
      rawReturnGift.bundlePrice === null || rawReturnGift.bundlePrice === undefined
        ? null
        : money(rawReturnGift.bundlePrice),
    note: rawReturnGift.note || '',
  };
  return {
    id: product.id,
    vendorId: product.vendorId,
    vendorName: product.vendorName || '',
    name: product.name || '',
    description: product.description || '',
    category: product.category || 'other',
    categoryLabel: CATEGORY_LABELS[product.category] || 'Other',
    images: Array.isArray(product.images) ? product.images : [],
    price,
    salePrice,
    effectivePrice,
    discountPercent: salePrice && salePrice < price ? Math.round(((price - salePrice) / price) * 100) : 0,
    stock: includeStock ? stock : undefined,
    inStock: stock > 0,
    lowStock: includeStock && stock > 0 && stock <= lowStockThreshold,
    lowStockThreshold,
    soldCount: asInt(product.soldCount, 0),
    sku: product.sku || '',
    hsnCode: product.hsnCode || '',
    tags: Array.isArray(product.tags) ? product.tags : [],
    weightGrams: asInt(product.weightGrams, 0),
    dimensions: product.dimensions || { length: 0, width: 0, height: 0 },
    deliveryZones: Array.isArray(product.deliveryZones) ? product.deliveryZones : [],
    sellAllIndia,
    sellStates,
    sellPincodes,
    availabilityLabel: availabilityLabel({ ...product, sellAllIndia, sellStates, sellPincodes }),
    returnGift,
    returnGiftEligible: returnGift.enabled,
    returnGiftPrice: returnGift.enabled ? returnGift.unitPrice || effectivePrice : effectivePrice,
    estimatedDeliveryDays: product.estimatedDeliveryDays || '',
    returnPolicy: product.returnPolicy || '',
    status: product.status || 'draft',
    rejectionReason: product.rejectionReason || null,
    editRequested: Boolean(product.editRequested),
    editRequestNote: product.editRequestNote || '',
    moderatedAt: product.moderatedAt || null,
    publishedAt: product.publishedAt || null,
    suspendedAt: product.suspendedAt || null,
    archivedAt: product.archivedAt || null,
    createdAt: product.createdAt || null,
    updatedAt: product.updatedAt || null,
  };
}


function applicationView(application) {
  return {
    id: application.id,
    businessName: application.businessName || '',
    contactName: application.contactName || '',
    email: application.email || '',
    phone: application.phone || '',
    address: application.address || '',
    category: application.category || 'other',
    categoryLabel: CATEGORY_LABELS[application.category] || 'Other',
    gstNumber: application.gstNumber || '',
    panNumber: application.panNumber || '',
    bank: application.bankSummary || { accountLast4: '', ifsc: '', accountName: '' },
    status: application.status || 'submitted',
    // Task 14B: Super Admin can see that the phone answered an OTP.
    phoneVerified: application.phoneVerified === true,
    phoneVerifiedAt: application.phoneVerifiedAt || null,
    submittedAt: application.submittedAt || null,
    reviewedAt: application.reviewedAt || null,
    reviewedBy: application.reviewedBy || null,
    reviewNotes: application.reviewNotes || null,
    rejectionReason: application.rejectionReason || null,
    vendorId: application.vendorId || null,
  };
}

function orderVendorView(order, { includeAddress = false } = {}) {
  const deliveryType = DELIVERY_TYPES.includes(order.deliveryType) ? order.deliveryType : 'invitee';
  const view = {
    id: order.id,
    orderNumber: order.orderNumber || '',
    tenantId: order.tenantId || '',
    tenantSlug: order.tenantSlug || '',
    vendorId: order.vendorId || '',
    items: Array.isArray(order.items) ? order.items : [],
    subtotal: money(order.subtotal),
    shippingFee: money(order.shippingFee),
    total: money(order.total),
    platformCommission: money(order.platformCommission),
    vendorPayout: money(order.vendorPayout),
    status: order.status || 'pending_payment',
    paymentProvider: order.paymentProvider || 'cashfree',
    paymentOrderId: order.paymentOrderId || '',
    trackingNumber: order.trackingNumber || null,
    carrier: order.carrier || '',
    trackingUrl: order.trackingUrl || '',
    deliveryType,
    deliveryTypeLabel: DELIVERY_TYPE_LABELS[deliveryType],
    shippingProvider: order.shippingProvider || 'manual',
    shippingProviderName: order.shippingProviderName || 'Manual shipping',
    shippingMode: order.shippingMode || 'flat',
    shippingEta: order.shippingEta || '',
    shipmentId: order.shipmentId || '',
    shipmentStatus: order.shipmentStatus || '',
    buyerName: order.buyer && order.buyer.name ? order.buyer.name : '',
    createdAt: order.createdAt || null,
    paidAt: order.paidAt || null,
    processingAt: order.processingAt || null,
    shippedAt: order.shippedAt || null,
    deliveredAt: order.deliveredAt || null,
    cancelledAt: order.cancelledAt || null,
    refundedAt: order.refundedAt || null,
  };
  if (includeAddress && ['paid', 'processing', 'shipped', 'delivered', 'refunded'].includes(view.status)) {
    view.shippingAddress = order.shippingAddress || {};
    view.buyer = order.buyer || {};
  }
  return view;
}

function canTransitionOrder(from, to) {
  const transitions = {
    paid: ['processing', 'cancelled'],
    processing: ['shipped', 'cancelled'],
    shipped: ['delivered'],
    delivered: [],
    cancelled: [],
    refunded: [],
    pending_payment: [],
  };
  return Boolean(transitions[from] && transitions[from].includes(to));
}

function imageInfo(contentType) {
  const type = lower(contentType, 80).split(';')[0];
  if (type === 'image/jpeg' || type === 'image/jpg') return { ext: 'jpg', mime: 'image/jpeg' };
  if (type === 'image/png') return { ext: 'png', mime: 'image/png' };
  if (type === 'image/webp') return { ext: 'webp', mime: 'image/webp' };
  return null;
}

function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buffer.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP') {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

function startOfMonth(value = new Date()) {
  const date = new Date(value);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)).toISOString();
}

module.exports = {
  COLLECTIONS,
  CATEGORIES,
  CATEGORY_LABELS,
  INDIAN_STATES,
  PRODUCT_STATUSES,
  ORDER_STATUSES,
  DELIVERY_TYPES,
  DELIVERY_TYPE_LABELS,
  APPLICATION_STATUSES,
  PAYOUT_MIN_AMOUNT,
  PAYOUT_HOLD_DAYS,
  MAX_IMAGE_BYTES,
  MAX_PRODUCT_IMAGES,
  DEFAULT_COMMISSION_RATE,
  clean,
  lower,
  money,
  asInt,
  nowIso,
  randomId,
  normalizeEmail,
  normalizePhone,
  normalizeCategory,
  normalizeStateName,
  normalizeSellStates,
  normalizeSellPincodes,
  normalizeReturnGift,
  normalizePan,
  normalizeGst,
  normalizeBankDetails,
  normalizeAddress,
  normalizePostalAddress,
  normalizeApplication,
  normalizeVendorSettings,
  normalizeProduct,
  encryptBankDetails,
  decryptBankDetails,
  bankSummary,
  effectivePrice,
  priceLine,
  productServes,
  availabilityLabel,
  splitPayment,
  commissionRate,
  VENDOR_COMMISSION_MODES,
  VENDOR_COMMISSION_MODE_LABELS,
  normalizeVendorCommissionPolicy,
  effectiveVendorCommissionPolicy,
  vendorCommissionForSale,
  vendorSaleSplit,
  shippingFee,
  hashPassword,
  verifyPassword,
  generatePassword,
  publicVendor,
  publicProduct,
  applicationView,
  orderVendorView,
  canTransitionOrder,
  imageInfo,
  detectImageType,
  startOfMonth,
  badRequest,
  conflict,
};

