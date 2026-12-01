'use strict';

/**
 * Super Admin shipping control centre.
 *
 * One `config/shipping` document is the master switch for the gift shop:
 * carrier enablement, priority, credentials, flat-rate zones and live-rate
 * routing. Every mutation is audited. Credentials are write-only: API responses
 * only return masked values and `credentialState` booleans.
 */

const express = require('express');
const shippingModel = require('../shipping/model');

function registerShippingRoutes({ app, baseStore, HttpError, asyncHandler, audit }) {
  const router = express.Router();
  const nowIso = () => new Date().toISOString();
  const actor = (req) => (req && req.superAdmin && req.superAdmin.email) || 'super-admin';

  async function readDoc() {
    try {
      return shippingModel.normalizeShipping(await baseStore.get('config', 'shipping'));
    } catch {
      return shippingModel.normalizeShipping(null);
    }
  }

  async function saveDoc(req, next, action, before, meta = {}) {
    const record = {
      ...next,
      updatedAt: nowIso(),
      updatedBy: actor(req),
    };
    await baseStore.set('config', 'shipping', record);
    await audit.logAudit(req, action, 'shipping', 'config', before, record, meta);
    return shippingModel.normalizeShipping(record);
  }

  function payload(doc) {
    return {
      ok: true,
      settings: {
        enabled: doc.enabled,
        mode: doc.mode,
        currency: doc.currency,
        defaultFee: doc.defaultFee,
        freeAbove: doc.freeAbove,
        handlingFee: doc.handlingFee,
        codEnabled: doc.codEnabled,
        codFee: doc.codFee,
        origin: doc.origin,
        zones: doc.zones,
        activeProviderId: doc.activeProviderId,
        fallbackProviderId: doc.fallbackProviderId,
        requireSelection: doc.requireSelection,
        updatedAt: doc.updatedAt,
        updatedBy: doc.updatedBy,
      },
      providers: shippingModel.PROVIDER_DEFS.map((def) =>
        shippingModel.providerView(def, doc.providers[def.id], doc)
      ),
      modes: shippingModel.MODES,
      activeProviderId: doc.activeProviderId,
    };
  }

  router.get(
    '/super/shipping',
    asyncHandler(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json(payload(await readDoc()));
    })
  );

  router.put(
    '/super/shipping',
    asyncHandler(async (req, res) => {
      const before = await readDoc();
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      if (body.mode !== undefined && !shippingModel.MODES.includes(String(body.mode).toLowerCase())) {
        throw new HttpError(400, 'Choose flat, free or live shipping.');
      }
      if (
        body.activeProviderId !== undefined &&
        !shippingModel.PROVIDER_BY_ID[String(body.activeProviderId).toLowerCase()]
      ) {
        throw new HttpError(400, 'Choose a known shipping provider.');
      }
      const current = {
        ...before,
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.mode !== undefined ? { mode: String(body.mode).toLowerCase() } : {}),
        ...(body.currency !== undefined ? { currency: body.currency } : {}),
        ...(body.defaultFee !== undefined ? { defaultFee: body.defaultFee } : {}),
        ...(body.freeAbove !== undefined ? { freeAbove: body.freeAbove } : {}),
        ...(body.handlingFee !== undefined ? { handlingFee: body.handlingFee } : {}),
        ...(body.codEnabled !== undefined ? { codEnabled: body.codEnabled } : {}),
        ...(body.codFee !== undefined ? { codFee: body.codFee } : {}),
        ...(body.requireSelection !== undefined ? { requireSelection: body.requireSelection } : {}),
        ...(body.activeProviderId !== undefined
          ? { activeProviderId: String(body.activeProviderId).toLowerCase() }
          : {}),
        ...(body.fallbackProviderId !== undefined
          ? { fallbackProviderId: String(body.fallbackProviderId).toLowerCase() }
          : {}),
        origin: { ...before.origin, ...(body.origin && typeof body.origin === 'object' ? body.origin : {}) },
        zones: body.zones !== undefined ? body.zones : before.zones,
      };
      for (const key of ['defaultFee', 'freeAbove', 'handlingFee', 'codFee']) {
        if (body[key] !== undefined && (!Number.isFinite(Number(body[key])) || Number(body[key]) < 0)) {
          throw new HttpError(400, `${key} must be a positive number.`);
        }
      }
      const next = await saveDoc(req, current, 'shipping.settings.update', before, {
        mode: current.mode,
        enabled: current.enabled,
        activeProviderId: current.activeProviderId,
      });
      res.json(payload(next));
    })
  );

  router.put(
    '/super/shipping/providers/:id',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id || '').toLowerCase();
      const def = shippingModel.PROVIDER_BY_ID[id];
      if (!def) throw new HttpError(404, 'Unknown shipping provider.');
      const before = await readDoc();
      const current = before.providers[id];
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const record = {
        ...current,
        credentials: { ...current.credentials },
        settings: { ...current.settings },
      };
      if (body.enabled !== undefined) record.enabled = Boolean(body.enabled);
      if (body.priority !== undefined) {
        const priority = Number(body.priority);
        if (!Number.isFinite(priority) || priority < 1 || priority > 99) {
          throw new HttpError(400, 'Priority must be between 1 and 99.');
        }
        record.priority = Math.trunc(priority);
      }
      const incoming = body.credentials && typeof body.credentials === 'object' ? body.credentials : {};
      for (const field of def.fields || []) {
        if (!Object.prototype.hasOwnProperty.call(incoming, field.key)) continue;
        const value = String(
          incoming[field.key] === undefined || incoming[field.key] === null ? '' : incoming[field.key]
        ).trim();
        if (!value || value.startsWith('•')) continue;
        record.credentials[field.key] = value.slice(0, 4000);
      }
      if (Array.isArray(body.clearCredentials)) {
        for (const key of body.clearCredentials) {
          if (def.fields.some((field) => field.key === key)) record.credentials[key] = '';
        }
      }
      const incomingSettings = body.settings && typeof body.settings === 'object' ? body.settings : {};
      for (const field of def.settings || []) {
        if (!Object.prototype.hasOwnProperty.call(incomingSettings, field.key)) continue;
        record.settings[field.key] = String(incomingSettings[field.key] || '').trim().slice(0, 500);
      }
      const nextRaw = {
        ...before,
        providers: { ...before.providers, [id]: record },
      };
      const next = await saveDoc(req, nextRaw, 'shipping.provider.update', before, {
        providerId: id,
        enabled: record.enabled,
        priority: record.priority,
      });
      res.json(payload(next));
    })
  );

  router.post(
    '/super/shipping/providers/:id/test',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id || '').toLowerCase();
      const def = shippingModel.PROVIDER_BY_ID[id];
      if (!def) throw new HttpError(404, 'Unknown shipping provider.');
      const before = await readDoc();
      const result = await shippingModel.testProvider(def, before.providers[id]);
      const record = {
        ...before.providers[id],
        lastTest: {
          success: Boolean(result.success),
          message: String(result.message || '').slice(0, 500),
          at: nowIso(),
          by: actor(req),
        },
      };
      const next = await saveDoc(
        req,
        { ...before, providers: { ...before.providers, [id]: record } },
        'shipping.provider.test',
        before,
        { providerId: id, success: Boolean(result.success), message: String(result.message || '').slice(0, 240) }
      );
      res.json({ ok: true, result: next.providers[id].lastTest, shipping: payload(next) });
    })
  );

  router.post(
    '/super/shipping/quote-test',
    asyncHandler(async (req, res) => {
      const doc = await readDoc();
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const quote = await shippingModel.quoteShipping(doc, {
        subtotal: body.subtotal,
        country: body.country,
        pincode: body.pincode,
        weightGrams: body.weightGrams,
        deliveryType: body.deliveryType,
      });
      res.json({ ok: true, quote });
    })
  );

  app.use('/api', router);
}

module.exports = { registerShippingRoutes };

