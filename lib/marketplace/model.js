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

const PRODUCT_STATUSES = Object.freeze(['draft', 'pending_moderation', 'published', 'rejected', 'archived']);
const ORDER_STATUSES = Object.freeze([
  'pending_payment',
  'paid',
  'processing',
  'shipped',
  'delivered',
  'cancelled',
  'refunded',
]);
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
    state: clean(raw.state, 80),
    pincode: clean(raw.pincode, 10).replace(/\D/g, ''),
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

  const estimatedDeliveryDays = clean(
    raw.estimatedDeliveryDays !== undefined ? raw.estimatedDeliveryDays : current.estimatedDeliveryDays,
    40
  );
  if (!estimatedDeliveryDays) throw badRequest('Enter the estimated delivery time (for example 3-5 days).');

  const returnPolicy = clean(raw.returnPolicy !== undefined ? raw.returnPolicy : current.returnPolicy, 500);
  if (!returnPolicy) throw badRequest('Enter a return policy.');

  const rawImages = raw.images !== undefined ? raw.images : current.images;
  const images = (Array.isArray(rawImages) ? rawImages : []).map((image) => clean(image, 600)).filter(Boolean);
  if (images.length > MAX_PRODUCT_IMAGES) throw badRequest('Add at most 5 product images.');
  for (const image of images) {
    if (!/^(\/api\/marketplace\/images\/[\w.-]+|\/assets\/[\w./-]+|https:\/\/[\w./?=&%-]+)$/.test(image)) {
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
    estimatedDeliveryDays,
    returnPolicy,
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
    effectivePrice: salePrice && salePrice < price ? salePrice : price,
    stock: includeStock ? asInt(product.stock, 0) : undefined,
    inStock: asInt(product.stock, 0) > 0,
    sku: product.sku || '',
    weightGrams: asInt(product.weightGrams, 0),
    dimensions: product.dimensions || { length: 0, width: 0, height: 0 },
    deliveryZones: Array.isArray(product.deliveryZones) ? product.deliveryZones : [],
    estimatedDeliveryDays: product.estimatedDeliveryDays || '',
    returnPolicy: product.returnPolicy || '',
    status: product.status || 'draft',
    rejectionReason: product.rejectionReason || null,
    editRequested: Boolean(product.editRequested),
    editRequestNote: product.editRequestNote || '',
    moderatedAt: product.moderatedAt || null,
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
  const view = {
    id: order.id,
    tenantId: order.tenantId || '',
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
  PRODUCT_STATUSES,
  ORDER_STATUSES,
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
  splitPayment,
  commissionRate,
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

