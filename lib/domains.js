'use strict';

/**
 * Custom-domain policy and DNS checks (Task 9B/9C).
 *
 * A parent claims a hostname, adds a CNAME to the platform target, and presses
 * Verify. The tenant record keeps the whole lifecycle:
 *
 *   customDomain = {
 *     domain, status: pending|verified|failed|active|removed,
 *     requestedAt, verifiedAt, activatedAt, lastCheckedAt, lastError,
 *     verification: { method, target, records, attempts, checkedAt },
 *     ssl: { status, provider, issuedAt, expiresAt }
 *   }
 *
 * Only an `active` host serves the tenant. DNS verification alone does not
 * activate it: a Super Admin confirms TLS/provisioning first.
 */

const dns = require('dns').promises;
const net = require('net');
const { domainToASCII } = require('url');
const { sendDomainStatus } = require('./email');

const PLATFORM_DOMAIN = String(process.env.DOMAIN_CNAME_TARGET || 'littlemunchkins.in')
  .trim()
  .toLowerCase()
  .replace(/^\.+|\.+$/g, '');
const PLATFORM_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  'littlemunchkins.in',
  'www.littlemunchkins.in',
]);
const DOMAIN_CACHE_MS = 60 * 1000;
const domainCache = new Map();

const clean = (value, max = 300) =>
  String(value === undefined || value === null ? '' : value).trim().slice(0, max);
const nowIso = () => new Date().toISOString();

/** Normalises a hostname and rejects IPs, wildcards and platform hosts. */
function normalizeDomain(value) {
  let raw = clean(value, 400).toLowerCase();
  if (!raw) return '';
  raw = raw.replace(/^https?:\/\//i, '').split('/')[0].split('?')[0].split('#')[0];
  if (raw.startsWith('[')) return '';
  raw = raw.replace(/:\d+$/, '').replace(/\.+$/, '');
  if (/[^\x00-\x7F]/.test(raw)) {
    try {
      raw = domainToASCII(raw);
    } catch {
      return '';
    }
  }
  raw = raw.toLowerCase();
  if (!raw || raw.length > 253 || raw.includes('*') || net.isIP(raw)) return '';
  if (!raw.includes('.')) return '';
  const labels = raw.split('.');
  if (
    labels.some(
      (label) =>
        !label ||
        label.length > 63 ||
        !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
    )
  ) {
    return '';
  }
  const tld = labels[labels.length - 1];
  if (tld.length < 2 || /^\d+$/.test(tld)) return '';
  if (isPlatformHost(raw)) return '';
  return raw;
}

function isPlatformHost(value) {
  const host = clean(value, 300).toLowerCase().replace(/\.+$/, '');
  if (!host) return false;
  if (PLATFORM_HOSTS.has(host)) return true;
  if (PLATFORM_DOMAIN && (host === PLATFORM_DOMAIN || host.endsWith(`.${PLATFORM_DOMAIN}`))) return true;
  return (
    host.endsWith('.run.app') ||
    host.endsWith('.web.app') ||
    host.endsWith('.firebaseapp.com') ||
    host.endsWith('.local') ||
    host === '0.0.0.0'
  );
}

function domainTarget() {
  return PLATFORM_DOMAIN;
}

function domainSiteUrl(domain) {
  return domain ? `https://${domain}` : '';
}

function sslStatus(value) {
  const status = clean(value, 30).toLowerCase();
  return ['none', 'pending', 'active', 'failed', 'expired'].includes(status) ? status : 'none';
}

function domainView(tenant) {
  const record =
    tenant && tenant.customDomain && typeof tenant.customDomain === 'object'
      ? tenant.customDomain
      : null;
  const domain = record ? normalizeDomain(record.domain) : '';
  if (!record || !domain || record.status === 'removed') {
    return {
      domain: '',
      status: 'none',
      target: domainTarget(),
      requestedAt: null,
      verifiedAt: null,
      activatedAt: null,
      lastCheckedAt: null,
      lastError: '',
      ssl: { status: 'none', provider: '', issuedAt: null, expiresAt: null },
      records: [],
      url: '',
      source: '',
      requestedBy: '',
      activatedBy: '',
      activationMode: '',
      forceReason: '',
      notes: '',
    };
  }
  const status = ['pending', 'verified', 'failed', 'active', 'removed'].includes(record.status)
    ? record.status
    : 'pending';
  const ssl =
    record.ssl && typeof record.ssl === 'object'
      ? {
          status: sslStatus(record.ssl.status),
          provider: clean(record.ssl.provider, 40),
          issuedAt: record.ssl.issuedAt || null,
          expiresAt: record.ssl.expiresAt || null,
        }
      : { status: 'none', provider: '', issuedAt: null, expiresAt: null };
  return {
    domain,
    status,
    target: domainTarget(),
    requestedAt: record.requestedAt || null,
    verifiedAt: record.verifiedAt || null,
    activatedAt: record.activatedAt || null,
    lastCheckedAt: record.lastCheckedAt || null,
    lastError: clean(record.lastError, 300),
    ssl,
    records: Array.isArray(record.verification && record.verification.records)
      ? record.verification.records.map((row) => clean(row, 300)).filter(Boolean).slice(0, 10)
      : [],
    url: status === 'active' ? domainSiteUrl(domain) : '',
    source: clean(record.source, 30),
    requestedBy: clean(record.requestedBy, 160),
    activatedBy: clean(record.activatedBy, 160),
    activationMode: clean(record.activationMode, 20),
    forceReason: clean(record.forceReason, 300),
    notes: clean(record.notes, 300),
  };
}

function normalizeRecords(value) {
  return (Array.isArray(value) ? value : [])
    .map((row) => clean(row, 300).toLowerCase().replace(/\.+$/, ''))
    .filter(Boolean)
    .slice(0, 20);
}

/**
 * Resolves the hostname's CNAME and checks it points at the platform target.
 * `resolver` exists so tests can run without touching public DNS.
 */
async function verifyDomainRecord(domainValue, { resolver, target = domainTarget() } = {}) {
  const domain = normalizeDomain(domainValue);
  const wanted = clean(target, 300).toLowerCase().replace(/\.+$/, '');
  const checkedAt = nowIso();
  if (!domain) {
    return {
      ok: false,
      verified: false,
      domain,
      target: wanted,
      records: [],
      checkedAt,
      error: 'That is not a valid domain.',
    };
  }

  // Dev/test hook: only available outside production. Local DNS cannot be made
  // to point at the platform domain, so e2e tests need a deterministic answer.
  const mock =
    process.env.NODE_ENV !== 'production' ? String(process.env.DOMAIN_VERIFY_MOCK || '').toLowerCase() : '';
  if (mock === 'ok' || mock === 'fail') {
    const records = mock === 'ok' ? [wanted] : ['other.example.com'];
    return {
      ok: mock === 'ok',
      verified: mock === 'ok',
      domain,
      target: wanted,
      records,
      checkedAt,
      mock: true,
      error: mock === 'fail' ? `No CNAME points to ${wanted}.` : '',
    };
  }

  const lookup = typeof resolver === 'function' ? resolver : (host) => dns.resolveCname(host);
  let records = [];
  let error = '';
  try {
    records = normalizeRecords(await lookup(domain));
  } catch (err) {
    error =
      err && (err.code === 'ENODATA' || err.code === 'ENOTFOUND' || err.code === 'EREFUSED')
        ? `No CNAME record found for ${domain}.`
        : `Could not check DNS: ${clean(err && err.message, 180) || 'lookup failed'}.`;
  }
  const verified = records.some((row) => row === wanted || row.endsWith(`.${wanted}`));
  return {
    ok: verified,
    verified,
    domain,
    target: wanted,
    records,
    checkedAt,
    error: verified ? '' : error || `Add a CNAME from ${domain} to ${wanted}.`,
  };
}

function sameDomain(record, domain) {
  return Boolean(record && normalizeDomain(record.domain) === domain);
}

async function tenantBySlug(baseStore, slug) {
  if (!baseStore || !slug) return null;
  const row = await baseStore.get('tenants', slug);
  return row ? { ...row, id: row.id || slug, slug: row.slug || slug } : null;
}


/**
 * Runs verification and persists the result. `markFailed` is true for a parent
 * pressing Verify; the background sweep keeps a transient DNS miss as pending so
 * it can retry fifteen minutes later.
 */
async function verifyTenantDomain({
  baseStore,
  tenant,
  markFailed = true,
  resolver,
  notify = true,
} = {}) {
  if (!baseStore || !tenant) throw new Error('verifyTenantDomain() needs a store and tenant.');
  const current =
    tenant.customDomain && typeof tenant.customDomain === 'object' ? tenant.customDomain : {};
  const domain = normalizeDomain(current.domain);
  if (!domain) throw new Error('This tenant has no custom domain to verify.');

  const result = await verifyDomainRecord(domain, { resolver });
  const now = result.checkedAt || nowIso();
  const previousStatus = current.status || 'pending';
  let status = previousStatus;
  if (result.verified) {
    status = previousStatus === 'active' ? 'active' : 'verified';
  } else if (previousStatus !== 'active') {
    status = markFailed ? 'failed' : 'pending';
  }

  const attempts = Math.max(0, Number(current.verification && current.verification.attempts) || 0) + 1;
  const nextRecord = {
    ...current,
    domain,
    status,
    verifiedAt: result.verified ? current.verifiedAt || now : current.verifiedAt || null,
    lastCheckedAt: now,
    lastError: result.verified ? '' : result.error,
    verification: {
      method: 'CNAME',
      target: result.target,
      records: result.records,
      checkedAt: now,
      attempts,
      mock: Boolean(result.mock),
    },
    updatedAt: now,
  };
  const nextTenant = { ...tenant, customDomain: nextRecord, updatedAt: now };
  await baseStore.set('tenants', tenant.slug, nextTenant);
  invalidateDomainCache(tenant.slug);

  let emailStatus = 'skipped';
  if (notify && previousStatus !== status && ['verified', 'failed', 'active'].includes(status)) {
    emailStatus = await notifyDomain(tenant, nextRecord, status);
  }
  return {
    tenant: nextTenant,
    record: domainView(nextTenant),
    result,
    status,
    previousStatus,
    emailStatus,
  };
}

async function notifyDomain(tenant, record, status) {
  const to = clean(tenant && tenant.parent && tenant.parent.email, 200);
  if (!to) return 'skipped';
  try {
    const sent = await sendDomainStatus({
      to,
      parentName: tenant.parent && tenant.parent.name,
      childName: tenant.child && tenant.child.name,
      domain: record.domain,
      status,
      error: record.lastError,
      siteUrl: status === 'active' ? domainSiteUrl(record.domain) : '',
    });
    return sent && sent.ok ? 'sent' : sent && sent.skipped ? 'skipped' : 'failed';
  } catch (err) {
    console.warn(`[domain] status email failed for ${record.domain}: ${err.message}`);
    return 'failed';
  }
}

/** Active hostname -> tenant, cached for one minute to keep API traffic cheap. */
async function findActiveTenantByDomain(baseStore, hostValue) {
  const host = clean(hostValue, 300).toLowerCase().replace(/\.+$/, '');
  if (!baseStore || !host || isPlatformHost(host) || net.isIP(host)) return null;
  const cached = domainCache.get(host);
  if (cached && cached.expiresAt > Date.now()) return cached.tenant;

  let rows = [];
  try {
    rows = await baseStore.list('tenants');
  } catch {
    return null;
  }
  const activeRows = rows.filter((tenant) => {
    const record = tenant && tenant.customDomain;
    return record && record.status === 'active';
  });
  // An exact hostname always wins. Bare domains also answer on their `www`
  // address because that is what guests type; a separate `www` claim still
  // takes precedence for the exact `www` hostname.
  let row = activeRows.find((tenant) => sameDomain(tenant.customDomain, host));
  if (!row && host.startsWith('www.')) {
    row = activeRows.find((tenant) => sameDomain(tenant.customDomain, host.slice(4)));
  }
  if (!row) return null;
  const tenant = { ...row, id: row.id || row.slug, slug: row.slug || row.id };
  domainCache.set(host, { tenant, expiresAt: Date.now() + DOMAIN_CACHE_MS });
  return tenant;
}

function invalidateDomainCache(slug) {
  if (!slug) {
    domainCache.clear();
    return;
  }
  const wanted = clean(slug, 80);
  for (const [host, entry] of domainCache.entries()) {
    if (!wanted || (entry.tenant && entry.tenant.slug === wanted)) domainCache.delete(host);
  }
}


/**
 * Fifteen-minute sweep of pending domains. It only promotes a record to
 * `verified`; activation and TLS remain a Super Admin action.
 */
function startDomainSweeper({
  baseStore,
  intervalMs = 15 * 60 * 1000,
  log = console.log,
  immediate = false,
} = {}) {
  if (!baseStore) throw new Error('startDomainSweeper() needs a store.');
  let running = false;
  const sweep = async () => {
    if (running) return { checked: 0, verified: 0 };
    running = true;
    let checked = 0;
    let verified = 0;
    try {
      const rows = await baseStore.list('tenants').catch(() => []);
      const pending = rows.filter(
        (tenant) =>
          tenant &&
          tenant.customDomain &&
          tenant.customDomain.status === 'pending' &&
          normalizeDomain(tenant.customDomain.domain)
      );
      for (const tenant of pending) {
        try {
          const result = await verifyTenantDomain({ baseStore, tenant, markFailed: false });
          checked += 1;
          if (result.status === 'verified') verified += 1;
        } catch (err) {
          log(`[domain] sweep failed for ${tenant.slug}: ${err.message}`);
        }
      }
      if (checked) log(`[domain] swept ${checked} pending domain(s), ${verified} verified`);
    } finally {
      running = false;
    }
    return { checked, verified };
  };

  const timer = setInterval(() => {
    sweep().catch((err) => log(`[domain] sweep error: ${err.message}`));
  }, Math.max(60 * 1000, Number(intervalMs) || 15 * 60 * 1000));
  timer.unref();
  if (immediate) setTimeout(() => sweep().catch(() => {}), 1000).unref();
  return { sweep, stop: () => clearInterval(timer) };
}

module.exports = {
  DOMAIN_CNAME_TARGET: PLATFORM_DOMAIN,
  normalizeDomain,
  isPlatformHost,
  domainTarget,
  domainView,
  domainSiteUrl,
  verifyDomainRecord,
  verifyTenantDomain,
  notifyDomain,
  findActiveTenantByDomain,
  invalidateDomainCache,
  startDomainSweeper,
  tenantBySlug,
};

