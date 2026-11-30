'use strict';

/**
 * Tiny data-access layer with two interchangeable backends:
 *
 *   firestore  -> Firebase Admin SDK (production, when a service account exists)
 *   local      -> a JSON file in .data/store.json (zero-config dev fallback)
 *
 * Both expose the same async API so server.js never has to care which one is
 * active:
 *
 *   get(collection, id)                -> doc | null
 *   list(collection)                   -> [{ id, ...data }]
 *   set(collection, id, data, {merge}) -> doc
 *   update(collection, id, patch)      -> doc
 *   delete(collection, id)             -> bool
 *   transaction(async (tx) => {...})   // tx: get/set/update/delete
 */

const fs = require('fs');
const path = require('path');

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/* -------------------------------------------------------------------------- */
/*                               local JSON store                             */
/* -------------------------------------------------------------------------- */

function createLocalStore(file) {
  const abs = path.resolve(file);
  let data = { collections: {} };
  let queue = Promise.resolve();

  try {
    if (fs.existsSync(abs)) {
      const raw = fs.readFileSync(abs, 'utf8').trim();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && parsed.collections) data = parsed;
      }
    }
  } catch (err) {
    console.warn(`[store] could not read ${abs}, starting empty (${err.message})`);
  }

  function persist() {
    const tmp = `${abs}.tmp`;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, abs);
  }

  function bucket(target, name) {
    if (!target.collections[name]) target.collections[name] = {};
    return target.collections[name];
  }

  // Serialises writes so concurrent transactions cannot interleave.
  function withLock(fn) {
    const run = queue.then(fn, fn);
    queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  return {
    mode: 'local',
    target: abs,

    async get(collection, id) {
      const doc = bucket(data, collection)[String(id)];
      return doc ? { id: String(id), ...clone(doc) } : null;
    },

    async list(collection) {
      return Object.entries(bucket(data, collection)).map(([id, doc]) => ({ id, ...clone(doc) }));
    },

    async set(collection, id, value, options = {}) {
      const docs = bucket(data, collection);
      const key = String(id);
      docs[key] = options.merge && docs[key] ? { ...docs[key], ...clone(value) } : clone(value);
      persist();
      return { id: key, ...clone(docs[key]) };
    },

    async update(collection, id, patch) {
      const docs = bucket(data, collection);
      const key = String(id);
      if (!docs[key]) throw new Error(`Document ${collection}/${key} not found`);
      docs[key] = { ...docs[key], ...clone(patch) };
      persist();
      return { id: key, ...clone(docs[key]) };
    },

    async delete(collection, id) {
      const docs = bucket(data, collection);
      const key = String(id);
      const existed = Boolean(docs[key]);
      delete docs[key];
      if (existed) persist();
      return existed;
    },

    async transaction(fn) {
      return withLock(async () => {
        const snapshot = clone(data);
        const tx = {
          async get(collection, id) {
            const doc = bucket(snapshot, collection)[String(id)];
            return doc ? { id: String(id), ...clone(doc) } : null;
          },
          set(collection, id, value) {
            bucket(snapshot, collection)[String(id)] = clone(value);
          },
          update(collection, id, patch) {
            const docs = bucket(snapshot, collection);
            const key = String(id);
            if (!docs[key]) throw new Error(`Document ${collection}/${key} not found`);
            docs[key] = { ...docs[key], ...clone(patch) };
          },
          delete(collection, id) {
            delete bucket(snapshot, collection)[String(id)];
          },
        };
        const result = await fn(tx);
        data = snapshot;
        persist();
        return result;
      });
    },

    async ping() {
      return true;
    },
  };
}

/* -------------------------------------------------------------------------- */
/*                               Firestore store                              */
/* -------------------------------------------------------------------------- */

function createFirestoreStore(db) {
  const ref = (collection, id) => db.collection(collection).doc(String(id));

  return {
    mode: 'firestore',
    target: db.databaseId ? `firestore:${db.databaseId}` : 'firestore',

    async get(collection, id) {
      const snap = await ref(collection, id).get();
      return snap.exists ? { id: snap.id, ...snap.data() } : null;
    },

    async list(collection) {
      const snap = await db.collection(collection).get();
      return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    },

    async set(collection, id, value, options = {}) {
      await ref(collection, id).set(value, { merge: Boolean(options.merge) });
      return { id: String(id), ...value };
    },

    async update(collection, id, patch) {
      await ref(collection, id).set(patch, { merge: true });
      return { id: String(id), ...patch };
    },

    async delete(collection, id) {
      await ref(collection, id).delete();
      return true;
    },

    async transaction(fn) {
      return db.runTransaction(async (t) => {
        const tx = {
          async get(collection, id) {
            const snap = await t.get(ref(collection, id));
            return snap.exists ? { id: snap.id, ...snap.data() } : null;
          },
          set(collection, id, value) {
            t.set(ref(collection, id), value);
          },
          update(collection, id, patch) {
            t.set(ref(collection, id), patch, { merge: true });
          },
          delete(collection, id) {
            t.delete(ref(collection, id));
          },
        };
        return fn(tx);
      });
    },

    async ping() {
      await db.collection('config').doc('main').get();
      return true;
    },
  };
}

/* -------------------------------------------------------------------------- */
/*                                  factory                                   */
/* -------------------------------------------------------------------------- */

/**
 * @param {{ serviceAccountPath?: string, log?: (msg: string) => void }} options
 */
async function createStore(options = {}) {
  const log = options.log || ((msg) => console.log(msg));
  const raw = String(options.serviceAccountPath || '').trim();
  const fallbackFile = process.env.LOCAL_STORE_FILE || path.join('.data', 'store.json');

  if (!raw) {
    log('[store] FIREBASE_SERVICE_ACCOUNT not set -> using local JSON store (.data/store.json)');
    return createLocalStore(fallbackFile);
  }

  let credentials = null;
  try {
    if (raw.startsWith('{')) {
      credentials = JSON.parse(raw);
    } else if (fs.existsSync(path.resolve(raw))) {
      credentials = JSON.parse(fs.readFileSync(path.resolve(raw), 'utf8'));
    } else {
      log(`[store] service account not found at "${raw}" -> using local JSON store (.data/store.json)`);
      return createLocalStore(fallbackFile);
    }
  } catch (err) {
    log(`[store] service account unreadable (${err.message}) -> using local JSON store (.data/store.json)`);
    return createLocalStore(fallbackFile);
  }

  try {
    // Required lazily so the app still boots in local mode without the SDK.
    const admin = require('firebase-admin');
    if (!admin.apps.length) {
      admin.initializeApp({
        credential: admin.credential.cert(credentials),
        projectId: credentials.project_id,
      });
    }
    const db = admin.firestore();
    db.settings({ ignoreUndefinedProperties: true });
    log(`[store] connected to Firestore project "${credentials.project_id}"`);
    const store = createFirestoreStore(db);
    // A key can be saved while the project still has the Firestore API switched off.
    // Probing once keeps the invitation running on the local JSON store instead of
    // failing every single request with "API has not been used in project".
    await store.ping();
    return store;
  } catch (err) {
    const reason = String((err && err.message) || err).slice(0, 200);
    log(`[store] Firestore unavailable (${reason}) -> using the local JSON store (.data/store.json)`);
    return createLocalStore(fallbackFile);
  }
}

module.exports = { createStore, createLocalStore, createFirestoreStore };
