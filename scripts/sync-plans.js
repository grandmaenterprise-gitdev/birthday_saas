'use strict';

/**
 * Applies lib/platform.js DEFAULT_PLANS to config/platform.
 *
 *   npm run plans:sync
 *
 * Safe to re-run: it replaces only the plan catalogue and updatedAt. Security
 * limits, trial settings, orders, tenants and payment history are untouched.
 */

require('dotenv').config();

const { createStore } = require('../lib/store');
const { DEFAULT_PLANS, DEFAULT_SECURITY, DEFAULT_TRIAL, DEFAULT_COMMISSION } = require('../lib/platform');

async function main() {
  const store = await createStore({ serviceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT });
  const current = await store.get('config', 'platform');
  const doc = current && typeof current === 'object' ? current : {};
  const now = new Date().toISOString();

  await store.set(
    'config',
    'platform',
    {
      security: doc.security && typeof doc.security === 'object' ? doc.security : { ...DEFAULT_SECURITY },
      trial: doc.trial && typeof doc.trial === 'object' ? doc.trial : { ...DEFAULT_TRIAL },
      plans: DEFAULT_PLANS.map((plan) => ({ ...plan, features: plan.features.slice() })),
      commission:
        doc.commission && typeof doc.commission === 'object'
          ? doc.commission
          : JSON.parse(JSON.stringify(DEFAULT_COMMISSION)),
      createdAt: doc.createdAt || now,
      updatedAt: now,
    },
    { merge: true }
  );

  console.log(
    `Plan catalogue synced (${store.mode}): ${DEFAULT_PLANS.map(
      (plan) => `${plan.id} ₹${plan.price}/${plan.maxGuests} guests/${plan.durationDays}d`
    ).join(', ')}`
  );
}

main().catch((err) => {
  console.error(`Could not sync the plan catalogue: ${err.message}`);
  process.exitCode = 1;
});
