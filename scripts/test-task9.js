#!/usr/bin/env node
'use strict';

/**
 * End-to-end test for Task 9 against a throwaway local server.
 *
 *   npm run test:task9
 *
 * It covers:
 *   9A  Super Admin AI theme -> global catalogue -> parent picker -> live CSS
 *   9B  Plan entitlement + parent custom-domain request/verify UI API
 *   9C  CNAME verification (deterministic mock in NODE_ENV=test)
 *   9D  Super Admin domain list, activation, revocation and host routing
 *
 * No external services or AI keys are used. The temporary store and generated
 * stylesheet are removed when the run finishes.
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const domainLib = require('../lib/domains');

const PORT = Number(process.env.TASK9_TEST_PORT) || 4015;
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, '..');
const TMP_DIR = path.join(ROOT, '.data', `task9-${process.pid}`);
const STORE_FILE = path.join(TMP_DIR, 'store.json');
const THEME_FILE = path.join(ROOT, 'public', 'themes', `ai-task9-${process.pid}.css`);
const THEME_ID = `ai-task9-${process.pid}`;
const REVIEW_THEME_ID = `ai-task9-review-${process.pid}`;
const REVIEW_THEME_FILE = path.join(ROOT, 'public', 'themes', `${REVIEW_THEME_ID}.css`);
const DOMAIN = 'party.task9.test';
const SUPER_DOMAIN = 'super-party.task9.test';
const SUPER_TENANT = 'super-event';
const SUPER_EMAIL = 'task9-super@example.com';
const SUPER_PASSWORD = 'Task9-Super-Pass!';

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

function hostCall(pathname, host, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        hostname: '127.0.0.1',
        port: PORT,
        path: pathname,
        method: 'GET',
        headers: { host, ...headers },
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => (text += chunk));
        response.on('end', () => resolve({ status: response.statusCode, text }));
      }
    );
    request.on('error', reject);
    request.end();
  });
}

function fixtureStore() {
  const now = new Date().toISOString();
  return {
    collections: {
      tenants: {
        default: {
          id: 'default',
          slug: 'default',
          ownerId: 'task9',
          status: 'active',
          published: true,
          singleChild: false,
          expiryDate: null,
          planId: 'grand',
          planName: 'Grand',
          limits: { guests: 500 },
          parent: { name: 'Task Nine Parent', phone: '+919000000009', email: 'parent@example.com' },
          child: { name: 'Task Nine Child', birthday: '2026-01-17' },
          createdAt: now,
          updatedAt: now,
        },
        [SUPER_TENANT]: {
          id: SUPER_TENANT,
          slug: SUPER_TENANT,
          ownerId: 'task9-super-event',
          status: 'active',
          published: true,
          singleChild: false,
          expiryDate: null,
          planId: 'basic',
          planName: 'Basic',
          limits: { guests: 50 },
          parent: {
            name: 'Super Domain Parent',
            phone: '+919000000010',
            email: 'super-domain-parent@example.com',
          },
          child: { name: 'Super Domain Child', birthday: '2026-03-08' },
          createdAt: now,
          updatedAt: now,
        },
      },
      config: {
        platform: {
          plans: [
            {
              id: 'grand',
              name: 'Grand',
              price: 6999,
              currency: 'INR',
              durationDays: 365,
              maxGuests: 500,
              active: true,
              premiumThemes: true,
              aiTheme: true,
              customDomain: true,
              features: ['Custom domain'],
            },
            {
              id: 'basic',
              name: 'Basic',
              price: 999,
              currency: 'INR',
              durationDays: 30,
              maxGuests: 50,
              active: true,
              premiumThemes: false,
              aiTheme: false,
              customDomain: false,
              features: [],
            },
          ],
          ai: { enabled: true, activeProvider: 'deepseek', costToParent: 499, providers: {} },
          themes: {},
          createdAt: now,
          updatedAt: now,
        },
      },
    },
  };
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

async function run() {
  delete process.env.DOMAIN_VERIFY_MOCK;
  const dnsOk = await domainLib.verifyDomainRecord('party.example.com', {
    resolver: async () => ['LITTLEMUNCHKINS.IN.'],
    target: 'littlemunchkins.in',
  });
  const dnsBad = await domainLib.verifyDomainRecord('party.example.com', {
    resolver: async () => ['somewhere-else.example.com'],
    target: 'littlemunchkins.in',
  });
  check('9C resolver accepts a matching CNAME', dnsOk.verified === true, JSON.stringify(dnsOk.records));
  check('9C resolver rejects a foreign CNAME', dnsBad.verified === false);
  check(
    '9B domain validation rejects URLs with paths and bare hosts',
    domainLib.normalizeDomain('https://shop.example.com/invite') === 'shop.example.com' &&
      domainLib.normalizeDomain('localhost') === '' &&
      domainLib.normalizeDomain('127.0.0.1') === ''
  );

  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.writeFileSync(STORE_FILE, JSON.stringify(fixtureStore(), null, 2));

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      NODE_ENV: 'test',
      LOCAL_STORE_FILE: STORE_FILE,
      JWT_SECRET: 'task9-test-jwt-secret',
      ADMIN_PASSWORD: 'change_me',
      SUPER_ADMIN_EMAIL: SUPER_EMAIL,
      SUPER_ADMIN_PASSWORD: SUPER_PASSWORD,
      DOMAIN_VERIFY_MOCK: 'ok',
      DOMAIN_CNAME_TARGET: 'littlemunchkins.in',
      DOMAIN_SWEEP_MS: '3600000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  child.stdout.on('data', (chunk) => (serverLog += chunk.toString()));
  child.stderr.on('data', (chunk) => (serverLog += chunk.toString()));

  try {
    try {
      await waitForServer(child);
    } catch (err) {
      console.log(serverLog);
      throw err;
    }

    const parentLogin = await call('/api/admin/login', {
      method: 'POST',
      body: { password: 'change_me' },
    });
    const key = parentLogin.json?.key || '';
    check('parent login', parentLogin.status === 200 && Boolean(key), String(parentLogin.status));

    const initial = await call('/api/dashboard/tenant', { key });
    check('dashboard payload has catalogue array', Array.isArray(initial.json?.globalThemes), String(initial.status));

    const superLogin = await call('/api/super/auth/login', {
      method: 'POST',
      body: { email: SUPER_EMAIL, password: SUPER_PASSWORD },
    });
    const cookie = String(superLogin.headers.get('set-cookie') || '').split(';')[0];
    check('super login', superLogin.status === 200 && cookie.includes('='), String(superLogin.status));

    const generated = await call('/api/super/themes/generate', {
      method: 'POST',
      cookie,
      body: { prompt: 'An underwater mermaid party with teal water, coral and bubbles.' },
    });
    check(
      '9A generate global AI theme',
      generated.status === 200 && generated.json?.generatedTheme?.name === 'Underwater Mermaid',
      `${generated.status} ${generated.json?.error || ''}`
    );
    const generatedCss = String(generated.json?.css || '');
    check(
      '9A generate compiles a non-empty CSS stylesheet',
      generated.status === 200 && generatedCss.includes(':root') && generatedCss.includes('--font-display'),
      `${generatedCss.length} characters`
    );

    const saved = await call('/api/super/themes/save', {
      method: 'POST',
      cookie,
      body: {
        id: THEME_ID,
        generatedTheme: generated.json?.generatedTheme,
        name: 'Task Nine Mermaid',
        description: 'A teal and coral test theme.',
        category: 'Adventure',
        tier: 'premium',
        status: 'published',
        tags: ['mermaid', 'teal'],
        prompt: 'An underwater mermaid party',
        provider: generated.json?.provider,
        model: generated.json?.model,
        mock: generated.json?.mock,
      },
    });
    check(
      '9A save to global catalogue',
      saved.status === 201 && saved.json?.theme?.id === THEME_ID,
      `${saved.status} ${saved.json?.error || ''}`
    );
    const savedDetail = await call(`/api/super/themes/${encodeURIComponent(THEME_ID)}`, { cookie });
    check(
      '9A review endpoint returns the compiled stylesheet',
      savedDetail.status === 200 &&
        String(savedDetail.json?.theme?.css || '').includes(':root') &&
        savedDetail.json?.cssBytes > 0,
      `${savedDetail.status} ${savedDetail.json?.cssBytes || 0} bytes`
    );
    check('9A generated CSS is served', (await call(`/themes/${THEME_ID}.css`)).status === 200);

    const catalog = await call('/api/super/themes?q=Mermaid', { cookie });
    check(
      '9A theme appears in Super Admin catalogue',
      catalog.json?.themes?.some((row) => row.slug === THEME_ID && row.category === 'Adventure')
    );

    const after = await call('/api/dashboard/tenant', { key });
    check(
      '9A parent picker receives the new theme',
      after.json?.globalThemes?.some((row) => row.id === THEME_ID && row.name === 'Task Nine Mermaid'),
      JSON.stringify(after.json?.globalThemes || []).slice(0, 300)
    );

    const selected = await call('/api/dashboard/theme', {
      method: 'PUT',
      key,
      body: { theme: THEME_ID },
    });
    check('9A parent can select the generated theme', selected.status === 200, String(selected.status));
    const page = await call('/default');
    check('9A page links the generated stylesheet', page.text.includes(`/themes/${THEME_ID}.css`));

    const reviewCreated = await call('/api/super/ai-themes', {
      method: 'POST',
      cookie,
      body: {
        name: 'Task Nine Review',
        tenantSlug: 'default',
        prompt: 'A cheerful Doraemon-inspired blue, white and red party theme.',
      },
    });
    const reviewId = reviewCreated.json?.theme?.id || '';
    check(
      '9A AI review row starts without CSS',
      reviewCreated.status === 201 && Boolean(reviewId) && !reviewCreated.json?.theme?.css,
      `${reviewCreated.status} ${reviewCreated.json?.error || ''}`
    );

    const reviewGenerated = await call('/api/super/themes/generate', {
      method: 'POST',
      cookie,
      body: { prompt: 'A cheerful Doraemon-inspired blue, white and red party theme.' },
    });
    const reviewSaved = await call(`/api/super/ai-themes/${encodeURIComponent(reviewId)}`, {
      method: 'PUT',
      cookie,
      body: {
        name: 'Task Nine Review',
        tenantSlug: 'default',
        prompt: 'A cheerful Doraemon-inspired blue, white and red party theme.',
        generatedTheme: reviewGenerated.json?.generatedTheme,
      },
    });
    check(
      '9A AI review compiles CSS from generated JSON',
      reviewSaved.status === 200 &&
        String(reviewSaved.json?.theme?.css || '').includes(':root') &&
        reviewSaved.json?.theme?.cssBytes > 0,
      `${reviewSaved.status} ${reviewSaved.json?.theme?.cssBytes || 0} bytes`
    );

    const reviewQueue = await call('/api/super/ai-themes?status=pending', { cookie });
    check(
      '9A review queue returns the filled stylesheet',
      reviewQueue.json?.themes?.some(
        (row) => row.id === reviewId && String(row.css || '').includes('--font-display')
      )
    );

    const reviewApproved = await call(`/api/super/ai-themes/${encodeURIComponent(reviewId)}/approve`, {
      method: 'POST',
      cookie,
      body: { slug: REVIEW_THEME_ID, tenantSlug: 'shared', tier: 'premium', note: 'Automated Task 9 check' },
    });
    check(
      '9A Approve & publish writes the catalogue stylesheet',
      reviewApproved.status === 200 &&
        reviewApproved.json?.slug === REVIEW_THEME_ID &&
        fs.existsSync(REVIEW_THEME_FILE),
      `${reviewApproved.status} ${reviewApproved.json?.error || reviewApproved.json?.slug || ''}`
    );
    const reviewCss = await call(`/themes/${REVIEW_THEME_ID}.css`);
    check(
      '9A approved stylesheet is served',
      reviewCss.status === 200 && reviewCss.text.includes('--font-display')
    );
    const reviewCatalog = await call('/api/super/themes?q=Task+Nine+Review', { cookie });
    check(
      '9A approved theme is in the global catalogue',
      reviewCatalog.json?.themes?.some((row) => row.slug === REVIEW_THEME_ID)
    );
    const reviewParent = await call('/api/dashboard/tenant', { key });
    check(
      '9A approved theme reaches the parent selector',
      reviewParent.json?.globalThemes?.some((row) => row.id === REVIEW_THEME_ID)
    );


    const domainBefore = await call('/api/dashboard/domain', { key });
    check('9B domain tab enabled by plan', domainBefore.status === 200 && domainBefore.json?.enabled === true);

    const requested = await call('/api/dashboard/domain/request', {
      method: 'POST',
      key,
      body: { domain: `https://${DOMAIN}/invite` },
    });
    check(
      '9B domain request normalises and stores the host',
      requested.status === 201 &&
        requested.json?.domain?.domain === DOMAIN &&
        requested.json?.domain?.status === 'pending' &&
        requested.json?.domain?.source === undefined &&
        requested.json?.domain?.notes === undefined &&
        requested.json?.dns?.value === 'littlemunchkins.in',
      `${requested.status} ${requested.json?.error || ''}`
    );

    const verified = await call('/api/dashboard/domain/verify', { method: 'POST', key, body: {} });
    check(
      '9C parent DNS verification succeeds',
      verified.status === 200 &&
        verified.json?.verified === true &&
        verified.json?.domain?.status === 'verified',
      `${verified.status} ${verified.json?.error || ''}`
    );

    const superDomains = await call('/api/super/domains', { cookie });
    check(
      '9D Super Admin sees the domain request',
      superDomains.json?.domains?.some((row) => row.domain === DOMAIN && row.slug === 'default')
    );

    const activated = await call('/api/super/domains/default/activate', {
      method: 'POST',
      cookie,
      body: {},
    });
    check(
      '9D Mark active sets SSL',
      activated.status === 200 &&
        activated.json?.domain?.status === 'active' &&
        activated.json?.domain?.ssl?.status === 'active',
      `${activated.status} ${activated.json?.error || ''}`
    );

    const live = await call('/api/dashboard/domain', { key });
    check(
      '9D parent sees the live domain',
      live.json?.domain?.status === 'active' && live.json?.domain?.url === `https://${DOMAIN}`
    );

    const hostPage = await hostCall('/', DOMAIN);
    check(
      '9D active host serves the tenant page',
      hostPage.status === 200 && hostPage.text.includes(`/themes/${THEME_ID}.css`),
      String(hostPage.status)
    );

    const revoked = await call('/api/super/domains/default/revoke', {
      method: 'POST',
      cookie,
      body: { reason: 'Automated test cleanup' },
    });
    const afterRevoke = await call('/api/dashboard/domain', { key });
    check(
      '9D revoke frees the hostname',
      revoked.status === 200 && afterRevoke.json?.domain?.status === 'none',
      `${revoked.status}`
    );

    const options = await call('/api/super/domains/options', { cookie });
    check(
      '9D domain options list every hosted event',
      options.status === 200 &&
        options.json?.target === 'littlemunchkins.in' &&
        options.json?.tenants?.some((row) => row.slug === SUPER_TENANT && row.planId === 'basic'),
      `${options.status} ${options.json?.tenants?.length || 0} tenants`
    );

    const invalidAssign = await call('/api/super/domains', {
      method: 'POST',
      cookie,
      body: { slug: SUPER_TENANT, domain: 'localhost' },
    });
    check(
      '9D Super Admin rejects an invalid domain',
      invalidAssign.status === 400,
      `${invalidAssign.status} ${invalidAssign.json?.error || ''}`
    );

    const assigned = await call('/api/super/domains', {
      method: 'POST',
      cookie,
      body: {
        slug: SUPER_TENANT,
        domain: `https://${SUPER_DOMAIN}/invite`,
        notes: 'Sales-assisted launch call',
      },
    });
    check(
      '9D Super Admin connects a domain to a plan without the entitlement',
      assigned.status === 201 &&
        assigned.json?.domain?.domain === SUPER_DOMAIN &&
        assigned.json?.domain?.status === 'pending' &&
        assigned.json?.domain?.source === 'super_admin' &&
        assigned.json?.domain?.notes === 'Sales-assisted launch call' &&
        assigned.json?.dns?.value === 'littlemunchkins.in',
      `${assigned.status} ${assigned.json?.error || ''}`
    );

    const idempotent = await call('/api/super/domains', {
      method: 'POST',
      cookie,
      body: { slug: SUPER_TENANT, domain: SUPER_DOMAIN },
    });
    check(
      '9D connecting the same domain twice is idempotent',
      idempotent.status === 200 &&
        idempotent.json?.domain?.status === 'pending' &&
        /already connected/i.test(String(idempotent.json?.message || '')),
      `${idempotent.status} ${idempotent.json?.message || idempotent.json?.error || ''}`
    );

    const conflict = await call('/api/super/domains', {
      method: 'POST',
      cookie,
      body: { slug: 'default', domain: SUPER_DOMAIN },
    });
    check(
      '9D a domain cannot be connected to a second event',
      conflict.status === 409,
      `${conflict.status} ${conflict.json?.error || ''}`
    );

    const verifiedSuper = await call(`/api/super/domains/${SUPER_TENANT}/verify`, {
      method: 'POST',
      cookie,
      body: {},
    });
    check(
      '9D Super Admin checks DNS for a connected domain',
      verifiedSuper.status === 200 &&
        verifiedSuper.json?.verified === true &&
        verifiedSuper.json?.domain?.status === 'verified',
      `${verifiedSuper.status} ${verifiedSuper.json?.error || ''}`
    );

    const activatedSuper = await call(`/api/super/domains/${SUPER_TENANT}/activate`, {
      method: 'POST',
      cookie,
      body: {},
    });
    check(
      '9D verified domain is marked active',
      activatedSuper.status === 200 &&
        activatedSuper.json?.domain?.status === 'active' &&
        activatedSuper.json?.domain?.activationMode === 'verified' &&
        activatedSuper.json?.domain?.ssl?.status === 'active',
      `${activatedSuper.status} ${activatedSuper.json?.error || ''}`
    );

    const superHost = await hostCall('/', SUPER_DOMAIN);
    check(
      '9D active custom host serves the assigned event',
      superHost.status === 200 && superHost.text.includes('Super Domain Child'),
      String(superHost.status)
    );
    const superWww = await hostCall('/', `www.${SUPER_DOMAIN}`);
    check(
      '9D bare domain also answers on its www hostname',
      superWww.status === 200 && superWww.text.includes('Super Domain Child'),
      String(superWww.status)
    );
    // Firebase Hosting reaches Cloud Run with its own Host header and the
    // original custom domain in X-Forwarded-Host. `trust proxy` makes
    // req.hostname resolve the customer hostname in that chain.
    const forwardedHost = await hostCall('/', 'birthday-invite-ci.a.run.app', {
      'x-forwarded-host': SUPER_DOMAIN,
    });
    check(
      '9D Firebase Hosting forwarded host serves the assigned event',
      forwardedHost.status === 200 && forwardedHost.text.includes('Super Domain Child'),
      String(forwardedHost.status)
    );

    const revokedSuper = await call(`/api/super/domains/${SUPER_TENANT}/revoke`, {
      method: 'POST',
      cookie,
      body: { reason: 'Automated forced-activation test' },
    });
    check(
      '9D revoking an active Super Admin domain clears it',
      revokedSuper.status === 200 && revokedSuper.json?.domain?.status === 'none',
      `${revokedSuper.status} ${revokedSuper.json?.error || ''}`
    );

    const reassigned = await call('/api/super/domains', {
      method: 'POST',
      cookie,
      body: { slug: SUPER_TENANT, domain: SUPER_DOMAIN, notes: 'Reconnect for forced activation' },
    });
    const premature = await call(`/api/super/domains/${SUPER_TENANT}/activate`, {
      method: 'POST',
      cookie,
      body: {},
    });
    check(
      '9D unverified domain cannot be activated without force',
      reassigned.status === 201 && premature.status === 409,
      `${reassigned.status}/${premature.status}`
    );

    const forcedWithoutReason = await call(`/api/super/domains/${SUPER_TENANT}/activate`, {
      method: 'POST',
      cookie,
      body: { force: true },
    });
    check(
      '9D forced activation requires an audited reason',
      forcedWithoutReason.status === 400,
      `${forcedWithoutReason.status} ${forcedWithoutReason.json?.error || ''}`
    );

    const forced = await call(`/api/super/domains/${SUPER_TENANT}/activate`, {
      method: 'POST',
      cookie,
      body: { force: true, reason: 'Apex domain attached manually in Firebase Hosting' },
    });
    check(
      '9D Activate anyway records a manual activation',
      forced.status === 200 &&
        forced.json?.domain?.status === 'active' &&
        forced.json?.domain?.activationMode === 'forced' &&
        forced.json?.domain?.forceReason === 'Apex domain attached manually in Firebase Hosting' &&
        forced.json?.forced === true,
      `${forced.status} ${forced.json?.error || ''}`
    );

    const forcedHost = await hostCall('/', SUPER_DOMAIN);
    check(
      '9D manually activated host serves the event',
      forcedHost.status === 200 && forcedHost.text.includes('Super Domain Child'),
      String(forcedHost.status)
    );

    const cleanup = await call(`/api/super/domains/${SUPER_TENANT}/revoke`, {
      method: 'POST',
      cookie,
      body: { reason: 'Automated test cleanup' },
    });
    check('9D forced activation can be revoked', cleanup.status === 200, String(cleanup.status));
  } finally {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  if (serverLog && failures.length) {
    console.log('\n--- server log (tail) ---');
    console.log(serverLog.slice(-4000));
  }
}

run()
  .catch((err) => {
    failures.push(err.message);
    console.error(err);
  })
  .finally(() => {
    try {
      fs.unlinkSync(THEME_FILE);
    } catch {
      /* the theme may not have been saved */
    }
    try {
      fs.unlinkSync(REVIEW_THEME_FILE);
    } catch {
      /* the review theme may not have been approved */
    }
    try {
      fs.rmSync(TMP_DIR, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    console.log(`\n${failures.length ? 'FAILED' : 'PASSED'} - ${passed} checks, ${failures.length} failed`);
    if (failures.length) process.exitCode = 1;
  });

