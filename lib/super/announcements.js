'use strict';

/**
 * Public banners, pop-ups, notifications and the header ticker.
 *
 * One platform document (`config/announcements`) holds every notice. An item is
 * either global or targeted at one site; the public reader returns global items
 * plus the matching site's items, filtered by enabled state and schedule.
 *
 * `GET /api/announcements` is deliberately public: the landing page and every
 * invitation need it before a guest has a session. It can only read copy and a
 * safe CTA link, never tenant data.
 */

const crypto = require('crypto');
const express = require('express');

const COLLECTION = 'config';
const DOC_ID = 'announcements';
const KINDS = ['banner', 'ticker', 'popup', 'notification'];
const STYLES = ['info', 'success', 'warning', 'promo'];

const nowIso = () => new Date().toISOString();
const clean = (value, max = 500) =>
  String(value === undefined || value === null ? '' : value).trim().slice(0, max);
const cleanSlug = (value) =>
  clean(value, 80)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
const asBool = (value, fallback = true) => {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'string') return ['1', 'true', 'on', 'yes', 'enabled'].includes(value.toLowerCase());
  return Boolean(value);
};
const asInt = (value, fallback = 0) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
};
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function safeHref(value, HttpError) {
  const href = clean(value, 500);
  if (!href) return '';
  if (href.startsWith('//') || !/^(https?:\/\/|\/|mailto:|tel:)/i.test(href)) {
    throw new HttpError(400, 'Button links must start with https://, http://, a slash, mailto: or tel:.');
  }
  return href;
}

function dateOrNull(value, HttpError, label) {
  const raw = clean(value, 60);
  if (!raw) return null;
  const time = Date.parse(raw);
  if (!Number.isFinite(time)) throw new HttpError(400, `${label} is not a valid date and time.`);
  return new Date(time).toISOString();
}

function normalizeAnnouncement(raw, HttpError) {
  const row = raw && typeof raw === 'object' ? raw : {};
  const kind = KINDS.includes(String(row.kind || row.type || '').toLowerCase())
    ? String(row.kind || row.type).toLowerCase()
    : 'banner';
  const scope = String(row.scope || '').toLowerCase() === 'site' ? 'site' : 'global';
  const tenant = scope === 'site' ? cleanSlug(row.tenant || row.site) : '';
  if (scope === 'site' && !tenant) throw new HttpError(400, 'Choose the site this notice belongs to.');
  const title = clean(row.title, 120);
  const message = clean(row.message || row.body || row.text, 1000);
  if (!title && !message) throw new HttpError(400, 'Add a title or a message for this notice.');
  const startsAt = dateOrNull(row.startsAt || row.startAt, HttpError, 'The start date');
  const endsAt = dateOrNull(row.endsAt || row.endAt, HttpError, 'The end date');
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
    throw new HttpError(400, 'The end date must be after the start date.');
  }
  const style = STYLES.includes(String(row.style || '').toLowerCase())
    ? String(row.style).toLowerCase()
    : 'info';
  return {
    id: clean(row.id, 60) || `ann_${crypto.randomBytes(6).toString('hex')}`,
    kind,
    scope,
    tenant,
    title,
    message,
    style,
    ctaLabel: clean(row.ctaLabel, 40),
    ctaHref: safeHref(row.ctaHref, HttpError),
    enabled: asBool(row.enabled, true),
    dismissible: asBool(row.dismissible, true),
    order: clamp(asInt(row.order, 100), 0, 999),
    startsAt,
    endsAt,
    createdAt: row.createdAt || nowIso(),
    updatedAt: row.updatedAt || nowIso(),
  };
}

function normalizeDoc(raw, HttpError) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const source = Array.isArray(doc.items) ? doc.items : [];
  const items = source
    .map((row) => {
      try {
        return normalizeAnnouncement(row, HttpError);
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));
  return {
    items,
    updatedAt: doc.updatedAt || null,
    updatedBy: clean(doc.updatedBy, 160),
  };
}

function isActive(item, now = Date.now()) {
  if (!item || item.enabled === false) return false;
  if (item.startsAt && Date.parse(item.startsAt) > now) return false;
  if (item.endsAt && Date.parse(item.endsAt) < now) return false;
  return true;
}

function publicView(item) {
  return {
    id: item.id,
    kind: item.kind,
    scope: item.scope,
    tenant: item.tenant,
    title: item.title,
    message: item.message,
    style: item.style,
    ctaLabel: item.ctaLabel,
    ctaHref: item.ctaHref,
    dismissible: item.dismissible,
    startsAt: item.startsAt,
    endsAt: item.endsAt,
    updatedAt: item.updatedAt,
  };
}

async function siteOptions(baseStore) {
  const rows = await baseStore.list('tenants').catch(() => []);
  return rows
    .map((tenant) => {
      const slug = cleanSlug(tenant && tenant.slug);
      const name =
        slug === 'default'
          ? 'Little Munchkins (reference site)'
          : clean((tenant && (tenant.childName || (tenant.child && tenant.child.name) || tenant.name)) || slug, 80) ||
            slug;
      return { slug, name };
    })
    .filter((row) => row.slug)
    .sort((a, b) => a.name.localeCompare(b.name));
}

function registerAnnouncementRoutes({ app, baseStore, HttpError, asyncHandler, audit }) {
  const router = express.Router();

  async function readDoc() {
    try {
      return normalizeDoc(await baseStore.get(COLLECTION, DOC_ID), HttpError);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      console.warn(`[announcements] could not read the notices (${err.message})`);
      return normalizeDoc(null, HttpError);
    }
  }

  async function saveDoc(req, before, items, action, targetId, meta = {}) {
    const next = normalizeDoc(
      {
        items,
        updatedAt: nowIso(),
        updatedBy: (req.superAdmin && req.superAdmin.email) || '',
      },
      HttpError
    );
    await baseStore.set(COLLECTION, DOC_ID, next);
    if (audit && typeof audit.logAudit === 'function') {
      await audit.logAudit(req, action, 'announcement', targetId, before, next, meta);
    }
    return next;
  }

  router.get(
    '/super/announcements',
    asyncHandler(async (req, res) => {
      const doc = await readDoc();
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        items: doc.items,
        tenants: await siteOptions(baseStore),
        updatedAt: doc.updatedAt,
        updatedBy: doc.updatedBy,
      });
    })
  );

  router.post(
    '/super/announcements',
    asyncHandler(async (req, res) => {
      const doc = await readDoc();
      const item = normalizeAnnouncement(
        { ...(req.body || {}), createdAt: nowIso(), updatedAt: nowIso() },
        HttpError
      );
      if (item.scope === 'site') {
        const tenant = await baseStore.get('tenants', item.tenant);
        if (!tenant) throw new HttpError(404, 'That site does not exist.');
      }
      const next = await saveDoc(req, doc, [...doc.items, item], 'announcement.create', item.id, {
        kind: item.kind,
        scope: item.scope,
        tenant: item.tenant,
      });
      res.status(201).json({ ok: true, item: next.items.find((row) => row.id === item.id), items: next.items });
    })
  );

  router.put(
    '/super/announcements/:id',
    asyncHandler(async (req, res) => {
      const doc = await readDoc();
      const id = clean(req.params.id, 60);
      const before = doc.items.find((row) => row.id === id);
      if (!before) throw new HttpError(404, 'That notice does not exist.');
      const item = normalizeAnnouncement(
        { ...before, ...(req.body || {}), id, createdAt: before.createdAt, updatedAt: nowIso() },
        HttpError
      );
      if (item.scope === 'site') {
        const tenant = await baseStore.get('tenants', item.tenant);
        if (!tenant) throw new HttpError(404, 'That site does not exist.');
      }
      const items = doc.items.map((row) => (row.id === id ? item : row));
      const next = await saveDoc(req, doc, items, 'announcement.update', id, {
        kind: item.kind,
        scope: item.scope,
        tenant: item.tenant,
        enabled: item.enabled,
      });
      res.json({ ok: true, item: next.items.find((row) => row.id === id), items: next.items });
    })
  );

  router.delete(
    '/super/announcements/:id',
    asyncHandler(async (req, res) => {
      const doc = await readDoc();
      const id = clean(req.params.id, 60);
      const before = doc.items.find((row) => row.id === id);
      if (!before) throw new HttpError(404, 'That notice does not exist.');
      const next = await saveDoc(
        req,
        doc,
        doc.items.filter((row) => row.id !== id),
        'announcement.delete',
        id,
        {}
      );
      res.json({ ok: true, deleted: id, items: next.items });
    })
  );

  router.get(
    '/announcements',
    asyncHandler(async (req, res) => {
      const doc = await readDoc();
      const requested = cleanSlug(req.query && req.query.tenant);
      let tenant = '';
      if (requested) {
        const row = await baseStore.get('tenants', requested).catch(() => null);
        if (row) tenant = requested;
      }
      const items = doc.items
        .filter((item) => isActive(item))
        .filter((item) => (item.scope === 'global' ? true : item.tenant === tenant))
        .map(publicView);
      res.setHeader('Cache-Control', 'public, max-age=30');
      res.json({ ok: true, items, updatedAt: doc.updatedAt });
    })
  );

  app.use('/api', router);
}

module.exports = { registerAnnouncementRoutes };
