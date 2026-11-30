#!/usr/bin/env node
'use strict';

/**
 * Task 15 test: platform-managed Google Drive uploads.
 *
 *   npm run test:task15
 *
 * Three parts, all offline (Google is never called):
 *   1. unit checks of lib/platform-drive - folder naming, URL shape, mock Drive;
 *   2. a throwaway server with PLATFORM_DRIVE_MOCK=1: parent upload creates
 *      `Tenant_<slug>`, shares the file, writes the Drive URL to Firestore
 *      (the JSON store here) and the renderer payload, then deletes it;
 *   3. a second server with no Drive env: the local fallback still works.
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const TMP_DIR = path.join(ROOT, '.data', `task15-${process.pid}`);
const UPLOAD_DIR = path.join(ROOT, 'public', 'uploads');
const DRIVE_ROOT_ID = 'rootFolderTask15Mock';
const DEV_OTP = '515151';
const SUPER_EMAIL = 'task15-super@example.com';
const SUPER_PASSWORD = 'Task15-Super-Pass!';
const PARENT_PHONE = '9876500015';
const MOCK_PORT = Number(process.env.TASK15_MOCK_PORT) || 4031;
const FALLBACK_PORT = Number(process.env.TASK15_FALLBACK_PORT) || 4032;

/** A 1x1 transparent PNG - real bytes, so the upload sniffer accepts it. */
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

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
  return header.map((row) => String(row).split(';')[0]).filter(Boolean).join('; ');
}

function makeCall(base) {
  return async function call(urlPath, { method = 'GET', body, cookie, headers = {}, rawBody, contentType } = {}) {
    const requestHeaders = { accept: 'application/json', ...headers };
    if (cookie) requestHeaders.cookie = cookie;
    let payloadBody;
    if (rawBody !== undefined) {
      if (!requestHeaders['content-type']) {
        requestHeaders['content-type'] = contentType || 'application/octet-stream';
      }
      payloadBody = rawBody;
    } else if (body !== undefined) {
      requestHeaders['content-type'] = 'application/json';
      payloadBody = JSON.stringify(body);
    }
    const response = await fetch(`${base}${urlPath}`, { method, headers: requestHeaders, body: payloadBody });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text, headers: response.headers, cookie: cookieFrom(response) };
  };
}

async function waitForServer(base, child) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`server exited with code ${child.exitCode}`);
    try {
      const response = await fetch(`${base}/health`);
      if (response.ok) return;
    } catch {
      /* not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${base} did not become healthy`);
}

/** Boots server.js with an isolated JSON store and returns its handles. */
async function bootServer({ name, port, env = {} }) {
  const storeFile = path.join(TMP_DIR, `${name}-store.json`);
  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.writeFileSync(storeFile, JSON.stringify({ collections: {} }, null, 2));

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'test',
      LOCAL_STORE_FILE: storeFile,
      JWT_SECRET: `task15-${name}-jwt-secret`,
      DEV_OTP,
      ADMIN_PASSWORD: 'change_me',
      CASHFREE_MOCK: 'true',
      SUPER_ADMIN_EMAIL: SUPER_EMAIL,
      SUPER_ADMIN_PASSWORD: SUPER_PASSWORD,
      DOMAIN_SWEEP_MS: '3600000',
      PLATFORM_DRIVE_SA_JSON: '',
      PLATFORM_DRIVE_ROOT_FOLDER_ID: '',
      PLATFORM_DRIVE_SUBJECT: '',
      PLATFORM_DRIVE_MOCK: '',
      PLATFORM_DRIVE_MOCK_LOG: '',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let log = '';
  child.stdout.on('data', (chunk) => (log += chunk.toString()));
  child.stderr.on('data', (chunk) => (log += chunk.toString()));

  const base = `http://127.0.0.1:${port}`;
  await waitForServer(base, child);
  return { child, base, storeFile, call: makeCall(base), log: () => log };
}

function readStore(storeFile) {
  return JSON.parse(fs.readFileSync(storeFile, 'utf8'));
}

function readMockLog(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function findTenant(store, slug) {
  const rows = Object.values((store.collections && store.collections.tenants) || {});
  return rows.find((row) => row && (row.slug === slug || row.id === slug)) || null;
}

/** Signs a parent in and builds the draft the uploader needs. */
async function createDraft(call) {
  const send = await call('/api/start/otp/send', { method: 'POST', body: { phone: PARENT_PHONE } });
  if (send.status !== 200) throw new Error(`OTP send failed: ${send.status} ${send.json && send.json.error}`);

  const verify = await call('/api/start/otp/verify', {
    method: 'POST',
    body: { phone: PARENT_PHONE, code: DEV_OTP, name: 'Task Fifteen' },
  });
  if (verify.status !== 200) throw new Error(`parent sign-in failed: ${verify.status} ${verify.json && verify.json.error}`);

  const draft = await call('/api/start/draft', {
    method: 'POST',
    cookie: verify.cookie,
    body: {
      details: {
        parentName: 'Task Fifteen',
        parentEmail: 'task15@example.com',
        kids: [{ name: 'Aarav', turningAge: 7, dateOfBirth: '2019-03-14' }],
        venueName: 'Rainbow Hall',
        venueAddress: '24 Rose Avenue, Bengaluru',
      },
    },
  });
  if (draft.status !== 201) throw new Error(`draft failed: ${draft.status} ${draft.json && draft.json.error}`);

  return { parentCookie: verify.cookie, draftSlug: draft.json.draft.slug, draft: draft.json.draft };
}

function uploadPhoto(call, cookie, slug, fileName = 'aarav-photo.png') {
  return call('/api/dashboard/upload', {
    method: 'POST',
    cookie,
    headers: {
      'content-type': 'image/png',
      'x-tenant': slug,
      'x-file-name': encodeURIComponent(fileName),
    },
    rawBody: PNG_1PX,
  });
}


/* ------------------------------ part 1: units ------------------------------ */

function withEnv(values, fn) {
  const keys = Object.keys(values);
  const saved = {};
  for (const key of keys) saved[key] = process.env[key];
  for (const key of keys) {
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    });
}

async function unitChecks() {
  const platformDrive = require('../lib/platform-drive');
  const mockLogFile = path.join(TMP_DIR, 'unit-mock.log');
  fs.mkdirSync(TMP_DIR, { recursive: true });

  await withEnv(
    {
      PLATFORM_DRIVE_SA_JSON: undefined,
      PLATFORM_DRIVE_ROOT_FOLDER_ID: undefined,
      PLATFORM_DRIVE_SUBJECT: undefined,
      PLATFORM_DRIVE_MOCK: undefined,
      PLATFORM_DRIVE_MOCK_LOG: undefined,
    },
    async () => {
      platformDrive.clearCache();
      check(
        '15A without env values the platform Drive is off',
        platformDrive.isConfigured() === false &&
          platformDrive.status().enabled === false &&
          /ROOT_FOLDER_ID/.test(platformDrive.status().reason),
        platformDrive.status().reason
      );
      check(
        '15A the folder is named Tenant_<slug>',
        platformDrive.folderNameFor('temp-abc', 'Aarav Turns 7') === 'Tenant_aarav-turns-7' &&
          platformDrive.folderNameFor('temp-abc', '') === 'Tenant_temp-abc',
        platformDrive.folderNameFor('temp-abc', 'Aarav Turns 7')
      );
      check(
        '15A stored file names cannot escape the tenant folder',
        platformDrive.safeDriveName('../../etc/passwd.jpg') === '..-..-etc-passwd.jpg',
        platformDrive.safeDriveName('../../etc/passwd.jpg')
      );
      check(
        '15A the public URL is the uc?id= form',
        platformDrive.fileUrl('abc123') === 'https://drive.google.com/uc?id=abc123',
        platformDrive.fileUrl('abc123')
      );

      process.env.PLATFORM_DRIVE_ROOT_FOLDER_ID = 'rootFolderUnit';
      process.env.PLATFORM_DRIVE_SA_JSON = '{"type":"service_account"}';
      platformDrive.clearCache();
      check(
        '15A a broken service-account key keeps the Drive off',
        platformDrive.isConfigured() === false && /credentials/i.test(platformDrive.status().reason),
        platformDrive.status().reason
      );
    }
  );

  await withEnv(
    {
      PLATFORM_DRIVE_ROOT_FOLDER_ID: DRIVE_ROOT_ID,
      PLATFORM_DRIVE_MOCK: '1',
      PLATFORM_DRIVE_MOCK_LOG: mockLogFile,
      PLATFORM_DRIVE_SA_JSON: undefined,
    },
    async () => {
      platformDrive.clearCache();
      const status = platformDrive.status();
      check(
        '15A mock mode needs no key and reports itself',
        platformDrive.isConfigured() === true && status.enabled === true && status.mock === true,
        JSON.stringify(status)
      );

      const [a, b] = await Promise.all([
        platformDrive.ensureTenantFolder('temp-abc', 'temp-abc'),
        platformDrive.ensureTenantFolder('temp-abc', 'temp-abc'),
      ]);
      check(
        '15A parallel uploads create one folder',
        a.id === b.id && Boolean(a.id) && a.name === 'Tenant_temp-abc',
        `${a.id} / ${b.id}`
      );

      const uploaded = await platformDrive.uploadFile(
        'temp-abc',
        'temp-abc',
        Buffer.from('not really a png'),
        'photo.png',
        'image/png'
      );
      check(
        '15A uploadFile returns a public URL inside the tenant folder',
        /^https:\/\/drive\.google\.com\/uc\?id=/.test(uploaded.url) && uploaded.folderId === a.id,
        uploaded.url
      );

      const ops = readMockLog(mockLogFile);
      check(
        '15A folder + file are shared with anyone who has the link',
        ops.filter((row) => row.op === 'folder.create').length === 1 &&
          ops.filter((row) => row.op === 'permission.anyone').length === 2,
        ops.map((row) => row.op).join(',')
      );

      const removed = await platformDrive.deleteFile(uploaded.id);
      const again = await platformDrive.deleteFile(uploaded.id);
      check(
        '15D deleteFile removes the mock file and tolerates a repeat',
        removed.ok === true && again.missing === true,
        JSON.stringify(again)
      );
    }
  );
}


/* --------------------------- part 2: mock Drive ---------------------------- */

async function mockServerChecks() {
  const mockLogFile = path.join(TMP_DIR, 'server-mock.log');
  const server = await bootServer({
    name: 'mock',
    port: MOCK_PORT,
    env: {
      PLATFORM_DRIVE_MOCK: '1',
      PLATFORM_DRIVE_ROOT_FOLDER_ID: DRIVE_ROOT_ID,
      PLATFORM_DRIVE_MOCK_LOG: mockLogFile,
    },
  });

  let draftSlug = '';
  try {
    const created = await createDraft(server.call);
    draftSlug = created.draftSlug;
    const parentCookie = created.parentCookie;
    const folderName = `Tenant_${draftSlug}`;

    const anon = await uploadPhoto(server.call, '', draftSlug);
    check(
      '15B the upload endpoint still needs the tenant owner',
      anon.status === 401 || anon.status === 403 || anon.status === 404,
      `${anon.status}`
    );

    const first = await uploadPhoto(server.call, parentCookie, draftSlug);
    const file = (first.json && first.json.file) || {};
    check(
      '15B a photo uploads into the platform Drive',
      first.status === 201 && /^https:\/\/drive\.google\.com\/uc\?id=mockfile\d+$/.test(file.url || ''),
      `${first.status} ${(first.json && first.json.error) || file.url}`
    );
    check(
      '15B the row records the store and the Drive file id',
      file.storage === 'platform-drive' && /^mockfile\d+$/.test(file.driveId || ''),
      `${file.storage} ${file.driveId}`
    );
    check('15B nothing is written to public/uploads for a Drive upload', !fs.existsSync(path.join(UPLOAD_DIR, draftSlug)));

    const ops = readMockLog(mockLogFile);
    const folder = ops.find((row) => row.op === 'folder.create');
    check(
      '15A Tenant_<slug> is created inside the root folder',
      Boolean(folder) && folder.name === folderName && folder.parent === DRIVE_ROOT_ID,
      folder ? `${folder.name} in ${folder.parent}` : 'no folder.create'
    );
    const uploaded = ops.find((row) => row.op === 'file.upload' && row.id === file.driveId);
    check(
      '15A the photo lands inside that folder',
      Boolean(uploaded) && Boolean(folder) && uploaded.folderId === folder.id,
      uploaded ? uploaded.folderId : 'no file.upload'
    );
    const sharedIds = ops.filter((row) => row.op === 'permission.anyone').map((row) => row.fileId);
    check(
      '15A folder and file are both set to anyone-with-the-link',
      Boolean(folder) && sharedIds.includes(folder.id) && sharedIds.includes(file.driveId),
      sharedIds.join(',')
    );

    const stored = findTenant(readStore(server.storeFile), draftSlug);
    const media = (stored && stored.media) || {};
    check(
      '15B the Drive URL is saved on the tenant media array',
      Array.isArray(media.uploads) && media.uploads.length === 1 && media.uploads[0].url === file.url,
      JSON.stringify((media.uploads || [])[0] || {})
    );
    check('15B the media record remembers the platform Drive', media.storage === 'platform-drive', String(media.storage));

    const second = await uploadPhoto(server.call, parentCookie, draftSlug, 'second-photo.png');
    const opsAfter = readMockLog(mockLogFile);
    check(
      '15A a second photo reuses the same tenant folder',
      second.status === 201 && opsAfter.filter((row) => row.op === 'folder.create').length === 1,
      `${second.status} folders=${opsAfter.filter((row) => row.op === 'folder.create').length}`
    );
    check(
      '15A both photos are in the tenant folder',
      opsAfter.filter((row) => row.op === 'file.upload').length === 2,
      String(opsAfter.filter((row) => row.op === 'file.upload').length)
    );

    /* ------------------------------ 15C renderer ------------------------------ */
    const draftGet = await server.call('/api/start/draft', { cookie: parentCookie });
    const wizardUploads = ((draftGet.json && draftGet.json.draft && draftGet.json.draft.media) || {}).uploads || [];
    check(
      '15C the wizard receives the Drive URL and file id',
      draftGet.status === 200 &&
        Boolean(wizardUploads[0]) &&
        wizardUploads[0].url === file.url &&
        wizardUploads[0].driveId === file.driveId,
      JSON.stringify(wizardUploads[0] || {})
    );

    const config = await server.call('/api/config', {
      cookie: parentCookie,
      headers: { 'x-tenant': draftSlug },
    });
    const mediaDocs = (config.json && config.json.media) || [];
    const doc = mediaDocs.find((row) => row.url === file.url);
    check(
      '15C /api/config exposes the Drive photo with its id',
      config.status === 200 && Boolean(doc) && doc.driveId === file.driveId,
      `${config.status} ${JSON.stringify(doc || {})}`
    );

    const page = await server.call(`/${draftSlug}`, { cookie: parentCookie });
    check(
      '15C the renderer injects the Drive photo',
      page.status === 200 && page.text.includes('window.__TENANT_MEDIA__') && page.text.includes(file.driveId),
      `${page.status}`
    );

    /* --------------------------- storage visibility --------------------------- */
    const statusAnon = await server.call('/api/super/storage');
    check(
      '15B the storage status is Super Admin only',
      statusAnon.status === 401 || statusAnon.status === 403,
      `${statusAnon.status}`
    );
    const superLogin = await server.call('/api/super/auth/login', {
      method: 'POST',
      body: { email: SUPER_EMAIL, password: SUPER_PASSWORD },
    });
    const statusAuth = await server.call('/api/super/storage', { cookie: superLogin.cookie });
    const driveStatus = (statusAuth.json && statusAuth.json.storage && statusAuth.json.storage.platformDrive) || {};
    check(
      '15B the Super Admin sees the platform Drive as live',
      statusAuth.status === 200 &&
        driveStatus.enabled === true &&
        driveStatus.mock === true &&
        driveStatus.rootFolderId === DRIVE_ROOT_ID,
      `${statusAuth.status} ${JSON.stringify(driveStatus)}`
    );

    /* -------------------------- 15D delete a photo ---------------------------- */
    const removed = await server.call(`/api/dashboard/upload/${encodeURIComponent(file.id)}`, {
      method: 'DELETE',
      cookie: parentCookie,
      headers: { 'x-tenant': draftSlug },
    });
    check(
      '15D deleting a photo answers ok and frees quota',
      removed.status === 200 && removed.json && removed.json.ok === true && removed.json.quota.used === 1,
      `${removed.status} ${(removed.json && removed.json.error) || ''}`
    );
    const afterDelete = findTenant(readStore(server.storeFile), draftSlug);
    const remaining = ((afterDelete && afterDelete.media) || {}).uploads || [];
    check(
      '15D the deleted photo leaves the media array',
      remaining.length === 1 && remaining.every((row) => row.id !== file.id),
      `${remaining.length} left`
    );
    check(
      '15D the Drive copy is deleted through the API',
      readMockLog(mockLogFile).some((row) => row.op === 'file.delete' && row.id === file.driveId)
    );
  } catch (err) {
    console.log(server.log());
    throw err;
  } finally {
    server.child.kill();
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (draftSlug) fs.rmSync(path.join(UPLOAD_DIR, draftSlug), { recursive: true, force: true });
  }
}


/* ------------------------- part 3: local fallback -------------------------- */

async function fallbackChecks() {
  const server = await bootServer({ name: 'fallback', port: FALLBACK_PORT });
  let draftSlug = '';
  try {
    const created = await createDraft(server.call);
    draftSlug = created.draftSlug;

    const upload = await uploadPhoto(server.call, created.parentCookie, draftSlug);
    const file = (upload.json && upload.json.file) || {};
    check(
      '15B without Drive credentials uploads fall back to local disk',
      upload.status === 201 && /^\/uploads\//.test(file.url || '') && file.storage === 'local',
      `${upload.status} ${(upload.json && upload.json.error) || file.url}`
    );
    const localFile = path.join(UPLOAD_DIR, String(file.url || '').split('/').filter(Boolean).slice(1).join(path.sep));
    check('15B the fallback file exists on disk', Boolean(file.url) && fs.existsSync(localFile), localFile);
    check(
      '15B the server warns about the fallback',
      /Platform Drive not configured, using local fallback/.test(server.log())
    );

    const removed = await server.call(`/api/dashboard/upload/${encodeURIComponent(file.id)}`, {
      method: 'DELETE',
      cookie: created.parentCookie,
      headers: { 'x-tenant': draftSlug },
    });
    check('15D the local fallback file is deleted', removed.status === 200 && !fs.existsSync(localFile), `${removed.status}`);
  } catch (err) {
    console.log(server.log());
    throw err;
  } finally {
    server.child.kill();
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (draftSlug) fs.rmSync(path.join(UPLOAD_DIR, draftSlug), { recursive: true, force: true });
  }
}

async function run() {
  try {
    fs.mkdirSync(TMP_DIR, { recursive: true });

    console.log('--- lib/platform-drive ---');
    await unitChecks();

    console.log('');
    console.log('--- uploads with PLATFORM_DRIVE_MOCK=1 ---');
    await mockServerChecks();

    console.log('');
    console.log('--- uploads without Drive credentials ---');
    await fallbackChecks();
  } finally {
    try {
      fs.rmSync(TMP_DIR, { recursive: true, force: true });
    } catch (err) {
      console.warn(`[warn] could not remove ${TMP_DIR}: ${err.message}`);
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

