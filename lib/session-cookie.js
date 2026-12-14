'use strict';

/**
 * The one cookie Firebase Hosting forwards to Cloud Run.
 *
 * Hosting strips every cookie except `__session` before a request reaches the
 * service. Every platform sign-in therefore writes this name, and every guard
 * reads it. The older names are accepted while browsers still have them, but
 * new sessions never write them.
 */
const SESSION_COOKIE = '__session';

const LEGACY_SESSION_COOKIES = Object.freeze([
  'parent_session',
  'account_session',
  'vendor_session',
  'partner_session',
  'tenant_session',
]);

/** Request cookie names that belong to the platform session family. */
function sessionCookieNamesForRequest(req, extra = []) {
  const names = new Set([SESSION_COOKIE, ...LEGACY_SESSION_COOKIES, ...extra]);
  for (const part of String((req && req.headers && req.headers.cookie) || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    // Older tenant dashboards used `tenant_session_<slug>`.
    if (name.startsWith('tenant_session')) names.add(name);
  }
  return [...names];
}

/** Clear every platform auth cookie, including legacy names left in a browser. */
function clearSessionCookies(req, res, options = {}, extra = []) {
  const clearOptions = { ...options };
  delete clearOptions.maxAge;
  for (const name of sessionCookieNamesForRequest(req, extra)) {
    res.clearCookie(name, clearOptions);
  }
}

module.exports = {
  SESSION_COOKIE,
  LEGACY_SESSION_COOKIES,
  sessionCookieNamesForRequest,
  clearSessionCookies,
};
