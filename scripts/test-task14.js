#!/usr/bin/env node
'use strict';

/**
 * Task 14 end-to-end checklist.
 *
 *   npm run test:task14
 *
 * Boots a throwaway server (local JSON store, CASHFREE_MOCK, DEV_OTP) and walks
 * the whole 14F list: vendor approval -> email/phone sign-in, OTP-gated
 * applications, secure referral codes, and a 3-child site from the wizard to the
 * live invitation and the parent dashboard.
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.TASK14_TEST_PORT) || 4031;
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, '..');
const TMP_DIR = path.join(ROOT, '.data', `task14-${process.pid}`);
const STORE_FILE = path.join(TMP_DIR, 'store.json');
const DEV_OTP = '246810';
const SUPER_EMAIL = 'task14-super@example.com';
const SUPER_PASSWORD = 'Task14-Super-Pass!';

const VENDOR_EMAIL = `vendor-task14-${Date.now()}@example.com`;
const VENDOR_PASSWORD = 'VendorPass123!';
const VENDOR_PHONE = '+919876510001';
const PARTNER_EMAIL = `partner-task14-${Date.now()}@example.com`;
const PARTNER_PHONE = '+919876510002';
const PARENT_PHONE = '9876500013';
const SLUG = `task14-kids-${process.pid}`;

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
  return header
    .map((row) => String(row).split(';')[0])
    .filter(Boolean)
    .join('; ');
}

async function call(urlPath, { method = 'GET', body, cookie, headers = {}, redirect = 'follow' } = {}) {
  const requestHeaders = { accept: 'application/json', ...headers };
  if (cookie) requestHeaders.cookie = cookie;
  let payload;
  if (body !== undefined) {
    requestHeaders['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const response = await fetch(`${BASE}${urlPath}`, {
    method,
    headers: requestHeaders,
    body: payload,
    redirect,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return {
    status: response.status,
    json,
    text,
    headers: response.headers,
    cookie: cookieFrom(response),
    location: response.headers.get('location') || '',
  };
}

async function waitForServer(child) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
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

const readStore = () => JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));

/** Sends and verifies an OTP, returning the signed ticket. */
async function verifyPhone(phone, journey) {
  const sent = await call('/api/onboarding/send-otp', { method: 'POST', body: { phone, journey } });
  if (sent.status !== 200) return { error: `send ${sent.status} ${sent.json && sent.json.error}`, sent };
  const verified = await call('/api/onboarding/verify-otp', {
    method: 'POST',
    body: { phone, code: DEV_OTP, journey },
  });
  return { sent, verified, ticket: verified.json && verified.json.ticket };
}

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
      JWT_SECRET: 'task14-test-jwt-secret',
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
  child.stdout.on('data', (chunk) => (serverLog += chunk.toString()));
  child.stderr.on('data', (chunk) => (serverLog += chunk.toString()));

  try {
    await waitForServer(child);

    /* ------------------------------ 14A/14D pages ---------------------------- */
    const vendorPage = await call('/vendor/dashboard');
    check(
      '14A vendor dashboard page loads with both sign-in tabs',
      vendorPage.status === 200 && vendorPage.text.includes('data-login-tab="phone"'),
      `${vendorPage.status}`
    );
    const vendorRoot = await call('/vendor');
    check(
      '14A /vendor opens the portal (sign-in), not the signup form',
      vendorRoot.status === 200 && vendorRoot.text.includes('id="login-form"'),
      `${vendorRoot.status}`
    );
    const vendorSignupRedirect = await call('/vendor/signup', { redirect: 'manual' });
    check(
      '14B /vendor/signup redirects to the vendor wizard page',
      [301, 302, 303, 307, 308].includes(vendorSignupRedirect.status) &&
        vendorSignupRedirect.location.endsWith('/vendor/start'),
      `${vendorSignupRedirect.status} ${vendorSignupRedirect.location}`
    );
    const partnerSignupRedirect = await call('/partner/signup', { redirect: 'manual' });
    check(
      '14D /partner/signup redirects to the partner wizard page',
      [301, 302, 303, 307, 308].includes(partnerSignupRedirect.status) &&
        partnerSignupRedirect.location.endsWith('/partner/start'),
      `${partnerSignupRedirect.status} ${partnerSignupRedirect.location}`
    );
    // Task 12C split: each service has its own page and URL; the wizard markup is
    // shared, so every entry point must serve the same form scaffolding - and must
    // not advertise the other two services, because they are separate services.
    const startPages = await Promise.all(['/start', '/vendor/start', '/partner/start'].map((url) => call(url)));
    check(
      '14G each service has its own wizard page',
      startPages.every(
        (page) =>
          page.status === 200 &&
          page.text.includes('id="business-form"') &&
          page.text.includes('data-journey="parent"')
      ),
      startPages.map((page) => page.status).join('/')
    );
    check(
      '14G the wizard no longer lists the other services',
      startPages.every(
        (page) =>
          !page.text.includes('journey-tabs') &&
          !page.text.includes('data-journey-link') &&
          !page.text.includes('href="/vendor/start"') &&
          !page.text.includes('href="/partner/start"')
      ),
      'no birthday/vendor/partner menu inside the wizard'
    );
    const legacyJourneyLink = await call('/start?journey=partner&plan=party', { redirect: 'manual' });
    check(
      '14G old ?journey= links forward to the dedicated page',
      [301, 302, 303, 307, 308].includes(legacyJourneyLink.status) &&
        legacyJourneyLink.location === '/partner/start?plan=party',
      `${legacyJourneyLink.status} ${legacyJourneyLink.location}`
    );
    const partnerPage = await call('/partner/dashboard');
    check(
      '14D partner dashboard page loads with both sign-in tabs',
      partnerPage.status === 200 && partnerPage.text.includes('data-login-tab="phone"'),
      `${partnerPage.status}`
    );

    /* ------------------------ 14B: vendor application OTP -------------------- */
    const vendorApplication = {
      businessName: 'Task14 Balloons',
      contactName: 'Asha Rao',
      email: VENDOR_EMAIL,
      phone: VENDOR_PHONE,
      category: 'party_supplies',
      address: '12 Party Lane, Indiranagar, Bengaluru, Karnataka, 560038',
      panNumber: 'ABCDE1234F',
      bankDetails: { accountNumber: '123456789012', ifsc: 'HDFC0001234', accountName: 'Asha Rao' },
      agreeToTerms: true,
      password: VENDOR_PASSWORD,
    };

    const noOtp = await call('/api/vendor/apply', { method: 'POST', body: vendorApplication });
    check(
      '14B vendor application without OTP is blocked',
      noOtp.status === 400 && /OTP/i.test(noOtp.json && noOtp.json.error),
      `${noOtp.status} ${noOtp.json && noOtp.json.error}`
    );

    const wrongOtp = await call('/api/onboarding/send-otp', {
      method: 'POST',
      body: { phone: VENDOR_PHONE, journey: 'vendor' },
    });
    check('14B OTP send works in DEV mode', wrongOtp.status === 200 && wrongOtp.json.dev === true, `${wrongOtp.status}`);

    const rejectedCode = await call('/api/onboarding/verify-otp', {
      method: 'POST',
      body: { phone: VENDOR_PHONE, code: '000000', journey: 'vendor' },
    });
    check('14B wrong OTP is rejected', rejectedCode.status === 401, `${rejectedCode.status}`);

    const vendorOtp = await call('/api/onboarding/verify-otp', {
      method: 'POST',
      body: { phone: VENDOR_PHONE, code: DEV_OTP, journey: 'vendor' },
    });
    const vendorTicket = vendorOtp.json && vendorOtp.json.ticket;
    check(
      '14B correct OTP returns a signed ticket',
      vendorOtp.status === 200 && vendorOtp.json.verified === true && Boolean(vendorTicket),
      `${vendorOtp.status}`
    );

    const applied = await call('/api/vendor/apply', {
      method: 'POST',
      body: { ...vendorApplication, phoneTicket: vendorTicket },
    });
    check(
      '14B vendor application with the ticket is queued',
      applied.status === 201 && Boolean(applied.json.application.id),
      `${applied.status} ${applied.json && applied.json.error}`
    );
    const vendorApplicationId = applied.json && applied.json.application.id;
    check(
      '14B queued application is marked phoneVerified',
      readStore().collections.vendorApplications[vendorApplicationId].phoneVerified === true
    );

    /* ------------------- 14A: approve, then email + phone login -------------- */
    const superLogin = await call('/api/super/auth/login', {
      method: 'POST',
      body: { email: SUPER_EMAIL, password: SUPER_PASSWORD },
    });
    check('14A super admin signs in', superLogin.status === 200, `${superLogin.status}`);
    const superCookie = superLogin.cookie;

    const queue = await call('/api/super/vendors/applications', { cookie: superCookie });
    check(
      '14B Super Admin queue shows the verified phone',
      queue.status === 200 &&
        queue.json.applications.some((row) => row.id === vendorApplicationId && row.phoneVerified === true),
      `${queue.status}`
    );

    const approved = await call(`/api/super/vendors/applications/${vendorApplicationId}/approve`, {
      method: 'POST',
      cookie: superCookie,
      body: { password: VENDOR_PASSWORD },
    });
    check(
      '14A vendor approval creates a signable account',
      approved.status === 201 && approved.json.vendor.status === 'active',
      `${approved.status} ${approved.json && approved.json.error}`
    );

    const vendorRecord =
      Object.values(readStore().collections.vendors || {}).find((row) => row.email === VENDOR_EMAIL) || {};
    check(
      '14A approved vendor stores loginEmail and a verified phone',
      vendorRecord.loginEmail === VENDOR_EMAIL && vendorRecord.phoneVerified === true,
      `${vendorRecord.loginEmail || 'missing'}`
    );

    const vendorLogin = await call('/api/vendor/auth/login', {
      method: 'POST',
      headers: { referer: `${BASE}/vendor/dashboard` },
      body: { email: VENDOR_EMAIL, password: VENDOR_PASSWORD },
    });
    check(
      '14A vendor logs in with email + password (browser Referer present)',
      vendorLogin.status === 200 && Boolean(vendorLogin.json.token),
      `${vendorLogin.status} ${vendorLogin.json && vendorLogin.json.error}`
    );
    const vendorCookie = vendorLogin.cookie || `__session=${vendorLogin.json && vendorLogin.json.token}`;

    const vendorMe = await call('/api/vendor/me', {
      cookie: vendorCookie,
      headers: { referer: `${BASE}/vendor/dashboard` },
    });
    check(
      '14A vendor dashboard API answers the browser session',
      vendorMe.status === 200 && vendorMe.json.vendor.businessName === 'Task14 Balloons',
      `${vendorMe.status} ${vendorMe.json && vendorMe.json.error}`
    );

    const wrongPassword = await call('/api/vendor/auth/login', {
      method: 'POST',
      body: { email: VENDOR_EMAIL, password: 'definitely-wrong' },
    });
    check(
      '14A wrong password gets the correct error message',
      wrongPassword.status === 401 &&
        /do not match a vendor account/i.test(wrongPassword.json && wrongPassword.json.error),
      `${wrongPassword.status} ${wrongPassword.json && wrongPassword.json.error}`
    );

    const vendorPhoneLogin = await call('/api/vendor/auth/phone', {
      method: 'POST',
      headers: { referer: `${BASE}/vendor/dashboard` },
      body: { phone: VENDOR_PHONE, ticket: vendorTicket },
    });
    check(
      '14D vendor signs in with phone + OTP ticket',
      vendorPhoneLogin.status === 200 && Boolean(vendorPhoneLogin.json.token),
      `${vendorPhoneLogin.status} ${vendorPhoneLogin.json && vendorPhoneLogin.json.error}`
    );

    const unknownPhone = await verifyPhone('+919876510099', 'vendor');
    const unknownLogin = await call('/api/vendor/auth/phone', {
      method: 'POST',
      body: { phone: '+919876510099', ticket: unknownPhone.ticket },
    });
    check('14D a phone with no vendor account is refused', unknownLogin.status === 404, `${unknownLogin.status}`);

    /* ------------------------ 14B/14C: partner journey ----------------------- */
    const partnerApplication = {
      businessName: 'Task14 Parties',
      contactName: 'Priya Rao',
      email: PARTNER_EMAIL,
      phone: PARTNER_PHONE,
      businessType: 'party_organizer',
      address: '9 Celebration Road, Bengaluru',
      city: 'Bengaluru',
      panNumber: 'ABCDE1234F',
      agreeToTerms: true,
    };
    const partnerNoOtp = await call('/api/partner/apply', { method: 'POST', body: partnerApplication });
    check(
      '14B partner application without OTP is blocked',
      partnerNoOtp.status === 400 && /OTP/i.test(partnerNoOtp.json && partnerNoOtp.json.error),
      `${partnerNoOtp.status} ${partnerNoOtp.json && partnerNoOtp.json.error}`
    );

    const partnerOtp = await verifyPhone(PARTNER_PHONE, 'partner');
    const partnerApplied = await call('/api/partner/apply', {
      method: 'POST',
      body: { ...partnerApplication, phoneTicket: partnerOtp.ticket },
    });
    check(
      '14B partner application with the ticket is queued',
      partnerApplied.status === 201 && Boolean(partnerApplied.json.application.id),
      `${partnerApplied.status} ${partnerApplied.json && partnerApplied.json.error}`
    );
    const partnerApplicationId = partnerApplied.json && partnerApplied.json.application.id;
    check(
      '14B partner application is marked phoneVerified',
      readStore().collections.partnerApplications[partnerApplicationId].phoneVerified === true
    );

    /* --------------------------- 14C: referral codes ------------------------- */
    const generated = await call('/api/super/partners/referral-code', { cookie: superCookie });
    check(
      '14C generate returns a secure 6-12 character code',
      generated.status === 200 && /^[A-Z0-9-]{6,12}$/.test(generated.json.code),
      `${generated.status} ${generated.json && generated.json.code}`
    );
    const reservedCheck = await call('/api/super/partners/referral-code?code=ADMIN', { cookie: superCookie });
    check(
      '14C reserved words are refused',
      reservedCheck.status === 400,
      `${reservedCheck.status} ${reservedCheck.json && reservedCheck.json.error}`
    );

    const partnerApproved = await call(`/api/super/partner-applications/${partnerApplicationId}/approve`, {
      method: 'POST',
      cookie: superCookie,
      body: { referralCode: 'priya10', password: 'PartnerPass123!' },
    });
    check(
      '14C approval accepts a custom referral code',
      partnerApproved.status === 201 && partnerApproved.json.partner.referralCode === 'PRIYA10',
      `${partnerApproved.status} ${partnerApproved.json && partnerApproved.json.error}`
    );

    const duplicated = await call('/api/super/partners', {
      method: 'POST',
      cookie: superCookie,
      body: {
        businessName: 'Duplicate Code Co',
        contactName: 'Duplicate',
        email: `dupe-${Date.now()}@example.com`,
        phone: '+919876510098',
        referralCode: 'PRIYA10',
      },
    });
    check('14C a duplicate code is refused', duplicated.status === 409, `${duplicated.status}`);

    const reservedCreate = await call('/api/super/partners', {
      method: 'POST',
      cookie: superCookie,
      body: {
        businessName: 'Reserved Code Co',
        contactName: 'Reserved',
        email: `reserved-${Date.now()}@example.com`,
        phone: '+919876510097',
        referralCode: 'VENDORS',
      },
    });
    check(
      '14C a reserved code cannot be saved',
      reservedCreate.status === 400 && /reserved/i.test(reservedCreate.json && reservedCreate.json.error),
      `${reservedCreate.status} ${reservedCreate.json && reservedCreate.json.error}`
    );

    const addedPartner = await call('/api/super/partners', {
      method: 'POST',
      cookie: superCookie,
      body: {
        businessName: 'Magic Moments Events',
        contactName: 'Meera Shah',
        email: `magic-${Date.now()}@example.com`,
        phone: '+919876510096',
        businessType: 'venue',
        city: 'Pune',
      },
    });
    check(
      '14C Super Admin can add a partner with a generated code',
      addedPartner.status === 201 && /^[A-Z0-9-]{6,12}$/.test(addedPartner.json.partner.referralCode),
      `${addedPartner.status} ${addedPartner.json && addedPartner.json.error}`
    );

    const tracked = await call('/api/referrals/track', { method: 'POST', body: { code: 'PRIYA10' } });
    check(
      '14C the new code attributes referral clicks',
      tracked.status === 201 && tracked.json.tracked === true && tracked.json.code === 'PRIYA10',
      `${tracked.status}`
    );

    const partnerLogin = await call('/api/partner/auth/login', {
      method: 'POST',
      headers: { referer: `${BASE}/partner/dashboard` },
      body: { email: PARTNER_EMAIL, password: 'PartnerPass123!' },
    });
    check(
      '14A partner logs in with email + password (browser Referer present)',
      partnerLogin.status === 200 && Boolean(partnerLogin.json.token),
      `${partnerLogin.status} ${partnerLogin.json && partnerLogin.json.error}`
    );
    const partnerCookie = partnerLogin.cookie || `__session=${partnerLogin.json && partnerLogin.json.token}`;
    const partnerMe = await call('/api/partner/me', { cookie: partnerCookie });
    check(
      '14C partner dashboard shows the generated code',
      partnerMe.status === 200 && partnerMe.json.partner.referralCode === 'PRIYA10',
      `${partnerMe.status}`
    );

    const partnerPhoneLogin = await call('/api/partner/auth/phone', {
      method: 'POST',
      body: { phone: PARTNER_PHONE, ticket: partnerOtp.ticket },
    });
    check(
      '14D partner signs in with phone + OTP ticket',
      partnerPhoneLogin.status === 200 && Boolean(partnerPhoneLogin.json.token),
      `${partnerPhoneLogin.status} ${partnerPhoneLogin.json && partnerPhoneLogin.json.error}`
    );

    const giftShopApi = await call('/api/marketplace/categories', {
      headers: { referer: `${BASE}/gift-shop` },
    });
    check(
      '14A gift-shop API works from its own page (same tenant-slug bug)',
      giftShopApi.status === 200 && Array.isArray(giftShopApi.json.categories),
      `${giftShopApi.status}`
    );

    /* ------------------- 14E: three children, wizard to live site ------------ */
    const parentSend = await call('/api/start/otp/send', { method: 'POST', body: { phone: PARENT_PHONE } });
    check('14E parent OTP send works', parentSend.status === 200, `${parentSend.status}`);
    const parentVerify = await call('/api/start/otp/verify', {
      method: 'POST',
      body: { phone: PARENT_PHONE, code: DEV_OTP, name: 'Ravi Task14' },
    });
    check(
      '14E parent signs in with OTP into the one Hosting session cookie',
      parentVerify.status === 200 &&
        parentVerify.cookie.includes('__session=') &&
        !parentVerify.cookie.includes('parent_session='),
      `${parentVerify.status}`
    );
    const parentCookie = parentVerify.cookie;

    const draftResponse = await call('/api/start/draft', {
      method: 'POST',
      cookie: parentCookie,
      body: {
        details: {
          parentName: 'Ravi Task14',
          parentEmail: 'ravi-task14@example.com',
          kids: [
            { name: 'Aarav', turningAge: 7, dateOfBirth: '2019-03-14' },
            { name: 'Anaya', turningAge: 5, dateOfBirth: '2021-06-02' },
            { name: 'Advik', turningAge: 3, dateOfBirth: '2023-01-19' },
          ],
          venueName: 'Rainbow Hall',
          venueAddress: '24 Rose Avenue, Bengaluru',
        },
      },
    });
    check(
      '14E wizard saves three children on one draft',
      draftResponse.status === 201 &&
        draftResponse.json.draft.kids.length === 3 &&
        draftResponse.json.draft.kids[2].name === 'Advik',
      `${draftResponse.status} ${draftResponse.json && draftResponse.json.error}`
    );
    const draftKids = draftResponse.json.draft.kids || [];
    check(
      '14E every child keeps name, age and date of birth',
      draftKids.every((kid) => kid.name && kid.turningAge && kid.dateOfBirth && kid.partyDate),
      draftKids.map((kid) => `${kid.name}:${kid.turningAge}`).join(', ')
    );

    await call('/api/start/draft/theme', {
      method: 'POST',
      cookie: parentCookie,
      body: { theme: 'mission-space' },
    });
    const slugSaved = await call('/api/start/draft/slug', {
      method: 'POST',
      cookie: parentCookie,
      body: { slug: SLUG },
    });
    check(
      '14E slug is claimed for the multi-child site',
      slugSaved.status === 200 && slugSaved.json.saved === true,
      `${slugSaved.status}`
    );

    const checkout = await call('/api/start/checkout', {
      method: 'POST',
      cookie: parentCookie,
      body: { planId: 'starter' },
    });
    check(
      '14E checkout opens a mock draft-publish order',
      checkout.status === 201 && checkout.json.order.mock === true,
      `${checkout.status} ${checkout.json && checkout.json.error}`
    );
    const order = checkout.json.order;

    const paid = await call('/api/checkout/mock-pay', {
      method: 'POST',
      body: { order_id: order.id, token: order.returnToken },
    });
    check(
      '14E payment publishes the multi-child site',
      paid.status === 200 && paid.json.slug === SLUG,
      `${paid.status} ${paid.json && paid.json.error}`
    );

    const tenantRow = readStore().collections.tenants[SLUG];
    check(
      '14E tenant stores tenant.kids with three entries',
      tenantRow && Array.isArray(tenantRow.kids) && tenantRow.kids.length === 3 && tenantRow.kids[1].name === 'Anaya',
      tenantRow ? `${tenantRow.kids.length} kids` : 'tenant missing'
    );
    check(
      '14E tenant.kids uses the { name, age, dateOfBirth } shape',
      tenantRow &&
        tenantRow.kids.every(
          (kid) => kid.name && Number(kid.age) > 0 && kid.dateOfBirth && Number(kid.turningAge) === Number(kid.age)
        ),
      tenantRow ? JSON.stringify(tenantRow.kids.map((kid) => `${kid.name}/${kid.age}`)) : ''
    );
    check('14E the published site is not singleChild', tenantRow && tenantRow.singleChild === false);

    const live = await call(`/${SLUG}`);
    const tenantJson = live.text.match(/window\.__TENANT__ = (\{[\s\S]*?\});<\/script>/);
    let renderedTenant = null;
    try {
      renderedTenant = tenantJson ? JSON.parse(tenantJson[1]) : null;
    } catch {
      renderedTenant = null;
    }
    check(
      '14E the invitation page receives all three children',
      live.status === 200 &&
        renderedTenant &&
        Array.isArray(renderedTenant.kids) &&
        renderedTenant.kids.length === 3 &&
        renderedTenant.kids.map((kid) => kid.name).join(',') === 'Aarav,Anaya,Advik',
      live.status
    );
    check(
      '14E the invitation page lists every name for the RSVP/welcome copy',
      live.status === 200 && ['Aarav', 'Anaya', 'Advik'].every((name) => live.text.includes(name)),
      `${live.status}`
    );

    const dashboardApi = await call('/api/dashboard/tenant', {
      cookie: parentCookie,
      headers: { 'x-tenant': SLUG },
    });
    check(
      '14E parent dashboard returns three children',
      dashboardApi.status === 200 &&
        Array.isArray(dashboardApi.json.tenant.details.kids) &&
        dashboardApi.json.tenant.details.kids.length === 3 &&
        dashboardApi.json.tenant.details.kids[2].name === 'Advik',
      `${dashboardApi.status} ${dashboardApi.json && dashboardApi.json.error}`
    );

    const dashboardPage = await call(`/${SLUG}/dashboard`, { cookie: parentCookie });
    check(
      '14E dashboard page renders the children list',
      dashboardPage.status === 200 && dashboardPage.text.includes('id="kids-list"'),
      `${dashboardPage.status}`
    );

    /* ----- 14H: one sign-in for every surface, one subscription per site ---- */
    const cookieValue = (cookie, name) => {
      const match = String(cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
      return match ? `${name}=${match[1]}` : '';
    };
    const parentOnlyCookie = cookieValue(parentCookie, '__session');
    const sharedCookie = parentOnlyCookie;
    check(
      '14H parent sign-in uses the one Firebase Hosting session cookie',
      Boolean(sharedCookie) &&
        !cookieValue(parentCookie, 'parent_session') &&
        !cookieValue(parentCookie, 'account_session'),
      sharedCookie ? '__session present' : 'missing'
    );

    const anonymousConsole = await call('/admin', { redirect: 'manual' });
    check(
      '14H /admin sends a signed-out visitor to the host sign-in page',
      anonymousConsole.status === 303 && (anonymousConsole.location || '').startsWith('/host?next='),
      `${anonymousConsole.status} ${anonymousConsole.location}`
    );

    const anonymousHost = await call('/host');
    check(
      '14H /host serves the host sign-in page',
      anonymousHost.status === 200 && anonymousHost.text.includes('id="host-phone-form"'),
      `${anonymousHost.status}`
    );

    check(
      '14H the host page offers the assistant for a first site',
      anonymousHost.status === 200 && anonymousHost.text.includes('id="host-new-site" href="/start"'),
      `${anonymousHost.status}`
    );

    const hostStart = await call('/host/start', { redirect: 'manual' });
    check(
      '14H /host/start opens the assistant without a /admin bounce',
      hostStart.status === 302 && hostStart.location === '/start',
      `${hostStart.status} ${hostStart.location}`
    );

    const landingLogin = await call('/');
    check(
      '14H the landing page offers a Log in link to the host portal',
      landingLogin.status === 200 &&
        landingLogin.text.includes('class="btn btn-secondary header-login" href="/host"') &&
        landingLogin.text.includes('class="footer-login" href="/host"'),
      `${landingLogin.status}`
    );

    const startScript = await call('/js/start.js');
    check(
      '14H the wizard follows ?next= after sign-in instead of guessing a step',
      startScript.status === 200 &&
        startScript.text.includes('function nextDestination()') &&
        startScript.text.includes('window.location.assign(destination)'),
      `${startScript.status}`
    );
    check(
      '14H ?next=/admin cannot bounce a host with no live site out of the wizard',
      startScript.text.includes('function resumeDestination()') &&
        startScript.text.includes("destination.startsWith('/admin') && !activeOwnedSites().length"),
      `${startScript.status}`
    );

    const consolePage = await call('/admin', { cookie: parentOnlyCookie });
    check(
      "14H /admin opens the owner's dashboard without a slug",
      consolePage.status === 200 &&
        consolePage.text.includes('id="kids-list"') &&
        consolePage.text.includes(`name="tenant-slug" content="${SLUG}"`),
      `${consolePage.status}`
    );

    const sharedConsole = await call('/admin', { cookie: sharedCookie });
    check(
      '14H the shared session alone opens /admin (no second sign-in)',
      sharedConsole.status === 200 && sharedConsole.text.includes('id="kids-list"'),
      `${sharedConsole.status}`
    );

    const legacyDashboard = await call(`/${SLUG}/dashboard`, { cookie: parentCookie, redirect: 'manual' });
    check(
      '14H the old /slug/dashboard canonicalises to /admin?site=',
      legacyDashboard.status === 302 &&
        legacyDashboard.location === `/admin?site=${encodeURIComponent(SLUG)}`,
      `${legacyDashboard.status} ${legacyDashboard.location}`
    );

    const legacyAdmin = await call(`/${SLUG}/admin`, { cookie: parentCookie, redirect: 'manual' });
    check(
      '14H the old /slug/admin canonicalises to /admin/party?site=',
      legacyAdmin.status === 302 &&
        legacyAdmin.location === `/admin/party?site=${encodeURIComponent(SLUG)}`,
      `${legacyAdmin.status} ${legacyAdmin.location}`
    );

    const partyPage = await call('/admin/party', { cookie: parentOnlyCookie });
    check(
      '14H Party HQ opens from the owner session',
      partyPage.status === 200 && partyPage.text.includes('id="login-view"'),
      `${partyPage.status}`
    );

    const partyApi = await call('/api/admin/overview', {
      cookie: parentOnlyCookie,
      headers: { 'x-tenant': SLUG },
    });
    check(
      '14H Party HQ API trusts the owner session',
      partyApi.status === 200 && partyApi.json.ok === true,
      `${partyApi.status} ${partyApi.json && partyApi.json.error}`
    );

    /* ----- 14H: the site password is a real credential for Party HQ --------- */
    const anonymousPartyLink = await call(
      `/admin/party?site=${encodeURIComponent(SLUG)}`,
      { redirect: 'manual' }
    );
    check(
      '14H a signed-out Party HQ link keeps its site through /host',
      anonymousPartyLink.status === 303 &&
        anonymousPartyLink.location ===
          `/host?next=${encodeURIComponent(`/admin/party?site=${SLUG}`)}`,
      `${anonymousPartyLink.status} ${anonymousPartyLink.location}`
    );

    const anonymousSiteConsole = await call(`/admin?site=${encodeURIComponent(SLUG)}`, {
      redirect: 'manual',
    });
    check(
      '14H a signed-out site console keeps its site through /host',
      anonymousSiteConsole.status === 303 &&
        anonymousSiteConsole.location === `/host?next=${encodeURIComponent(`/admin?site=${SLUG}`)}`,
      `${anonymousSiteConsole.status} ${anonymousSiteConsole.location}`
    );

    check(
      '14I the login card never promises change_me on a paid site',
      partyPage.text.includes('id="login-site-hint" hidden') &&
        partyPage.text.includes('id="login-phone"') &&
        partyPage.text.includes('id="login-default-hint" hidden'),
      'the legacy hint starts hidden; JS reveals it only for /default'
    );

    const sitePassword = 'party-hq-pass';
    const setSitePassword = await call('/api/admin/password', {
      method: 'POST',
      cookie: parentOnlyCookie,
      headers: { 'x-tenant': SLUG },
      body: { newPassword: sitePassword },
    });
    check(
      '14H the owner can give the site its own Party HQ password',
      setSitePassword.status === 200,
      `${setSitePassword.status} ${setSitePassword.json && setSitePassword.json.error}`
    );

    const passwordLogin = await call('/api/admin/login', {
      method: 'POST',
      headers: { 'x-tenant': SLUG },
      body: { password: sitePassword },
    });
    check(
      '14H the site password signs in at Party HQ',
      passwordLogin.status === 200 && Boolean(passwordLogin.json && passwordLogin.json.key),
      `${passwordLogin.status} ${passwordLogin.json && passwordLogin.json.error}`
    );

    const passwordCookie = cookieFrom(passwordLogin);
    const partyWithPassword = await call(`/admin/party?site=${encodeURIComponent(SLUG)}`, {
      cookie: passwordCookie,
      redirect: 'manual',
    });
    check(
      '14H the password cookie opens Party HQ on a reload',
      partyWithPassword.status === 200 && partyWithPassword.text.includes('id="login-view"'),
      `${partyWithPassword.status} ${partyWithPassword.location}`
    );

    const consoleWithPassword = await call(`/admin?site=${encodeURIComponent(SLUG)}`, {
      cookie: passwordCookie,
      redirect: 'manual',
    });
    check(
      '14H the same cookie opens the site dashboard',
      consoleWithPassword.status === 200 && consoleWithPassword.text.includes('id="kids-list"'),
      `${consoleWithPassword.status} ${consoleWithPassword.location}`
    );

    const foreignParty = await call(`/admin/party?site=${encodeURIComponent(`not-${SLUG}`)}`, {
      cookie: passwordCookie,
      redirect: 'manual',
    });
    check(
      '14H one site\u2019s password cookie cannot open another site',
      foreignParty.status === 303 && (foreignParty.location || '').startsWith('/host?next='),
      `${foreignParty.status} ${foreignParty.location}`
    );

    /* ----- 14I: this site's children in Party HQ, panels, platform settings -- */

    const adminHtml = fs.readFileSync(path.join(ROOT, 'public', 'admin.html'), 'utf8');
    check(
      '14I the gift form no longer hardcodes the legacy sisters',
      /<div class="check-row" id="gift-kids"><\/div>/.test(adminHtml) && !adminHtml.includes('value="shivanshi"'),
      'child checkboxes are rendered from the site'
    );

    const adminJs = await call('/js/admin.js');
    check(
      '14I the gift chooser is built from this site\u2019s children',
      adminJs.status === 200 &&
        adminJs.text.includes('function renderGiftKidChoices') &&
        adminJs.text.includes('siteKidSlots()'),
      `${adminJs.status}`
    );
    check(
      '14I Party HQ reveals the change_me hint only for the legacy site',
      adminJs.status === 200 &&
        adminJs.text.includes("const legacy = !slug || slug === 'default'") &&
        adminJs.text.includes("defaultHint.hidden = !legacy") &&
        adminJs.text.includes("phoneLink.href = `/host?next="),
      `${adminJs.status}`
    );

    const configJs = await call('/js/config.js');
    check(
      '14I config.js exposes the site\u2019s child slots',
      configJs.status === 200 && configJs.text.includes('export function siteKidSlots'),
      `${configJs.status}`
    );

    check(
      '14I Party HQ no longer offers platform sign-in, demo or Firebase controls',
      !adminHtml.includes('id="demo-toggle"') &&
        !adminHtml.includes('id="sms-provider"') &&
        !adminHtml.includes('id="firebase-form"'),
      'demo/sms/firebase cards removed'
    );

    const panelDefaults = await call('/api/super/admin-panels', { cookie: superCookie });
    check(
      '14I Super Admin can read the Party HQ panel defaults',
      panelDefaults.status === 200 &&
        Array.isArray(panelDefaults.json.sections) &&
        panelDefaults.json.sections.some((row) => row.id === 'gifts' && row.enabled === true),
      `${panelDefaults.status}`
    );

    const panelOverride = await call(`/api/super/admin-panels/overrides/${SLUG}`, {
      method: 'PUT',
      cookie: superCookie,
      body: { panels: { gifts: false, otp: false } },
    });
    check(
      '14I Super Admin can switch Party HQ sections off for one site',
      panelOverride.status === 200 &&
        panelOverride.json.overrides &&
        panelOverride.json.overrides[SLUG] &&
        panelOverride.json.overrides[SLUG].gifts === false,
      `${panelOverride.status} ${panelOverride.json && panelOverride.json.error}`
    );

    const partyHidden = await call(`/admin/party?site=${encodeURIComponent(SLUG)}`, { cookie: parentOnlyCookie });
    check(
      '14I Party HQ receives the resolved panel map',
      partyHidden.status === 200 &&
        partyHidden.text.includes('window.__ADMIN_PANELS__') &&
        /"gifts":false/.test(partyHidden.text),
      `${partyHidden.status}`
    );

    const parentPanels = await call('/api/admin/panels', {
      cookie: parentOnlyCookie,
      headers: { 'x-tenant': SLUG },
    });
    check(
      '14I the owner can read the panel map for that site',
      parentPanels.status === 200 && parentPanels.json.panels.gifts === false,
      `${parentPanels.status} ${parentPanels.json && parentPanels.json.error}`
    );

    const configWithPanels = await call('/api/admin/config', {
      cookie: parentOnlyCookie,
      headers: { 'x-tenant': SLUG },
    });
    check(
      '14I /api/admin/config carries the panel map',
      configWithPanels.status === 200 && Boolean(configWithPanels.json.panels),
      `${configWithPanels.status}`
    );

    const panelsReset = await call(`/api/super/admin-panels/overrides/${SLUG}`, {
      method: 'DELETE',
      cookie: superCookie,
    });
    check(
      '14I removing an override restores the default',
      panelsReset.status === 200 && !(panelsReset.json.overrides && panelsReset.json.overrides[SLUG]),
      `${panelsReset.status}`
    );

    const siteSettings = await call(`/api/super/site-settings?site=${encodeURIComponent(SLUG)}`, {
      cookie: superCookie,
    });
    check(
      '14I Super Admin can read a site\u2019s demo and sign-in settings',
      siteSettings.status === 200 &&
        siteSettings.json.site === SLUG &&
        siteSettings.json.settings &&
        siteSettings.json.settings.demoEnabled === false,
      `${siteSettings.status} ${JSON.stringify(siteSettings.json).slice(0, 300)}`
    );

    const demoSaved = await call('/api/super/site-settings', {
      method: 'POST',
      cookie: superCookie,
      body: { site: SLUG, settings: { demoEnabled: true } },
    });
    check(
      '14I Super Admin can switch demo mode on for one site',
      demoSaved.status === 200 && demoSaved.json.settings.demoEnabled === true,
      `${demoSaved.status} ${demoSaved.json && demoSaved.json.error}`
    );

    const parentDemo = await call('/api/admin/settings', {
      cookie: parentOnlyCookie,
      headers: { 'x-tenant': SLUG },
    });
    check(
      '14I the demo switch is stored in that site\u2019s settings',
      parentDemo.status === 200 && parentDemo.json.settings.demoEnabled === true,
      `${parentDemo.status} ${parentDemo.json && parentDemo.json.error}`
    );

    const parentSettingsWrite = await call('/api/admin/settings', {
      method: 'POST',
      cookie: parentOnlyCookie,
      headers: { 'x-tenant': SLUG },
      body: { demoEnabled: false },
    });
    check(
      '14I a site owner cannot change platform sign-in settings',
      parentSettingsWrite.status === 403,
      `${parentSettingsWrite.status} ${parentSettingsWrite.json && parentSettingsWrite.json.error}`
    );

    const superDashboard = await call('/super/dashboard.js', { cookie: superCookie });
    check(
      '14I the control centre exposes the two new sections',
      superDashboard.status === 200 &&
        superDashboard.text.includes("id: 'admin-panels'") &&
        superDashboard.text.includes("id: 'site-settings'") &&
        superDashboard.text.includes('themes: renderThemes') &&
        superDashboard.text.includes("'admin-panels': renderAdminPanels") &&
        superDashboard.text.includes("'site-settings': renderSiteSettings"),
      `${superDashboard.status}`
    );

    /* ----- 14J: previous-step navigation + invitee session lifetime ---------- */

    const startPage = await call('/start');
    check(
      '14J the wizard offers Back on every step and a Continue for a signed-in host',
      startPage.status === 200 &&
        startPage.text.includes('data-back') &&
        startPage.text.includes('id="step1-continue"') &&
        startPage.text.includes('id="step1-signed"'),
      `${startPage.status}`
    );
    check(
      '14J Back/Continue never reload the wizard (answers stay typed)',
      startScript.text.includes('function stepBack()') &&
        startScript.text.includes('function advance(step)') &&
        startScript.text.includes('function stepTo(step)') &&
        startScript.text.includes("$$('[data-back]').forEach") &&
        startScript.text.includes('function renderStepOne()') &&
        !/function stepBack\(\)\s*\{[^}]*location\.reload/.test(startScript.text),
      'panels stay in the DOM'
    );

    const guestPage = await call(`/${SLUG}`);
    const guestScript = await call('/js/app.js');
    check(
      '14J the guest gate states the session rule before the OTP',
      guestPage.status === 200 &&
        guestPage.text.includes('id="gate-session-note"') &&
        guestScript.status === 200 &&
        guestScript.text.includes('function applySessionRule'),
      `${guestPage.status}/${guestScript.status}`
    );

    const policyRead = await call('/api/super/session-policy', { cookie: superCookie });
    check(
      '14J Super Admin can read the invitee session policy',
      policyRead.status === 200 &&
        policyRead.json.policy &&
        policyRead.json.policy.default.days === 7 &&
        policyRead.json.policy.default.remember === true,
      `${policyRead.status} ${JSON.stringify(policyRead.json && policyRead.json.policy && policyRead.json.policy.default)}`
    );

    const policyDefault = await call('/api/super/session-policy/default', {
      method: 'PUT',
      cookie: superCookie,
      body: { days: 14, remember: false },
    });
    check(
      '14J Super Admin can change the session life for every site',
      policyDefault.status === 200 &&
        policyDefault.json.policy.default.days === 14 &&
        policyDefault.json.policy.default.remember === false,
      `${policyDefault.status} ${policyDefault.json && policyDefault.json.error}`
    );

    const policySite = await call(`/api/super/session-policy/tenants/${SLUG}`, {
      method: 'PUT',
      cookie: superCookie,
      body: { days: 30, remember: false },
    });
    check(
      '14J one site can override the platform/partner rule',
      policySite.status === 200 &&
        policySite.json.effective &&
        policySite.json.effective.days === 30 &&
        policySite.json.effective.remember === false &&
        policySite.json.effective.source === 'tenant' &&
        policySite.json.policy.tenants[SLUG].days === 30,
      `${policySite.status} ${JSON.stringify(policySite.json && policySite.json.effective)}`
    );

    const policyBadPartner = await call('/api/super/session-policy/partners/partner-does-not-exist', {
      method: 'PUT',
      cookie: superCookie,
      body: { days: 30 },
    });
    check(
      '14J a partner override must name a real partner',
      policyBadPartner.status === 404,
      `${policyBadPartner.status}`
    );

    const guestPhone = '9876500014';
    const guestAdded = await call('/api/admin/guests', {
      method: 'POST',
      cookie: parentOnlyCookie,
      headers: { 'x-tenant': SLUG },
      body: { name: 'Session Guest', phone: guestPhone, invitedBy: 'all' },
    });
    check(
      '14J a guest can be invited to the site under test',
      guestAdded.status === 201 || guestAdded.status === 200,
      `${guestAdded.status} ${guestAdded.json && guestAdded.json.error}`
    );

    const guestSent = await call('/api/send-otp', {
      method: 'POST',
      headers: { 'x-tenant': SLUG },
      body: { phone: guestPhone },
    });
    const guestVerified = await call('/api/verify-otp', {
      method: 'POST',
      headers: { 'x-tenant': SLUG },
      body: { phone: guestPhone, code: DEV_OTP },
    });
    check(
      '14J the invitee token is minted with the site rule (30 days)',
      guestSent.status === 200 &&
        guestVerified.status === 200 &&
        guestVerified.json.expiresIn === 30 * 24 * 60 * 60 &&
        guestVerified.json.sessionDays === 30 &&
        guestVerified.json.remember === false &&
        guestVerified.json.sessionSource === 'tenant',
      `${guestSent.status}/${guestVerified.status} ${JSON.stringify({
        expiresIn: guestVerified.json && guestVerified.json.expiresIn,
        days: guestVerified.json && guestVerified.json.sessionDays,
        remember: guestVerified.json && guestVerified.json.remember,
      })}`
    );

    const policyCleared = await call(`/api/super/session-policy/tenants/${SLUG}`, {
      method: 'DELETE',
      cookie: superCookie,
    });
    check(
      '14J removing the site override falls back to the platform default',
      policyCleared.status === 200 &&
        policyCleared.json.effective &&
        policyCleared.json.effective.days === 14 &&
        policyCleared.json.effective.source === 'platform' &&
        !(policyCleared.json.policy.tenants && policyCleared.json.policy.tenants[SLUG]),
      `${policyCleared.status} ${JSON.stringify(policyCleared.json && policyCleared.json.effective)}`
    );

    const policyRestored = await call('/api/super/session-policy/default', {
      method: 'PUT',
      cookie: superCookie,
      body: { days: 7, remember: true },
    });
    check(
      '14J the platform default can be restored',
      policyRestored.status === 200 && policyRestored.json.policy.default.days === 7,
      `${policyRestored.status}`
    );
    check(
      '14J the control centre exposes the sessions section',
      superDashboard.status === 200 &&
        superDashboard.text.includes("id: 'sessions'") &&
        superDashboard.text.includes('sessions: renderSessions'),
      `${superDashboard.status}`
    );

    const secondDraft = await call('/api/start/draft', {
      method: 'POST',
      cookie: parentOnlyCookie,
      body: {
        details: {
          parentName: 'Ravi Task14',
          parentEmail: 'ravi-task14@example.com',
          kids: [{ name: 'Second', turningAge: 4, dateOfBirth: '2022-02-02' }],
        },
      },
    });
    check(
      '14H a second draft for the same number is allowed (one subscription per site)',
      secondDraft.status === 201 &&
        Boolean(secondDraft.json.draft) &&
        secondDraft.json.draft.slug !== SLUG,
      `${secondDraft.status} ${secondDraft.json && secondDraft.json.draft && secondDraft.json.draft.slug}`
    );

    const secondPurchase = await call('/api/checkout/create-order', {
      method: 'POST',
      body: {
        planId: 'starter',
        parentName: 'Ravi Task14',
        phone: `+91${PARENT_PHONE}`,
        countryCode: '+91',
        email: 'ravi-task14@example.com',
        childName: 'Second',
        partyDate: '2026-12-20',
      },
    });
    check(
      '14H the landing checkout may start a second site for that number',
      secondPurchase.status === 201 && secondPurchase.json.ok === true,
      `${secondPurchase.status} ${secondPurchase.json && secondPurchase.json.error}`
    );

    // Two sites under one number: `/admin` becomes the picker, each card points
    // at `?site=<slug>`, and a slug the number does not own is refused.
    const hubPage = await call('/admin', { cookie: parentOnlyCookie });
    check(
      '14H /admin is the site picker once a number hosts more than one site',
      hubPage.status === 200 && hubPage.text.includes('id="site-select"'),
      `${hubPage.status}`
    );

    check(
      '14H the hub can add a site without a /admin bounce',
      hubPage.text.includes('href="/start" id="wizard-start"') && !hubPage.text.includes('/start?next='),
      hubPage.text.includes('/start?next=') ? 'still carries ?next=' : 'plain /start'
    );

    const dashboardHtml = fs.readFileSync(path.join(ROOT, 'public', 'dashboard.html'), 'utf8');
    check(
      "14H the console's + New site link opens the wizard",
      dashboardHtml.includes('id="add-site-link" href="/start"'),
      dashboardHtml.includes('/start?next=') ? 'still carries ?next=' : 'plain /start'
    );

    const namedConsole = await call(`/admin?site=${encodeURIComponent(SLUG)}`, { cookie: parentOnlyCookie });
    check(
      '14H ?site=<slug> opens that site for a multi-site host',
      namedConsole.status === 200 && namedConsole.text.includes('id="kids-list"'),
      `${namedConsole.status}`
    );

    const foreignConsole = await call('/admin?site=someone-elses-site', { cookie: parentOnlyCookie });
    check(
      '14H ?site=<slug> for another account is refused',
      foreignConsole.status === 403 && /different account/i.test(foreignConsole.text || ''),
      `${foreignConsole.status}`
    );

    const vendorAccountCookie = cookieValue(vendorPhoneLogin.cookie, '__session');
    check(
      '14H vendor sign-in mints the shared identity in __session',
      Boolean(vendorAccountCookie) && !cookieValue(vendorPhoneLogin.cookie, 'account_session'),
      vendorAccountCookie ? '__session present' : 'missing'
    );
    const vendorFromAccount = await call('/api/vendor/me', { cookie: vendorAccountCookie });
    check(
      '14H the shared identity alone opens the vendor API',
      vendorFromAccount.status === 200 &&
        vendorFromAccount.json.vendor &&
        vendorFromAccount.json.vendor.businessName === 'Task14 Balloons',
      `${vendorFromAccount.status} ${vendorFromAccount.json && vendorFromAccount.json.error}`
    );

    const vendorAsParent = await call('/api/start/session', { cookie: vendorAccountCookie });
    check(
      '14H a vendor sign-in is also a signed-in parent identity',
      vendorAsParent.status === 200 && vendorAsParent.json.signedIn === true,
      `${vendorAsParent.status} ${vendorAsParent.json && vendorAsParent.json.error}`
    );

    const partnerAccountCookie = cookieValue(partnerPhoneLogin.cookie, '__session');
    const partnerFromAccount = await call('/api/partner/me', { cookie: partnerAccountCookie });
    check(
      '14H the shared identity alone opens the partner API',
      partnerFromAccount.status === 200 &&
        partnerFromAccount.json.partner &&
        partnerFromAccount.json.partner.referralCode === 'PRIYA10',
      `${partnerFromAccount.status} ${partnerFromAccount.json && partnerFromAccount.json.error}`
    );

    const areas = await call('/api/account/session', { cookie: sharedCookie });
    check(
      '14H the identity lists the console it can open',
      areas.status === 200 &&
        Array.isArray(areas.json.areas) &&
        areas.json.areas.some((row) => row.id === 'admin' && row.url === '/admin'),
      `${areas.status} ${(areas.json.areas || []).map((row) => row.id).join(',')}`
    );

    // 14G: the business step must not show both address blocks at once - the
    // vendor form validates `line1` while the partner form validates `address`,
    // so a shared screen made "Enter the street address." look unfixable.
    const startHtml = fs.readFileSync(path.join(ROOT, 'public', 'start.html'), 'utf8');
    check(
      '14G start.html hides the other journey\'s business fields',
      /body\[data-journey="parent"\] \[data-vendor-only\]/.test(startHtml) &&
        /body\[data-journey="parent"\] \[data-partner-only\]/.test(startHtml) &&
        /body\[data-journey="vendor"\] \[data-partner-only\]/.test(startHtml) &&
        /body\[data-journey="partner"\] \[data-vendor-only\]/.test(startHtml),
      'journey-scoped [data-*-only] rules'
    );
    check(
      '14G start.html still tags both blocks for that rule',
      (startHtml.match(/data-vendor-only/g) || []).length >= 2 &&
        (startHtml.match(/data-partner-only/g) || []).length >= 2,
      `${(startHtml.match(/data-vendor-only/g) || []).length} vendor / ${
        (startHtml.match(/data-partner-only/g) || []).length
      } partner tags`
    );
    const startJs = fs.readFileSync(path.join(ROOT, 'public', 'js', 'start.js'), 'utf8');
    check(
      '14G start.js validates the business step before posting',
      /function businessProblems\(business\)/.test(startJs) &&
        /const problems = businessProblems\(business\)/.test(startJs) &&
        /Enter the street address\./.test(startJs) &&
        /function businessField\(form, name\)/.test(startJs),
      'client-side address/city/PIN checks'
    );
    // The split pages share start.js, so the journey must come from the path and
    // never from a tab.
    check(
      '14G start.js picks the journey from the page URL',
      /const JOURNEY_PATHS = \{ parent: '\/start', vendor: '\/vendor\/start', partner: '\/partner\/start' \}/.test(
        startJs
      ) &&
        /function journeyFromLocation\(\)/.test(startJs) &&
        /state\.journey = journeyFromLocation\(\);/.test(startJs) &&
        !/switchJourney/.test(startJs) &&
        !/journey-links/.test(startJs),
      'path-driven journey, no in-page tab switching'
    );

    /* ----- 14K: every Party HQ element is controllable, not just sections ---- */

    const panelCatalogue = await call('/api/super/admin-panels', { cookie: superCookie });
    const guestsSection = (panelCatalogue.json.sections || []).find((row) => row.id === 'guests');
    check(
      '14K the panel catalogue lists the elements inside each section',
      panelCatalogue.status === 200 &&
        guestsSection &&
        Array.isArray(guestsSection.items) &&
        guestsSection.items.some((item) => item.key === 'guests.share' && item.enabled === true),
      `${panelCatalogue.status} ${JSON.stringify(guestsSection && guestsSection.items)}`
    );

    check(
      '14K Party HQ markup tags every element the control centre can switch',
      ['guests.share', 'content.extra', 'ambience.music', 'otp.log', 'settings.activity'].every((key) =>
        adminHtml.includes(`data-panel-item="${key}"`)
      ),
      'missing data-panel-item attribute'
    );

    check(
      '14K admin.js hides a switched-off element as well as a section',
      adminJs.status === 200 &&
        adminJs.text.includes('function normalisePanelItems') &&
        adminJs.text.includes("querySelectorAll('[data-panel-item]')") &&
        adminJs.text.includes('__ADMIN_PANEL_ITEMS__'),
      `${adminJs.status}`
    );

    const itemDefaultOff = await call('/api/super/admin-panels/defaults', {
      method: 'PUT',
      cookie: superCookie,
      body: { sections: { guests: { items: { share: false } } } },
    });
    const guestsAfterDefault = (itemDefaultOff.json.sections || []).find((row) => row.id === 'guests');
    check(
      '14K Super Admin can hide one element for every site',
      itemDefaultOff.status === 200 &&
        guestsAfterDefault &&
        guestsAfterDefault.enabled === true &&
        guestsAfterDefault.items.find((item) => item.id === 'share').enabled === false,
      `${itemDefaultOff.status} ${JSON.stringify(guestsAfterDefault && guestsAfterDefault.items)}`
    );

    const resolvedItems = await call('/api/admin/panels', {
      cookie: parentOnlyCookie,
      headers: { 'x-tenant': SLUG },
    });
    check(
      '14K the resolved map carries the element rules next to the sections',
      resolvedItems.status === 200 &&
        resolvedItems.json.panels.guests === true &&
        resolvedItems.json.items['guests.share'] === false &&
        resolvedItems.json.items['guests.add'] === true,
      `${resolvedItems.status} ${JSON.stringify(resolvedItems.json && resolvedItems.json.items)}`
    );

    const partyWithItems = await call(`/admin/party?site=${encodeURIComponent(SLUG)}`, { cookie: parentOnlyCookie });
    check(
      '14K Party HQ receives the element map before it renders',
      partyWithItems.status === 200 &&
        partyWithItems.text.includes('window.__ADMIN_PANEL_ITEMS__') &&
        /"guests\.share":false/.test(partyWithItems.text),
      `${partyWithItems.status}`
    );

    const itemOverride = await call(`/api/super/admin-panels/overrides/${SLUG}`, {
      method: 'PUT',
      cookie: superCookie,
      body: { panels: { guests: { enabled: 'inherit', items: { list: false } } } },
    });
    check(
      '14K one site can hide a single element without touching the section',
      itemOverride.status === 200 &&
        itemOverride.json.overrides &&
        itemOverride.json.overrides[SLUG] &&
        itemOverride.json.overrides[SLUG].items['guests.list'] === false &&
        itemOverride.json.overrides[SLUG].guests === undefined,
      `${itemOverride.status} ${JSON.stringify(itemOverride.json && itemOverride.json.overrides && itemOverride.json.overrides[SLUG])}`
    );

    const siteItems = await call('/api/admin/panels', {
      cookie: parentOnlyCookie,
      headers: { 'x-tenant': SLUG },
    });
    check(
      '14K the site element override wins over the platform default',
      siteItems.status === 200 &&
        siteItems.json.items['guests.list'] === false &&
        siteItems.json.items['guests.share'] === false &&
        siteItems.json.panels.guests === true,
      `${siteItems.status} ${JSON.stringify(siteItems.json && siteItems.json.items)}`
    );

    const overrideCleared = await call(`/api/super/admin-panels/overrides/${SLUG}`, {
      method: 'DELETE',
      cookie: superCookie,
    });
    const defaultRestored = await call('/api/super/admin-panels/defaults', {
      method: 'PUT',
      cookie: superCookie,
      body: { sections: { guests: { items: { share: true } } } },
    });
    const itemsAfterReset = await call('/api/admin/panels', {
      cookie: parentOnlyCookie,
      headers: { 'x-tenant': SLUG },
    });
    check(
      '14K removing the element override restores the platform element default',
      overrideCleared.status === 200 &&
        defaultRestored.status === 200 &&
        itemsAfterReset.status === 200 &&
        itemsAfterReset.json.items['guests.list'] === true &&
        itemsAfterReset.json.items['guests.share'] === true,
      `${overrideCleared.status}/${defaultRestored.status} ${JSON.stringify(itemsAfterReset.json && itemsAfterReset.json.items)}`
    );

    check(
      '14K the control centre renders a section to element tree',
      superDashboard.status === 200 &&
        superDashboard.text.includes('data-panel-item-default') &&
        superDashboard.text.includes('data-summary-switch') &&
        superDashboard.text.includes('`item:${item.key}`') &&
        superDashboard.text.includes('renderAdminPanels'),
      `${superDashboard.status}`
    );


  } catch (err) {
    console.log(`\nUnexpected failure: ${err.stack || err.message}`);
    console.log(serverLog.slice(-4000));
    failures.push('unexpected failure');
  } finally {
    child.kill();
    await new Promise((resolve) => setTimeout(resolve, 400));
    try {
      fs.rmSync(TMP_DIR, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }

  console.log(`\nTask 14: ${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    failures.forEach((name) => console.log(`  - ${name}`));
    process.exitCode = 1;
  }
}

run();
