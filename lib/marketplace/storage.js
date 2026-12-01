'use strict';

/**
 * Product-photo storage for the marketplace.
 *
 * The Super Admin picks one destination for every product photo. The rest of
 * the marketplace only sees `image.url`, so adding a provider never changes the
 * catalogue, checkout or vendor upload code:
 *
 *   local  - the original `.data/marketplace-images` directory
 *   gdrive - a Google Drive folder shared with a service account
 *   ftp    - any FTP/FTPS server with a public HTTPS base URL
 *   remote - any HTTPS upload endpoint (S3 presign, custom media service, ...)
 *
 * Credentials are AES-256-GCM encrypted in `config/productStorage` and are
 * write-only in the admin API. A failed provider never silently falls back to
 * local disk: the vendor sees the real error so the Super Admin can fix it.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');

const model = require('./model');
const drive = require('../drive');

const DOC_ID = 'productStorage';
const COLLECTION = 'config';
const DEFAULT_LOCAL_DIR = path.join(__dirname, '..', '..', '.data', 'marketplace-images');
const PROVIDERS = Object.freeze(['local', 'gdrive', 'ftp', 'remote']);
const PROVIDER_LABELS = Object.freeze({
  local: 'Local disk',
  gdrive: 'Google Drive',
  ftp: 'FTP / FTPS',
  remote: 'Remote HTTPS upload',
});
const PROVIDER_DESCRIPTIONS = Object.freeze({
  local: 'Fastest option. Files live on the app server in .data/marketplace-images.',
  gdrive: 'Store photos in a shared Google Drive folder using a service account.',
  ftp: 'Upload to your hosting account or media server over FTP/FTPS.',
  remote: 'Send files to an HTTPS upload endpoint such as S3, Cloudflare R2 or a custom media service.',
});

const clean = (value, max = 500) =>
  String(value === undefined || value === null ? '' : value)
    .trim()
    .slice(0, max);

const nowIso = () => new Date().toISOString();

function secretKey() {
  const configured = clean(process.env.STORAGE_ENCRYPTION_KEY || process.env.BANK_ENCRYPTION_KEY, 1000);
  if (configured) return crypto.createHash('sha256').update(configured).digest();
  if (process.env.NODE_ENV === 'production') {
    const err = new Error(
      'Storage encryption is not configured. Set STORAGE_ENCRYPTION_KEY (or BANK_ENCRYPTION_KEY) before saving storage credentials.'
    );
    err.status = 503;
    throw err;
  }
  return crypto
    .createHash('sha256')
    .update(`dev-storage:${clean(process.env.JWT_SECRET, 1000) || 'little-munchkins-local'}`)
    .digest();
}

function encryptSecret(value) {
  const text = clean(value, 20000);
  if (!text) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return {
    v: 1,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: encrypted.toString('base64'),
  };
}

function decryptSecret(payload) {
  if (!payload || typeof payload !== 'object' || !payload.data) return '';
  if (Number(payload.v) !== 1 || payload.alg !== 'aes-256-gcm') {
    throw new Error('Unsupported storage credential format.');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey(), Buffer.from(payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(payload.data, 'base64')), decipher.final()]).toString('utf8');
}

function maskSecret(value) {
  const text = clean(value, 20000);
  if (!text) return '';
  return text.length <= 4 ? '••••' : `••••••••${text.slice(-4)}`;
}

function isMasked(value) {
  return /^•+/.test(clean(value, 2000));
}

function incomingSecret(incoming, existing) {
  if (incoming && typeof incoming === 'object') return incoming;
  const text = clean(incoming, 20000);
  if (!text || isMasked(text)) return existing || null;
  return encryptSecret(text);
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normaliseProvider(value, fallback = 'local') {
  const provider = clean(value, 30).toLowerCase();
  return PROVIDERS.includes(provider) ? provider : fallback;
}

function normaliseDirectory(value) {
  const raw = clean(value, 500) || DEFAULT_LOCAL_DIR;
  return path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(process.cwd(), raw);
}

function normalisePublicBase(value, label) {
  const raw = clean(value, 500).replace(/\/+$/, '');
  if (!raw) return '';
  if (!/^https:\/\//i.test(raw) && !/^http:\/\/localhost(?::\d+)?(\/|$)/i.test(raw)) {
    throw new Error(`${label} must be an HTTPS URL so product photos load on a secure page.`);
  }
  return raw;
}

function normaliseRemoteDir(value) {
  return clean(value, 200)
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.\./g, '');
}

/**
 * Merges a Super Admin form over the stored document. Blank secret fields mean
 * "keep the saved value" and bullet-masked values are never written back.
 */
function normalizeStorage(raw, existing = {}) {
  const before = asObject(existing);
  const doc = asObject(raw);
  const localIn = asObject(doc.local);
  const localBefore = asObject(before.local);
  const gdriveIn = asObject(doc.gdrive);
  const gdriveBefore = asObject(before.gdrive);
  const ftpIn = asObject(doc.ftp);
  const ftpBefore = asObject(before.ftp);
  const remoteIn = asObject(doc.remote);
  const remoteBefore = asObject(before.remote);

  const provider = normaliseProvider(doc.provider, normaliseProvider(before.provider));
  return {
    id: DOC_ID,
    provider,
    enabled: doc.enabled === undefined ? before.enabled !== false : Boolean(doc.enabled),
    local: {
      directory: normaliseDirectory(localIn.directory !== undefined ? localIn.directory : localBefore.directory),
    },
    gdrive: {
      folderId: drive.folderIdFrom(
        clean(gdriveIn.folderId !== undefined ? gdriveIn.folderId : gdriveBefore.folderId, 900)
      ),
      subject: clean(gdriveIn.subject !== undefined ? gdriveIn.subject : gdriveBefore.subject, 320).toLowerCase(),
      serviceAccount: incomingSecret(
        gdriveIn.serviceAccountJson !== undefined ? gdriveIn.serviceAccountJson : gdriveIn.serviceAccount,
        gdriveBefore.serviceAccount
      ),
    },
    ftp: {
      host: clean(ftpIn.host !== undefined ? ftpIn.host : ftpBefore.host, 240),
      port: Math.max(1, Math.min(65535, Number(ftpIn.port !== undefined ? ftpIn.port : ftpBefore.port) || 21)),
      secure: ftpIn.secure === undefined ? Boolean(ftpBefore.secure) : Boolean(ftpIn.secure),
      user: clean(ftpIn.user !== undefined ? ftpIn.user : ftpBefore.user, 240),
      password: incomingSecret(ftpIn.password !== undefined ? ftpIn.password : ftpIn.passwordPlain, ftpBefore.password),
      remoteDir: normaliseRemoteDir(ftpIn.remoteDir !== undefined ? ftpIn.remoteDir : ftpBefore.remoteDir),
      publicBaseUrl: normalisePublicBase(
        ftpIn.publicBaseUrl !== undefined ? ftpIn.publicBaseUrl : ftpBefore.publicBaseUrl,
        'FTP public base URL'
      ),
    },
    remote: {
      uploadUrl: clean(remoteIn.uploadUrl !== undefined ? remoteIn.uploadUrl : remoteBefore.uploadUrl, 900),
      publicBaseUrl: normalisePublicBase(
        remoteIn.publicBaseUrl !== undefined ? remoteIn.publicBaseUrl : remoteBefore.publicBaseUrl,
        'Remote public base URL'
      ),
      method: ['PUT', 'POST'].includes(String(remoteIn.method || remoteBefore.method || 'PUT').toUpperCase())
        ? String(remoteIn.method || remoteBefore.method || 'PUT').toUpperCase()
        : 'PUT',
      authHeader:
        clean(remoteIn.authHeader !== undefined ? remoteIn.authHeader : remoteBefore.authHeader, 80) || 'Authorization',
      authToken: incomingSecret(remoteIn.authToken !== undefined ? remoteIn.authToken : remoteIn.token, remoteBefore.authToken),
    },
    updatedAt: doc.updatedAt !== undefined ? doc.updatedAt : before.updatedAt || null,
    updatedBy:
      doc.updatedBy !== undefined ? clean(doc.updatedBy, 160) : before.updatedBy || '',
  };
}

/** Safe for the Super Admin API: no encrypted payload ever leaves the server. */
function publicStorage(doc) {
  const row = normalizeStorage(doc);
  return {
    provider: row.provider,
    enabled: row.enabled,
    local: { directory: row.local.directory },
    gdrive: {
      folderId: row.gdrive.folderId,
      subject: row.gdrive.subject,
      hasServiceAccount: Boolean(row.gdrive.serviceAccount),
      serviceAccountMasked: maskSecret(decryptSecretSafe(row.gdrive.serviceAccount)),
    },
    ftp: {
      host: row.ftp.host,
      port: row.ftp.port,
      secure: row.ftp.secure,
      user: row.ftp.user,
      remoteDir: row.ftp.remoteDir,
      publicBaseUrl: row.ftp.publicBaseUrl,
      hasPassword: Boolean(row.ftp.password),
    },
    remote: {
      uploadUrl: row.remote.uploadUrl,
      publicBaseUrl: row.remote.publicBaseUrl,
      method: row.remote.method,
      authHeader: row.remote.authHeader,
      hasToken: Boolean(row.remote.authToken),
    },
    providers: PROVIDERS.map((id) => ({
      id,
      label: PROVIDER_LABELS[id],
      description: PROVIDER_DESCRIPTIONS[id],
      configured:
        id === 'local' ||
        (id === 'gdrive' && Boolean(row.gdrive.folderId && row.gdrive.serviceAccount)) ||
        (id === 'ftp' && Boolean(row.ftp.host && row.ftp.user && row.ftp.password && row.ftp.publicBaseUrl)) ||
        (id === 'remote' && Boolean(row.remote.uploadUrl)),
    })),
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
  };
}

function decryptSecretSafe(payload) {
  try {
    return decryptSecret(payload);
  } catch (err) {
    return '';
  }
}

async function readStorage(baseStore) {
  try {
    return normalizeStorage(await baseStore.get(COLLECTION, DOC_ID));
  } catch (err) {
    return normalizeStorage(null);
  }
}

async function writeStorage(baseStore, raw, { updatedBy = 'super-admin' } = {}) {
  const before = await readStorage(baseStore);
  const next = normalizeStorage(raw, before);
  const record = { ...next, updatedAt: nowIso(), updatedBy: clean(updatedBy, 160) };
  await baseStore.set(COLLECTION, DOC_ID, record);
  return record;
}

/* --------------------------- provider adapters ---------------------------- */

function serviceAccountSource(doc) {
  const raw = clean(decryptSecretSafe(doc.gdrive.serviceAccount), 20000);
  if (!raw) throw new Error('Add the Google service-account JSON key.');
  const text = raw.startsWith('{') ? raw : fs.readFileSync(path.resolve(process.cwd(), raw), 'utf8');
  let account;
  try {
    account = JSON.parse(text);
  } catch (err) {
    throw new Error('The Google service-account key is not valid JSON.');
  }
  if (!account.client_email || !account.private_key) {
    throw new Error('The Google service-account key needs client_email and private_key.');
  }
  return account;
}

function gdriveClient(doc) {
  const account = serviceAccountSource(doc);
  const google = require('googleapis').google;
  const auth = new google.auth.JWT({
    email: account.client_email,
    key: String(account.private_key).replace(/\\n/g, '\n'),
    scopes: ['https://www.googleapis.com/auth/drive'],
    ...(doc.gdrive.subject ? { subject: doc.gdrive.subject } : {}),
  });
  return google.drive({ version: 'v3', auth });
}

function gdriveError(err, action) {
  const raw = (err && (err.message || (err.errors && err.errors[0] && err.errors[0].message))) || 'unknown error';
  const code = Number(err && (err.code || err.status));
  if (code === 401 || code === 403) {
    return new Error(
      `${action} failed: Google refused the service account. Share the folder with the service-account email and check the Drive scope.`
    );
  }
  if (code === 404) return new Error(`${action} failed: the Google Drive folder was not found.`);
  return new Error(`${action} failed: ${raw}`);
}

async function uploadGdrive(doc, buffer, mime, filename) {
  const client = gdriveClient(doc);
  try {
    const created = await client.files.create({
      requestBody: { name: filename, parents: [doc.gdrive.folderId] },
      media: { mimeType: mime, body: Readable.from(buffer) },
      fields: 'id,name,webViewLink',
      supportsAllDrives: true,
    });
    const id = created.data && created.data.id;
    if (!id) throw new Error('Google Drive returned no file id.');
    try {
      await client.permissions.create({
        fileId: id,
        requestBody: { role: 'reader', type: 'anyone', allowFileDiscovery: false },
        supportsAllDrives: true,
      });
    } catch (err) {
      // A folder already shared "anyone with the link" may reject the extra
      // permission; the image still renders for the marketplace.
      if (!/already exists|alreadyExists/i.test(String(err && err.message))) throw err;
    }
    return {
      remoteId: id,
      url: `https://lh3.googleusercontent.com/d/${encodeURIComponent(id)}=w1600`,
      folder: doc.gdrive.folderId,
    };
  } catch (err) {
    throw gdriveError(err, 'Google Drive upload');
  }
}

async function ftpClient(doc) {
  let Client;
  try {
    ({ Client } = require('basic-ftp'));
  } catch (err) {
    throw new Error('FTP uploads need the basic-ftp package. Run npm install and restart the server.');
  }
  const client = new Client(15000);
  try {
    await client.access({
      host: doc.ftp.host,
      port: doc.ftp.port,
      user: doc.ftp.user,
      password: decryptSecretSafe(doc.ftp.password),
      secure: Boolean(doc.ftp.secure),
    });
    return client;
  } catch (err) {
    client.close();
    throw err;
  }
}

async function uploadFtp(doc, buffer, filename) {
  if (!doc.ftp.publicBaseUrl) throw new Error('Add the public HTTPS base URL for FTP uploads.');
  const client = await ftpClient(doc);
  try {
    if (doc.ftp.remoteDir) await client.ensureDir(doc.ftp.remoteDir);
    await client.uploadFrom(Readable.from(buffer), filename);
  } finally {
    client.close();
  }
  return {
    remoteId: `${doc.ftp.remoteDir ? `${doc.ftp.remoteDir}/` : ''}${filename}`,
    url: `${doc.ftp.publicBaseUrl}/${doc.ftp.remoteDir ? `${doc.ftp.remoteDir}/` : ''}${encodeURIComponent(filename)}`,
  };
}

async function uploadRemote(doc, buffer, mime, filename) {
  if (!/^https:\/\//i.test(doc.remote.uploadUrl)) {
    throw new Error('Add an HTTPS upload endpoint for remote storage.');
  }
  const headers = {
    'content-type': mime,
    'x-filename': filename,
    accept: 'application/json, text/plain, */*',
  };
  const token = decryptSecretSafe(doc.remote.authToken);
  if (token) headers[doc.remote.authHeader || 'Authorization'] = token;
  const endpoint = doc.remote.uploadUrl.replace(/\{filename\}/g, encodeURIComponent(filename));
  let response;
  try {
    response = await fetch(endpoint, {
      method: doc.remote.method,
      headers,
      body: buffer,
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    throw new Error(`Remote upload failed: ${err.message}`);
  }
  const text = await response.text().catch(() => '');
  if (!response.ok) {
    throw new Error(`Remote upload failed (HTTP ${response.status}): ${text.slice(0, 200)}`);
  }
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (err) {
    payload = null;
  }
  const returned =
    (payload && (payload.url || payload.location || payload.publicUrl)) ||
    response.headers.get('location') ||
    '';
  const url = clean(returned, 900) || (doc.remote.publicBaseUrl ? `${doc.remote.publicBaseUrl}/${encodeURIComponent(filename)}` : '');
  if (!/^https:\/\//i.test(url)) {
    throw new Error('The remote storage endpoint must return an HTTPS URL, or set a public base URL.');
  }
  return { remoteId: clean(payload && payload.id, 240), url };
}

async function testStorage(doc) {
  // A connection test is deliberately allowed while uploads are paused: the
  // Super Admin needs to verify new credentials before switching vendors back
  // on, and none of the probes below write an actual photo.
  const cfg = normalizeStorage(doc);

  try {
    if (cfg.provider === 'local') {
      await fs.promises.mkdir(cfg.local.directory, { recursive: true });
      await fs.promises.access(cfg.local.directory, fs.constants.W_OK);
      return { success: true, message: `Local disk is writable: ${cfg.local.directory}` };
    }

    if (cfg.provider === 'gdrive') {
      if (!cfg.gdrive.folderId) throw new Error('Paste the Google Drive folder link or id.');
      const client = gdriveClient(cfg);
      const folder = await client.files.get({
        fileId: cfg.gdrive.folderId,
        fields: 'id,name,mimeType',
        supportsAllDrives: true,
      });
      return {
        success: true,
        message: `Connected to Google Drive folder “${(folder.data && folder.data.name) || cfg.gdrive.folderId}”.`,
      };
    }

    if (cfg.provider === 'ftp') {
      if (!cfg.ftp.host) throw new Error('Add the FTP host.');
      if (!cfg.ftp.publicBaseUrl) throw new Error('Add the public HTTPS base URL for the uploaded files.');
      const client = await ftpClient(cfg);
      try {
        const pwd = await client.pwd();
        return { success: true, message: `FTP sign-in worked. Starting directory: ${pwd || '/'}` };
      } finally {
        client.close();
      }
    }

    if (!/^https:\/\//i.test(cfg.remote.uploadUrl)) throw new Error('Add an HTTPS upload endpoint.');
    const headers = {};
    const token = decryptSecretSafe(cfg.remote.authToken);
    if (token) headers[cfg.remote.authHeader || 'Authorization'] = token;
    let response;
    try {
      response = await fetch(cfg.remote.uploadUrl.replace(/\{filename\}/g, 'connection-test'), {
        method: 'HEAD',
        headers,
        signal: AbortSignal.timeout(12000),
      });
    } catch (err) {
      throw new Error(`Could not reach the upload endpoint: ${err.message}`);
    }
    if (response.ok) return { success: true, message: `Upload endpoint reachable (HTTP ${response.status}).` };
    if (response.status === 401 || response.status === 403) {
      throw new Error(`Upload endpoint reached, but it refused the token (HTTP ${response.status}).`);
    }
    if (response.status === 405 || response.status === 501) {
      return {
        success: true,
        message: `Upload endpoint reached (HTTP ${response.status}). HEAD is not supported; the next photo upload is the real test.`,
      };
    }
    throw new Error(`Upload endpoint answered HTTP ${response.status}.`);
  } catch (err) {
    return { success: false, message: err.message || 'Storage test failed.' };
  }
}

async function saveImage({ baseStore, buffer, mime, ext, originalName = '' }) {
  const cfg = await readStorage(baseStore);
  if (!cfg.enabled) throw new Error('Product photo storage is switched off. Ask the platform admin to enable it.');
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('Nothing to upload - the image was empty.');

  const id = model.randomId('img');
  const safeExt = ['jpg', 'png', 'webp'].includes(String(ext || '').toLowerCase())
    ? String(ext).toLowerCase()
    : 'jpg';
  const filename = `${id}.${safeExt}`;
  const original = clean(originalName, 120);
  let stored;

  if (cfg.provider === 'local') {
    await fs.promises.mkdir(cfg.local.directory, { recursive: true });
    await fs.promises.writeFile(path.join(cfg.local.directory, filename), buffer);
    stored = { url: `/api/marketplace/images/${id}`, remoteId: '', folder: cfg.local.directory };
  } else if (cfg.provider === 'gdrive') {
    if (!cfg.gdrive.folderId) throw new Error('Google Drive storage has no folder configured.');
    stored = await uploadGdrive(cfg, buffer, mime, filename);
  } else if (cfg.provider === 'ftp') {
    stored = await uploadFtp(cfg, buffer, filename);
  } else {
    stored = await uploadRemote(cfg, buffer, mime, filename);
  }

  return {
    id,
    filename,
    originalName: original,
    provider: cfg.provider,
    mime,
    size: buffer.length,
    url: stored.url,
    remoteId: stored.remoteId || '',
    folder: stored.folder || '',
  };
}

module.exports = {
  COLLECTION,
  DOC_ID,
  PROVIDERS,
  PROVIDER_LABELS,
  PROVIDER_DESCRIPTIONS,
  DEFAULT_LOCAL_DIR,
  normalizeStorage,
  publicStorage,
  readStorage,
  writeStorage,
  testStorage,
  saveImage,
};



