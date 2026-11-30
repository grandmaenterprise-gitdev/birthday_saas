'use strict';

/**
 * Task 15: platform-managed Google Drive storage.
 *
 * Parents who do not want to connect their own Drive can let the platform keep
 * their photos. The Super Admin's Drive (the 4 TB Workspace quota already paid
 * for) is the bucket: every upload creates `Tenant_<slug>` inside
 * PLATFORM_DRIVE_ROOT_FOLDER_ID, drops the file in it and shares both as
 * "Anyone with the link" - exactly the permission the renderer needs
 * (public/js/config.js parses the file id out of the URL and paints
 * https://lh3.googleusercontent.com/d/<id>=w<width>).
 *
 * Credentials come from a service account, never from an OAuth dance:
 *
 *   PLATFORM_DRIVE_SA_JSON         path to the key file, or the JSON itself
 *   PLATFORM_DRIVE_ROOT_FOLDER_ID  Super Admin folder shared with that account
 *   PLATFORM_DRIVE_SUBJECT         optional: impersonate this Workspace user
 *                                  (domain-wide delegation). Needed when the root
 *                                  folder lives in someone's "My Drive": a plain
 *                                  service account has no storage quota of its
 *                                  own, so files it creates there fail with
 *                                  storageQuotaExceeded. A folder inside a Shared
 *                                  Drive works without impersonation.
 *   PLATFORM_DRIVE_MOCK=1          offline mode used by `npm run test:task15`
 *   PLATFORM_DRIVE_MOCK_LOG        optional JSON-lines audit of the mock calls
 *
 * Nothing here runs at boot: `isConfigured()` only reads env values and
 * `googleapis` is required lazily, so the app still starts on a machine without
 * the package, the key or a network.
 */

const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');

const drive = require('./drive');
const firebase = require('./firebase');

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SCOPES = ['https://www.googleapis.com/auth/drive'];
const FOLDER_PREFIX = 'Tenant_';
const FOLDER_TTL_MS = 10 * 60 * 1000;

/** key(`root|Tenant_slug`) -> { id, at } so a batch of uploads lists Drive once. */
const folderCache = new Map();
/** key -> in-flight ensureTenantFolder(), so two parallel uploads create one folder. */
const folderLocks = new Map();

let clientCache = { key: '', client: null };
let credentialsCache = { key: '', account: null, error: null };
let mockState = null;

function shortText(value, max = 400) {
  return String(value === undefined || value === null ? '' : value)
    .slice(0, max)
    .trim();
}

function isMock() {
  return /^(1|true|yes|on)$/i.test(shortText(process.env.PLATFORM_DRIVE_MOCK, 20));
}

/** Root folder id (a bare id or a pasted folder link). Mock mode has a fake root. */
function rootFolderId() {
  const id = drive.folderIdFrom(shortText(process.env.PLATFORM_DRIVE_ROOT_FOLDER_ID, 900));
  return id || (isMock() ? 'mock-root-folder' : '');
}

function subjectEmail() {
  return shortText(process.env.PLATFORM_DRIVE_SUBJECT, 320).toLowerCase();
}

function resolveKeyPath(raw) {
  return path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
}

/**
 * The service-account key, normalised by lib/firebase (it also fixes the literal
 * `\n` that dashboards love to paste into `private_key`). Cached per env value so
 * the file is read once, and a broken key is reported once.
 */
function readCredentials() {
  const raw = shortText(process.env.PLATFORM_DRIVE_SA_JSON, 20000);
  if (!raw) {
    throw new Error(
      'PLATFORM_DRIVE_SA_JSON is not set - add the service-account key (path or JSON) to enable platform Drive uploads.'
    );
  }
  if (credentialsCache.key === raw) {
    if (credentialsCache.account) return credentialsCache.account;
    if (credentialsCache.error) throw credentialsCache.error;
  }

  let account = null;
  let failure = null;
  try {
    const source = raw.startsWith('{') ? raw : fs.readFileSync(resolveKeyPath(raw), 'utf8');
    account = firebase.parseServiceAccount(source);
  } catch (err) {
    failure = new Error(`Platform Drive credentials are unusable: ${err.message}`);
  }

  credentialsCache = { key: raw, account, error: failure };
  if (failure) throw failure;
  return account;
}

/** True when an upload can go to Drive (mock mode needs no key). */
function isConfigured() {
  if (!rootFolderId()) return false;
  if (isMock()) return true;
  try {
    readCredentials();
    return true;
  } catch (err) {
    return false;
  }
}

/** Safe view for logs, the Super Admin status endpoint and the tests. */
function status() {
  const root = rootFolderId();
  const view = {
    enabled: false,
    mock: isMock(),
    rootFolderId: root,
    subject: subjectEmail(),
    folderPrefix: FOLDER_PREFIX,
    clientEmail: '',
    reason: '',
  };

  if (!root) {
    view.reason = 'PLATFORM_DRIVE_ROOT_FOLDER_ID is not set.';
    return view;
  }
  if (isMock()) {
    view.enabled = true;
    view.clientEmail = 'mock@platform-drive.local';
    return view;
  }
  try {
    view.clientEmail = readCredentials().client_email;
    view.enabled = true;
  } catch (err) {
    view.reason = err.message;
  }
  return view;
}

/** `Tenant_<slug>` - the folder name from the brief, with a safe fallback. */
function folderNameFor(tenantId, tenantSlug) {
  const raw = shortText(tenantSlug, 120) || shortText(tenantId, 120);
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `${FOLDER_PREFIX}${slug || 'site'}`;
}

/** Drive shows this name in the parents' browsable folder, so keep it friendly. */
function safeDriveName(value) {
  const clean = shortText(value, 200)
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  return clean || 'photo';
}

/** The link the brief asks for; every consumer here parses the `id` out of it. */
function fileUrl(fileId) {
  return fileId ? `https://drive.google.com/uc?id=${encodeURIComponent(fileId)}` : '';
}

/** `https://drive.google.com/file/d/<id>/view` - the friendly link for support replies. */
function viewUrl(fileId) {
  return fileId ? `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view` : '';
}


/* ------------------------------ the real client ----------------------------- */

/** One JWT client for the whole process; recreated only when env changes. */
function driveClient() {
  const account = readCredentials();
  const key = `${account.client_email}|${subjectEmail()}`;
  if (clientCache.client && clientCache.key === key) return clientCache.client;

  const google = require('googleapis').google;
  const auth = new google.auth.JWT({
    email: account.client_email,
    key: account.private_key,
    scopes: SCOPES,
    ...(subjectEmail() ? { subject: subjectEmail() } : {}),
  });
  clientCache = { key, client: google.drive({ version: 'v3', auth }) };
  return clientCache.client;
}

/** Shared Drives need both flags on every call; harmless for My Drive. */
const DRIVE_FLAGS = { supportsAllDrives: true, includeItemsFromAllDrives: true };

function driveError(err, action) {
  const raw = (err && (err.message || err.errors?.[0]?.message)) || 'unknown error';
  const code = Number(err && (err.code || err.status));
  if (/storageQuotaExceeded/i.test(raw) || /storage quota/i.test(raw)) {
    return new Error(
      `${action} failed: the platform Drive is out of space. Free space in the Super Admin Drive or raise the plan quota.`
    );
  }
  if (code === 401 || code === 403) {
    return new Error(
      `${action} failed: Google refused the service account (${raw}). Share the root folder with ${
        'the service account and check PLATFORM_DRIVE_ROOT_FOLDER_ID.'
      }`
    );
  }
  if (code === 404) {
    return new Error(
      `${action} failed: the root folder was not found. Check PLATFORM_DRIVE_ROOT_FOLDER_ID.`
    );
  }
  return new Error(`${action} failed: ${raw}`);
}

async function findFolder(client, name, parentId) {
  const query = [
    `name = '${name.replace(/'/g, "\\'")}'`,
    `mimeType = '${FOLDER_MIME}'`,
    `'${parentId}' in parents`,
    'trashed = false',
  ].join(' and ');
  const res = await client.files.list({
    q: query,
    fields: 'files(id, name, webViewLink)',
    pageSize: 5,
    spaces: 'drive',
    ...DRIVE_FLAGS,
  });
  const files = (res.data && res.data.files) || [];
  return files[0] || null;
}

async function createFolder(client, name, parentId) {
  const res = await client.files.create({
    requestBody: { name, mimeType: FOLDER_MIME, parents: [parentId] },
    fields: 'id, name, webViewLink',
    ...DRIVE_FLAGS,
  });
  const folder = (res.data || {});
  if (!folder.id) throw new Error('Google Drive did not return an id for the new folder.');
  return { id: folder.id, name: folder.name || name, webViewLink: folder.webViewLink || viewUrl(folder.id) };
}

/**
 * "Anyone with the link" on one file/folder. A second call for an already-shared
 * item answers 400 `alreadyExists`, which is the state we want - so it is not an
 * error here.
 */
async function shareAnyone(client, fileId) {
  try {
    await client.permissions.create({
      fileId,
      requestBody: { role: 'reader', type: 'anyone', allowFileDiscovery: false },
      fields: 'id',
      ...DRIVE_FLAGS,
    });
    return { ok: true, error: null };
  } catch (err) {
    const raw = String((err && err.message) || '');
    if (/already exists|alreadyExists/i.test(raw)) return { ok: true, error: null };
    return { ok: false, error: err };
  }
}


/* --------------------------- offline test harness -------------------------- */

/** In-memory Drive used by `PLATFORM_DRIVE_MOCK=1` (never touches Google). */
function mockStore() {
  if (!mockState) mockState = { folders: new Map(), files: new Map(), ops: [], seq: 0 };
  return mockState;
}

function mockId(prefix) {
  const state = mockStore();
  state.seq += 1;
  return `${prefix}${String(state.seq).padStart(20, '0')}`;
}

function mockLog(op, payload = {}) {
  const row = { at: new Date().toISOString(), op, ...payload };
  mockStore().ops.push(row);

  const target = shortText(process.env.PLATFORM_DRIVE_MOCK_LOG, 900);
  if (!target) return;
  try {
    const file = resolveKeyPath(target);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
  } catch (err) {
    console.warn(`[platform-drive] could not write the mock log: ${err.message}`);
  }
}

function mockEnsureFolder(name, parentId) {
  const state = mockStore();
  const key = `${parentId}|${name}`;
  const existing = state.folders.get(key);
  if (existing) {
    mockLog('folder.reuse', { name, id: existing, parent: parentId });
    return { id: existing, name, created: false };
  }
  const id = mockId('mockfolder');
  state.folders.set(key, id);
  mockLog('folder.create', { name, id, parent: parentId });
  mockLog('permission.anyone', { fileId: id, target: 'folder' });
  return { id, name, created: true, shared: true };
}

function mockUploadFile(folder, name, mimeType, size) {
  const state = mockStore();
  const id = mockId('mockfile');
  state.files.set(id, { id, name, folderId: folder.id, mimeType, size });
  mockLog('file.upload', {
    id,
    name,
    folderId: folder.id,
    folderName: folder.name,
    mimeType,
    size,
  });
  mockLog('permission.anyone', { fileId: id, target: 'file' });
  return {
    id,
    name,
    url: fileUrl(id),
    webViewLink: viewUrl(id),
    folderId: folder.id,
    folderName: folder.name,
    created: folder.created,
    shared: true,
    mock: true,
  };
}

function mockDeleteFile(fileId) {
  const state = mockStore();
  if (!state.files.has(fileId)) {
    mockLog('file.delete.missing', { id: fileId });
    return { ok: true, missing: true, mock: true };
  }
  state.files.delete(fileId);
  mockLog('file.delete', { id: fileId });
  return { ok: true, missing: false, mock: true };
}

/** Snapshot for in-process assertions (`npm run test:task15`). */
function mockSnapshot() {
  const state = mockStore();
  return {
    folders: [...state.folders.entries()].map(([key, id]) => ({ key, id })),
    files: [...state.files.values()],
    ops: state.ops.slice(),
  };
}


/* -------------------------------- operations ------------------------------- */

/**
 * Folder for one tenant: returns it if it exists, creates and shares it if not.
 * Concurrent calls for the same tenant share one API round-trip.
 */
async function ensureTenantFolder(tenantId, tenantSlug) {
  if (!isConfigured()) {
    throw new Error('Platform Drive is not configured, so uploads cannot be stored there.');
  }

  const parentId = rootFolderId();
  const name = folderNameFor(tenantId, tenantSlug);
  const key = `${parentId}|${name}`;

  const cached = folderCache.get(key);
  if (cached && Date.now() - cached.at < FOLDER_TTL_MS) return { id: cached.id, name, created: false };
  if (folderLocks.has(key)) return folderLocks.get(key);

  const run = (async () => {
    if (isMock()) {
      const folder = mockEnsureFolder(name, parentId);
      folderCache.set(key, { id: folder.id, at: Date.now() });
      return folder;
    }

    const client = driveClient();
    let folder = null;
    try {
      folder = await findFolder(client, name, parentId);
    } catch (err) {
      throw driveError(err, `Looking up the ${name} folder`);
    }

    if (folder) {
      folderCache.set(key, { id: folder.id, at: Date.now() });
      return { id: folder.id, name, created: false };
    }

    try {
      const created = await createFolder(client, name, parentId);
      const shared = await shareAnyone(client, created.id);
      if (!shared.ok) {
        console.warn(`[platform-drive] ${name} (${created.id}) is not link-shared: ${shared.error.message}`);
      }
      folderCache.set(key, { id: created.id, at: Date.now() });
      console.log(`[platform-drive] created folder ${name} (${created.id})`);
      return { id: created.id, name, created: true, shared: shared.ok };
    } catch (err) {
      throw driveError(err, `Creating the ${name} folder`);
    }
  })();

  folderLocks.set(key, run);
  try {
    return await run;
  } finally {
    folderLocks.delete(key);
  }
}

/**
 * 15A: buffer -> `Tenant_<slug>/<name>` in the platform Drive, shared publicly.
 * Returns `{ id, url, ... }`; the caller stores `url` on the tenant's media row.
 */
async function uploadFile(tenantId, tenantSlug, fileBuffer, fileName, mimeType) {
  if (!Buffer.isBuffer(fileBuffer) || fileBuffer.length === 0) {
    throw new Error('Nothing to upload - the request body was empty.');
  }

  const folder = await ensureTenantFolder(tenantId, tenantSlug);
  const name = safeDriveName(fileName);
  const type = shortText(mimeType, 120) || 'application/octet-stream';

  if (isMock()) return mockUploadFile(folder, name, type, fileBuffer.length);

  const client = driveClient();
  let created;
  try {
    const res = await client.files.create({
      requestBody: { name, parents: [folder.id] },
      media: { mimeType: type, body: Readable.from(fileBuffer) },
      fields: 'id, name, size',
      ...DRIVE_FLAGS,
    });
    created = res.data || {};
  } catch (err) {
    throw driveError(err, `Uploading ${name}`);
  }

  if (!created.id) throw new Error(`Uploading ${name} failed: Google Drive returned no file id.`);
  const shared = await shareAnyone(client, created.id);
  if (!shared.ok) {
    console.warn(`[platform-drive] file ${created.id} is not link-shared: ${shared.error.message}`);
  }

  return {
    id: created.id,
    name: created.name || name,
    url: fileUrl(created.id),
    webViewLink: viewUrl(created.id),
    folderId: folder.id,
    folderName: folder.name,
    created: folder.created,
    shared: shared.ok,
    mock: false,
  };
}

/** Best-effort removal of a file the platform created (404 counts as deleted). */
async function deleteFile(fileId) {
  const id = shortText(fileId, 200);
  if (!id) return { ok: false, reason: 'No Drive file id was given.' };
  if (!isConfigured()) return { ok: false, reason: 'Platform Drive is not configured.' };
  if (isMock()) return mockDeleteFile(id);

  const client = driveClient();
  try {
    await client.files.delete({ fileId: id, ...DRIVE_FLAGS });
    return { ok: true, missing: false };
  } catch (err) {
    const code = Number(err && (err.code || err.status));
    if (code === 404) return { ok: true, missing: true };
    return { ok: false, reason: String((err && err.message) || 'unknown error') };
  }
}

/** Drops the folder-id cache (tests and a changed root folder use it). */
function clearCache() {
  folderCache.clear();
  folderLocks.clear();
  clientCache = { key: '', client: null };
  credentialsCache = { key: '', account: null, error: null };
}

module.exports = {
  FOLDER_PREFIX,
  isConfigured,
  status,
  folderNameFor,
  safeDriveName,
  fileUrl,
  viewUrl,
  ensureTenantFolder,
  uploadFile,
  deleteFile,
  clearCache,
  mockSnapshot,
};
