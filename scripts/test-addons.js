#!/usr/bin/env node
'use strict';

/**
 * End-to-end smoke for the top-up catalogue and the plan-level controls added
 * alongside it. Boots a throwaway server with a local JSON store, so no real
 * Cashfree, Drive or AI keys are used.
 *
 *   node scripts/test-addons.js
 *
 * Covers:
 *   - GET /api/dashboard/addons hides add-ons aimed at another plan.
 *   - Free and mock-paid purchases grant days, AI tokens, requests, pictures
 *     and individual AI Elements.
 *   - Confirming a paid order is idempotent.
 *   - A plan's adminPanels and AI budgets reach Party HQ.
 *   - A theme's background video, appearance and lock reach the invitation and
 *     reject parent appearance writes.
 *   - Site mode toggles Live/Maintenance/Coming soon, drafts stay private,
 *     previews require a session, and the coffee link validates its URL.
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { normalizePlanList } = require('../lib/platform');

const PORT = Number(process.env.ADDON_TEST_PORT) || 4019;
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, '..');
const TMP_DIR = path.join(ROOT, '.data', `addons-${process.pid}`);
const STORE_FILE = path.join(TMP_DIR, 'store.json');
const ADMIN_PASSWORD = 'Addon-Test-Pass!';
const SUPER_EMAIL = 'addons-super@example.com';
const SUPER_PASSWORD = 'Addon-Super-Pass!';
const THEME_ID = 'little-star';
const VIDEO_URL = 'https://cdn.example.com/themes/party-loop.mp4';

let passed = 0;
const failures = [];
function check(label, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`ok   ${label}${detail ? ` - ${detail}` : ''}`);
  } else {
    failures.push(label);
    console.log(`FAIL ${label}${detail ? ` - ${detail}` : ''}`);
  }
}

async function call(urlPath, { method = 'GET', body, key, cookie, headers = {} } = {}) {
  const requestHeaders = { accept: 'application/json', ...headers };
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  if (key) requestHeaders['x-admin-key'] = key;
  if (cookie) requestHeaders.cookie = cookie;
  const response = await fetch(`${BASE}${urlPath}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json, text, headers: response.headers };
}

async function rawPost(urlPath, buffer, contentType, cookie) {
  const response = await fetch(`${BASE}${urlPath}`, {
    method: 'POST',
    headers: { 'content-type': contentType, ...(cookie ? { cookie } : {}) },
    body: buffer,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json, text };
}

async function waitForServer(child) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`server exited with code ${child.exitCode}`);
    try {
      const response = await fetch(`${BASE}/health`);
      if (response.ok) return;
    } catch {
      /* not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('server did not become healthy');
}

function fixtureStore() {
  const now = new Date().toISOString();
  const future = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  return {
    collections: {
      tenants: {
        default: {
          id: 'default',
          slug: 'default',
          ownerId: 'addon-test',
          status: 'active',
          published: true,
          planId: 'starter',
          planName: 'Starter',
          theme: THEME_ID,
          expiryDate: future,
          parent: {
            name: 'Addon Test Parent',
            phone: '+919000000042',
            email: 'addon-parent@example.com',
          },
          child: { name: 'Addon Test Child', birthday: '2026-12-20' },
          createdAt: now,
          updatedAt: now,
        },
      },
      vendors: {
        'vendor-test': {
          id: 'vendor-test',
          businessName: 'Test Party Store',
          category: 'toys',
          categoryLabel: 'Toys',
          status: 'active',
          createdAt: now,
          updatedAt: now,
        },
      },
      products: {
        'product-test': {
          id: 'product-test',
          vendorId: 'vendor-test',
          vendorName: 'Test Party Store',
          name: 'Sticker Fun Pack',
          description: 'A sticker pack for the party bags.',
          category: 'toys',
          images: ['https://cdn.example.com/stickers.jpg'],
          price: 199,
          salePrice: 149,
          stock: 25,
          sellAllIndia: true,
          status: 'published',
          publishedAt: now,
          createdAt: now,
          updatedAt: now,
        },
      },
      config: {
        platform: {
          plans: [
            {
              id: 'starter',
              name: 'Starter',
              price: 999,
              currency: 'INR',
              durationDays: 30,
              maxGuests: 50,
              mediaQuota: 20,
              aiTokens: 25000,
              aiDailyRequests: 20,
              aiImageCredits: 4,
              active: true,
              premiumThemes: false,
              aiElements: { invitation: true, image: true, video: false },
              features: [],
            },
            {
              id: 'grand',
              name: 'Grand',
              price: 6999,
              currency: 'INR',
              durationDays: 365,
              maxGuests: 500,
              mediaQuota: 250,
              aiTokens: 600000,
              aiDailyRequests: 120,
              aiImageCredits: 75,
              active: true,
              premiumThemes: true,
              aiElements: { invitation: true, image: true, video: true },
              features: [],
            },
          ],
          addons: [
            {
              id: 'free-days',
              name: 'Five free days',
              description: 'Test fixture.',
              kind: 'days',
              amount: 5,
              price: 0,
              currency: 'INR',
              active: true,
              planIds: [],
              elementIds: [],
            },
            {
              id: 'token-pack',
              name: 'Token pack',
              description: 'Test fixture.',
              kind: 'ai_tokens',
              amount: 1000,
              price: 199,
              currency: 'INR',
              active: true,
              planIds: [],
              elementIds: [],
            },
            {
              id: 'request-pack',
              name: 'Request pack',
              description: 'Test fixture.',
              kind: 'ai_requests',
              amount: 50,
              price: 0,
              currency: 'INR',
              active: true,
              planIds: [],
              elementIds: [],
            },
            {
              id: 'picture-pack',
              name: 'Picture pack',
              description: 'Test fixture.',
              kind: 'ai_images',
              amount: 20,
              price: 249,
              currency: 'INR',
              active: true,
              planIds: [],
              elementIds: [],
            },
            {
              id: 'reel-unlock',
              name: 'Reel unlock',
              description: 'Test fixture.',
              kind: 'ai_element',
              amount: 1,
              price: 0,
              currency: 'INR',
              active: true,
              planIds: [],
              elementIds: ['video'],
            },
            {
              id: 'grand-only',
              name: 'Grand only pack',
              description: 'Test fixture.',
              kind: 'ai_tokens',
              amount: 9999,
              price: 0,
              currency: 'INR',
              active: true,
              planIds: ['grand'],
              elementIds: [],
            },
          ],
          themes: {},
          ai: {
            enabled: true,
            activeProvider: 'deepseek',
            activeImageProvider: 'openai',
            costToParent: 499,
            providers: {},
          },
          createdAt: now,
          updatedAt: now,
        },
        adminPanels: {
          sections: {
            guests: { enabled: true, items: { add: true, import: true, list: true, share: true } },
          },
          overrides: {},
        },
      },
    },
  };
}

async function run() {
  const legacyPlan = normalizePlanList([
    { id: 'classic', name: 'Classic', price: 1999, durationDays: 90, maxGuests: 100 },
  ])[0];
  check(
    'legacy plans inherit their tier AI budgets',
    legacyPlan.aiTokens === 80000 && legacyPlan.aiDailyRequests === 35 && legacyPlan.aiImageCredits === 10,
    JSON.stringify({
      tokens: legacyPlan.aiTokens,
      requests: legacyPlan.aiDailyRequests,
      images: legacyPlan.aiImageCredits,
    })
  );

  const spreadsheetSource = fs
    .readFileSync(path.join(ROOT, 'public', 'js', 'spreadsheet.js'), 'utf8')
    .replace(/^import .*$/m, 'const COUNTRIES = []; const normalizeDialCode = () => "";')
    .replace(/export /g, '');
  const sheetSandbox = {
    TextEncoder,
    TextDecoder,
    Uint8Array,
    DataView,
    Blob,
    Response,
    DecompressionStream,
  };
  vm.createContext(sheetSandbox);
  vm.runInContext(
    `${spreadsheetSource}\nthis.__rowsToXlsx = rowsToXlsx; this.__readXlsxRows = readXlsxRows;`,
    sheetSandbox
  );
  const xlsxBytes = sheetSandbox.__rowsToXlsx(
    [
      ['Name', 'Phone'],
      ['Aarav', '9876543210'],
    ],
    { sheetName: 'RSVPs' }
  );
  const xlsxRows = await sheetSandbox.__readXlsxRows(xlsxBytes.buffer);
  check(
    'RSVP Excel writer makes a readable .xlsx workbook',
    xlsxBytes[0] === 0x50 &&
      xlsxBytes[1] === 0x4b &&
      xlsxRows[0].join('|') === 'Name|Phone' &&
      xlsxRows[1].join('|') === 'Aarav|9876543210',
    `${xlsxBytes.length} bytes`
  );

  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.writeFileSync(STORE_FILE, JSON.stringify(fixtureStore(), null, 2));

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      PUBLIC_URL: BASE,
      NODE_ENV: 'test',
      SEED: 'false',
      LOCAL_STORE_FILE: STORE_FILE,
      JWT_SECRET: 'addon-test-jwt-secret',
      ADMIN_PASSWORD,
      SUPER_ADMIN_EMAIL: SUPER_EMAIL,
      SUPER_ADMIN_PASSWORD: SUPER_PASSWORD,
      CASHFREE_MOCK: 'true',
      CASHFREE_CLIENT_ID: '',
      CASHFREE_CLIENT_SECRET: '',
      CASHFREE_WEBHOOK_SECRET: '',
      RESEND_API_KEY: '',
      DEV_OTP: '123456',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  let uploadedVideo = '';
  let createdThemeSlug = '';
  child.stdout.on('data', (chunk) => (serverLog += chunk.toString()));
  child.stderr.on('data', (chunk) => (serverLog += chunk.toString()));

  try {
    try {
      await waitForServer(child);
    } catch (err) {
      console.log(serverLog);
      throw err;
    }

    const login = await call('/api/admin/login', {
      method: 'POST',
      body: { password: ADMIN_PASSWORD },
    });
    const key = login.json?.key || '';
    check('parent login', login.status === 200 && Boolean(key), String(login.status));

    /* --------------------------- top-up catalogue --------------------------- */
    const before = await call('/api/dashboard/tenant', { key });
    const beforeExpiry = Date.parse(before.json?.tenant?.expiryDate || '');

    const catalogue = await call('/api/dashboard/addons', { key });
    const ids = (catalogue.json?.addons || []).map((row) => row.id);
    check('add-on catalogue loads', catalogue.status === 200 && Array.isArray(ids), String(catalogue.status));
    check(
      'catalogue has every plan-agnostic top-up',
      ['free-days', 'token-pack', 'request-pack', 'picture-pack', 'reel-unlock'].every((id) =>
        ids.includes(id)
      ),
      ids.join(',')
    );
    check('catalogue hides another plan’s top-up', !ids.includes('grand-only'), ids.join(','));
    const offPlan = await call('/api/dashboard/addons/grand-only/purchase', { method: 'POST', key });
    check('another plan’s top-up cannot be bought', offPlan.status === 404, String(offPlan.status));

    const freeDays = await call('/api/dashboard/addons/free-days/purchase', { method: 'POST', key });
    check('free day top-up grants immediately', freeDays.status === 201 && freeDays.json?.granted === true, String(freeDays.status));
    const afterDays = Date.parse(freeDays.json?.expiryDate || '');
    check(
      'day top-up extends the current expiry',
      Number.isFinite(afterDays) && afterDays - beforeExpiry >= 5 * 24 * 60 * 60 * 1000 - 1000,
      `${beforeExpiry} -> ${afterDays}`
    );

    const tokens = await call('/api/dashboard/addons/token-pack/purchase', { method: 'POST', key });
    check(
      'mock Cashfree token top-up is granted',
      tokens.status === 201 && tokens.json?.granted === true && Number(tokens.json?.credits?.tokens) === 1000,
      `${tokens.status} ${tokens.json?.error || ''}`
    );

    const requests = await call('/api/dashboard/addons/request-pack/purchase', { method: 'POST', key });
    check(
      'request top-up is granted',
      requests.status === 201 && Number(requests.json?.credits?.requests) === 50,
      `${requests.status} ${requests.json?.error || ''}`
    );

    const pictures = await call('/api/dashboard/addons/picture-pack/purchase', { method: 'POST', key });
    check(
      'picture top-up is granted',
      pictures.status === 201 && Number(pictures.json?.credits?.images) === 20,
      `${pictures.status} ${pictures.json?.error || ''}`
    );

    const element = await call('/api/dashboard/addons/reel-unlock/purchase', { method: 'POST', key });
    check(
      'AI Element top-up unlocks the element',
      element.status === 201 && element.json?.granted === true,
      `${element.status} ${element.json?.error || ''}`
    );

    const catalogueAfter = await call('/api/dashboard/addons', { key });
    check(
      'credits are visible in the catalogue response',
      Number(catalogueAfter.json?.credits?.tokens) === 1000 &&
        Number(catalogueAfter.json?.credits?.requests) === 50 &&
        Number(catalogueAfter.json?.credits?.images) === 20,
      JSON.stringify(catalogueAfter.json?.credits || {})
    );

    const unlocked = await call('/api/dashboard/ai-elements', { key });
    check(
      'unlocked AI Element is entitled',
      (unlocked.json?.elements || []).find((row) => row.id === 'video')?.included === true,
      JSON.stringify(unlocked.json?.elements?.find((row) => row.id === 'video') || {})
    );

    if (tokens.json?.orderId) {
      const confirm = await call(`/api/dashboard/addon-purchases/${tokens.json.orderId}/confirm`, {
        method: 'POST',
        key,
      });
      check(
        'confirming a fulfilled order is idempotent',
        confirm.status === 200 && confirm.json?.granted === true && /already/i.test(confirm.json?.message || ''),
        `${confirm.status} ${confirm.json?.message || confirm.json?.error || ''}`
      );
    }

    /* ---------------------- plan budgets + Party HQ access ------------------ */
    const superLogin = await call('/api/super/auth/login', {
      method: 'POST',
      body: { email: SUPER_EMAIL, password: SUPER_PASSWORD },
    });
    const cookie = String(superLogin.headers.get('set-cookie') || '').split(';')[0];
    check('super admin login', superLogin.status === 200 && cookie.includes('='), String(superLogin.status));
    check(
      'Super Admin session uses the Firebase Hosting __session cookie',
      cookie.startsWith('__session='),
      cookie.split('=')[0]
    );

    const planUpdate = await call('/api/super/plans/starter', {
      method: 'PUT',
      cookie,
      body: {
        aiTokens: 33333,
        aiDailyRequests: 7,
        aiImageCredits: 3,
        multipleGuestPhones: false,
        adminPanels: {
          sections: { guests: false },
          items: { 'guests.add': false },
        },
      },
    });
    check(
      'plan AI budgets save',
      planUpdate.status === 200 &&
        planUpdate.json?.plan?.aiTokens === 33333 &&
        planUpdate.json?.plan?.aiDailyRequests === 7 &&
        planUpdate.json?.plan?.aiImageCredits === 3,
      `${planUpdate.status} ${planUpdate.json?.error || ''}`
    );
    check(
      'plan Party HQ overrides save',
      planUpdate.json?.plan?.adminPanels?.sections?.guests === false &&
        planUpdate.json?.plan?.adminPanels?.items?.['guests.add'] === false,
      JSON.stringify(planUpdate.json?.plan?.adminPanels || {})
    );
    check(
      'plan multiple-phone entitlement saves',
      planUpdate.json?.plan?.multipleGuestPhones === false,
      JSON.stringify(planUpdate.json?.plan || {})
    );

    const disabledFeatures = await call('/api/admin/config', { key });
    check(
      'Party HQ receives the disabled multiple-phone entitlement',
      disabledFeatures.json?.features?.multipleGuestPhones === false,
      JSON.stringify(disabledFeatures.json?.features || {})
    );
    const blockedExtraNumber = await call('/api/admin/guests', {
      method: 'POST',
      key,
      body: {
        name: 'Extra Number Guest',
        countryCode: '+91',
        phone: '9000000101',
        invitedBy: 'all',
        phones: [{ countryCode: '+91', phone: '9000000102' }],
      },
    });
    check(
      'a plan without multiple phones rejects new extra numbers',
      blockedExtraNumber.status === 403,
      `${blockedExtraNumber.status} ${blockedExtraNumber.json?.error || ''}`
    );
    const enabledPlan = await call('/api/super/plans/starter', {
      method: 'PUT',
      cookie,
      body: { multipleGuestPhones: true },
    });
    check(
      'multiple-phone entitlement can be switched back on',
      enabledPlan.status === 200 && enabledPlan.json?.plan?.multipleGuestPhones === true,
      `${enabledPlan.status} ${enabledPlan.json?.error || ''}`
    );
    const allowedExtraNumber = await call('/api/admin/guests', {
      method: 'POST',
      key,
      body: {
        name: 'Extra Number Guest',
        countryCode: '+91',
        phone: '9000000101',
        invitedBy: 'all',
        phones: [{ countryCode: '+91', phone: '9000000102' }],
      },
    });
    check(
      'an entitled plan still saves extra numbers',
      allowedExtraNumber.status === 201 &&
        (allowedExtraNumber.json?.guest?.phones || []).some((row) =>
          typeof row === 'string' ? row === '+919000000102' : row.phone === '+919000000102'
        ),
      `${allowedExtraNumber.status} ${allowedExtraNumber.json?.error || ''}`
    );
    await call(`/api/admin/guests/${encodeURIComponent('+919000000101')}`, { method: 'DELETE', key });

    const salePlan = await call('/api/super/plans/starter', {
      method: 'PUT',
      cookie,
      body: { price: 999, compareAtPrice: 1499, offerLabel: 'Friday Sale' },
    });
    check(
      'plan sale price saves with derived fields',
      salePlan.status === 200 &&
        salePlan.json?.plan?.compareAtPrice === 1499 &&
        salePlan.json?.plan?.offerLabel === 'Friday Sale' &&
        salePlan.json?.plan?.savings === 500 &&
        salePlan.json?.plan?.discountPercent === 33,
      JSON.stringify(salePlan.json?.plan || {})
    );

    const publicPlans = await call('/api/plans');
    const publicStarter = (publicPlans.json?.plans || []).find((plan) => plan.id === 'starter');
    check(
      'public plans expose the sale fields',
      publicPlans.status === 200 &&
        publicStarter?.price === 999 &&
        publicStarter?.compareAtPrice === 1499 &&
        publicStarter?.offerLabel === 'Friday Sale' &&
        publicStarter?.savings === 500,
      JSON.stringify(publicStarter || {})
    );

    const pricedTenant = await call('/api/dashboard/tenant', { key });
    check(
      'Party HQ receives the plan sale fields',
      pricedTenant.status === 200 &&
        pricedTenant.json?.tenant?.plan?.price === 999 &&
        pricedTenant.json?.tenant?.plan?.compareAtPrice === 1499 &&
        pricedTenant.json?.tenant?.plan?.savings === 500,
      JSON.stringify(pricedTenant.json?.tenant?.plan || {})
    );

    const badSalePlan = await call('/api/super/plans/starter', {
      method: 'PUT',
      cookie,
      body: { price: 999, compareAtPrice: 999 },
    });
    check(
      'original price must exceed the sale price',
      badSalePlan.status === 400,
      `${badSalePlan.status} ${badSalePlan.json?.error || ''}`
    );

    const clearedSalePlan = await call('/api/super/plans/starter', {
      method: 'PUT',
      cookie,
      body: { price: 999, compareAtPrice: 0, offerLabel: 'Ignored' },
    });
    check(
      'clearing the original price clears the badge',
      clearedSalePlan.status === 200 &&
        clearedSalePlan.json?.plan?.compareAtPrice === 0 &&
        clearedSalePlan.json?.plan?.offerLabel === '',
      JSON.stringify(clearedSalePlan.json?.plan || {})
    );

    const suspendedPlan = await call('/api/super/plans/starter/suspend', {
      method: 'POST',
      cookie,
      body: {},
    });
    check(
      'Super Admin can suspend a plan from the row action',
      suspendedPlan.status === 200 &&
        suspendedPlan.json?.plan?.active === false &&
        suspendedPlan.json?.plan?.tenantCount >= 1,
      `${suspendedPlan.status} ${suspendedPlan.json?.error || ''}`
    );

    const suspendedPublicPlans = await call('/api/plans');
    check(
      'a suspended plan disappears from the public plan catalogue',
      !(suspendedPublicPlans.json?.plans || []).some((plan) => plan.id === 'starter'),
      JSON.stringify((suspendedPublicPlans.json?.plans || []).map((plan) => plan.id))
    );
    const suspendedStartOptions = await call('/api/start/options');
    check(
      'a suspended plan disappears from new-site onboarding',
      !(suspendedStartOptions.json?.plans || []).some((plan) => plan.id === 'starter')
    );
    const suspendedCheckout = await call('/api/checkout/create-order', {
      method: 'POST',
      body: { planId: 'starter', parentName: 'Suspended Plan Test', phone: '+919000000099' },
    });
    check(
      'a suspended plan cannot start a new checkout',
      suspendedCheckout.status === 404,
      `${suspendedCheckout.status} ${suspendedCheckout.json?.error || ''}`
    );
    const tenantOnSuspendedPlan = await call('/api/dashboard/tenant', { key });
    check(
      'an existing tenant keeps a suspended plan and its entitlements',
      tenantOnSuspendedPlan.status === 200 &&
        tenantOnSuspendedPlan.json?.tenant?.plan?.id === 'starter' &&
        !(tenantOnSuspendedPlan.json?.plans || []).some((plan) => plan.id === 'starter'),
      JSON.stringify(tenantOnSuspendedPlan.json?.tenant?.plan || {})
    );

    const resumedPlan = await call('/api/super/plans/starter/resume', {
      method: 'POST',
      cookie,
      body: {},
    });
    check(
      'resuming a plan makes it available to new signups again',
      resumedPlan.status === 200 && resumedPlan.json?.plan?.active === true,
      `${resumedPlan.status} ${resumedPlan.json?.error || ''}`
    );
    const resumedPublicPlans = await call('/api/plans');
    check(
      'a resumed plan is back in the public catalogue',
      (resumedPublicPlans.json?.plans || []).some((plan) => plan.id === 'starter')
    );

    const adminConfig = await call('/api/admin/config', { key });
    check(
      'plan hides the Party HQ section',
      adminConfig.json?.panels?.guests === false,
      JSON.stringify(adminConfig.json?.panels || {})
    );
    check(
      'plan hides the Party HQ element',
      adminConfig.json?.panelItems?.['guests.add'] === false,
      JSON.stringify(adminConfig.json?.panelItems || {})
    );
    check('other Party HQ sections stay visible', adminConfig.json?.panels?.rsvps === true, String(adminConfig.json?.panels?.rsvps));

    const budget = await call('/api/dashboard/ai-elements', { key });
    check(
      'plan budgets reach the AI Elements hub',
      budget.json?.plan?.aiTokens === 33333 &&
        budget.json?.plan?.aiDailyRequests === 7 &&
        budget.json?.plan?.aiImageCredits === 3,
      JSON.stringify(budget.json?.plan || {})
    );
    check(
      'top-up credits add to plan limits',
      budget.json?.budget?.tokenLimit === 34333 &&
        budget.json?.budget?.requestLimit === 57 &&
        budget.json?.budget?.imageLimit === 23,
      JSON.stringify(budget.json?.budget || {})
    );

    const generatedCopy = await call('/api/dashboard/content/generate', {
      method: 'POST',
      key,
      body: { prompt: 'A playful space party with a chocolate cake', tone: 'playful' },
    });
    check(
      'AI fills the invitation page copy',
      generatedCopy.status === 201 &&
        Boolean(generatedCopy.json?.content?.heroTitle) &&
        Boolean(generatedCopy.json?.content?.rsvpTitle) &&
        Array.isArray(generatedCopy.json?.content?.notesBullets),
      `${generatedCopy.status} ${generatedCopy.json?.error || ''}`
    );

    const marketplace = await call('/api/dashboard/marketplace?purpose=gift', { key });
    check(
      'Party HQ can read marketplace gifts',
      marketplace.status === 200 &&
        (marketplace.json?.featured || []).some((row) => row.id === 'product-test'),
      `${marketplace.status} ${(marketplace.json?.featured || []).length} products`
    );
    const marketplaceGift = await call('/api/dashboard/marketplace/gifts', {
      method: 'POST',
      key,
      body: { productId: 'product-test', totalWanted: 1 },
    });
    check(
      'a marketplace product becomes a registry gift',
      marketplaceGift.status === 201 &&
        marketplaceGift.json?.gift?.productId === 'product-test' &&
        marketplaceGift.json?.gift?.source === 'marketplace',
      `${marketplaceGift.status} ${marketplaceGift.json?.error || ''}`
    );

    const forwardedOrigin = await call('/api/dashboard/tenant', {
      key,
      headers: { 'x-forwarded-host': 'birthday.example.com', 'x-forwarded-proto': 'https' },
    });
    check(
      'site URLs follow the public forwarded origin',
      forwardedOrigin.json?.tenant?.url === 'https://birthday.example.com/default',
      forwardedOrigin.json?.tenant?.url || ''
    );

    const parentSend = await call('/api/start/otp/send', {
      method: 'POST',
      body: { phone: '+919000000042' },
    });
    const parentVerify =
      parentSend.status === 200
        ? await call('/api/start/otp/verify', {
            method: 'POST',
            body: { phone: '+919000000042', code: '123456', name: 'Addon Parent' },
          })
        : null;
    const parentCookie = String(parentVerify?.headers.get('set-cookie') || '').split(';')[0];
    const parentSession = parentCookie
      ? await call('/api/auth/session', { cookie: parentCookie })
      : null;
    check(
      'browser session links stay same-origin',
      parentSession?.status === 200 &&
        parentSession.json?.tenants?.[0]?.dashboardUrl === '/admin?site=default' &&
        parentSession.json?.tenants?.[0]?.siteUrl === '/default',
      JSON.stringify(parentSession?.json?.tenants?.[0] || {})
    );

    const adminPage = await call('/admin.html', { headers: { accept: 'text/html' } });
    check(
      'Party HQ page carries the plan panel map',
      adminPage.status === 200 &&
        adminPage.text.includes('"guests":false') &&
        adminPage.text.includes('"guests.add":false'),
      String(adminPage.status)
    );
    check(
      'Party HQ ships the AI copy, RSVP export and marketplace controls',
      adminPage.text.includes('id="content-ai-generate"') &&
        adminPage.text.includes('id="rsvps-xlsx"') &&
        adminPage.text.includes('id="rsvps-pdf"') &&
        adminPage.text.includes('id="gift-marketplace-products"') &&
        adminPage.text.includes('id="guest-multiple-note"'),
      String(adminPage.status)
    );
    const superDashboardJs = await call('/super/dashboard.js', { headers: { accept: 'text/javascript' } });
    check(
      'Super Admin plan editor exposes the multiple-phone switch',
      superDashboardJs.status === 200 && superDashboardJs.text.includes('plan-multiple-phones'),
      String(superDashboardJs.status)
    );
    check(
      'Super Admin theme cards expose quick hide and delete actions',
      superDashboardJs.text.includes('data-theme-hide') &&
        superDashboardJs.text.includes('data-theme-delete'),
      String(superDashboardJs.status)
    );
    check(
      'Super Admin plan rows expose suspend and resume actions',
      superDashboardJs.text.includes('data-plan-toggle') &&
        superDashboardJs.text.includes('data-plan-active'),
      String(superDashboardJs.status)
    );
    const landingPage = await call('/', { headers: { accept: 'text/html' } });
    check(
      'landing page offers a working sign-out control',
      landingPage.status === 200 &&
        landingPage.text.includes('id="landing-logout"') &&
        landingPage.text.includes('/api/start/logout'),
      String(landingPage.status)
    );

    /* ------------------------ theme video + appearance --------------------- */
    const themeUpdate = await call(`/api/super/themes/${THEME_ID}`, {
      method: 'PUT',
      cookie,
      body: {
        backgroundVideo: VIDEO_URL,
        backgroundVideoEnabled: true,
        backgroundVideoOverlay: 0.4,
        backgroundVideoFit: 'contain',
        lockAppearance: true,
        appearance: { accentColor: '#123456', paperColor: '#fefefe', motion: 'subtle' },
      },
    });
    check('theme video and lock save', themeUpdate.status === 200, `${themeUpdate.status} ${themeUpdate.json?.error || ''}`);

    const themeDetail = await call(`/api/super/themes/${THEME_ID}`, { cookie });
    check(
      'theme detail returns the video policy',
      themeDetail.json?.theme?.backgroundVideo === VIDEO_URL &&
        themeDetail.json?.theme?.backgroundVideoEnabled === true &&
        themeDetail.json?.theme?.backgroundVideoOverlay === 0.4 &&
        themeDetail.json?.theme?.backgroundVideoFit === 'contain' &&
        themeDetail.json?.theme?.lockAppearance === true,
      JSON.stringify(themeDetail.json?.theme || {})
    );

    const fakeMp4 = Buffer.from([
      0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0,
    ]);
    const videoUpload = await rawPost(
      `/api/super/themes/${THEME_ID}/video`,
      fakeMp4,
      'video/mp4',
      cookie
    );
    uploadedVideo = videoUpload.json?.url || '';
    check(
      'theme video upload saves a public file',
      videoUpload.status === 201 && uploadedVideo.startsWith('/generated/theme-video/'),
      `${videoUpload.status} ${videoUpload.json?.error || ''}`
    );
    const servedVideo = uploadedVideo ? await fetch(`${BASE}${uploadedVideo}`) : null;
    check(
      'uploaded theme video is served',
      Boolean(servedVideo && servedVideo.status === 200),
      servedVideo ? String(servedVideo.status) : 'no url'
    );

    const lockedConfig = await call('/api/admin/config', { key });
    check(
      'Party HQ receives the locked theme policy',
      lockedConfig.json?.themePolicy?.lockAppearance === true &&
        lockedConfig.json?.themePolicy?.backgroundVideo === VIDEO_URL &&
        lockedConfig.json?.themePolicy?.appearance?.accentColor === '#123456',
      JSON.stringify(lockedConfig.json?.themePolicy || {})
    );

    const rejectedWrite = await call('/api/admin/config', {
      method: 'POST',
      key,
      body: { theme: { accentColor: '#abcdef' } },
    });
    check('locked theme rejects parent appearance writes', rejectedWrite.status === 403, String(rejectedWrite.status));

    const invitation = await call('/default', { headers: { accept: 'text/html' } });
    check(
      'guest page carries the theme backdrop video',
      invitation.status === 200 &&
        invitation.text.includes('window.__THEME_META__') &&
        invitation.text.includes(VIDEO_URL) &&
        invitation.text.includes('"accentColor":"#123456"'),
      String(invitation.status)
    );

    /* --------------------- hidden + deleted global themes ------------------ */
    const generatedTheme = await call('/api/super/themes/generate', {
      method: 'POST',
      cookie,
      body: { prompt: 'A pastel cloud theme for the theme lifecycle test.' },
    });
    createdThemeSlug = `ai-addon-lifecycle-${Date.now().toString(36)}`;
    const savedTheme = await call('/api/super/themes/save', {
      method: 'POST',
      cookie,
      body: {
        id: createdThemeSlug,
        generatedTheme: generatedTheme.json?.generatedTheme,
        name: 'Addon Lifecycle Theme',
        description: 'Temporary theme used to verify hide and delete controls.',
        category: 'Test',
        tier: 'free',
        status: 'published',
        tags: ['test'],
        prompt: 'A pastel cloud theme for the theme lifecycle test.',
        provider: generatedTheme.json?.provider,
        model: generatedTheme.json?.model,
        mock: generatedTheme.json?.mock,
      },
    });
    check(
      'test theme is saved for the lifecycle checks',
      generatedTheme.status === 200 && savedTheme.status === 201 && Boolean(savedTheme.json?.slug),
      `${generatedTheme.status}/${savedTheme.status} ${savedTheme.json?.error || ''}`
    );
    const lifecycleSlug = savedTheme.json?.slug || createdThemeSlug;
    if (savedTheme.json?.slug) createdThemeSlug = savedTheme.json.slug;

    const selectedLifecycleTheme = await call('/api/dashboard/theme', {
      method: 'PUT',
      key,
      body: { theme: lifecycleSlug },
    });
    check(
      'an existing site can select the published test theme',
      selectedLifecycleTheme.status === 200 && selectedLifecycleTheme.json?.theme === lifecycleSlug,
      `${selectedLifecycleTheme.status} ${selectedLifecycleTheme.json?.error || ''}`
    );

    const hiddenTheme = await call(`/api/super/themes/${encodeURIComponent(lifecycleSlug)}`, {
      method: 'PUT',
      cookie,
      body: { status: 'hidden' },
    });
    check(
      'Super Admin can hide a theme from the card action',
      hiddenTheme.status === 200 && hiddenTheme.json?.theme?.status === 'hidden',
      `${hiddenTheme.status} ${hiddenTheme.json?.error || ''}`
    );
    const optionsAfterHide = await call('/api/start/options');
    check(
      'a hidden theme is removed from the new-site picker',
      !(optionsAfterHide.json?.globalThemes || []).some((theme) => theme.id === lifecycleSlug),
      JSON.stringify((optionsAfterHide.json?.globalThemes || []).map((theme) => theme.id))
    );
    const dashboardAfterHide = await call('/api/dashboard/tenant', { key });
    check(
      'an existing site keeps its hidden theme in Party HQ',
      dashboardAfterHide.json?.tenant?.theme === lifecycleSlug &&
        (dashboardAfterHide.json?.globalThemes || []).some((theme) => theme.id === lifecycleSlug),
      JSON.stringify(dashboardAfterHide.json?.tenant?.theme || '')
    );
    const pageAfterHide = await call('/default', { headers: { accept: 'text/html' } });
    check(
      'an existing guest page still links the hidden stylesheet',
      pageAfterHide.status === 200 && pageAfterHide.text.includes(`/themes/${lifecycleSlug}.css`),
      String(pageAfterHide.status)
    );

    const protectedDefault = await call('/api/super/themes/happy-cloud', { method: 'DELETE', cookie });
    check(
      'the site-wide default theme cannot be deleted',
      protectedDefault.status === 400,
      `${protectedDefault.status} ${protectedDefault.json?.error || ''}`
    );

    const deletedTheme = await call(`/api/super/themes/${encodeURIComponent(lifecycleSlug)}`, {
      method: 'DELETE',
      cookie,
    });
    check(
      'deleting a theme reassigns its sites to the site default',
      deletedTheme.status === 200 &&
        deletedTheme.json?.deleted === lifecycleSlug &&
        deletedTheme.json?.fallbackTheme === 'happy-cloud' &&
        deletedTheme.json?.tenantsUpdated >= 1,
      `${deletedTheme.status} ${deletedTheme.json?.error || ''}`
    );
    if (deletedTheme.status === 200) createdThemeSlug = '';
    const pageAfterDelete = await call('/default', { headers: { accept: 'text/html' } });
    check(
      'a deleted theme is replaced by the site default on the guest page',
      pageAfterDelete.status === 200 &&
        pageAfterDelete.text.includes('/themes/happy-cloud.css') &&
        !pageAfterDelete.text.includes(`/themes/${lifecycleSlug}.css`),
      String(pageAfterDelete.status)
    );
    const deletedCss = await call(`/themes/${lifecycleSlug}.css`);
    check(
      'the deleted stylesheet is no longer served',
      deletedCss.status === 404,
      String(deletedCss.status)
    );
    const optionsAfterDelete = await call('/api/start/options');
    check(
      'a deleted theme is gone from the new-site picker',
      !(optionsAfterDelete.json?.globalThemes || []).some((theme) => theme.id === lifecycleSlug)
    );

    // A git deploy can restore a tracked preset stylesheet. The tombstone must
    // still keep the deleted theme out of the catalogue and every new-site picker.
    const restoredThemeFile = path.join(ROOT, 'public', 'themes', `${lifecycleSlug}.css`);
    fs.writeFileSync(restoredThemeFile, ':root { --ink: #000000; }\n');
    const catalogueAfterRestore = await call(`/api/super/themes?q=${encodeURIComponent('Addon Lifecycle')}`, {
      cookie,
    });
    const optionsAfterRestore = await call('/api/start/options');
    check(
      'a deleted theme stays deleted even if its stylesheet is restored',
      !(catalogueAfterRestore.json?.themes || []).some((theme) => theme.slug === lifecycleSlug) &&
        !(optionsAfterRestore.json?.globalThemes || []).some((theme) => theme.id === lifecycleSlug),
      JSON.stringify((catalogueAfterRestore.json?.themes || []).map((theme) => theme.slug))
    );
    fs.unlinkSync(restoredThemeFile);

    const hidePreset = await call('/api/super/themes/mission-space', {
      method: 'PUT',
      cookie,
      body: { status: 'hidden' },
    });
    const optionsWithHiddenPreset = await call('/api/start/options');
    check(
      'a hidden preset is removed from the new-site picker',
      hidePreset.status === 200 &&
        hidePreset.json?.theme?.status === 'hidden' &&
        !(optionsWithHiddenPreset.json?.themes || []).some((theme) => theme.id === 'mission-space'),
      `${hidePreset.status} ${JSON.stringify(
        (optionsWithHiddenPreset.json?.themes || []).map((theme) => theme.id)
      )}`
    );
    await call('/api/super/themes/mission-space', {
      method: 'PUT',
      cookie,
      body: { status: 'published' },
    });

    /* ------------------------ site mode + holding pages ------------------- */
    const presenceBefore = await call('/api/super/maintenance', { cookie });
    check(
      'site mode starts live with two editable templates',
      presenceBefore.status === 200 &&
        presenceBefore.json?.maintenance?.mode === 'live' &&
        Boolean(presenceBefore.json?.maintenance?.pages?.maintenance) &&
        Boolean(presenceBefore.json?.maintenance?.pages?.upcoming),
      JSON.stringify(presenceBefore.json?.maintenance?.mode || {})
    );

    const unpublishedPreview = await call(
      '/api/super/maintenance/preview?kind=upcoming&draft=1',
      { headers: { accept: 'text/html' } }
    );
    check(
      'holding page preview requires a super-admin session',
      unpublishedPreview.status === 401,
      String(unpublishedPreview.status)
    );

    const draftSave = await call('/api/super/maintenance/draft/upcoming', {
      method: 'PUT',
      cookie,
      body: {
        page: {
          title: 'Cake is in the oven',
          highlight: 'oven',
          message: 'Something amazing is cooking behind the scenes.',
          showCountdown: false,
          countdownAt: '',
          showConfetti: true,
        },
      },
    });
    check(
      'holding page draft saves without publishing',
      draftSave.status === 200 &&
        draftSave.json?.maintenance?.drafts?.upcoming?.title === 'Cake is in the oven' &&
        draftSave.json?.maintenance?.pages?.upcoming?.title !== 'Cake is in the oven',
      `${draftSave.status} ${draftSave.json?.error || ''}`
    );

    const previewDraft = await call('/api/super/maintenance/preview?kind=upcoming&draft=1', {
      cookie,
      headers: { accept: 'text/html' },
    });
    const previewScript = String(previewDraft.text || '').match(/<script>([\s\S]*?)<\/script>/);
    let previewScriptOk = false;
    try {
      if (previewScript) new vm.Script(previewScript[1]);
      previewScriptOk = Boolean(previewScript);
    } catch {
      previewScriptOk = false;
    }
    check(
      'draft preview renders custom copy and valid interactive script',
      previewDraft.status === 200 &&
        previewDraft.text.includes('Cake is in the oven') &&
        previewDraft.text.includes('Preview') &&
        previewScriptOk,
      `${previewDraft.status} script=${previewScriptOk}`
    );

    const published = await call('/api/super/maintenance/publish/upcoming', {
      method: 'POST',
      cookie,
      body: { activate: true },
    });
    check(
      'publishing a draft can switch the site mode on',
      published.status === 200 &&
        published.json?.maintenance?.mode === 'upcoming' &&
        published.json?.maintenance?.pages?.upcoming?.title === 'Cake is in the oven' &&
        published.json?.maintenance?.hasDraft?.upcoming === false,
      `${published.status} ${JSON.stringify(published.json?.maintenance?.mode || {})}`
    );

    const upcomingPublic = await call('/api/super/maintenance', {
      method: 'PUT',
      cookie,
      body: { mode: 'upcoming', allowAdminIps: false },
    });
    check('site mode update succeeds', upcomingPublic.status === 200, String(upcomingPublic.status));
    const upcomingPage = await call('/', { headers: { accept: 'text/html' } });
    check(
      'upcoming mode serves the teaser with 200 and noindex',
      upcomingPage.status === 200 &&
        upcomingPage.text.includes('Cake is in the') &&
        /noindex/i.test(String(upcomingPage.headers.get('x-robots-tag') || '')),
      `${upcomingPage.status} ${upcomingPage.headers.get('x-robots-tag') || ''} cake=${upcomingPage.text.includes(
        'Cake is in the'
      )}`
    );
    const upcomingApi = await call('/api/plans');
    check(
      'public APIs stay held during upcoming mode',
      upcomingApi.status === 503 && upcomingApi.json?.upcoming === true,
      `${upcomingApi.status} ${upcomingApi.json?.upcoming}`
    );

    const maintenanceMode = await call('/api/super/maintenance', {
      method: 'PUT',
      cookie,
      body: { mode: 'maintenance', allowAdminIps: false, message: 'Back after the cake is iced.' },
    });
    check(
      'maintenance copy can be updated from the mode API',
      maintenanceMode.status === 200 &&
        maintenanceMode.json?.maintenance?.pages?.maintenance?.message ===
          'Back after the cake is iced.',
      `${maintenanceMode.status} ${maintenanceMode.json?.error || ''}`
    );
    const maintenancePage = await call('/', { headers: { accept: 'text/html' } });
    check(
      'maintenance mode returns 503 with retry-after',
      maintenancePage.status === 503 &&
        maintenancePage.text.includes('Back after the cake is iced.') &&
        Boolean(maintenancePage.headers.get('retry-after')),
      `${maintenancePage.status} ${maintenancePage.headers.get('retry-after') || ''}`
    );
    const holdingFont = await call('/fonts/fredoka-latin.woff2');
    check(
      'holding page brand fonts stay available',
      holdingFont.status === 200,
      String(holdingFont.status)
    );

    const liveAgain = await call('/api/super/maintenance', {
      method: 'PUT',
      cookie,
      body: { mode: 'live', allowAdminIps: true },
    });
    const livePage = await call('/', { headers: { accept: 'text/html' } });
    check(
      'switching back to live restores the public site',
      liveAgain.status === 200 && livePage.status === 200,
      `${liveAgain.status} / ${livePage.status}`
    );

    const coffeeSaved = await call('/api/super/maintenance', {
      method: 'PUT',
      cookie,
      body: {
        support: {
          enabled: true,
          label: 'Chai fund',
          url: 'https://buymeacoffee.com/littlemunchkins',
          emoji: '☕',
          note: 'Keep the confetti flowing.',
          showInSuperAdmin: true,
          showOnHoldingPage: true,
        },
      },
    });
    check(
      'coffee link saves for the Super Admin shell',
      coffeeSaved.status === 200 &&
        coffeeSaved.json?.maintenance?.support?.enabled === true &&
        coffeeSaved.json?.maintenance?.support?.label === 'Chai fund' &&
        coffeeSaved.json?.maintenance?.support?.showInSuperAdmin === true,
      `${coffeeSaved.status} ${JSON.stringify(coffeeSaved.json?.maintenance?.support || {})}`
    );
    const unsafeCoffee = await call('/api/super/maintenance', {
      method: 'PUT',
      cookie,
      body: { support: { enabled: true, url: 'javascript:alert(1)' } },
    });
    check('coffee link rejects unsafe URLs', unsafeCoffee.status === 400, String(unsafeCoffee.status));
  } finally {
    child.kill();
    if (child.exitCode === null) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
    if (createdThemeSlug) {
      try {
        fs.unlinkSync(path.join(ROOT, 'public', 'themes', `${createdThemeSlug}.css`));
      } catch {
        /* the delete endpoint or an earlier failure may already have removed it */
      }
    }
    if (uploadedVideo) {
      try {
        fs.unlinkSync(path.join(ROOT, 'public', uploadedVideo.replace(/^\//, '')));
      } catch {
        /* the test never fails because the upload is already gone */
      }
      try {
        fs.rmdirSync(path.join(ROOT, 'public', 'generated', 'theme-video'));
      } catch {
        /* the folder may still hold another run's upload */
      }
    }
  }

  if (failures.length) {
    console.log(`\nFAILED - ${passed} passed, ${failures.length} failed: ${failures.join('; ')}`);
    process.exitCode = 1;
    return;
  }
  console.log(`\nPASSED - ${passed} checks`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
