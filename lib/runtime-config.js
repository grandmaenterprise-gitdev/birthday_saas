'use strict';

/**
 * Small cached reader for platform-wide switches that must take effect while the
 * process is already running.
 *
 * Maintenance mode is checked on every public request. Reading Firestore each
 * time would be wasteful, so successful reads are cached for two seconds and
 * the Super Admin routes invalidate the entry the moment they save a change.
 */

const sitePresence = require('./site-presence');

const CACHE_TTL_MS = 2000;
const cache = new Map();

const clean = (value, max = 2000) =>
  String(value === undefined || value === null ? '' : value).trim().slice(0, max);

const nowIso = () => new Date().toISOString();

function storeKey(store) {
  if (!store) return 'none';
  return store.mode || store.kind || 'store';
}

function cacheKey(store, collection, id) {
  return `${storeKey(store)}:${collection}/${id}`;
}

async function get(store, collection, id, fallback = null, ttlMs = CACHE_TTL_MS) {
  if (!store) return fallback;
  const key = cacheKey(store, collection, id);
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  try {
    const value = await store.get(collection, id);
    const resolved = value === undefined || value === null ? fallback : value;
    cache.set(key, { value: resolved, expiresAt: Date.now() + ttlMs });
    return resolved;
  } catch (err) {
    console.warn(`[runtime-config] could not read ${collection}/${id} (${err.message})`);
    // Keep serving the last known value if one exists; otherwise use the caller's
    // safe default. A config read must never take the public site down.
    return hit ? hit.value : fallback;
  }
}

async function maintenance(store) {
  const doc = await get(store, 'config', 'maintenance', null);
  return sitePresence.normalizePresence(doc);
}

function invalidate(collection, id = '') {
  if (!collection) {
    cache.clear();
    return;
  }
  const suffix = id ? `${collection}/${id}` : null;
  for (const key of cache.keys()) {
    if (suffix ? key.endsWith(`:${suffix}`) : key.includes(`:${collection}/`)) cache.delete(key);
  }
}

function normalizeIp(value) {
  return clean(value, 80).replace(/^::ffff:/i, '');
}

function configuredAdminIps() {
  return [
    process.env.MAINTENANCE_ADMIN_IPS,
    process.env.ADMIN_IP_WHITELIST,
    process.env.SUPER_ADMIN_IPS,
  ]
    .filter(Boolean)
    .join(',')
    .split(',')
    .map((value) => normalizeIp(value))
    .filter(Boolean);
}

function isAdminIp(value) {
  const ip = normalizeIp(value);
  if (!ip) return false;
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
  return configuredAdminIps().includes(ip);
}

function requestIp(req) {
  const forwarded = clean(req?.headers?.['x-forwarded-for'], 200).split(',')[0];
  return normalizeIp(forwarded || req?.ip || req?.socket?.remoteAddress || '');
}

function isAdminPath(pathname) {
  const path = String(pathname || '').toLowerCase();
  if (path === '/super' || path.startsWith('/super/')) return true;
  if (path === '/api/super' || path.startsWith('/api/super/')) return true;
  // The self-contained holding pages request these brand fonts; everything else
  // on the public site stays behind the gate.
  if (path.startsWith('/fonts/') || path === '/favicon.ico') return true;
  // Gateway callbacks and the platform health probe need to keep working while
  // public traffic is paused; otherwise a payment can never be confirmed.
  if (path.startsWith('/api/webhooks/')) return true;
  if (path === '/api/health' || path === '/healthz' || path === '/health') return true;
  return false;
}

/**
 * Render a holding page. Accepts either a full normalized presence object or a
 * legacy message string so older callers keep working.
 */
function maintenancePage(messageOrPresence, options = {}) {
  const presence =
    messageOrPresence && typeof messageOrPresence === 'object'
      ? sitePresence.normalizePresence(messageOrPresence)
      : sitePresence.normalizePresence({
          enabled: true,
          mode: 'maintenance',
          message: messageOrPresence,
        });
  const kind =
    options.kind === 'upcoming' || presence.mode === 'upcoming' ? 'upcoming' : 'maintenance';
  return sitePresence.renderHoldingPage(presence, kind, {
    preview: Boolean(options.preview),
    draft: Boolean(options.draft),
  });
}

/**
 * Express middleware. Mount it before tenant/page routes so no public HTML or
 * API payload slips through while maintenance mode is on.
 */
function maintenanceMiddleware(store) {
  const resolveStore = () => (typeof store === 'function' ? store() : store);
  return async function maintenanceGate(req, res, next) {
    try {
      const activeStore = resolveStore();
      if (!activeStore) return next();
      const pathname = String(req.path || '/');
      if (isAdminPath(pathname)) return next();
      const mode = await maintenance(activeStore);
      if (!mode.enabled) return next();
      if (mode.allowAdminIps && isAdminIp(requestIp(req))) return next();

      const upcoming = mode.mode === 'upcoming';
      const kind = upcoming ? 'upcoming' : 'maintenance';
      const visitorMessage = mode.pages[kind].message || mode.message;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      if (!upcoming) res.setHeader('Retry-After', '300');
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        return res.status(503).json({
          ok: false,
          error: visitorMessage,
          maintenance: !upcoming,
          upcoming,
          mode: mode.mode,
          startedAt: mode.startsAt || mode.updatedAt || nowIso(),
        });
      }
      // Upcoming is a launch teaser with a 200 so browsers and link previews
      // render it normally; maintenance is a temporary 503.
      return res.status(upcoming ? 200 : 503).type('html').send(maintenancePage(mode, { kind }));
    } catch (err) {
      // A broken config check must not become a second outage.
      console.warn(`[maintenance] gate error (${err.message})`);
      return next();
    }
  };
}

module.exports = {
  CACHE_TTL_MS,
  get,
  maintenance,
  invalidate,
  isAdminIp,
  requestIp,
  isAdminPath,
  maintenancePage,
  maintenanceMiddleware,
};
