#!/usr/bin/env node
'use strict';

/**
 * End-to-end test for Task 8 (AI themes) against a *throwaway* local server.
 *
 *   $env:PORT='4010'
 *   $env:LOCAL_STORE_FILE='.data/ai-test-store.json'
 *   node server.js
 *   npm run test:ai
 *
 * With no AI keys the generator runs in mock mode, and Cashfree mock mode
 * auto-pays the ₹499 charge, so the whole generate → approve → reject/refund
 * flow is exercised without money or network calls.
 */

require('dotenv').config();

const run = async () => {
const BASE = process.env.AI_TEST_BASE || 'http://127.0.0.1:4010';
const checks = [];
function check(label, ok, detail = '') {
  checks.push({ label, ok: Boolean(ok), detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` - ${detail}` : ''}`);
}
async function call(path, { method = 'GET', body, key, cookie } = {}) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (key) headers['x-admin-key'] = key;
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { status: res.status, json, text, headers: res.headers };
}

const login = await call('/api/admin/login', { method: 'POST', body: { password: 'change_me' } });
check('parent login', login.status === 200 && login.json?.key, `${login.status}`);
const key = login.json?.key || '';

const before = await call('/api/dashboard/ai-theme', { key });
check('GET ai-theme enabled', before.status === 200 && before.json?.enabled === true, JSON.stringify(before.json).slice(0, 120));
check('cost is 499 for legacy plan', before.json?.cost === 499, String(before.json?.cost));
check('mock mode when no key', before.json?.mock === true, String(before.json?.mock));

const generated = await call('/api/dashboard/ai-theme', {
  method: 'POST',
  key,
  body: { prompt: 'An underwater mermaid party with teal water, coral, bubbles and sparkles.' },
});
check('POST ai-theme generates + auto-pays mock', generated.status === 201 && generated.json?.status === 'pending', `${generated.status} ${generated.json?.error || ''}`);
const queueId = generated.json?.queueId || '';
const mockName = generated.json?.theme?.name;
check('mock theme name', mockName === 'Underwater Mermaid', String(mockName));

const duplicate = await call('/api/dashboard/ai-theme', {
  method: 'POST',
  key,
  body: { prompt: 'A second theme while one is pending.' },
});
check('second pending is rejected', duplicate.status === 409, `${duplicate.status}`);

const list = await call('/api/dashboard/ai-theme', { key });
check('parent sees pending theme', list.json?.themes?.some((row) => row.id === queueId && row.status === 'pending'));

const superLogin = await call('/api/super/auth/login', {
  method: 'POST',
  body: { email: 'admin@littlemunchkins.in', password: process.env.SUPER_ADMIN_PASSWORD || 'S@yantan87' },
});
const setCookie = superLogin.headers.get('set-cookie') || '';
const cookie = setCookie.split(';')[0];
check('super login', superLogin.status === 200 && cookie.includes('='), `${superLogin.status} ${cookie ? 'cookie' : 'no cookie'}`);

const settings = await call('/api/super/ai-settings', { cookie });
check('GET ai-settings', settings.status === 200 && settings.json?.ai?.activeProvider === 'deepseek', JSON.stringify(settings.json?.ai?.activeProvider));
const masked = settings.json?.ai?.providers?.deepseek?.keyMask;
check('api key is masked', masked === '' || /^•+/.test(masked), masked || 'none');
const test = await call('/api/super/ai-themes/test', { method: 'POST', cookie, body: {} });
check('test connection returns mock theme', test.status === 200 && test.json?.mock === true && test.json?.theme?.name === 'Underwater Mermaid', `${test.status} ${test.json?.error || ''}`);

const queue = await call('/api/super/ai-themes?status=pending', { cookie });
check('super queue shows theme', queue.json?.themes?.some((row) => row.id === queueId));

const approve = await call(`/api/super/ai-themes/${encodeURIComponent(queueId)}/approve`, {
  method: 'POST',
  cookie,
  body: { tenantSlug: 'default', tier: 'premium', note: 'Approved in automated test' },
});
check('approve compiles + applies', approve.status === 200 && /^ai-/.test(approve.json?.slug || ''), `${approve.status} ${approve.json?.error || approve.json?.slug}`);

const slug = approve.json?.slug || '';
const html = await call('/default');
check('tenant page links AI theme', html.status === 200 && html.text.includes(`/themes/${slug}.css`), slug);
const css = await call(`/themes/${slug}.css`);
check('compiled CSS is served', css.status === 200 && /--pink:\s*#00b4d8/i.test(css.text), `${css.status} ${css.text.length}b`);

const second = await call('/api/dashboard/ai-theme', {
  method: 'POST',
  key,
  body: { prompt: 'A neon space adventure with rockets and stars.' },
});
check('second theme generated after approval', second.status === 201, `${second.status} ${second.json?.error || ''}`);
const secondId = second.json?.queueId || '';
const reject = await call(`/api/super/ai-themes/${encodeURIComponent(secondId)}/reject`, {
  method: 'POST',
  cookie,
  body: { note: 'Too neon for the invitation.' },
});
check('reject refunds the mock charge', reject.status === 200 && reject.json?.refund?.ok === true, JSON.stringify(reject.json?.refund || {}));
check('reject stores note', reject.json?.theme?.reviewNote === 'Too neon for the invitation.');

const afterList = await call('/api/dashboard/ai-theme', { key });
check(
  'parent sees approved + rejected',
  afterList.json?.themes?.some((row) => row.id === queueId && row.status === 'approved') &&
    afterList.json?.themes?.some((row) => row.id === secondId && row.status === 'rejected')
);

const htmlAfter = await call('/default');
check('rejected theme did not replace live one', htmlAfter.text.includes(`/themes/${slug}.css`));

const switched = await call('/api/super/ai-settings', {
  method: 'PUT',
  cookie,
  body: {
    enabled: true,
    activeProvider: 'openai',
    costToParent: 649,
    providers: { openai: { enabled: true, model: 'gpt-4o-mini' } },
  },
});
check(
  'switch active provider to OpenAI',
  switched.status === 200 && switched.json?.ai?.activeProvider === 'openai' && switched.json?.ai?.costToParent === 649,
  `${switched.status} ${switched.json?.error || ''}`
);
const testOpenAi = await call('/api/super/ai-themes/test', { method: 'POST', cookie, body: {} });
check('OpenAI test uses active provider in mock mode', testOpenAi.json?.provider === 'openai' && testOpenAi.json?.mock === true);

const disabled = await call('/api/super/ai-settings', {
  method: 'PUT',
  cookie,
  body: { enabled: false, activeProvider: 'openai', costToParent: 649 },
});
check('disable AI globally', disabled.json?.ai?.enabled === false);
const off = await call('/api/dashboard/ai-theme', { key });
check('parent feature hides when disabled', off.json?.enabled === false);

const failed = checks.filter((row) => !row.ok);
console.log(`\n${failed.length ? 'FAILED' : 'PASSED'} - ${checks.length - failed.length}/${checks.length} checks`);
if (failed.length) process.exitCode = 1;
};

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

