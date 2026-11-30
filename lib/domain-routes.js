'use strict';

/**
 * Parent-facing custom-domain endpoints (Task 9B).
 *
 *   GET  /api/dashboard/domain
 *   POST /api/dashboard/domain/request   { domain }
 *   POST /api/dashboard/domain/verify
 *
 * A domain is only served after DNS verification *and* Super Admin activation.
 */

const {
  domainTarget,
  domainView,
  normalizeDomain,
  verifyTenantDomain,
} = require('./domains');

const nowIso = () => new Date().toISOString();
const clean = (value, max = 400) =>
  String(value === undefined || value === null ? '' : value).trim().slice(0, max);

function registerDomainRoutes(ctx) {
  const {
    app,
    baseStore,
    platform,
    HttpError,
    asyncHandler,
    requireTenantOwnership,
    invalidateTenant: invalidateTenantCache,
    logEvent,
  } = ctx;

  async function domainContext(tenant) {
    const config = await platform.get(true);
    const plan =
      (config.plans || []).find(
        (row) => row.id === clean(tenant.planId || tenant.plan, 60).toLowerCase()
      ) || null;
    return {
      config,
      plan,
      enabled: Boolean(plan && plan.customDomain),
      target: domainTarget(),
    };
  }

  function payload(context, tenant, message = '') {
    const domain = domainView(tenant);
    // Internal workflow metadata (who claimed/activated it, Super Admin notes)
    // must stay inside the control centre. The parent only needs the hostname,
    // lifecycle status, DNS record and SSL state.
    const {
      source: _source,
      requestedBy: _requestedBy,
      activatedBy: _activatedBy,
      activationMode: _activationMode,
      forceReason: _forceReason,
      notes: _notes,
      ...parentDomain
    } = domain;
    return {
      ok: true,
      enabled: context.enabled,
      plan: context.plan ? { id: context.plan.id, name: context.plan.name } : null,
      domain: parentDomain,
      dns: {
        type: 'CNAME',
        host: domain.domain || '',
        value: context.target,
        ttl: 'Auto',
      },
      statuses: ['pending', 'verified', 'failed', 'active'],
      message,
    };
  }

  app.get(
    '/api/dashboard/domain',
    requireTenantOwnership,
    asyncHandler(async (req, res) => {
      const context = await domainContext(req.tenant);
      res.setHeader('Cache-Control', 'no-store');
      res.json(payload(context, req.tenant));
    })
  );

  app.post(
    '/api/dashboard/domain/request',
    requireTenantOwnership,
    asyncHandler(async (req, res) => {
      const tenant = req.tenant;
      const context = await domainContext(tenant);
      if (!context.enabled) {
        throw new HttpError(403, 'Custom domains are not included in your current plan.');
      }
      const domain = normalizeDomain(req.body && req.body.domain);
      if (!domain) {
        throw new HttpError(
          400,
          'Enter a valid domain such as party.example.com. It must not include https:// or a path.'
        );
      }

      const rows = await baseStore.list('tenants').catch(() => []);
      const conflict = rows.find((row) => {
        if (!row || row.slug === tenant.slug) return false;
        const other = domainView(row);
        return other.domain === domain && other.status !== 'none';
      });
      if (conflict) {
        throw new HttpError(409, 'That domain is already connected to another birthday site.');
      }

      const current = domainView(tenant);
      if (current.status === 'active') {
        throw new HttpError(409, 'This domain is already live. Ask support to change it.');
      }
      if (current.domain === domain && current.status === 'pending') {
        return res.json(payload(context, tenant, 'This domain is already waiting for DNS verification.'));
      }

      const now = nowIso();
      const record = {
        domain,
        status: 'pending',
        requestedAt: now,
        requestedBy: clean(tenant.parent && (tenant.parent.email || tenant.parent.phone), 160),
        source: 'parent',
        verifiedAt: null,
        activatedAt: null,
        lastCheckedAt: null,
        lastError: '',
        verification: {
          method: 'CNAME',
          target: context.target,
          records: [],
          checkedAt: null,
          attempts: 0,
        },
        ssl: { status: 'pending', provider: 'firebase', issuedAt: null, expiresAt: null },
        updatedAt: now,
      };
      const updated = { ...tenant, customDomain: record, updatedAt: now };
      await baseStore.set('tenants', tenant.slug, updated);
      invalidateTenantCache(tenant.slug);
      if (typeof logEvent === 'function') {
        logEvent('domain', `Custom domain requested: ${domain}`, { tenant: tenant.slug });
      }
      res.status(201).json(payload(context, updated, 'Domain saved. Add the CNAME below, then verify.'));
    })
  );

  app.post(
    '/api/dashboard/domain/verify',
    requireTenantOwnership,
    asyncHandler(async (req, res) => {
      const tenant = req.tenant;
      const context = await domainContext(tenant);
      if (!context.enabled) {
        throw new HttpError(403, 'Custom domains are not included in your current plan.');
      }
      const domain = domainView(tenant);
      if (!domain.domain) throw new HttpError(404, 'Add a domain before verifying it.');

      let result;
      try {
        result = await verifyTenantDomain({ baseStore, tenant, markFailed: true });
      } catch (err) {
        throw new HttpError(Number(err.status) || 400, err.message);
      }
      invalidateTenantCache(tenant.slug);
      if (typeof logEvent === 'function') {
        logEvent('domain', `Domain verification ${result.status}: ${domain.domain}`, {
          tenant: tenant.slug,
          records: result.result.records,
          error: result.result.error,
        });
      }
      const message =
        result.status === 'verified'
          ? 'DNS verified. We are finishing the certificate and will email you when it is live.'
          : `DNS check failed. ${result.result.error || 'Check the CNAME and try again.'}`;
      res.json({
        ...payload(context, result.tenant, message),
        verified: Boolean(result.result.verified),
        emailStatus: result.emailStatus,
      });
    })
  );
}

module.exports = { registerDomainRoutes };
