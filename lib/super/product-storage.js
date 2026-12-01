'use strict';

/**
 * Super Admin: where marketplace product photos are stored.
 *
 * The route layer only validates what must be present before a provider can be
 * activated. The actual upload adapters live in lib/marketplace/storage so the
 * vendor image endpoint, the public image endpoint and this console share one
 * implementation.
 */

const express = require('express');
const productStorage = require('../marketplace/storage');

function registerProductStorageRoutes({ app, baseStore, HttpError, asyncHandler, audit }) {
  const router = express.Router();
  const actor = (req) => (req && req.superAdmin && req.superAdmin.email) || 'super-admin';

  function assertProviderReady(doc) {
    if (!doc.enabled) return;
    if (doc.provider === 'gdrive') {
      if (!doc.gdrive.folderId) throw new HttpError(400, 'Paste the Google Drive folder link or id.');
      if (!doc.gdrive.serviceAccount) throw new HttpError(400, 'Add the Google service-account JSON key.');
    }
    if (doc.provider === 'ftp') {
      if (!doc.ftp.host) throw new HttpError(400, 'Add the FTP host.');
      if (!doc.ftp.user) throw new HttpError(400, 'Add the FTP username.');
      if (!doc.ftp.password) throw new HttpError(400, 'Add the FTP password.');
      if (!doc.ftp.publicBaseUrl) {
        throw new HttpError(400, 'Add the public HTTPS base URL where uploaded FTP files can be viewed.');
      }
    }
    if (doc.provider === 'remote') {
      if (!/^https:\/\//i.test(doc.remote.uploadUrl)) {
        throw new HttpError(400, 'Add an HTTPS upload endpoint.');
      }
      // A public base URL and a {filename} placeholder are both optional: the
      // endpoint may return its own HTTPS URL in JSON, which uploadRemote()
      // uses directly. If it returns nothing, the upload error explains it.
    }
  }

  function payload(doc) {
    return { ok: true, storage: productStorage.publicStorage(doc), providers: productStorage.PROVIDERS };
  }

  router.get(
    '/super/product-storage',
    asyncHandler(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json(payload(await productStorage.readStorage(baseStore)));
    })
  );

  router.put(
    '/super/product-storage',
    asyncHandler(async (req, res) => {
      const before = await productStorage.readStorage(baseStore);
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      let next;
      try {
        next = productStorage.normalizeStorage(body.storage || body, before);
        assertProviderReady(next);
      } catch (err) {
        throw new HttpError(Number(err.status) || 400, err.message);
      }
      const saved = await productStorage.writeStorage(baseStore, next, { updatedBy: actor(req) });
      await audit.logAudit(
        req,
        'storage.product.update',
        'config',
        productStorage.DOC_ID,
        productStorage.publicStorage(before),
        productStorage.publicStorage(saved),
        { provider: saved.provider, enabled: saved.enabled }
      );
      res.json({
        ...payload(saved),
        message: saved.enabled
          ? `New product photos will be stored using ${productStorage.PROVIDER_LABELS[saved.provider]}.`
          : 'Product photo storage is switched off. Vendors cannot upload photos until it is enabled.',
      });
    })
  );

  router.post(
    '/super/product-storage/test',
    asyncHandler(async (req, res) => {
      const current = await productStorage.readStorage(baseStore);
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      let draft;
      try {
        draft = productStorage.normalizeStorage(body.storage || body, current);
      } catch (err) {
        throw new HttpError(Number(err.status) || 400, err.message);
      }
      const result = await productStorage.testStorage(draft);
      await audit.logAudit(
        req,
        'storage.product.test',
        'config',
        productStorage.DOC_ID,
        null,
        null,
        { provider: draft.provider, success: Boolean(result.success), message: String(result.message || '').slice(0, 300) }
      );
      res.json({ ok: true, result, storage: productStorage.publicStorage(draft) });
    })
  );

  app.use('/api', router);
}

module.exports = { registerProductStorageRoutes };
