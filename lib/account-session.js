'use strict';

/**
 * One platform identity for the three services.
 *
 * A parent, a vendor and a partner are separate rows in separate collections,
 * but they are all "a person" the platform already knows. Instead of asking the
 * same phone/email for a code three times, every sign-in endpoint also mints
 * this shared `account_session` cookie:
 *
 *   POST /api/start/otp/verify     phone
 *   POST /api/vendor/auth/login    email + phone + vid
 *   POST /api/vendor/auth/phone    phone + email + vid
 *   POST /api/partner/auth/login   email + phone + pid
 *   POST /api/partner/auth/phone   phone + email + pid
 *
 * Each surface still reads its own cookie first (`parent_session`,
 * `vendor_session`, `partner_session`); this cookie is only the fallback, so a
 * browser that signed in on any of them can open the places that identity is
 * entitled to without signing in again.
 *
 * The payload is deliberately small and contains nothing secret:
 *   { role:'account', phone, email, name, vid, pid }
 * `vid`/`pid` are recorded when the person signed in through that portal so the
 * guard can resolve the row without a lookup by email.
 */

const ACCOUNT_COOKIE = 'account_session';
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

  function cookieOptions(req) {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: Boolean(req && (req.secure || process.env.NODE_ENV === 'production')),
      maxAge: ACCOUNT_TOKEN_TTL * 1000,
      path: '/',
    };
  }

  /** The signed shared identity, or null. Never trusts an edited/expired JWT. */
  function read(req) {
    if (!req || !req.headers) return null;
    const cookies = parseCookieHeader(req.headers.cookie);
    const token = cookies[ACCOUNT_COOKIE] || '';
    if (!token) return null;
    const payload = verifyToken(token);
    if (!payload || payload.role !== 'account') return null;
    if (!payload.phone && !payload.email && !payload.vid && !payload.pid) return null;
    return payload;
  }

  /**
   * Mints/refreshes the shared identity. Two sign-ins belong to the same person
   * when they share a phone or an email; in that case the identities are merged
   * (so a vendor sign-in keeps the earlier partner id, and vice versa). A
   * different person replaces the cookie instead of accumulating access.
   */
  function set(req, res, identity = {}) {
    const current = read(req);
    const phone = phoneOf(identity.phone);
    const email = cleanEmail(identity.email);
    const samePerson = Boolean(
      current &&
        ((phone && current.phone === phone) ||
          (email && cleanEmail(current.email) === email))
    );
    const base = samePerson ? current : {};
    const payload = {
      role: 'account',
      phone: phone || base.phone || '',
      email: email || cleanEmail(base.email),
      name: String(identity.name || base.name || '').slice(0, 120),
      vid: String(identity.vid || base.vid || ''),
      pid: String(identity.pid || base.pid || ''),
    };
    const token = signToken(payload, ACCOUNT_TOKEN_TTL);
    res.cookie(ACCOUNT_COOKIE, token, cookieOptions(req));
    return token;
  }

  function clear(req, res) {
    const options = cookieOptions(req);
    delete options.maxAge;
    res.clearCookie(ACCOUNT_COOKIE, options);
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
