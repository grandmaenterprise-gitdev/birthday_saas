'use strict';

/**
 * Task 14B/14D: phone verification for vendor/partner applications and phone
 * sign-in.
 *
 * One small service, used by three callers:
 *   POST /api/onboarding/send-otp   - the wizard / dashboards ask for a code
 *   POST /api/onboarding/verify-otp - the code becomes a short-lived ticket
 *   POST /api/vendor/auth/phone     - the ticket signs a vendor in
 *   POST /api/partner/auth/phone    - the ticket signs a partner in
 *
 * Codes are stored hashed in their own platform collection, so a parent's
 * sign-in code can never double as a business phone verification. A successful
 * check deletes the row (single use) and returns a signed ticket that proves the
 * number was verified without trusting a boolean from the browser.
 *
 * Nothing here reads a tenant: the whole flow runs before an account exists.
 */

const crypto = require('crypto');

const COLLECTION = 'applicationOtps';
const PURPOSES = Object.freeze(['vendor', 'partner']);
const OTP_TTL_MS = 10 * 60 * 1000; // a code is valid for 10 minutes
const OTP_RESEND_MS = 60 * 1000; // one send per minute per number + purpose
const OTP_MAX_ATTEMPTS = 5;
const OTP_DAILY_SENDS = 8;
const TICKET_TTL_SECONDS = 60 * 60; // the ticket survives a slow form fill

const dayKey = (date) => new Date(date).toISOString().slice(0, 10);

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/**
 * Task 14B: does `ticket` prove that `phone` was verified for `journey`?
 * Used by the application routes, which only know the raw request body.
 */
function ticketMatches(otp, { phone, journey, ticket } = {}) {
  if (!otp || typeof otp.verifyTicket !== 'function' || !ticket) return false;
  const normalized = otp.normalize(phone);
  if (!normalized) return false;
  return otp.verifyTicket(ticket, { phone: normalized, journey });
}

function createApplicationOtp({
  store,
  signToken,
  verifyToken,
  hashCode,
  normalizePhone,
  sendSms,
  getLoginMode,
  devOtp = '',
  HttpError,
  nowIso = () => new Date().toISOString(),
  log = console.log,
} = {}) {
  if (!store || typeof store.get !== 'function') throw new Error('applicationOtp needs a store');
  if (typeof signToken !== 'function' || typeof verifyToken !== 'function') {
    throw new Error('applicationOtp needs auth.signToken/verifyToken');
  }
  if (typeof hashCode !== 'function') throw new Error('applicationOtp needs hashCode');
  if (typeof normalizePhone !== 'function') throw new Error('applicationOtp needs normalizePhone');

  const dev = /^\d{4,8}$/.test(String(devOtp || '').trim());

  function purpose(value) {
    const journey = String(value || '').toLowerCase();
    if (!PURPOSES.includes(journey)) {
      throw new HttpError(400, 'Choose vendor or partner before verifying a phone number.');
    }
    return journey;
  }

  const keyFor = (journey, phone) => `${journey}:${phone}`;

  async function send({ phone: rawPhone, countryCode, journey: rawJourney } = {}) {
    const journey = purpose(rawJourney);
    const phone = normalizePhone(rawPhone, countryCode);
    if (!phone) throw new HttpError(400, 'Enter a valid mobile number with its country code.');

    const key = keyFor(journey, phone);
    const existing = await store.get(COLLECTION, key);
    const today = dayKey(new Date());
    const sameDay = Boolean(existing && existing.dayKey === today);
    if (existing && existing.sentAt) {
      const waited = Date.now() - new Date(existing.sentAt).getTime();
      if (waited < OTP_RESEND_MS) {
        throw new HttpError(429, 'A code was just sent - please wait a minute before asking for another.');
      }
      if (sameDay && Number(existing.sends) >= OTP_DAILY_SENDS) {
        throw new HttpError(429, 'That number has had a lot of codes today. Please try again tomorrow.');
      }
    }

    const login = typeof getLoginMode === 'function' ? String((await getLoginMode()) || 'both').toLowerCase() : 'both';
    const screen = login === 'screen';
    const code = screen || !dev ? String(crypto.randomInt(100000, 1000000)) : String(devOtp).trim();
    let sent = false;
    if (dev) log(`[onboarding] DEV_OTP for ${phone} (${journey}): ${code}`);
    if (screen) {
      log(`[onboarding] screen code issued for ${phone} (${journey})`);
    } else if (!dev) {
      if (typeof sendSms !== 'function') throw new HttpError(503, 'SMS delivery is not configured.');
      await sendSms(phone, code);
      sent = true;
    }

    await store.set(COLLECTION, key, {
      id: key,
      phone,
      journey,
      codeHash: hashCode(`${journey}:${phone}`, code),
      expiresAt: new Date(Date.now() + OTP_TTL_MS).toISOString(),
      sentAt: nowIso(),
      attempts: 0,
      sends: (sameDay ? Number(existing.sends) || 0 : 0) + 1,
      dayKey: today,
      dev,
      screen,
    });

    return {
      phone,
      journey,
      sent,
      dev,
      screen,
      code: screen ? code : undefined,
      expiresIn: Math.round(OTP_TTL_MS / 1000),
      message: screen
        ? 'The hosts are using the code on this screen. Enter the code shown here.'
        : dev
          ? 'Test mode: use the DEV_OTP code from your .env file.'
          : 'We sent you a 6-digit code on WhatsApp/SMS.',
    };
  }

  async function verify({ phone: rawPhone, countryCode, code: rawCode, journey: rawJourney } = {}) {
    const journey = purpose(rawJourney);
    const phone = normalizePhone(rawPhone, countryCode);
    if (!phone) throw new HttpError(400, 'Enter the mobile number that received the code.');
    const code = String(rawCode || '').replace(/\D/g, '');
    if (!code) throw new HttpError(400, 'Enter the code we sent you.');

    const key = keyFor(journey, phone);
    const doc = await store.get(COLLECTION, key);
    if (!doc) throw new HttpError(400, 'Ask for a fresh code - that one is no longer valid.');
    if (doc.expiresAt && new Date(doc.expiresAt).getTime() < Date.now()) {
      await store.delete(COLLECTION, key).catch(() => {});
      throw new HttpError(400, 'That code expired. Ask for a new one.');
    }
    if (Number(doc.attempts) >= OTP_MAX_ATTEMPTS) {
      await store.delete(COLLECTION, key).catch(() => {});
      throw new HttpError(429, 'Too many wrong codes. Ask for a new one.');
    }

    const devCode = dev && code === String(devOtp).trim();
    const matches = devCode || safeEqual(hashCode(`${journey}:${phone}`, code), String(doc.codeHash || ''));
    if (!matches) {
      await store.set(COLLECTION, key, {
        ...doc,
        attempts: Number(doc.attempts || 0) + 1,
        lastAttemptAt: nowIso(),
      });
      throw new HttpError(401, 'That code is not right. Check the digits and try again.');
    }

    await store.delete(COLLECTION, key).catch(() => {});
    const ticket = signToken(
      { role: 'phone-verification', purpose: 'application-phone', phone, journey },
      TICKET_TTL_SECONDS
    );
    return { verified: true, phone, journey, ticket, expiresIn: TICKET_TTL_SECONDS };
  }

  /** True when `ticket` proves this exact number was verified for this journey. */
  function verifyTicket(ticket, { phone, journey } = {}) {
    const payload = verifyToken(String(ticket || ''));
    if (!payload || payload.role !== 'phone-verification' || payload.purpose !== 'application-phone') {
      return false;
    }
    const wanted = String(journey || '').toLowerCase();
    if (PURPOSES.includes(wanted) && payload.journey !== wanted) return false;
    return Boolean(phone) && payload.phone === phone;
  }

  /** Normalised E.164 for a phone string, so callers compare like with like. */
  const normalize = (phone, countryCode) => normalizePhone(phone, countryCode);

  return { COLLECTION, PURPOSES, send, verify, verifyTicket, normalize, devMode: dev };
}

module.exports = {
  COLLECTION,
  PURPOSES,
  OTP_TTL_MS,
  OTP_RESEND_MS,
  OTP_MAX_ATTEMPTS,
  TICKET_TTL_SECONDS,
  dayKey,
  safeEqual,
  ticketMatches,
  createApplicationOtp,
};
