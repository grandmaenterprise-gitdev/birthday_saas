'use strict';

/**
 * One platform identity for every non-Super-Admin service.
 *
 * A parent, a vendor and a partner are separate rows in separate collections,
 * but they are all "a person" the platform already knows. Firebase Hosting only
 * forwards the `__session` cookie to Cloud Run, so this is the single cookie
 * every sign-in endpoint writes:
 *
 *   POST /api/start/otp/verify     phone
 *   POST /api/vendor/auth/login    email + phone + vid
 *   POST /api/vendor/auth/phone    phone + email + vid
 *   POST /api/partner/auth/login   email + phone + pid
 *   POST /api/partner/auth/phone   phone + email + pid
 *   POST /api/admin/login          tenant admin scope (adminTenant)
 *
 * The payload is deliberately small and contains nothing secret:
 *   { role:'account', phone, email, name, vid, pid, adminTenant }
 * `vid`/`pid` are recorded when the person signed in through that portal so the
 * guard can resolve the row without a lookup by email. `adminTenant` lets a
 * password sign-in for one site keep that site's admin scope without a second
 * cookie. Older cookie names are accepted read-only for migration.
 */

const { SESSION_COOKIE, clearSessionCookies } = require('./session-cookie');

const ACCOUNT_COOKIE = SESSION_COOKIE;
const LEGACY_ACCOUNT_COOKIE = 'account_session';
const ACCOUNT_TOKEN_TTL = 30 * 24 * 60 * 60; // 30 days, like the parent session

function cleanEmail(value) {
  return String(value === undefined || value === null ? '' : value)
    .trim()
    .toLowerCase()
    .slice(0, 160);
}

function createAccountSessions({ signToken, verifyToken, parseCookieHeader, normalizePhone } = {}) {
  if (typeof signToken !== 'function' || typeof verifyToken !== 'function' || typeof parseCookieHeader !== 'function') {
    throw new Error('createAccountSessions needs signToken, verifyToken and parseCookieHeader.');
  }

  const phoneOf = (value) => {
    if (typeof normalizePhone !== 'function') return '';
    try {
      return normalizePhone(value) || '';
    } catch {
      return '';
    }
  };

  function cookieOptions(req, ttlSeconds = ACCOUNT_TOKEN_TTL) {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: Boolean(req && (req.secure || process.env.NODE_ENV === 'production')),
      maxAge: ttlSeconds * 1000,
      path: '/',
    };
  }

  /** A usable account payload, or null for another role/incomplete identity. */
  function accountPayload(payload) {
    if (!payload || payload.role !== 'account') return null;
    if (!payload.phone && !payload.email && !payload.vid && !payload.pid && !payload.adminTenant) {
      return null;
    }
    return payload;
  }

  /**
   * The signed shared identity, or null. Never trusts an edited/expired JWT.
   *
   * A valid `__session` is authoritative: once this browser has a new sign-in,
   * an old legacy cookie from a previous person must not be read instead. Legacy
   * names are only consulted when `__session` is absent or expired.
   */
  function read(req) {
    if (!req || !req.headers) return null;
    const cookies = parseCookieHeader(req.headers.cookie);
    const canonical = cookies[SESSION_COOKIE];
    if (canonical) {
      const payload = verifyToken(canonical);
      if (payload) return accountPayload(payload);
    }
    const legacy = cookies[LEGACY_ACCOUNT_COOKIE];
    return legacy ? accountPayload(verifyToken(legacy)) : null;
  }

  /**
   * Mints/refreshes the shared identity. Two sign-ins belong to the same person
   * when they share a phone or an email; in that case the identities are merged
   * (so a vendor sign-in keeps the earlier partner id, and vice versa). A
   * different person replaces the cookie instead of accumulating access.
   *
   * `options.ttlSeconds` keeps the shorter tenant-password session at its
   * previous 12-hour lifetime while normal platform identities keep 30 days.
   */
  function set(req, res, identity = {}, options = {}) {
    const current = read(req);
    const phone = phoneOf(identity.phone);
    const email = cleanEmail(identity.email);
    const samePerson = Boolean(
      current &&
        ((phone && current.phone === phone) ||
          (email && cleanEmail(current.email) === email))
    );
    const base = samePerson ? current : {};
    const ttlSeconds =
      Number(options.ttlSeconds) > 0 ? Math.trunc(Number(options.ttlSeconds)) : ACCOUNT_TOKEN_TTL;
    const payload = {
      role: 'account',
      phone: phone || base.phone || '',
      email: email || cleanEmail(base.email),
      name: String(identity.name || base.name || '').slice(0, 120),
      vid: String(identity.vid || base.vid || ''),
      pid: String(identity.pid || base.pid || ''),
      adminTenant: String(identity.adminTenant || base.adminTenant || '').trim().slice(0, 80),
    };
    const token = signToken(payload, ttlSeconds);
    res.cookie(ACCOUNT_COOKIE, token, cookieOptions(req, ttlSeconds));
    return token;
  }

  /** One sign-out clears the canonical cookie and every legacy session name. */
  function clear(req, res) {
    clearSessionCookies(req, res, cookieOptions(req));
  }

  return {
    cookieName: ACCOUNT_COOKIE,
    ttl: ACCOUNT_TOKEN_TTL,
    cookieOptions,
    read,
    set,
    clear,
  };
}

module.exports = { createAccountSessions, ACCOUNT_COOKIE, ACCOUNT_TOKEN_TTL };
