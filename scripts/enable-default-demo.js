'use strict';

/**
 * Turns on the reference tenant's read-only demo mode.
 *
 *   npm run demo:enable
 *
 * The landing page uses `/default?demo=1` for its live previews. Demo mode
 * never writes RSVPs or gift claims; it only signs the visitor in as the
 * seeded demo guest. The setting can still be switched off from the admin
 * Settings panel.
 */

require('dotenv').config();

const { createStore } = require('../lib/store');

async function main() {
  const store = await createStore({ serviceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT });
  const current = (await store.get('settings', 'app')) || {};
  await store.set(
    'settings',
    'app',
    {
      ...current,
      demoEnabled: true,
      updatedAt: new Date().toISOString(),
    },
    { merge: true }
  );
  console.log(`Demo mode enabled for the default tenant (${store.mode}).`);
}

main().catch((err) => {
  console.error(`Could not enable demo mode: ${err.message}`);
  process.exitCode = 1;
});
