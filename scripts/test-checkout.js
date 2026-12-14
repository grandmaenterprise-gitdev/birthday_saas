#!/usr/bin/env node
/**
 * Mock-mode checkout + provisioning + auto-login test.
 *
 *   npm run test:checkout
 *
 * Starts its own server and local JSON store, so it needs no Cashfree or Resend
 * credentials and never touches `.data/store.json`.
 */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.CHECKOUT_TEST_PORT || 4127);
const BASE = `http://127.0.0.1:${PORT}`;
const STORE_FILE = path.join(ROOT, '.data', 'checkout-test-store.json');
const LOG_FILE = path.join(ROOT, '.data', 'checkout-test.log');
const ADMIN_PASSWORD = 'checkout-test-password';

let passed = 0;
const failures = [];

function check(label, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  ok   ${label}${detail ? ` - ${detail}` : ''}`);
  } else {
    failures.push(`${label}: ${detail || 'assertion failed'}`);
    console.log(`  FAIL ${label} - ${detail || 'assertion failed'}`);
  }
  return Boolean(condition);
}

async function call(route, { method = 'GET', body, cookie, redirect = 'follow', headers: extraHeaders = {} } = {}) {
  const headers = { accept: 'application/json', ...extraHeaders };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const response = await fetch(`${BASE}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect,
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

async function waitForServer(child, log) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`server exited early (${child.exitCode}) - ${fs.readFileSync(log, 'utf8').slice(-800)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
    try {
      const health = await fetch(`${BASE}/health`);
      if (health.ok) return;
    } catch {
      /* not up yet */
    }
  }
  throw new Error('server did not start in 15 seconds');
}

function firstCookie(headers, name) {
  const values = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [headers.get('set-cookie') || ''];
  for (const value of values) {
    if (!value || !value.startsWith(`${name}=`)) continue;
    return value.split(';')[0];
  }
  return '';
}

async function section(name, fn) {
  console.log(`\n${name}`);
  try {
    await fn();
  } catch (err) {
    failures.push(`${name}: ${err.message}`);
    console.log(`  FAIL ${name} - ${err.message}`);
  }
}

async function main() {
  fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true });
  fs.rmSync(STORE_FILE, { force: true });
  fs.rmSync(LOG_FILE, { force: true });
  const log = fs.openSync(LOG_FILE, 'w');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      PUBLIC_URL: BASE,
      NODE_ENV: 'development',
      FIREBASE_SERVICE_ACCOUNT: '',
      LOCAL_STORE_FILE: STORE_FILE,
      SEED: 'false',
      JWT_SECRET: 'checkout-test-secret-please-do-not-use-in-production',
      ADMIN_PASSWORD,
      CASHFREE_ENV: 'sandbox',
      CASHFREE_MOCK: 'true',
      CASHFREE_CLIENT_ID: '',
      CASHFREE_CLIENT_SECRET: '',
      CASHFREE_WEBHOOK_SECRET: '',
      RESEND_API_KEY: '',
      EMAIL_FROM: 'hello@littlemunchkins.test',
      DEV_OTP: '123456',
    },
    stdio: ['ignore', log, log],
  });

  let slug = '';
  let orderId = '';
  let returnToken = '';
  let loginToken = '';
  let password = '';

  try {
    await waitForServer(child, LOG_FILE);
    check('mock checkout server starts', true, BASE);

    await section('public pages still work', async () => {
      for (const page of ['/', '/default', '/checkout-success']) {
        const res = await call(page);
        check(`GET ${page}`, res.status === 200 && /text\/html/.test(res.headers.get('content-type') || ''), `${res.status}`);
      }
      const landing = await call('/');
      check('landing has the real Cashfree handoff', landing.text.includes('sdk.cashfree.com/js/v3/cashfree.js'));
      check('success page has the polling endpoint', (await call('/checkout-success')).text.includes('/api/checkout/status/'));
    });

    await section('create order (mock Cashfree)', async () => {
      const res = await call('/api/checkout/create-order', {
        method: 'POST',
        body: {
          planId: 'premium',
          parentName: 'Test Parent',
          phone: '+919876543210',
          countryCode: '+91',
          email: 'parent@example.com',
          childName: 'Checkout Testy',
          partyDate: '2026-12-20',
        },
      });
      const order = res.json && res.json.order;
      check('POST /api/checkout/create-order', res.status === 201 && Boolean(order), res.json ? res.json.error || res.status : `${res.status}`);
      check('mock payment session returned', Boolean(order && order.mock && order.paymentSessionId), order ? order.paymentSessionId : '');
      check('success return token returned once', Boolean(order && order.returnToken && order.returnToken.length >= 32));
      check('sandbox environment is named', Boolean(order && order.environment === 'sandbox'), order && order.environment);
      orderId = (order && order.id) || '';
      returnToken = (order && order.returnToken) || '';
    });

    await section('status before payment', async () => {
      const res = await call(`/api/checkout/status/${encodeURIComponent(orderId)}?token=${encodeURIComponent(returnToken)}`);
      check('status endpoint works with the return token', res.status === 200 && res.json && res.json.ok === true, `${res.status}`);
      check('not provisioned before the webhook', res.json && res.json.provisioned === false, res.json && res.json.status);
      const badToken = await call(`/api/checkout/status/${encodeURIComponent(orderId)}?token=wrong`);
      check('status rejects a wrong return token', badToken.status === 403, `${badToken.status}`);
      const mockOrderOnly = await call(`/api/checkout/status/${encodeURIComponent(orderId)}`);
      check('mock orders support the task’s order-id-only success URL', mockOrderOnly.status === 200 && mockOrderOnly.json.provisioned === false, `${mockOrderOnly.status}`);
    });
  } catch (err) {
    failures.push(`setup: ${err.message}`);
    console.log(`  FAIL setup - ${err.message}`);
  }

  await section('webhook idempotency (same event 5 times)', async () => {
    if (!orderId) return check('order exists for webhook test', false, 'order creation failed');
    const event = {
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      data: {
        order: {
          order_id: orderId,
          order_amount: 3499,
          order_currency: 'INR',
          order_status: 'PAID',
        },
      },
    };

    const replies = [];
    for (let i = 0; i < 5; i += 1) {
      replies.push(await call('/api/webhooks/cashfree', { method: 'POST', body: event }));
    }
    check('all five webhook retries answer 200', replies.every((res) => res.status === 200), replies.map((res) => res.status).join(','));
    check('the first webhook provisions the tenant', replies[0].json && replies[0].json.duplicate === false, JSON.stringify(replies[0].json));
    check(
      'the next four are idempotent duplicates',
      replies.slice(1).every((res) => res.json && res.json.duplicate === true),
      replies.slice(1).map((res) => res.json && res.json.duplicate).join(',')
    );

    const slugs = [...new Set(replies.map((res) => (res.json && (res.json.tenantSlug || res.json.slug)) || ''))];
    slug = slugs[0] || '';
    check('every retry points at one tenant', slugs.length === 1 && Boolean(slug), slugs.join(', '));

    const store = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    const tenants = Object.values((store.collections && store.collections.tenants) || {});
    const ours = tenants.filter((tenant) => tenant.payment && tenant.payment.orderId === orderId);
    check('exactly one tenant exists for the order', ours.length === 1, `${ours.length} tenant(s), ${tenants.length} total`);
  });

  await section('success status + welcome email fallback', async () => {
    if (!orderId || !slug) return check('provisioned status available', false, 'setup failed');
    const res = await call(`/api/checkout/status/${encodeURIComponent(orderId)}?token=${encodeURIComponent(returnToken)}`);
    check('status now reports provisioned', res.status === 200 && res.json && res.json.provisioned === true, `${res.status}`);
    check('tenant slug is returned', res.json && res.json.tenantSlug === slug, res.json && res.json.tenantSlug);
    check('site URL is absolute', Boolean(res.json && /^http:\/\/127\.0\.0\.1:4127\//.test(res.json.siteUrl || '')), res.json && res.json.siteUrl);
    password = (res.json && res.json.password) || '';
    loginToken = (res.json && res.json.loginToken) || '';
    check('first password is recoverable for the success page', /^[0-9a-f]{16}$/.test(password), `${password.length} chars`);
    check('welcome email status is recorded', ['skipped', 'sent'].includes(res.json && res.json.welcomeEmailStatus), res.json && res.json.welcomeEmailStatus);
    check('no parent email leaks in status', !JSON.stringify(res.json).includes('parent@example.com'));

    const logText = fs.readFileSync(LOG_FILE, 'utf8');
    check('welcome email fallback logs the password', new RegExp(`\\[email\\] password: ${password}`).test(logText));
    check('welcome email fallback logs the dashboard link', /127\.0\.0\.1:4127\/admin\b/.test(logText));
    check(
      'welcome email fallback logs a one-time sign-in link',
      /\/admin\?site=[\w-]+&token=/.test(logText),
      (logText.match(/\/admin\?[^\s]*token=[^\s]*/) || [''])[0]
    );
  });

  await section('one-time auto-login link', async () => {
    if (!slug || !loginToken) return check('login token available', false, 'setup failed');
    const dashboardPath = `/${slug}/dashboard`;
    const login = await call(`${dashboardPath}?token=${encodeURIComponent(loginToken)}`, { redirect: 'manual' });
    check('the one-time link redirects to the clean dashboard URL', login.status === 303, `${login.status}`);
    check(
      'the token is removed from the redirect',
      (login.headers.get('location') || '') === `/admin?site=${encodeURIComponent(slug)}`,
      login.headers.get('location') || ''
    );

    const cookie = firstCookie(login.headers, '__session');
    check('it sets the one Firebase Hosting session cookie', Boolean(cookie), '__session');
    check(
      'it no longer writes cookies Hosting strips',
      !firstCookie(login.headers, 'tenant_session') &&
        !firstCookie(login.headers, 'parent_session') &&
        !firstCookie(login.headers, `tenant_session_${slug}`),
      'no legacy session names'
    );
    check('the session cookie is httpOnly', (login.headers.getSetCookie ? login.headers.getSetCookie().join(';') : '').toLowerCase().includes('httponly'));
    const sessionCookies = (login.headers.getSetCookie ? login.headers.getSetCookie() : []).filter((value) =>
      String(value).startsWith('__session=')
    );
    check('the login response writes exactly one __session cookie', sessionCookies.length === 1, `${sessionCookies.length}`);

    const tenantApi = await call('/api/dashboard/tenant', {
      cookie,
      headers: { 'x-tenant': slug },
    });
    check('the cookie alone opens the dashboard API', tenantApi.status === 200 && tenantApi.json && tenantApi.json.ok === true, `${tenantApi.status}`);
    check('the cookie is scoped to the right tenant', tenantApi.json && tenantApi.json.tenant && tenantApi.json.tenant.slug === slug);

    const reused = await call(`${dashboardPath}?token=${encodeURIComponent(loginToken)}`, { redirect: 'manual' });
    check('the same sign-in link cannot be used twice', reused.status === 303 && (reused.headers.get('location') || '').includes('login=expired'), reused.headers.get('location') || '');

    const invalid = await call(`${dashboardPath}?token=not-a-real-token`, { redirect: 'manual' });
    check('an invalid link falls back to normal login', invalid.status === 303 && (invalid.headers.get('location') || '').includes('login=expired'), invalid.headers.get('location') || '');

    const page = await call(`${dashboardPath}?login=expired`);
    check('the dashboard page still renders after a rejected link', page.status === 200 && page.text.includes('/js/dashboard.js'), `${page.status}`);
  });

  await section('console link from the welcome email', async () => {
    if (!slug) return check('console link available', false, 'setup failed');
    // Each status call mints a fresh one-time token, so this does not clash with
    // the single-use assertions above.
    const fresh = await call(`/api/checkout/status/${encodeURIComponent(orderId)}?token=${encodeURIComponent(returnToken)}`);
    const consoleToken = (fresh.json && fresh.json.loginToken) || '';
    check('the success page can mint a fresh console link', Boolean(consoleToken), consoleToken ? 'token present' : 'missing');
    const target = `/admin?site=${encodeURIComponent(slug)}`;
    const exchange = await call(`${target}&token=${encodeURIComponent(consoleToken)}`, { redirect: 'manual' });
    check(
      '/admin?site=…&token=… lands on that site instead of the hub',
      exchange.status === 303 && (exchange.headers.get('location') || '') === target,
      exchange.headers.get('location') || `${exchange.status}`
    );
    const parentCookie = firstCookie(exchange.headers, '__session');
    check('the console link starts the one Hosting session', Boolean(parentCookie), '__session');
    const opened = await call(target, { cookie: parentCookie, redirect: 'manual' });
    check('the session then opens that console directly', opened.status === 200, `${opened.status}`);
  });

  await section('order validation', async () => {
    const noEmail = await call('/api/checkout/create-order', {
      method: 'POST',
      body: {
        planId: 'starter',
        parentName: 'No Email',
        phone: '+919876543211',
        childName: 'No Email Child',
        partyDate: '2026-12-21',
      },
    });
    check('checkout requires an email (welcome + password)', noEmail.status === 400, noEmail.json ? noEmail.json.error : `${noEmail.status}`);

    const badToken = await call('/api/checkout/mock-pay', {
      method: 'POST',
      body: { order_id: orderId, token: 'wrong' },
    });
    check('mock payment rejects a wrong order token', badToken.status === 403, `${badToken.status}`);

    const alreadyPaid = await call('/api/checkout/mock-pay', {
      method: 'POST',
      body: { order_id: orderId, token: returnToken },
    });
    check('mock payment is idempotent too', alreadyPaid.status === 200 && alreadyPaid.json && alreadyPaid.json.duplicate === true, JSON.stringify(alreadyPaid.json));

    const second = await call('/api/checkout/create-order', {
      method: 'POST',
      body: {
        planId: 'starter',
        parentName: 'Amount Guard',
        phone: '+919876543212',
        email: 'guard@example.com',
        childName: 'Amount Guard',
        partyDate: '2026-12-22',
      },
    });
    const guardOrder = second.json && second.json.order;
    if (guardOrder && guardOrder.id) {
      const mismatch = await call('/api/webhooks/cashfree', {
        method: 'POST',
        body: {
          type: 'PAYMENT_SUCCESS_WEBHOOK',
          data: { order: { order_id: guardOrder.id, order_amount: 1, order_currency: 'INR', order_status: 'PAID' } },
        },
      });
      check('a webhook with the wrong amount is rejected', mismatch.status === 409, `${mismatch.status}`);

      const guardStatus = await call(
        `/api/checkout/status/${encodeURIComponent(guardOrder.id)}?token=${encodeURIComponent(guardOrder.returnToken)}`
      );
      check('the rejected order was not provisioned', guardStatus.status === 200 && guardStatus.json.provisioned === false, guardStatus.json && guardStatus.json.status);
    }
  });

  // Keep the log on failure so the developer can see the mock email/password.
  try {
    child.kill();
  } catch {
    /* already gone */
  }
  try {
    fs.closeSync(log);
  } catch {
    /* already closed */
  }
  if (!failures.length) {
    fs.rmSync(STORE_FILE, { force: true });
    fs.rmSync(LOG_FILE, { force: true });
  } else {
    console.log(`\nDiagnostics kept at ${path.relative(ROOT, LOG_FILE)} and ${path.relative(ROOT, STORE_FILE)}`);
  }

  console.log(`\n${failures.length ? 'FAILED' : 'PASSED'} - ${passed} checks passed, ${failures.length} failed`);
  if (failures.length) {
    failures.forEach((failure) => console.log(`  - ${failure}`));
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('\nCheckout test crashed:', err && err.message ? err.message : err);
  process.exitCode = 1;
});

