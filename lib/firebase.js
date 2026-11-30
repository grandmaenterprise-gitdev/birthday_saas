'use strict';

/**
 * Thin wrapper around firebase-admin used for Firebase phone sign-in.
 *
 * The browser signs in with Firebase Auth (SMS sent by Firebase / Identity
 * Platform) and posts the resulting ID token here. This module verifies that
 * token with the Admin SDK, so the guest JWT this app issues is only minted for
 * a phone number Firebase has actually confirmed.
 *
 * The Admin SDK is required lazily: the site still boots in local mode when the
 * package (or a service account) is missing.
 */

const crypto = require('crypto');

/** key(fingerprint) -> admin app, so credentials changed in the dashboard reload cleanly. */
const appCache = new Map();

function loadAdmin() {
  return require('firebase-admin');
}

/**
 * Accepts the whole service-account JSON (string or object) and returns only the
 * fields the Admin SDK needs. Throws a plain Error with a human message.
 */
function parseServiceAccount(raw) {
  let value = raw;

  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) throw new Error('Paste the service-account JSON (or leave it empty to keep the saved one).');
    try {
      value = JSON.parse(text);
    } catch {
      throw new Error('That is not valid JSON - paste the entire service-account file.');
    }
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The service account must be a JSON object.');
  }

  const projectId = String(value.project_id || '').trim();
  const clientEmail = String(value.client_email || '').trim();
  let privateKey = String(value.private_key || '').trim();

  if (!projectId || !clientEmail || !privateKey) {
    throw new Error('The service account needs project_id, client_email and private_key.');
  }

  // Dashboards love single-line keys with literal \n escapes.
  if (!privateKey.includes('\n') && privateKey.includes('\\n')) {
    privateKey = privateKey.replace(/\\n/g, '\n');
  }
  if (!privateKey.includes('BEGIN PRIVATE KEY')) {
    throw new Error('private_key does not look like a PEM key - copy it exactly as Google issued it.');
  }

  const account = {
    type: String(value.type || 'service_account'),
    project_id: projectId,
    client_email: clientEmail,
    private_key: privateKey,
  };
  if (value.private_key_id) account.private_key_id = String(value.private_key_id);
  if (value.client_id) account.client_id = String(value.client_id);
  return account;
}

function fingerprint(credentials) {
  return crypto
    .createHash('sha256')
    .update(`${credentials.project_id}:${credentials.client_email}:${credentials.private_key}`)
    .digest('hex')
    .slice(0, 16);
}

function getApp(credentials) {
  const admin = loadAdmin();
  const key = fingerprint(credentials);
  const cached = appCache.get(key);
  if (cached) return cached;

  const name = `birthday-${key}`;
  let app;
  try {
    app = admin.app(name);
  } catch {
    app = admin.initializeApp(
      { credential: admin.credential.cert(credentials), projectId: credentials.project_id },
      name
    );
  }

  appCache.set(key, app);
  return app;
}

/** Verifies a browser ID token and returns its decoded claims. */
async function verifyFirebaseIdToken(credentials, idToken) {
  const app = getApp(credentials);
  return app.auth().verifyIdToken(String(idToken || ''), true);
}

/** Credentials check used by the dashboard "Test connection" button. */
async function testCredentials(credentials) {
  const app = getApp(credentials);
  const list = await app.auth().listUsers(1);
  return {
    projectId: credentials.project_id,
    clientEmail: credentials.client_email,
    sampleUsers: Array.isArray(list && list.users) ? list.users.length : 0,
  };
}

module.exports = { parseServiceAccount, verifyFirebaseIdToken, testCredentials };
