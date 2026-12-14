#!/usr/bin/env node
'use strict';

/**
 * End-to-end test for Task 12 (try-before-you-buy onboarding).
 *
 *   npm run test:onboarding
 *
 * Boots a throwaway server (local JSON store, CASHFREE_MOCK, DEV_OTP) and walks
 * the whole journey: phone sign-in -> draft site -> uploads/theme/slug ->
 * preview guard -> mock payment -> live site -> dashboard, then the vendor and
 * partner application journeys and the Super Admin photo quota.
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.ONBOARDING_TEST_PORT) || 4021;
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, '..');
const TMP_DIR = path.join(ROOT, '.data', `onboarding-${process.pid}`);
const STORE_FILE = path.join(TMP_DIR, 'store.json');
const UPLOAD_DIR = path.join(ROOT, 'public', 'uploads');
const DEV_OTP = '424242';
const SUPER_EMAIL = 'onboarding-super@example.com';
const SUPER_PASSWORD = 'Onboarding-Super-Pass!';
const PARENT_PHONE = '9876500012';
const SLUG = `aarav-onboarding-${process.pid}`;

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

function cookieFrom(response) {
  const raw = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
  const header = raw.length ? raw : [response.headers.get('set-cookie') || ''].filter(Boolean);
  const jar = header.map((row) => String(row).split(';')[0]).filter(Boolean);
  return jar.join('; ');
}

async function call(urlPath, { method = 'GET', body, cookie, headers = {}, rawBody, contentType } = {}) {
  const requestHeaders = { accept: 'application/json', ...headers };
  if (cookie) requestHeaders.cookie = cookie;
  let payloadBody;
  if (rawBody !== undefined) {
    requestHeaders['content-type'] = contentType || 'application/octet-stream';
    payloadBody = rawBody;
  } else if (body !== undefined) {
    requestHeaders['content-type'] = 'application/json';
    payloadBody = JSON.stringify(body);
  }
  const response = await fetch(`${BASE}${urlPath}`, {
    method,
    headers: requestHeaders,
    body: payloadBody,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json, text, headers: response.headers, cookie: cookieFrom(response) };
}

async function waitForServer(child) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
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

/** A 1x1 transparent PNG - real bytes, so the upload sniffer accepts it. */
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

async function run() {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.writeFileSync(STORE_FILE, JSON.stringify({ collections: {} }, null, 2));

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      NODE_ENV: 'test',
      LOCAL_STORE_FILE: STORE_FILE,
      JWT_SECRET: 'onboarding-test-jwt-secret',
      DEV_OTP,
      ADMIN_PASSWORD: 'change_me',
      CASHFREE_MOCK: 'true',
      SUPER_ADMIN_EMAIL: SUPER_EMAIL,
      SUPER_ADMIN_PASSWORD: SUPER_PASSWORD,
      DOMAIN_SWEEP_MS: '3600000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  let draftSlugForCleanup = '';
  child.stdout.on('data', (chunk) => (serverLog += chunk.toString()));
  child.stderr.on('data', (chunk) => (serverLog += chunk.toString()));

  try {
    try {
      await waitForServer(child);
    } catch (err) {
      console.log(serverLog);
      throw err;
    }

    /* ------------------------------ 12A: landing ------------------------------ */
    const anonSession = await call('/api/auth/session');
    check('12A anonymous session is signed out', anonSession.status === 200 && anonSession.json.signedIn === false);

    const landing = await call('/');
    check(
      '12A landing page ships the auth-aware script',
      landing.status === 200 && landing.text.includes('/api/auth/session') && landing.text.includes('Go to Dashboard')
    );

    /* --------------------------- options + plans (12D) ------------------------ */
    const options = await call('/api/start/options');
    check(
      '12B options list themes, plans and fees',
      options.status === 200 &&
        options.json.themes.length >= 6 &&
        options.json.plans.length >= 4 &&
        options.json.fees &&
        options.json.categories.length >= 5,
      `${options.status}`
    );
    const publicPlans = await call('/api/plans');
    check(
      '12D public plans expose mediaQuota',
      publicPlans.status === 200 && publicPlans.json.plans.every((plan) => Number(plan.mediaQuota) > 0),
      JSON.stringify(publicPlans.json.plans.map((plan) => `${plan.id}:${plan.mediaQuota}`))
    );

    /* ------------------------------ phone sign-in ----------------------------- */
    const send = await call('/api/start/otp/send', { method: 'POST', body: { phone: PARENT_PHONE } });
    check('12B OTP send works in DEV mode', send.status === 200 && send.json.dev === true, `${send.status}`);

    const wrong = await call('/api/start/otp/verify', {
      method: 'POST',
      body: { phone: PARENT_PHONE, code: '000000' },
    });
    check('12B wrong OTP is rejected', wrong.status === 401, `${wrong.status}`);

    const verify = await call('/api/start/otp/verify', {
      method: 'POST',
      body: { phone: PARENT_PHONE, code: DEV_OTP, name: 'Ravi Test' },
    });
    check(
      '12B OTP verify creates the one Firebase Hosting session cookie',
      verify.status === 200 &&
        verify.cookie.includes('__session=') &&
        !verify.cookie.includes('parent_session=') &&
        !verify.cookie.includes('account_session='),
      `${verify.status} ${verify.cookie.split(';')[0]}`
    );
    const parentCookie = verify.cookie;

    const signedSession = await call('/api/auth/session', { cookie: parentCookie });
    check(
      '12A signed-in session returns the parent name',
      signedSession.status === 200 && signedSession.json.signedIn === true && signedSession.json.name === 'Ravi Test'
    );


    /* ----------------------------- draft site (12B) --------------------------- */
    const draftResponse = await call('/api/start/draft', {
      method: 'POST',
      cookie: parentCookie,
      body: {
        details: {
          parentName: 'Ravi Test',
          parentEmail: 'ravi@example.com',
          kids: [{ name: 'Aarav', turningAge: 7, dateOfBirth: '2019-03-14' }],
          venueName: 'Rainbow Hall',
          venueAddress: '24 Rose Avenue, Bengaluru',
        },
      },
    });
    check(
      '12B draft tenant created with a temp slug',
      draftResponse.status === 201 && /^temp-[a-z0-9]+$/.test(draftResponse.json.draft.slug),
      `${draftResponse.status} ${draftResponse.json && draftResponse.json.error}`
    );
    const draft = draftResponse.json.draft;
    const draftSlug = draft.slug;
    draftSlugForCleanup = draftSlug;
    check('12B draft stores the child and party date', draft.kids[0].name === 'Aarav' && Boolean(draft.kids[0].partyDate));

    const theme = await call('/api/start/draft/theme', {
      method: 'POST',
      cookie: parentCookie,
      body: { theme: 'mission-space' },
    });
    check('12B theme saved on the draft', theme.status === 200 && theme.json.draft.theme === 'mission-space');

    const takenSlug = await call('/api/start/draft/slug', {
      method: 'POST',
      cookie: parentCookie,
      body: { slug: 'admin', save: false },
    });
    check('12B reserved slug is refused', takenSlug.status === 200 && takenSlug.json.available === false);

    const slugCheck = await call('/api/start/draft/slug', {
      method: 'POST',
      cookie: parentCookie,
      body: { slug: SLUG },
    });
    check(
      '12B slug is saved when available',
      slugCheck.status === 200 && slugCheck.json.available === true && slugCheck.json.saved === true
    );

    /* --------------------------- platform uploader ---------------------------- */
    const upload = await fetch(`${BASE}/api/dashboard/upload`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        cookie: parentCookie,
        'content-type': 'image/png',
        'x-tenant': draftSlug,
        'x-file-name': encodeURIComponent('aarav-photo.png'),
      },
      body: PNG_1PX,
    });
    const uploadJson = await upload.json().catch(() => null);
    check(
      '12B upload saves a real image',
      upload.status === 201 && uploadJson && /^\/uploads\//.test(uploadJson.file.url),
      `${upload.status} ${uploadJson && uploadJson.error}`
    );
    const uploadedUrl = uploadJson.file.url;

    const badUpload = await fetch(`${BASE}/api/dashboard/upload`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        cookie: parentCookie,
        'content-type': 'image/png',
        'x-tenant': draftSlug,
      },
      body: Buffer.from('definitely not a png'),
    });
    check('12B fake image is rejected', badUpload.status === 400, `${badUpload.status}`);

    const ownerFile = await call(uploadedUrl, { cookie: parentCookie });
    check('12B draft photo is served to its owner', ownerFile.status === 200, `${ownerFile.status}`);
    const anonFile = await call(uploadedUrl);
    check('12E draft photo is hidden from the public', anonFile.status === 404, `${anonFile.status}`);

    /* ------------------------------- 12E guard -------------------------------- */
    const draftPageAnon = await call(`/${draftSlug}`);
    check(
      '12E draft page is 404 to the public',
      draftPageAnon.status === 404 && /still being built|not live yet/i.test(draftPageAnon.text),
      `${draftPageAnon.status}`
    );
    const draftPageOwner = await call(`/${draftSlug}`, { cookie: parentCookie });
    check(
      '12E owner sees the draft with a publish banner',
      draftPageOwner.status === 200 &&
        draftPageOwner.text.includes('draft-preview-banner') &&
        draftPageOwner.text.includes('Publish Now'),
      `${draftPageOwner.status}`
    );
    check(
      '12E draft owner page skips the guest phone gate',
      draftPageOwner.status === 200 && /"preview":true/.test(draftPageOwner.text),
      `${draftPageOwner.status}`
    );
    const draftApiAnon = await call('/api/config', { headers: { 'x-tenant': draftSlug } });
    check('12E draft API is hidden from the public', draftApiAnon.status === 404, `${draftApiAnon.status}`);
    const draftApiOwner = await call('/api/config', {
      cookie: parentCookie,
      headers: { 'x-tenant': draftSlug },
    });
    check(
      '12B draft preview config uses the wizard answers',
      draftApiOwner.status === 200 &&
        draftApiOwner.json.config.heroTitle.includes('Aarav') &&
        draftApiOwner.json.draft === true &&
        draftApiOwner.json.media.some((row) => row.url === uploadedUrl),
      `${draftApiOwner.status}`
    );

    const draftPreview = await call('/api/start/draft', { cookie: parentCookie });
    check(
      '12B draft payload exposes the preview URL and quota',
      draftPreview.status === 200 &&
        /preview=/.test(draftPreview.json.draft.previewUrl) &&
        draftPreview.json.draft.quota.used === 1,
      `${draftPreview.status}`
    );
    const previewUrl = new URL(draftPreview.json.draft.previewUrl);
    const signedPreviewPage = await call(`${previewUrl.pathname}${previewUrl.search}`);
    check(
      '12E signed preview link opens the invitation without the phone gate',
      signedPreviewPage.status === 200 && /"preview":true/.test(signedPreviewPage.text),
      `${signedPreviewPage.status}`
    );


    /* ------------------------ step 5: preview + payment ----------------------- */
    const noPlan = await call('/api/start/checkout', {
      method: 'POST',
      cookie: parentCookie,
      body: { planId: 'does-not-exist' },
    });
    check('12B unknown plan is refused', noPlan.status === 404, `${noPlan.status}`);

    const checkout = await call('/api/start/checkout', {
      method: 'POST',
      cookie: parentCookie,
      body: { planId: 'starter' },
    });
    check(
      '12B checkout creates a mock draft-publish order',
      checkout.status === 201 && checkout.json.order.mock === true && checkout.json.order.kind === 'draft-publish',
      `${checkout.status} ${checkout.json && checkout.json.error}`
    );
    const order = checkout.json.order;

    const mockPay = await call('/api/checkout/mock-pay', {
      method: 'POST',
      body: { order_id: order.id, token: order.returnToken },
    });
    check(
      '12B mock payment publishes the draft',
      mockPay.status === 200 && mockPay.json.slug === SLUG,
      `${mockPay.status} ${mockPay.json && mockPay.json.error}`
    );

    const duplicate = await call('/api/checkout/mock-pay', {
      method: 'POST',
      body: { order_id: order.id, token: order.returnToken },
    });
    check('12B paying twice never makes a second site', duplicate.status === 200 && duplicate.json.duplicate === true);

    /* ---------------------------- 12B: live site ------------------------------ */
    const live = await call(`/${SLUG}`);
    check(
      '12B published site is public',
      live.status === 200 &&
        live.text.includes('/themes/mission-space.css') &&
        !live.text.includes('draft-preview-banner') &&
        !/"preview":true/.test(live.text),
      `${live.status}`
    );
    const liveConfig = await call('/api/config', { headers: { 'x-tenant': SLUG } });
    check(
      '12B live config carries the child and uploaded photo',
      liveConfig.status === 200 &&
        liveConfig.json.config.heroTitle.includes('Aarav') &&
        liveConfig.json.media.some((row) => row.url === uploadedUrl) &&
        !liveConfig.json.draft,
      `${liveConfig.status}`
    );
    const forgedPreview = await call(`/${SLUG}?preview=not-a-signed-token`);
    check(
      '12E a forged preview token cannot bypass the guest phone gate',
      forgedPreview.status === 200 && !/"preview":true/.test(forgedPreview.text),
      `${forgedPreview.status}`
    );
    const livePhoto = await call(uploadedUrl);
    check('12B uploaded photo survives publishing (slug change)', livePhoto.status === 200, `${livePhoto.status}`);

    const dashboard = await call(`/${SLUG}/dashboard`, { cookie: parentCookie });
    check(
      '12B dashboard opens for the phone session',
      dashboard.status === 200 && /dashboard/i.test(dashboard.text),
      `${dashboard.status}`
    );
    const dashboardApi = await call('/api/dashboard/tenant', {
      cookie: parentCookie,
      headers: { 'x-tenant': SLUG },
    });
    check(
      '12B parent session owns the dashboard API',
      dashboardApi.status === 200 && dashboardApi.json.tenant.plan.id === 'starter',
      `${dashboardApi.status}`
    );

    const draftGone = await call(`/${draftSlug}`);
    check('12B the temp draft URL stops working after publish', draftGone.status === 404, `${draftGone.status}`);

    const sessionAfter = await call('/api/auth/session', { cookie: parentCookie });
    check(
      '12A landing session now reports an active site',
      sessionAfter.status === 200 &&
        sessionAfter.json.activeSlug === SLUG &&
        sessionAfter.json.tenants[0].status === 'active',
      `${sessionAfter.status}`
    );


    /* --------------------------- 12D: photo quota ----------------------------- */
    const superLogin = await call('/api/super/auth/login', {
      method: 'POST',
      body: { email: SUPER_EMAIL, password: SUPER_PASSWORD },
    });
    const superCookie = superLogin.cookie;
    check('12D super admin sign-in', superLogin.status === 200 && superCookie.includes('='), `${superLogin.status}`);

    const planUpdate = await call('/api/super/plans/starter', {
      method: 'PUT',
      cookie: superCookie,
      body: { mediaQuota: 1 },
    });
    check(
      '12D plan editor saves mediaQuota',
      planUpdate.status === 200 && Number(planUpdate.json.plan.mediaQuota) === 1,
      `${planUpdate.status}`
    );

    const overQuota = await fetch(`${BASE}/api/dashboard/upload`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        cookie: parentCookie,
        'content-type': 'image/png',
        'x-tenant': SLUG,
      },
      body: PNG_1PX,
    });
    check('12D upload enforces the plan photo quota', overQuota.status === 403, `${overQuota.status}`);

    const restorePlan = await call('/api/super/plans/starter', {
      method: 'PUT',
      cookie: superCookie,
      body: { mediaQuota: 20 },
    });
    check('12D plan quota can be restored', restorePlan.status === 200 && Number(restorePlan.json.plan.mediaQuota) === 20);


    /* --------------------- 17: add-to-calendar plan switch -------------------- */
    const plansList = await call('/api/super/plans', { cookie: superCookie });
    check(
      '17 plans list exposes the add-to-calendar switch',
      plansList.status === 200 &&
        plansList.json.plans.every((plan) => typeof plan.addToCalendar === 'boolean') &&
        (plansList.json.choices.features || []).includes('Add to Calendar'),
      `${plansList.status}`
    );

    const planNoCalendar = await call('/api/super/plans/starter', {
      method: 'PUT',
      cookie: superCookie,
      body: { addToCalendar: false },
    });
    check(
      '17 plan editor can exclude add to calendar',
      planNoCalendar.status === 200 && planNoCalendar.json.plan.addToCalendar === false,
      `${planNoCalendar.status}`
    );

    const guestNoCalendar = await call(`/${SLUG}`);
    check(
      '17 a plan without add-to-calendar hides the guest buttons',
      guestNoCalendar.status === 200 &&
        !/"addToCalendar":true/.test(guestNoCalendar.text) &&
        guestNoCalendar.text.includes('id="calendar-actions"'),
      `${guestNoCalendar.status}`
    );

    const planWithCalendar = await call('/api/super/plans/starter', {
      method: 'PUT',
      cookie: superCookie,
      body: { addToCalendar: true },
    });
    check(
      '17 plan editor can include add to calendar',
      planWithCalendar.status === 200 && planWithCalendar.json.plan.addToCalendar === true,
      `${planWithCalendar.status}`
    );

    const guestWithCalendar = await call(`/${SLUG}`);
    check(
      '17 the guest page receives the add-to-calendar switch',
      guestWithCalendar.status === 200 && /"addToCalendar":true/.test(guestWithCalendar.text),
      `${guestWithCalendar.status}`
    );


    /* ------------------------- 12C: partner journey --------------------------- */
    const partnerBusiness = await call('/api/start/application', {
      method: 'POST',
      cookie: parentCookie,
      body: {
        journey: 'partner',
        business: {
          businessName: 'Magic Moments Events',
          contactName: 'Ravi Test',
          email: 'partner-onboarding@example.com',
          businessType: 'party_organizer',
          address: '12 MG Road, Indiranagar',
          city: 'Bengaluru',
          panNumber: 'ABCDE1234F',
        },
      },
    });
    check(
      '12C partner business details saved',
      partnerBusiness.status === 201 && partnerBusiness.json.application.ready.business === true,
      `${partnerBusiness.status} ${partnerBusiness.json && partnerBusiness.json.error}`
    );

    const partnerProfile = await call('/api/start/application', {
      method: 'POST',
      cookie: parentCookie,
      body: {
        journey: 'partner',
        profile: { tagline: 'Birthdays, handled', about: 'We plan and host birthday parties across Bengaluru.' },
        payout: { method: 'upi', upiId: 'magic@okhdfcbank', accountName: 'Ravi Test' },
      },
    });
    check(
      '12C partner profile and payout saved',
      partnerProfile.status === 200 && partnerProfile.json.application.ready.payout === true,
      `${partnerProfile.status} ${partnerProfile.json && partnerProfile.json.error}`
    );

    const partnerSubmit = await call('/api/start/application/submit', {
      method: 'POST',
      cookie: parentCookie,
      body: { journey: 'partner' },
    });
    check(
      '12C partner application submits with no fee configured',
      partnerSubmit.status === 201 && partnerSubmit.json.submitted === true && Boolean(partnerSubmit.json.applicationId),
      `${partnerSubmit.status} ${partnerSubmit.json && partnerSubmit.json.error}`
    );

    /* -------------------------- 12C: vendor journey --------------------------- */
    const vendorBusiness = await call('/api/start/application', {
      method: 'POST',
      cookie: parentCookie,
      body: {
        journey: 'vendor',
        business: {
          businessName: 'Little Party Co',
          contactName: 'Ravi Test',
          email: 'vendor-onboarding@example.com',
          category: 'party_supplies',
          line1: '7 Church Street',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560001',
          panNumber: 'ABCDE1234F',
        },
      },
    });
    check(
      '12C vendor business details saved',
      vendorBusiness.status === 201 && vendorBusiness.json.application.ready.business === true,
      `${vendorBusiness.status} ${vendorBusiness.json && vendorBusiness.json.error}`
    );

    const vendorProfile = await call('/api/start/application', {
      method: 'POST',
      cookie: parentCookie,
      body: {
        journey: 'vendor',
        profile: { tagline: 'Party boxes', about: 'We make themed party boxes for children aged 3-10.' },
        payout: { accountNumber: '123456789012', ifsc: 'HDFC0001234', accountName: 'Ravi Test' },
        product: {
          name: 'Unicorn Party Box',
          description: 'A box of unicorn-themed party favours for eight children.',
          category: 'party_supplies',
          price: 899,
          stock: 12,
          sku: 'UPB-001',
        },
      },
    });
    check(
      '12C vendor profile, payout and test product saved',
      vendorProfile.status === 200 &&
        vendorProfile.json.application.ready.product === true &&
        vendorProfile.json.application.ready.payout === true,
      `${vendorProfile.status} ${vendorProfile.json && vendorProfile.json.error}`
    );

    const vendorSubmit = await call('/api/start/application/submit', {
      method: 'POST',
      cookie: parentCookie,
      body: { journey: 'vendor' },
    });
    check(
      '12C vendor application submits with the test product',
      vendorSubmit.status === 201 && vendorSubmit.json.submitted === true,
      `${vendorSubmit.status} ${vendorSubmit.json && vendorSubmit.json.error}`
    );

    const store = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    const partnerApps = Object.values(store.collections.partnerApplications || {});
    const vendorApps = Object.values(store.collections.vendorApplications || {});
    check('12C partner application reaches Super Admin', partnerApps.length === 1 && partnerApps[0].status === 'submitted');
    check(
      '12C vendor application carries the test product',
      vendorApps.length === 1 && vendorApps[0].status === 'submitted' && Boolean(vendorApps[0].testProduct)
    );
    const parentUsers = Object.values(store.collections.parentUsers || {});
    check('12B parent user record exists with role parent', parentUsers.length === 1 && parentUsers[0].role === 'parent');
  } finally {
    child.kill();
    await new Promise((resolve) => setTimeout(resolve, 300));
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
    for (const slug of [SLUG, draftSlugForCleanup]) {
      if (!slug) continue;
      fs.rmSync(path.join(UPLOAD_DIR, slug), { recursive: true, force: true });
    }
  }

  console.log('');
  if (failures.length) {
    console.log(`${passed} passed, ${failures.length} failed`);
    failures.forEach((label) => console.log(`  - ${label}`));
    process.exitCode = 1;
    return;
  }
  console.log(`All ${passed} checks passed.`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

