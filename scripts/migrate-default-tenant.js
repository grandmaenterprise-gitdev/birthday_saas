'use strict';

/**
 * One-time (idempotent) migration for the live littlemunchkins.in data.
 *
 *   npm run migrate:tenant
 *
 * It creates `tenants/default` and `config/platform`, then stamps every
 * existing document with `tenantId: "default"`. Nothing is moved or deleted:
 * the default tenant keeps reading the original collections, so the site works
 * even if this script is never run (the server does the same at boot).
 */

require('dotenv').config();

const { createStore } = require('../lib/store');
const { ensureDefaultTenant } = require('../lib/provisioning');

const TENANT_COLLECTIONS = [
  'config',
  'settings',
  'allowedUsers',
  'guestPhones',
  'otpSessions',
  'otpSends',
  'rsvps',
  'gifts',
  'giftClaims',
  'media',
  'logs',
  'shareLinks',
];

async function migrate() {
  const store = await createStore({ serviceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT });
  console.log(`[migrate] target: ${store.mode}${store.target ? ` (${store.target})` : ''}`);

  const { tenant, created, platformCreated } = await ensureDefaultTenant({ store, log: console.log });

  // The dashboard used to store a full Firebase service account in settings/app.
  // The server ignores it now; remove the secret so it cannot leak from a dump.
  const settings = await store.get('settings', 'app');
  if (settings && settings.firebase && settings.firebase.serviceAccount) {
    const next = { ...settings, firebase: { ...settings.firebase } };
    delete next.firebase.serviceAccount;
    next.updatedAt = new Date().toISOString();
    await store.set('settings', 'app', next);
    console.log('[migrate] removed the dashboard-stored Firebase service account from settings/app');
  }

  let stamped = 0;
  let scanned = 0;
  for (const collection of TENANT_COLLECTIONS) {
    const docs = await store.list(collection);
    for (const doc of docs) {
      if (collection === 'config' && doc.id === 'platform') continue;
      scanned += 1;
      if (doc.tenantId === 'default') continue;
      const { id, ...data } = doc;
      await store.set(collection, id, { ...data, tenantId: 'default' });
      stamped += 1;
    }
  }

  const tenants = await store.list('tenants');
  console.log('[migrate] done');
  console.log(`  tenant          : ${tenant.slug} (${created ? 'created now' : 'already existed'})`);
  console.log(`  platform config : ${platformCreated ? 'created with defaults' : 'already existed'}`);
  console.log(`  documents       : ${scanned} scanned, ${stamped} stamped with tenantId=default`);
  console.log(`  tenants total   : ${tenants.length}`);

  return { tenant, stamped, scanned };
}

if (require.main === module) {
  migrate().catch((err) => {
    console.error('[migrate] failed:', err);
    process.exit(1);
  });
}

module.exports = { migrate, TENANT_COLLECTIONS };
