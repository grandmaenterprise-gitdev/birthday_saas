'use strict';

/**
 * Creates a tenant from the command line (the Cashfree webhook uses the same
 * `provisionTenant()` function).
 *
 *   npm run provision -- --child Aarav --name "Ravi" --phone 9876543210 --plan starter
 *
 * Options: --child, --name, --phone, --email, --plan, --party (ISO date),
 *          --venue, --password (else a random one is printed), --age.
 */

require('dotenv').config();

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createStore } = require('../lib/store');
const tenancy = require('../lib/tenancy');
const { createPlatformConfig } = require('../lib/platform');
const { ensureDefaultTenant, provisionTenant } = require('../lib/provisioning');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    out[key] = next && !next.startsWith('--') ? (i += 1, next) : true;
  }
  return out;
}

/** Mirrors resolveJwtSecret() + hashPassword() in server.js. */
function resolveJwtSecret() {
  const fromEnv = String(process.env.JWT_SECRET || '').trim();
  if (fromEnv && fromEnv !== 'generate_a_long_random_string') return fromEnv;
  const file = path.join('.data', 'jwt-secret');
  if (fs.existsSync(file)) {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved) return saved;
  }
  throw new Error('JWT_SECRET is not set and .data/jwt-secret does not exist - start the server once first.');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const childName = String(args.child || args['child-name'] || '').trim();
  if (!childName) throw new Error('Pass --child "<name>" so the site can be named and the slug generated.');

  const rawStore = await createStore({ serviceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT });
  const store = tenancy.createTenantStore(rawStore);
  const platform = createPlatformConfig(() => rawStore);
  await ensureDefaultTenant({ store: rawStore, log: console.log });

  const secret = resolveJwtSecret();
  const hashPassword = (password) => crypto.createHash('sha256').update(`${password}:${secret}:admin`).digest('hex');

  const planId = String(args.plan || 'starter').trim();
  const plan = await platform.plan(planId, true);
  if (!plan) throw new Error(`Unknown plan "${planId}". Available: ${(await platform.plans(true)).map((p) => p.id).join(', ')}`);

  const result = await provisionTenant(
    {
      name: String(args.name || args.parent || '').trim(),
      phone: String(args.phone || '').trim(),
      email: String(args.email || '').trim(),
      childName,
      childAge: args.age,
      childBirthday: String(args.birthday || '').trim(),
      partyDate: String(args.party || '').trim(),
      venueName: String(args.venue || '').trim(),
      adminPassword: args.password ? String(args.password) : '',
    },
    plan,
    { store, platform, rawStore, hashPassword, log: console.log }
  );

  console.log('');
  console.log(`  site          : http://localhost:${process.env.PORT || 4000}/${result.slug}`);
  console.log(`  console       : http://localhost:${process.env.PORT || 4000}/admin (sign in with the owner's phone)`);
  console.log(`  party HQ      : http://localhost:${process.env.PORT || 4000}/admin/party`);
  console.log(`  admin password: ${result.adminPassword}`);
  console.log(`  expires       : ${result.expiryDate || 'never'}`);
  console.log('');
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[provision] failed:', err.message);
    process.exit(1);
  });
}

module.exports = { parseArgs, resolveJwtSecret };
