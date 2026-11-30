'use strict';

/**
 * Small cached reader for platform-wide switches that must take effect while the
 * process is already running.
 *
 * Maintenance mode is checked on every public request. Reading Firestore each
 * time would be wasteful, so successful reads are cached for two seconds and
 * the Super Admin routes invalidate the entry the moment they save a change.
 */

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
  const data = doc && typeof doc === 'object' ? doc : {};
  return {
    enabled: data.enabled === true,
    message:
      clean(data.message, 500) ||
      'We are making things a little more sparkly. Please check back in a few minutes.',
    allowAdminIps: data.allowAdminIps !== false,
    startsAt: data.startsAt || null,
    updatedAt: data.updatedAt || null,
    updatedBy: data.updatedBy || '',
  };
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
  // Gateway callbacks and the platform health probe need to keep working while
  // public traffic is paused; otherwise a payment can never be confirmed.
  if (path.startsWith('/api/webhooks/')) return true;
  if (path === '/api/health' || path === '/healthz' || path === '/health') return true;
  return false;
}

function maintenancePage(message) {
  const safe = String(message || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="robots" content="noindex">' +
    '<title>Back soon · Little Munchkins</title></head>' +
    '<body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#FFF7FB;color:#2B2145;display:grid;place-items:center;min-height:100vh;margin:0">' +
    '<main style="max-width:560px;padding:36px 26px;text-align:center">' +
    '<div style="font-size:52px" aria-hidden="true">🎂</div>' +
    '<h1 style="font-family:Fredoka,system-ui,sans-serif;margin:12px 0 8px">A quick sprinkle of maintenance</h1>' +
    `<p style="color:#7b6f86;line-height:1.6;margin:0 auto 18px">${safe}</p>` +
    '<p style="font-size:13px;color:#9a8fa5">Super Admins can still use the <a href="/super/login.html" style="color:#e9407b">control centre</a>.</p>' +
    '</main></body></html>'
  );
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

      res.setHeader('Retry-After', '300');
      res.setHeader('Cache-Control', 'no-store');
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        return res.status(503).json({
          ok: false,
          error: mode.message,
          maintenance: true,
          startedAt: mode.startsAt || mode.updatedAt || nowIso(),
        });
      }
      return res.status(503).type('html').send(maintenancePage(mode.message));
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
