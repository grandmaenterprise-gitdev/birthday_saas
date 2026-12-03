'use strict';

/**
 * Partner programme domain model.
 *
 * Partners (party organisers, restaurants, venues and referral agents) send
 * parents to Little Munchkins and earn a commission when a referral converts
 * into a paid site. The same partner may also create a site on a parent's
 * behalf, which is only allowed after the parent approves a consent code.
 *
 * Like lib/marketplace/model.js this file is side-effect free: validation,
 * money maths, hashing and the public views used by routes.js live here so a
 * script or test can exercise them without a store.
 */

const crypto = require('crypto');

const COLLECTIONS = Object.freeze({
  applications: 'partnerApplications',
  partners: 'partners',
  referrals: 'referrals',
  commissions: 'partnerCommissions',
  delegatedTenants: 'delegatedTenants',
  payouts: 'partnerPayouts',
  consents: 'partnerConsents',
});

const BUSINESS_TYPES = Object.freeze(['party_organizer', 'restaurant', 'venue', 'referral_agent', 'other']);

const BUSINESS_TYPE_LABELS = Object.freeze({
  party_organizer: 'Party organizer',
  restaurant: 'Restaurant',
  venue: 'Event venue',
  referral_agent: 'Referral agent',
  other: 'Other',
});

const APPLICATION_STATUSES = Object.freeze([
  'submitted',
  'under_review',
  'approved',
  'rejected',
  'more_info_required',
]);

const COMMISSION_TYPES = Object.freeze(['percentage', 'fixed_per_referral', 'fixed_per_conversion']);
const COMMISSION_TYPE_LABELS = Object.freeze({
  percentage: 'Percentage of subscription revenue',
  fixed_per_referral: 'Fixed amount per referral',
  fixed_per_conversion: 'Fixed amount per conversion',
});

const REFERRAL_STATUSES = Object.freeze(['clicked', 'signed_up', 'converted', 'expired']);
const PAYOUT_STATUSES = Object.freeze(['requested', 'approved', 'paid', 'rejected']);
const CONSENT_STATUSES = Object.freeze(['pending', 'verified', 'approved', 'declined', 'expired']);

const DEFAULT_PARTNER_COMMISSION = Object.freeze({
  percentage: 0.1,
  fixedPerReferral: 500,
  fixedPerConversion: 1000,
  holdDays: 15,
  payoutMinAmount: 1000,
  attributionDays: 30,
});

const CONSENT_TTL_MS = 30 * 60 * 1000; // the parent has 30 minutes to share the code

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

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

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

/** Indian numbers are stored E.164 so consent SMS and payouts stay consistent. */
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

function normalizePan(value, { required = true } = {}) {
  const pan = clean(value, 10).toUpperCase().replace(/\s/g, '');
  if (!pan) {
    if (required) throw badRequest('Enter your PAN number.');
    return '';
  }
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) {
    throw badRequest('Enter a valid 10-character PAN (for example ABCDE1234F).');
  }
  return pan;
}

function normalizeGst(value) {
  const gst = clean(value, 15).toUpperCase().replace(/\s/g, '');
  if (!gst) return '';
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gst)) {
    throw badRequest('Enter a valid 15-character GSTIN, or leave it blank.');
  }
  return gst;
}

function normalizeWebsite(value) {
  const raw = clean(value, 200);
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(raw)) return `https://${raw}`;
  throw badRequest('Enter a website address like https://example.com, or leave it blank.');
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

function normalizeApplication(body) {
  const raw = body && typeof body === 'object' ? body : {};
  const businessName = clean(raw.businessName, 120);
  const contactName = clean(raw.contactName, 120);
  const email = normalizeEmail(raw.email);
  const phone = normalizePhone(raw.phone);
  const businessType = lower(raw.businessType, 40);
  const address = clean(raw.address, 300);
  const city = clean(raw.city, 80);

  if (businessName.length < 2) throw badRequest('Enter your business or organisation name.');
  if (contactName.length < 2) throw badRequest('Enter the name of the person we should contact.');
  if (!email) throw badRequest('Enter a valid email address.');
  if (!phone) throw badRequest('Enter a valid mobile number.');
  if (!BUSINESS_TYPES.includes(businessType)) throw badRequest('Choose the kind of business you run.');
  if (address.length < 5) throw badRequest('Enter your business address.');
  if (city.length < 2) throw badRequest('Enter your city.');

  const panNumber = normalizePan(raw.panNumber);
  const gstNumber = normalizeGst(raw.gstNumber);
  const website = normalizeWebsite(raw.website);

  if (raw.agreeToTerms !== true) {
    throw badRequest('Please accept the partner terms to continue.');
  }

  return {
    businessName,
    contactName,
    email,
    phone,
    businessType,
    address,
    city,
    panNumber,
    gstNumber,
    website,
    agreeToTerms: true,
  };
}

/**
 * Task 14C: Super Admin can create an approved partner directly (an existing
 * relationship, a phone signup, a booth at an event) without an application.
 * PAN/GST/website stay optional here; the payout account is added later.
 */
function normalizeAdminPartner(body) {
  const raw = body && typeof body === 'object' ? body : {};
  const businessName = clean(raw.businessName, 120);
  const contactName = clean(raw.contactName, 120);
  const email = normalizeEmail(raw.email);
  const phone = normalizePhone(raw.phone);
  const businessType = lower(raw.businessType, 40) || 'referral_agent';
  const address = clean(raw.address, 300) || 'Added by Little Munchkins';
  const city = clean(raw.city, 80) || '';

  if (businessName.length < 2) throw badRequest('Enter the business or organisation name.');
  if (contactName.length < 2) throw badRequest('Enter the contact name.');
  if (!email) throw badRequest('Enter a valid email address.');
  if (!phone) throw badRequest('Enter a valid mobile number.');
  if (!BUSINESS_TYPES.includes(businessType)) throw badRequest('Choose the kind of business.');

  return {
    businessName,
    contactName,
    email,
    phone,
    businessType,
    address,
    city,
    panNumber: normalizePan(raw.panNumber, { required: false }),
    gstNumber: normalizeGst(raw.gstNumber),
    website: normalizeWebsite(raw.website),
    commissionGroup: clean(raw.commissionGroup, 60),
  };
}

function normalizeProfile(body) {
  const raw = body && typeof body === 'object' ? body : {};
  const patch = {};

  if (raw.businessName !== undefined) {
    const name = clean(raw.businessName, 120);
    if (name.length < 2) throw badRequest('Enter your business name.');
    patch.businessName = name;
  }
  if (raw.contactName !== undefined) {
    const name = clean(raw.contactName, 120);
    if (name.length < 2) throw badRequest('Enter the contact name.');
    patch.contactName = name;
  }
  if (raw.phone !== undefined) {
    const phone = normalizePhone(raw.phone);
    if (!phone) throw badRequest('Enter a valid mobile number.');
    patch.phone = phone;
  }
  if (raw.businessType !== undefined) {
    const type = lower(raw.businessType, 40);
    if (!BUSINESS_TYPES.includes(type)) throw badRequest('Choose a valid business type.');
    patch.businessType = type;
  }
  if (raw.address !== undefined) {
    const address = clean(raw.address, 300);
    if (address.length < 5) throw badRequest('Enter your business address.');
    patch.address = address;
  }
  if (raw.city !== undefined) {
    const city = clean(raw.city, 80);
    if (city.length < 2) throw badRequest('Enter your city.');
    patch.city = city;
  }
  if (raw.gstNumber !== undefined) patch.gstNumber = normalizeGst(raw.gstNumber);
  if (raw.website !== undefined) patch.website = normalizeWebsite(raw.website);

  return patch;
}

/* ------------------------------- payout account ---------------------------- */

function payoutSecret() {
  const configured = clean(process.env.BANK_ENCRYPTION_KEY, 1000);
  if (configured) return configured;
  if (process.env.NODE_ENV === 'production') {
    const err = new Error(
      'Payout encryption is not configured. Set BANK_ENCRYPTION_KEY before accepting partner payouts.'
    );
    err.status = 503;
    throw err;
  }
  return `dev-partner-payout:${clean(process.env.JWT_SECRET, 1000) || 'little-munchkins-local'}`;
}

function payoutKey() {
  return crypto.createHash('sha256').update(payoutSecret()).digest();
}

/** AES-256-GCM; the account number never appears in a list response or email. */
function encryptPayoutAccount(account) {
  const payload = account && typeof account === 'object' ? account : {};
  const plaintext = JSON.stringify({
    method: payload.method,
    upiId: clean(payload.upiId, 120),
    accountNumber: clean(payload.accountNumber, 30).replace(/\s/g, ''),
    ifsc: clean(payload.ifsc, 11).toUpperCase(),
    accountName: clean(payload.accountName, 120),
  });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', payoutKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    v: 1,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: encrypted.toString('base64'),
  };
}

function decryptPayoutAccount(payload) {
  if (!payload || typeof payload !== 'object' || !payload.data) {
    throw new Error('Encrypted payout details are missing.');
  }
  if (Number(payload.v) !== 1 || payload.alg !== 'aes-256-gcm') {
    throw new Error('Unsupported payout detail format.');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', payoutKey(), Buffer.from(payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(payload.data, 'base64')), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8'));
}

function normalizePayoutAccount(value) {
  const raw = value && typeof value === 'object' ? value : {};
  const method = lower(raw.method, 20) || 'upi';

  if (method === 'upi') {
    const upiId = clean(raw.upiId, 120).toLowerCase();
    if (!/^[a-z0-9._-]{2,64}@[a-z]{2,32}$/.test(upiId)) {
      throw badRequest('Enter a valid UPI ID (for example business@okhdfcbank).');
    }
    const accountName = clean(raw.accountName, 120);
    if (accountName.length < 3) throw badRequest('Enter the name on the UPI account.');
    return { method: 'upi', upiId, accountName };
  }

  if (method === 'bank') {
    const accountNumber = clean(raw.accountNumber, 30).replace(/[\s-]/g, '');
    const ifsc = clean(raw.ifsc, 11).toUpperCase();
    const accountName = clean(raw.accountName, 120);
    if (!/^\d{9,18}$/.test(accountNumber)) {
      throw badRequest('Enter a valid bank account number (9 to 18 digits).');
    }
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
      throw badRequest('Enter a valid 11-character IFSC code (for example HDFC0001234).');
    }
    if (accountName.length < 3) throw badRequest('Enter the name on the bank account.');
    return { method: 'bank', accountNumber, ifsc, accountName };
  }

  throw badRequest('Choose UPI or a bank account for payouts.');
}

function payoutSummary(account) {
  const payload = account && typeof account === 'object' ? account : {};
  if (payload.method === 'upi') {
    return { method: 'upi', upiId: clean(payload.upiId, 120), accountName: clean(payload.accountName, 120) };
  }
  const digits = clean(payload.accountNumber, 30).replace(/\D/g, '');
  return {
    method: 'bank',
    accountLast4: digits ? digits.slice(-4) : '',
    ifsc: clean(payload.ifsc, 11).toUpperCase(),
    accountName: clean(payload.accountName, 120),
  };
}

/* --------------------------------- passwords -------------------------------- */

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
  return `Pt${crypto.randomBytes(6).toString('base64url')}!${crypto.randomBytes(2).toString('hex')}`;
}

/* -------------------------------- commission -------------------------------- */

/** Merges the partner block of `config/platform.commission` over the defaults. */
function commissionConfig(doc) {
  const raw = doc && typeof doc === 'object' ? doc : {};
  const partner = raw.partner && typeof raw.partner === 'object' ? raw.partner : raw;
  const percentage = Number(partner.percentage);
  const fixedPerReferral = Number(partner.fixedPerReferral);
  const fixedPerConversion = Number(partner.fixedPerConversion);
  return {
    percentage:
      Number.isFinite(percentage) && percentage >= 0 && percentage < 1
        ? percentage
        : DEFAULT_PARTNER_COMMISSION.percentage,
    fixedPerReferral:
      Number.isFinite(fixedPerReferral) && fixedPerReferral >= 0
        ? money(fixedPerReferral)
        : DEFAULT_PARTNER_COMMISSION.fixedPerReferral,
    fixedPerConversion:
      Number.isFinite(fixedPerConversion) && fixedPerConversion >= 0
        ? money(fixedPerConversion)
        : DEFAULT_PARTNER_COMMISSION.fixedPerConversion,
    holdDays: clamp(asInt(partner.holdDays, DEFAULT_PARTNER_COMMISSION.holdDays), 0, 180),
    payoutMinAmount:
      Number.isFinite(Number(partner.payoutMinAmount)) && Number(partner.payoutMinAmount) >= 0
        ? money(partner.payoutMinAmount)
        : DEFAULT_PARTNER_COMMISSION.payoutMinAmount,
    attributionDays: clamp(
      asInt(partner.attributionDays, DEFAULT_PARTNER_COMMISSION.attributionDays),
      1,
      180
    ),
  };
}

/**
 * What a partner earns for one converted subscription. A percentage partner
 * earns a share of the paid amount; fixed types earn a flat fee. The result is
 * always rounded to paise and never exceeds the gross amount.
 */
function commissionAmount(partner, grossAmount, config) {
  const gross = Math.max(0, money(grossAmount));
  const type = COMMISSION_TYPES.includes(partner && partner.commissionType)
    ? partner.commissionType
    : 'percentage';
  const configured = Number(partner && partner.commissionValue);
  let amount = 0;

  if (type === 'percentage') {
    const rate =
      Number.isFinite(configured) && configured >= 0 && configured < 1
        ? configured
        : (config && config.percentage) || DEFAULT_PARTNER_COMMISSION.percentage;
    amount = Math.round(gross * 100 * rate) / 100;
  } else if (type === 'fixed_per_referral') {
    amount =
      Number.isFinite(configured) && configured >= 0
        ? configured
        : (config && config.fixedPerReferral) || DEFAULT_PARTNER_COMMISSION.fixedPerReferral;
  } else {
    amount =
      Number.isFinite(configured) && configured >= 0
        ? configured
        : (config && config.fixedPerConversion) || DEFAULT_PARTNER_COMMISSION.fixedPerConversion;
  }

  return money(Math.min(gross, Math.max(0, amount)));
}

/* ------------------------------- referral code ------------------------------ */

/**
 * Task 14C: Super Admin can generate a cryptographically secure code, or type a
 * custom one (PRIYA10). Both must follow the same public rules so a code always
 * survives a URL, a phone call and a printed flyer.
 */
const REFERRAL_CODE_MIN = 6;
const REFERRAL_CODE_MAX = 12;
const REFERRAL_CODE_RE = /^[A-Z0-9-]{6,12}$/;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RESERVED_REFERRAL_CODES = new Set([
  'ADMIN',
  'ADMINS',
  'TEST',
  'TESTING',
  'SUPPORT',
  'SUPER',
  'SUPERADMIN',
  'PARTNER',
  'PARTNERS',
  'VENDOR',
  'VENDORS',
  'STAFF',
  'OFFICIAL',
  'LITTLEMUNCHKINS',
  'LITTLEMUNCHKIN',
  'LITTLE-MUNCHKINS',
  'REFERRAL',
  'REFERRALS',
  'COUPON',
  'COUPONS',
  'FREE',
  'NULL',
  'UNDEFINED',
]);

/** A mixed-case 8-character base, e.g. `MAG1C-X9F2`, never ambiguous. */
function generateSecureReferralCode() {
  const pick = () => CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  const first = Array.from({ length: 5 }, pick).join('');
  const second = Array.from({ length: 4 }, pick).join('');
  return `${first}-${second}`;
}

/** Uppercases and validates a code. Throws a 400 with a human reason. */
function normalizeReferralCode(value) {
  const code = clean(value, 40).toUpperCase().replace(/\s+/g, '');
  if (!code) throw badRequest('Enter a referral code or generate one.');
  if (RESERVED_REFERRAL_CODES.has(code)) {
    throw badRequest(`“${code}” is reserved. Pick another code.`);
  }
  if (code.length < REFERRAL_CODE_MIN || code.length > REFERRAL_CODE_MAX) {
    throw badRequest(`A referral code must be ${REFERRAL_CODE_MIN}-${REFERRAL_CODE_MAX} characters.`);
  }
  if (!REFERRAL_CODE_RE.test(code)) {
    throw badRequest('A referral code can only use letters, numbers and hyphens.');
  }
  return code;
}

/** True when the code already belongs to a partner or a pending application. */
async function referralCodeExists(listPartners, listApplications, code) {
  const wanted = String(code || '').toUpperCase();
  if (!wanted) return false;
  const [partners, applications] = await Promise.all([listPartners(), listApplications()]);
  return (
    partners.some((row) => String(row.referralCode || '').toUpperCase() === wanted) ||
    applications.some((row) => String(row.referralCode || '').toUpperCase() === wanted)
  );
}

/**
 * An 8-character uppercase code that is easy to read over the phone
 * ("MAGICMOM"). Ambiguous characters (0/O, 1/I) are dropped from the random
 * suffix so a partner can dictate it.
 */
function referralCodeFor(businessName, attempt = 0) {
  const base = clean(businessName, 40)
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, attempt === 0 ? 8 : 5);
  if (base.length >= 6) return base.slice(0, 8);
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let index = 0; index < 8 - base.length; index += 1) {
    suffix += alphabet[crypto.randomInt(0, alphabet.length)];
  }
  return `${base}${suffix}`.slice(0, 8).padEnd(8, alphabet[crypto.randomInt(0, alphabet.length)]);
}

async function uniqueReferralCode(businessName, exists) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    let candidate = referralCodeFor(businessName, attempt);
    if (attempt > 0) {
      // A deterministic attempt could collide forever; mix in randomness.
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let suffix = '';
      for (let index = 0; index < 3; index += 1) suffix += alphabet[crypto.randomInt(0, alphabet.length)];
      candidate = `${candidate.slice(0, 5)}${suffix}`;
    }
    if (!(await exists(candidate))) return candidate;
  }
  throw conflict('Could not generate a unique referral code. Please try again.');
}

/* ----------------------------------- views ---------------------------------- */

function publicPartner(partner) {
  const payout =
    partner && partner.payoutAccountSummary && typeof partner.payoutAccountSummary === 'object'
      ? partner.payoutAccountSummary
      : {};
  return {
    id: partner.id,
    businessName: partner.businessName || '',
    contactName: partner.contactName || '',
    email: partner.email || '',
    phone: partner.phone || '',
    businessType: partner.businessType || 'other',
    businessTypeLabel: BUSINESS_TYPE_LABELS[partner.businessType] || 'Other',
    address: partner.address || '',
    city: partner.city || '',
    website: partner.website || '',
    gstNumber: partner.gstNumber || '',
    panNumber: partner.panNumber || '',
    referralCode: partner.referralCode || '',
    commissionType: partner.commissionType || 'percentage',
    commissionValue: Number(partner.commissionValue) || 0,
    commissionGroup: partner.commissionGroup || '',
    commissionLabel:
      partner.commissionType === 'percentage'
        ? `${Math.round((Number(partner.commissionValue) || 0) * 100)}% of subscription revenue`
        : partner.commissionType === 'fixed_per_referral'
          ? `₹${money(partner.commissionValue)} per referral`
          : `₹${money(partner.commissionValue)} per conversion`,
    status: partner.status || 'approved',
    payoutAccount: {
      method: payout.method || '',
      upiId: payout.upiId || '',
      accountLast4: payout.accountLast4 || '',
      ifsc: payout.ifsc || '',
      accountName: payout.accountName || '',
      configured: Boolean(payout.method),
    },
    createdAt: partner.createdAt || null,
    approvedAt: partner.approvedAt || null,
    lastLoginAt: partner.lastLoginAt || null,
  };
}

function applicationView(application) {
  return {
    id: application.id,
    businessName: application.businessName || '',
    contactName: application.contactName || '',
    email: application.email || '',
    phone: application.phone || '',
    businessType: application.businessType || 'other',
    businessTypeLabel: BUSINESS_TYPE_LABELS[application.businessType] || 'Other',
    address: application.address || '',
    city: application.city || '',
    panNumber: application.panNumber || '',
    gstNumber: application.gstNumber || '',
    website: application.website || '',
    agreeToTerms: Boolean(application.agreeToTerms),
    status: application.status || 'submitted',
    // Task 14B: Super Admin can see that the phone answered an OTP.
    phoneVerified: application.phoneVerified === true,
    phoneVerifiedAt: application.phoneVerifiedAt || null,
    submittedAt: application.submittedAt || null,
    reviewedAt: application.reviewedAt || null,
    reviewedBy: application.reviewedBy || null,
    reviewNotes: application.reviewNotes || null,
    rejectionReason: application.rejectionReason || null,
    partnerId: application.partnerId || null,
  };
}

function referralView(referral) {
  return {
    id: referral.id,
    partnerId: referral.partnerId || '',
    referralCode: referral.referralCode || '',
    referredName: referral.referredName || '',
    referredEmail: referral.referredEmail || '',
    referredPhone: referral.referredPhone || '',
    tenantId: referral.tenantId || null,
    tenantSlug: referral.tenantSlug || null,
    status: referral.status || 'clicked',
    commissionAmount:
      referral.commissionAmount === null || referral.commissionAmount === undefined
        ? null
        : money(referral.commissionAmount),
    source: referral.source || 'link',
    createdAt: referral.createdAt || null,
    convertedAt: referral.convertedAt || null,
  };
}

function commissionView(commission) {
  return {
    id: commission.id,
    partnerId: commission.partnerId || '',
    referralId: commission.referralId || '',
    tenantId: commission.tenantId || '',
    tenantSlug: commission.tenantSlug || '',
    orderId: commission.orderId || '',
    grossAmount: money(commission.grossAmount),
    commissionAmount: money(commission.commissionAmount),
    commissionType: commission.commissionType || 'percentage',
    status: commission.status || 'pending',
    holdUntil: commission.holdUntil || null,
    settledAt: commission.settledAt || null,
    payoutId: commission.payoutId || null,
    reversedAt: commission.reversedAt || null,
    createdAt: commission.createdAt || null,
  };
}

function payoutView(payout) {
  return {
    id: payout.id,
    amount: money(payout.amount),
    status: payout.status || 'requested',
    note: payout.note || '',
    account: payout.accountSummary || { method: '' },
    requestedAt: payout.requestedAt || null,
    approvedAt: payout.approvedAt || null,
    paidAt: payout.paidAt || null,
    rejectionReason: payout.rejectionReason || null,
    createdAt: payout.createdAt || null,
  };
}

function delegationView(delegation) {
  return {
    id: delegation.id,
    partnerId: delegation.partnerId || '',
    partnerName: delegation.partnerName || '',
    partnerBusinessName: delegation.partnerBusinessName || '',
    tenantId: delegation.tenantId || '',
    tenantSlug: delegation.tenantSlug || '',
    childName: delegation.childName || '',
    parentName: delegation.parentName || '',
    parentPhone: delegation.parentPhone || '',
    parentEmail: delegation.parentEmail || '',
    status: delegation.status || 'active',
    parentConsentAt: delegation.parentConsentAt || null,
    revokedAt: delegation.revokedAt || null,
    revokedBy: delegation.revokedBy || null,
    expiresAt: delegation.expiresAt || null,
    createdAt: delegation.createdAt || null,
  };
}

function consentView(consent) {
  return {
    id: consent.id,
    token: consent.token || '',
    partnerId: consent.partnerId || '',
    partnerName: consent.partnerName || '',
    parentName: consent.parentName || '',
    parentPhone: consent.parentPhone || '',
    parentEmail: consent.parentEmail || '',
    childName: consent.childName || '',
    partyDate: consent.partyDate || '',
    planId: consent.planId || '',
    planName: consent.planName || '',
    status: consent.status || 'pending',
    codeVerifiedAt: consent.codeVerifiedAt || null,
    approvedAt: consent.approvedAt || null,
    expiresAt: consent.expiresAt || null,
    createdAt: consent.createdAt || null,
  };
}

/** Delegation documents use a deterministic id so access checks are one read. */
function delegationId(partnerId, tenantId) {
  return `dt_${clean(partnerId, 80)}_${clean(tenantId, 80)}`;
}

module.exports = {
  COLLECTIONS,
  BUSINESS_TYPES,
  BUSINESS_TYPE_LABELS,
  APPLICATION_STATUSES,
  COMMISSION_TYPES,
  COMMISSION_TYPE_LABELS,
  REFERRAL_STATUSES,
  PAYOUT_STATUSES,
  CONSENT_STATUSES,
  DEFAULT_PARTNER_COMMISSION,
  CONSENT_TTL_MS,
  clean,
  lower,
  money,
  asInt,
  clamp,
  nowIso,
  randomId,
  normalizeEmail,
  normalizePhone,
  normalizePan,
  normalizeGst,
  normalizeWebsite,
  badRequest,
  conflict,
  normalizeApplication,
  normalizeAdminPartner,
  normalizeProfile,
  encryptPayoutAccount,
  decryptPayoutAccount,
  normalizePayoutAccount,
  payoutSummary,
  hashPassword,
  verifyPassword,
  generatePassword,
  commissionConfig,
  commissionAmount,
  generateSecureReferralCode,
  normalizeReferralCode,
  referralCodeExists,
  REFERRAL_CODE_MIN,
  REFERRAL_CODE_MAX,
  REFERRAL_CODE_RE,
  RESERVED_REFERRAL_CODES,
  referralCodeFor,
  uniqueReferralCode,
  publicPartner,
  applicationView,
  referralView,
  commissionView,
  payoutView,
  delegationView,
  consentView,
  delegationId,
};
