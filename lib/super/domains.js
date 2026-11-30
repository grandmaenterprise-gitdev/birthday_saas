'use strict';

/**
 * Super Admin custom-domain management (Task 9D).
 *
 * The parent owns the request and DNS check; this screen sees every claim and
 * performs the two privileged steps: Mark active (after certificate setup) and
 * Revoke. A Super Admin can also connect a domain to any hosted event directly,
 * which is the path used for sales-assisted setups. Every mutation is audited.
 */

const express = require('express');
const {
  domainTarget,
  domainView,
  normalizeDomain,
  notifyDomain,
  verifyTenantDomain,
} = require('../domains');

const nowIso = () => new Date().toISOString();
const clean = (value, max = 200) =>
  String(value === undefined || value === null ? '' : value).trim().slice(0, max);

function registerSuperDomainRoutes(ctx) {
  const { app, baseStore, HttpError, asyncHandler, audit, invalidateTenant } = ctx;
  const router = express.Router();
  const actorEmail = (req) =>
    clean(req && req.superAdmin && req.superAdmin.email, 120) || 'super-admin';

  async function tenantOrThrow(slugValue) {
    const slug = clean(slugValue, 80).toLowerCase();
    const row = slug ? await baseStore.get('tenants', slug) : null;
    if (!row) throw new HttpError(404, 'Tenant not found.');
    return { ...row, id: row.id || slug, slug: row.slug || slug };
  }

  function rowView(tenant) {
    const domain = domainView(tenant);
    return {
      ...domain,
      slug: tenant.slug,
      childName: clean(tenant.child && tenant.child.name, 80),
      parentName: clean(tenant.parent && tenant.parent.name, 80),
      parentEmail: clean(tenant.parent && tenant.parent.email, 160),
      planId: clean(tenant.planId, 40),
      planName: clean(tenant.planName, 80),
      tenantStatus: clean(tenant.status || 'active', 20),
      updatedAt: tenant.updatedAt || null,
    };
  }

  router.get(
    '/super/domains/options',
    asyncHandler(async (req, res) => {
      const tenants = (await baseStore.list('tenants'))
        .map(rowView)
        .sort((a, b) =>
          String(a.childName || a.parentName || a.slug).localeCompare(
            String(b.childName || b.parentName || b.slug)
          )
        );
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, target: domainTarget(), tenants });
    })
  );

  /**
   * Connect a hostname to a hosted event from the control centre. This bypasses
   * the plan entitlement on purpose: sales/support may set up a domain for an
   * event even when the parent cannot self-serve it.
   */
  router.post(
    '/super/domains',
    asyncHandler(async (req, res) => {
      const slug = clean(req.body && req.body.slug, 80).toLowerCase();
      if (!slug) throw new HttpError(400, 'Choose the hosted event to connect.');
      const tenant = await tenantOrThrow(slug);
      const domain = normalizeDomain(req.body && req.body.domain);
      if (!domain) {
        throw new HttpError(
          400,
          'Enter a valid custom domain such as test-birthday-5-birthday.com. URLs with paths, IPs, wildcards and platform hosts are not allowed.'
        );
      }

      const current = domainView(tenant);
      if (current.status === 'active') {
        if (current.domain === domain) {
          return res.json({
            ok: true,
            domain: current,
            target: domainTarget(),
            message: 'This domain is already live for that event.',
          });
        }
        throw new HttpError(
          409,
          'This event already has a live custom domain. Revoke it before connecting another.'
        );
      }
      if (current.domain === domain && ['pending', 'verified'].includes(current.status)) {
        return res.json({
          ok: true,
          domain: current,
          target: domainTarget(),
          message:
            current.status === 'verified'
              ? 'This domain is connected and verified. Mark it active when the certificate is ready.'
              : 'This domain is already connected and waiting for its DNS check.',
        });
      }

      const rows = await baseStore.list('tenants');
      const conflict = rows
        .map(rowView)
        .find((row) => row.slug !== tenant.slug && row.domain === domain);
      if (conflict) {
        throw new HttpError(
          409,
          `That domain is already connected to "${conflict.childName || conflict.slug}". Revoke it there first.`
        );
      }

      const now = nowIso();
      const record = {
        domain,
        status: 'pending',
        requestedAt: now,
        requestedBy: actorEmail(req),
        source: 'super_admin',
        notes: clean(req.body && req.body.notes, 300),
        verifiedAt: null,
        activatedAt: null,
        lastCheckedAt: null,
        lastError: '',
        verification: {
          method: 'CNAME',
          target: domainTarget(),
          records: [],
          checkedAt: null,
          attempts: 0,
        },
        ssl: { status: 'pending', provider: '', issuedAt: null, expiresAt: null },
        updatedAt: now,
      };
      const next = { ...tenant, customDomain: record, updatedAt: now };
      await baseStore.set('tenants', tenant.slug, next);
      if (typeof invalidateTenant === 'function') invalidateTenant(tenant.slug);

      const view = domainView(next);
      await audit.logAudit(req, 'domain.assign', 'tenant', tenant.slug, current, view, {
        domain,
        source: 'super_admin',
      });
      res.status(201).json({
        ok: true,
        domain: view,
        target: domainTarget(),
        dns: {
          type: 'CNAME',
          host: domain,
          value: domainTarget(),
          ttl: 'Auto',
        },
        message: `${domain} is connected to ${tenant.slug}. Add the DNS record, then press Check DNS.`,
      });
    })
  );

  router.get(
    '/super/domains',
    asyncHandler(async (req, res) => {
      const status = clean(req.query.status, 20).toLowerCase();
      const rows = (await baseStore.list('tenants'))
        .map(rowView)
        .filter((row) => row.domain)
        .sort((a, b) => String(b.requestedAt || '').localeCompare(String(a.requestedAt || '')));
      const filtered = status && status !== 'all' ? rows.filter((row) => row.status === status) : rows;
      const counts = rows.reduce(
        (acc, row) => {
          acc.all += 1;
          acc[row.status] = (acc[row.status] || 0) + 1;
          return acc;
        },
        { all: 0, pending: 0, verified: 0, failed: 0, active: 0 }
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, target: domainTarget(), domains: filtered, counts });
    })
  );

  router.post(
    '/super/domains/:slug/verify',
    asyncHandler(async (req, res) => {
      const tenant = await tenantOrThrow(req.params.slug);
      const current = domainView(tenant);
      if (!current.domain) throw new HttpError(404, 'That tenant has no custom domain.');

      let result;
      try {
        result = await verifyTenantDomain({ baseStore, tenant, markFailed: true });
      } catch (err) {
        throw new HttpError(Number(err.status) || 400, err.message);
      }
      if (typeof invalidateTenant === 'function') invalidateTenant(tenant.slug);
      await audit.logAudit(req, 'domain.verify', 'tenant', tenant.slug, current, result.record, {
        checkedBy: 'super_admin',
      });
      res.json({
        ok: true,
        verified: Boolean(result.result.verified),
        domain: result.record,
        records: result.result.records,
        error: result.result.error,
        emailStatus: result.emailStatus,
        message: result.result.verified
          ? 'DNS looks correct. Mark the domain active once the certificate is ready.'
          : `DNS check failed: ${result.result.error || 'no matching CNAME.'}`,
      });
    })
  );

  router.post(
    '/super/domains/:slug/activate',
    asyncHandler(async (req, res) => {
      const tenant = await tenantOrThrow(req.params.slug);
      const current = domainView(tenant);
      if (!current.domain) throw new HttpError(404, 'That tenant has no custom domain.');
      if (current.status === 'active') {
        return res.json({ ok: true, domain: current, message: 'This domain is already active.' });
      }
      const force =
        Boolean(req.body && (req.body.force === true || req.body.force === 'true')) &&
        current.status !== 'verified';
      const forceReason = clean(req.body && (req.body.reason || req.body.forceReason), 300);
      if (force && forceReason.length < 5) {
        throw new HttpError(
          400,
          'Enter a short reason for activating without a DNS check. It is saved in the audit log.'
        );
      }
      if (current.status !== 'verified' && !force) {
        throw new HttpError(
          409,
          'Verify the DNS record before marking the domain active, or activate it anyway after attaching the host and confirming its certificate.'
        );
      }
      const now = nowIso();
      const record = {
        ...(tenant.customDomain || {}),
        status: 'active',
        verifiedAt: force ? current.verifiedAt || null : current.verifiedAt || now,
        activatedAt: now,
        lastError: '',
        ssl: {
          status: 'active',
          provider: clean(req.body && req.body.provider, 40) || 'firebase',
          issuedAt: now,
          expiresAt: new Date(Date.now() + 365 * 86400000).toISOString(),
        },
        activatedBy: actorEmail(req),
        activationMode: force ? 'forced' : 'verified',
        forceReason: force ? forceReason : '',
        updatedAt: now,
      };
      const next = { ...tenant, customDomain: record, updatedAt: now };
      await baseStore.set('tenants', tenant.slug, next);
      if (typeof invalidateTenant === 'function') invalidateTenant(tenant.slug);
      const emailStatus = await notifyDomain(next, record, 'active');
      await audit.logAudit(req, 'domain.activate', 'tenant', tenant.slug, current, domainView(next), {
        emailStatus,
        forced: force,
        reason: force ? forceReason : '',
      });
      res.json({
        ok: true,
        domain: domainView(next),
        emailStatus,
        forced: force,
        message: force
          ? `${current.domain} is now live. It was activated without a DNS check; confirm the host and its certificate in your hosting provider.`
          : `${current.domain} is now the live custom domain.`,
      });
    })
  );

  router.post(
    '/super/domains/:slug/revoke',
    asyncHandler(async (req, res) => {
      const tenant = await tenantOrThrow(req.params.slug);
      const current = domainView(tenant);
      if (!current.domain) throw new HttpError(404, 'That tenant has no custom domain.');
      const now = nowIso();
      const record = {
        ...(tenant.customDomain || {}),
        status: 'removed',
        revokedAt: now,
        revokedBy: actorEmail(req),
        lastError: '',
        ssl: { status: 'none', provider: '', issuedAt: null, expiresAt: null },
        updatedAt: now,
      };
      const next = { ...tenant, customDomain: record, updatedAt: now };
      await baseStore.set('tenants', tenant.slug, next);
      if (typeof invalidateTenant === 'function') invalidateTenant(tenant.slug);
      const emailStatus = await notifyDomain(next, record, 'removed');
      await audit.logAudit(req, 'domain.revoke', 'tenant', tenant.slug, current, domainView(next), {
        reason: clean(req.body && req.body.reason, 300),
        emailStatus,
      });
      res.json({
        ok: true,
        domain: domainView(next),
        emailStatus,
        message: `${current.domain} was removed. The hostname is free to claim again.`,
      });
    })
  );

  app.use('/api', router);
  return router;
}

module.exports = { registerSuperDomainRoutes };

