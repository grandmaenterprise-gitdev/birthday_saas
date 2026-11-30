'use strict';

/**
 * Tenant isolation primitives.
 *
 * Every request runs inside an AsyncLocalStorage scope that carries the tenant
 * document. `createTenantStore()` wraps the raw store (Firestore or the local
 * JSON file) and rewrites the *physical* collection name for that tenant:
 *
 *   tenant "default"  -> config, allowedUsers, gifts, ...      (legacy data)
 *   tenant "aarav"    -> config__aarav, allowedUsers__aarav, ...
 *
 * The default tenant keeps the original collection names, so littlemunchkins.in
 * needs no data copy and the existing documents stay exactly where they are.
 * Two tenants therefore cannot read each other's rows even if a route forgets a
 * filter - the collections are different. Documents are also stamped with
 * `tenantId` for exports/audits.
 *
 * `tenants` and `payments` are platform collections and are never namespaced.
 */

const { AsyncLocalStorage } = require('async_hooks');

const DEFAULT_TENANT_ID = 'default';
const PLATFORM_COLLECTIONS = new Set(['tenants', 'payments']);
const TENANT_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

const storage = new AsyncLocalStorage();

function currentTenant() {
  return storage.getStore() || null;
}

function currentTenantId() {
  const tenant = currentTenant();
  return tenant && tenant.id ? String(tenant.id) : DEFAULT_TENANT_ID;
}

/** Runs `fn` with a tenant in scope (used by middleware and provisioning). */
function withTenant(tenant, fn) {
  return storage.run(tenant, fn);
}

/** Runs `fn` with no tenant: platform collections only. */
function withPlatform(fn) {
  return storage.run({ id: null, platform: true }, fn);
}

function isTenantObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isPlatformDoc(collection, id) {
  return PLATFORM_COLLECTIONS.has(collection) || (collection === 'config' && id === 'platform');
}

/** Physical collection name a tenant read/write must hit. */
function physicalCollection(collection, tenant) {
  if (PLATFORM_COLLECTIONS.has(collection)) return collection;
  if (!tenant || tenant.platform || !tenant.id) return collection;
  if (String(tenant.id) === DEFAULT_TENANT_ID) return collection;
  return `${collection}__${tenant.id}`;
}

function stamp(value, tenant) {
  if (!tenant || tenant.platform || !tenant.id || !isTenantObject(value)) return value;
  if (value.tenantId === tenant.id) return value;
  return { ...value, tenantId: String(tenant.id) };
}

/**
 * The store every route uses. Same API as lib/store.js, but tenant-aware.
 * Without a request scope it falls back to the default tenant, which keeps
 * boot-time reads (settings, logs) working exactly as before.
 */
function createTenantStore(base) {
  if (!base) throw new Error('createTenantStore() needs a base store');

  const scope = () => currentTenant();

  return {
    mode: base.mode,
    target: base.target,
    base,

    async get(collection, id) {
      if (isPlatformDoc(collection, id)) return base.get(collection, id);
      return base.get(physicalCollection(collection, scope()), id);
    },

    async list(collection) {
      if (PLATFORM_COLLECTIONS.has(collection)) return base.list(collection);
      const rows = await base.list(physicalCollection(collection, scope()));
      // config/platform belongs to the platform, never to a tenant listing.
      return collection === 'config' ? rows.filter((row) => row.id !== 'platform') : rows;
    },

    async set(collection, id, value, options = {}) {
      if (isPlatformDoc(collection, id)) return base.set(collection, id, value, options);
      return base.set(physicalCollection(collection, scope()), id, stamp(value, scope()), options);
    },

    async update(collection, id, patch) {
      if (isPlatformDoc(collection, id)) return base.update(collection, id, patch);
      return base.update(physicalCollection(collection, scope()), id, stamp(patch, scope()));
    },

    async delete(collection, id) {
      if (isPlatformDoc(collection, id)) return base.delete(collection, id);
      return base.delete(physicalCollection(collection, scope()), id);
    },

    async transaction(fn) {
      const tenant = scope();
      return base.transaction(async (tx) => {
        const scoped = {
          get(collection, id) {
            if (isPlatformDoc(collection, id)) return tx.get(collection, id);
            return tx.get(physicalCollection(collection, tenant), id);
          },
          set(collection, id, value) {
            if (isPlatformDoc(collection, id)) return tx.set(collection, id, value);
            return tx.set(physicalCollection(collection, tenant), id, stamp(value, tenant));
          },
          update(collection, id, patch) {
            if (isPlatformDoc(collection, id)) return tx.update(collection, id, patch);
            return tx.update(physicalCollection(collection, tenant), id, stamp(patch, tenant));
          },
          delete(collection, id) {
            if (isPlatformDoc(collection, id)) return tx.delete(collection, id);
            return tx.delete(physicalCollection(collection, tenant), id);
          },
        };
        return fn(scoped);
      });
    },

    async ping() {
      return typeof base.ping === 'function' ? base.ping() : true;
    },
  };
}

module.exports = {
  DEFAULT_TENANT_ID,
  TENANT_SLUG_RE,
  PLATFORM_COLLECTIONS,
  currentTenant,
  currentTenantId,
  withTenant,
  withPlatform,
  physicalCollection,
  createTenantStore,
};
