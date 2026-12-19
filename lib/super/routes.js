'use strict';

/**
 * Super-admin API.
 *
 * All routes in this module live under /api/super. server.js installs a single
 * requireSuperAdmin gate in front of everything except auth/login and
 * auth/logout, so a route added here can never accidentally ship unprotected.
 */

const crypto = require('crypto');
const express = require('express');

const { SUPER_COOKIE } = require('./session-cookie');

const SUPER_TOKEN_TTL = 12 * 60 * 60; // 12 hours
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;

const clean = (value, max = 400) =>
  String(value === undefined || value === null ? '' : value)
    .trim()
    .slice(0, max);

function constantEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function registerSuperRoutes({
  baseStore,
  HttpError,
  asyncHandler,
  auth,
  audit,
  superEmail,
  superPassword,
  verifyAdminPassword,
  rateTelemetry,
  platform,
  marketplaceModel,
  invalidateTenantCache,
  createImpersonationToken,
  paymentProviderFor,
  retrySubscriptionOrder,
  reversePartnerCommission,
}) {
  const router = express.Router();
  const { signToken, verifyToken, parseCookieHeader } = auth;
  const failures = new Map();

  const cookieOptions = (req) => ({
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure || process.env.NODE_ENV === 'production',
    maxAge: SUPER_TOKEN_TTL * 1000,
    path: '/',
  });

  function clientKey(req) {
    return String(req.ip || req.socket?.remoteAddress || 'unknown');
  }

  function failureState(req) {
    const key = clientKey(req);
    const state = failures.get(key) || { count: 0, firstAt: Date.now() };
    if (Date.now() - state.firstAt > LOGIN_WINDOW_MS) return { key, state: { count: 0, firstAt: Date.now() } };
    return { key, state };
  }

  function recordFailure(req) {
    const { key, state } = failureState(req);
    state.count += 1;
    if (state.count === 1) state.firstAt = Date.now();
    failures.set(key, state);
    if (failures.size > 2000) {
      const cutoff = Date.now() - LOGIN_WINDOW_MS;
      for (const [entry, value] of failures) if (value.firstAt < cutoff) failures.delete(entry);
    }
    return state.count;
  }

  function clearFailures(req) {
    failures.delete(clientKey(req));
  }

  /* ----------------------------- shared helpers ---------------------------- */

  const COLLECTIONS = {
    tenants: 'tenants',
    payments: 'payments',
    audit: 'auditLogs',
    vendorApplications: 'vendorApplications',
    vendors: 'vendors',
    products: 'products',
    marketplaceOrders: 'marketplaceOrders',
    marketplaceLedger: 'commissionLedger',
    vendorPayouts: 'payoutRequests',
    partnerApplications: 'partnerApplications',
    partners: 'partners',
    referrals: 'referrals',
    partnerCommissions: 'partnerCommissions',
    partnerPayouts: 'partnerPayouts',
    support: 'supportTickets',
  };

  const DATA_CACHE = new Map();
  const DATA_CACHE_TTL = 60 * 1000;

  function asInt(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.trunc(n) : fallback;
  }

  function money(value) {
    const n = Number(value);
    return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function tenantLiveStatus(tenant) {
    if (!tenant) return 'missing';
    const status = String(tenant.status || 'active').toLowerCase();
    if (status !== 'active') return status;
    if (tenant.expiryDate && new Date(tenant.expiryDate).getTime() < Date.now()) return 'expired';
    return 'active';
  }

  /** Collections are namespaced by lib/tenancy.js. Super Admin reads the raw store. */
  function tenantCollection(name, slug) {
    if (!slug || slug === 'default') return name;
    return `${name}__${slug}`;
  }

  async function listTenantCollection(name, slug) {
    try {
      return await baseStore.list(tenantCollection(name, slug));
    } catch {
      return [];
    }
  }

  async function memo(key, loader, ttlMs = DATA_CACHE_TTL) {
    const hit = DATA_CACHE.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value;
    const value = await loader();
    DATA_CACHE.set(key, { value, expiresAt: Date.now() + ttlMs });
    return value;
  }

  function invalidateData(prefix = '') {
    for (const key of DATA_CACHE.keys()) if (!prefix || key.startsWith(prefix)) DATA_CACHE.delete(key);
  }

  function paginate(rows, query, defaultLimit = 25) {
    const page = Math.max(1, asInt(query.page, 1));
    const limit = clamp(asInt(query.limit, defaultLimit), 1, 100);
    const total = rows.length;
    const pages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, pages);
    const start = (safePage - 1) * limit;
    return {
      rows: rows.slice(start, start + limit),
      pagination: { page: safePage, limit, total, pages, hasNext: safePage < pages, hasPrev: safePage > 1 },
    };
  }

  function dateValue(value) {
    const time = new Date(value || 0).getTime();
    return Number.isFinite(time) ? time : 0;
  }

  function rangeFrom(query, defaultDays = 30) {
    const rawFrom = clean(query.from, 40);
    const rawTo = clean(query.to, 40);
    const from = rawFrom ? new Date(rawFrom) : new Date(Date.now() - defaultDays * 24 * 60 * 60 * 1000);
    const to = rawTo ? new Date(rawTo) : new Date();
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      throw new HttpError(400, 'Use valid from/to dates (YYYY-MM-DD).');
    }
    if (!rawTo) to.setHours(23, 59, 59, 999);
    return { from, to, fromIso: from.toISOString(), toIso: to.toISOString() };
  }

  function inRange(value, range) {
    const time = dateValue(value);
    return time >= range.from.getTime() && time <= range.to.getTime();
  }

  function csvCell(value) {
    const text = String(value === undefined || value === null ? '' : value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function toCsv(rows) {
    return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
  }

  function planLabel(tenant, platformConfig) {
    const planId = String(tenant.planId || 'legacy');
    const plan =
      (platformConfig?.plans || []).find((row) => row.id === planId) ||
      (tenant.plan && tenant.plan.name ? tenant.plan : null);
    return { id: planId, name: plan?.name || tenant.planName || planId, price: money(plan?.price || tenant.planPrice || 0) };
  }

  async function tenantOrThrow(id) {
    const slug = clean(id, 63).toLowerCase();
    const tenant = slug ? await baseStore.get(COLLECTIONS.tenants, slug) : null;
    if (!tenant) throw new HttpError(404, 'Tenant not found.');
    return { ...tenant, id: tenant.id || slug, slug: tenant.slug || slug };
  }

  async function guestCountFor(slug) {
    const rows = await listTenantCollection('allowedUsers', slug);
    return rows.length;
  }

  async function readAll() {
    const names = [
      'tenants',
      'payments',
      'vendorApplications',
      'vendors',
      'products',
      'marketplaceOrders',
      'commissionLedger',
      'payoutRequests',
      'partnerApplications',
      'partners',
      'referrals',
      'partnerCommissions',
      'partnerPayouts',
      'supportTickets',
    ];
    const values = await Promise.all(names.map((name) => baseStore.list(name).catch(() => [])));
    return Object.fromEntries(names.map((name, index) => [name, values[index]]));
  }

  function subscriptionPaid(row) {
    return ['paid', 'provisioned'].includes(String(row.status || '').toLowerCase()) || row.provisioned === true;
  }

  function saveCacheHeaders(res) {
    res.setHeader('Cache-Control', 'private, max-age=60');
  }


  router.get('/super/auth/me', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      admin: {
        email: req.superAdmin?.email || superEmail,
        role: 'super_admin',
        legacy: Boolean(req.superAdmin?.legacy),
      },
      expiresIn: SUPER_TOKEN_TTL,
    });
  });

  router.post(
    '/super/auth/login',
    asyncHandler(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const { state } = failureState(req);
      if (state.count >= LOGIN_MAX_FAILURES) {
        throw new HttpError(429, 'Too many sign-in attempts. Please try again in 15 minutes.');
      }

      if (!superPassword) {
        throw new HttpError(503, 'Super-admin sign-in is not configured. Set SUPER_ADMIN_PASSWORD.');
      }
      const email = clean(req.body && req.body.email, 200).toLowerCase();
      const password = String((req.body && req.body.password) || '');
      const ok = email === superEmail && Boolean(password) && constantEqual(password, superPassword);

      if (!ok) {
        recordFailure(req);
        await audit.logAudit(
          req,
          'auth.login_failed',
          'super_session',
          email || '(blank)',
          null,
          null,
          { success: false, ip: req.ip }
        );
        if (rateTelemetry) rateTelemetry.violation(req.ip, '/api/super/auth/login', 'login_failure');
        throw new HttpError(401, 'Invalid email or password.');
      }

      clearFailures(req);
      const token = signToken({ role: 'super', sub: superEmail, email: superEmail }, SUPER_TOKEN_TTL);
      res.cookie(SUPER_COOKIE, token, cookieOptions(req));
      req.superAdmin = { email: superEmail, legacy: false };
      await audit.logAudit(req, 'auth.login', 'super_session', superEmail, null, null, { success: true });
      res.json({ ok: true, admin: { email: superEmail, role: 'super_admin' }, expiresIn: SUPER_TOKEN_TTL });
    })
  );

  router.post(
    '/super/auth/logout',
    asyncHandler(async (req, res) => {
      const token = parseCookieHeader(req.headers.cookie)[SUPER_COOKIE] || '';
      const payload = verifyToken(token);
      if (payload && payload.role === 'super') {
        req.superAdmin = { email: payload.email || superEmail, legacy: false };
        await audit.logAudit(req, 'auth.logout', 'super_session', req.superAdmin.email);
      }
      const options = cookieOptions(req);
      delete options.maxAge;
      res.clearCookie(SUPER_COOKIE, options);
      res.json({ ok: true });
    })
  );

  /* ------------------------------- dashboard ------------------------------- */

  router.get(
    '/super/dashboard/stats',
    asyncHandler(async (req, res) => {
      saveCacheHeaders(res);
      const payload = await memo('dashboard:stats', async () => {
        const data = await readAll();
        const platformConfig = await platform.get();
        const now = new Date();
        const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
        const statuses = { active: 0, expired: 0, suspended: 0, deleted: 0, other: 0 };
        const activeSites = data.tenants.filter(
          (tenant) => tenantLiveStatus(tenant) === 'active' && tenant.published !== false
        ).length;
        for (const tenant of data.tenants) {
          const status = tenantLiveStatus(tenant);
          if (Object.prototype.hasOwnProperty.call(statuses, status)) statuses[status] += 1;
          else statuses.other += 1;
        }
        const guestCounts = await Promise.all(
          data.tenants.map((tenant) => guestCountFor(tenant.slug || tenant.id))
        );
        const totalGuests = guestCounts.reduce((sum, count) => sum + count, 0);
        const paid = data.payments.filter(subscriptionPaid);
        const revenueMonth = money(
          paid
            .filter((row) => dateValue(row.paidAt || row.updatedAt || row.createdAt) >= monthStart)
            .reduce((sum, row) => sum + money(row.amount), 0)
        );
        const revenueTotal = money(paid.reduce((sum, row) => sum + money(row.amount), 0));
        const pendingApps =
          data.vendorApplications.filter((row) => ['submitted', 'under_review'].includes(row.status)).length +
          data.partnerApplications.filter((row) => ['submitted', 'under_review'].includes(row.status)).length;
        const pendingProducts = data.products.filter((row) => row.status === 'pending_moderation').length;
        const pendingPayouts =
          data.payoutRequests.filter((row) => ['requested', 'approved'].includes(row.status)).length +
          data.partnerPayouts.filter((row) => ['requested', 'approved'].includes(row.status)).length;
        const expiring = data.tenants.filter((tenant) => {
          const days = Math.ceil((dateValue(tenant.expiryDate) - Date.now()) / 86400000);
          return tenant.expiryDate && days >= 0 && days <= 7;
        }).length;
        const newTickets = data.supportTickets.filter((row) => (row.status || 'new') === 'new').length;
        return {
          tenants: { total: data.tenants.length, ...statuses },
          revenueThisMonth: revenueMonth,
          revenueTotal,
          activeSites,
          totalGuests,
          plans: platformConfig.plans.length,
          pendingActions: pendingApps + pendingProducts + pendingPayouts + expiring + newTickets,
          pending: {
            applications: pendingApps,
            products: pendingProducts,
            payouts: pendingPayouts,
            expiring,
            tickets: newTickets,
          },
          store: baseStore.mode,
          generatedAt: nowIso(),
        };
      });
      res.json({ ok: true, stats: payload });
    })
  );

  router.get(
    '/super/dashboard/charts',
    asyncHandler(async (req, res) => {
      saveCacheHeaders(res);
      const payload = await memo('dashboard:charts', async () => {
        const data = await readAll();
        const days = [];
        for (let index = 29; index >= 0; index -= 1) {
          const day = new Date();
          day.setHours(0, 0, 0, 0);
          day.setDate(day.getDate() - index);
          days.push(day);
        }
        const keyOf = (value) => {
          const date = new Date(value || 0);
          return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
        };
        const revenueByDay = Object.fromEntries(days.map((day) => [day.toISOString().slice(0, 10), 0]));
        const tenantsByDay = Object.fromEntries(days.map((day) => [day.toISOString().slice(0, 10), 0]));
        for (const payment of data.payments.filter(subscriptionPaid)) {
          const key = keyOf(payment.paidAt || payment.updatedAt || payment.createdAt);
          if (key in revenueByDay) revenueByDay[key] += money(payment.amount);
        }
        for (const tenant of data.tenants) {
          const key = keyOf(tenant.createdAt);
          if (key in tenantsByDay) tenantsByDay[key] += 1;
        }
        const labels = days.map((day) =>
          day.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })
        );
        const paid = data.payments.filter(subscriptionPaid);
        const vendorCommission = money(
          data.commissionLedger
            .filter((row) => row.type === 'sale' && row.status !== 'reversed')
            .reduce((sum, row) => sum + money(row.commission), 0)
        );
        const directSales = money(
          paid.filter((row) => !row.referralId && !row.partnerId).reduce((sum, row) => sum + money(row.amount), 0)
        );
        const partnerSales = money(
          paid.filter((row) => row.referralId || row.partnerId).reduce((sum, row) => sum + money(row.amount), 0)
        );
        return {
          revenue: { labels, values: days.map((day) => money(revenueByDay[day.toISOString().slice(0, 10)])) },
          tenants: { labels, values: days.map((day) => tenantsByDay[day.toISOString().slice(0, 10)]) },
          breakdown: [
            { label: 'Direct subscriptions', value: directSales, colour: '#e9407b' },
            { label: 'Partner referrals', value: partnerSales, colour: '#7a5af8' },
            { label: 'Vendor commission', value: vendorCommission, colour: '#0b6b6a' },
          ],
          generatedAt: nowIso(),
        };
      });
      res.json({ ok: true, charts: payload });
    })
  );

  router.get(
    '/super/dashboard/alerts',
    asyncHandler(async (req, res) => {
      saveCacheHeaders(res);
      const payload = await memo('dashboard:alerts', async () => {
        const data = await readAll();
        const now = Date.now();
        const expiring = data.tenants
          .filter((tenant) => tenant.expiryDate && tenantLiveStatus(tenant) === 'active')
          .map((tenant) => ({
            id: tenant.slug || tenant.id,
            slug: tenant.slug || tenant.id,
            parentName: tenant.parentName || (tenant.parent && tenant.parent.name) || 'â€”',
            childName: tenant.childName || (tenant.child && tenant.child.name) || 'â€”',
            expiryDate: tenant.expiryDate,
            daysLeft: Math.ceil((dateValue(tenant.expiryDate) - now) / 86400000),
          }))
          .filter((row) => row.daysLeft >= 0 && row.daysLeft <= 7)
          .sort((a, b) => a.daysLeft - b.daysLeft);

        const failedWebhooks = data.payments
          .filter((row) => {
            const recent =
              now - dateValue(row.lastWebhookAt || row.updatedAt || row.createdAt) < 24 * 3600 * 1000;
            const badStatus = row.lastWebhookStatus && !/paid/i.test(row.lastWebhookStatus);
            return recent && (String(row.status) === 'failed' || (badStatus && !subscriptionPaid(row)));
          })
          .slice(0, 20)
          .map((row) => ({
            orderId: row.id,
            tenant: row.slug || row.tenantSlug || 'â€”',
            status: row.lastWebhookStatus || row.status,
            at: row.lastWebhookAt || row.updatedAt || row.createdAt,
          }));

        const pending = {
          vendorApplications: data.vendorApplications.filter((row) =>
            ['submitted', 'under_review'].includes(row.status)
          ),
          partnerApplications: data.partnerApplications.filter((row) =>
            ['submitted', 'under_review'].includes(row.status)
          ),
          products: data.products.filter((row) => row.status === 'pending_moderation'),
          vendorPayouts: data.payoutRequests.filter((row) => ['requested', 'approved'].includes(row.status)),
          partnerPayouts: data.partnerPayouts.filter((row) => ['requested', 'approved'].includes(row.status)),
          tickets: data.supportTickets.filter((row) => (row.status || 'new') === 'new'),
        };
        const violations = (rateTelemetry?.getViolations?.() || []).filter(
          (row) => now - dateValue(row.at) < 24 * 3600 * 1000
        );
        return {
          expiring,
          failedWebhooks,
          pending: {
            vendorApplications: pending.vendorApplications.length,
            partnerApplications: pending.partnerApplications.length,
            products: pending.products.length,
            vendorPayouts: pending.vendorPayouts.length,
            partnerPayouts: pending.partnerPayouts.length,
            tickets: pending.tickets.length,
          },
          violations: violations.slice(0, 20),
          generatedAt: nowIso(),
        };
      });
      res.json({ ok: true, alerts: payload });
    })
  );

  router.get(
    '/super/dashboard/activity',
    asyncHandler(async (req, res) => {
      saveCacheHeaders(res);
      const rows = await memo('dashboard:activity', async () => {
        const logs = await baseStore.list(COLLECTIONS.audit).catch(() => []);
        return logs
          .sort((a, b) => dateValue(b.at) - dateValue(a.at))
          .slice(0, 20)
          .map((row) => ({
            id: row.id,
            actor: row.actor,
            action: row.action,
            targetType: row.targetType,
            targetId: row.targetId,
            at: row.at,
            metadata: row.metadata || null,
          }));
      });
      res.json({ ok: true, activity: rows });
    })
  );

  /* -------------------------------- tenants -------------------------------- */

  async function buildTenantRows() {
    const [tenants, payments, platformConfig] = await Promise.all([
      baseStore.list(COLLECTIONS.tenants).catch(() => []),
      baseStore.list(COLLECTIONS.payments).catch(() => []),
      platform.get(),
    ]);
    return Promise.all(
      tenants.map(async (tenant) => {
        const slug = tenant.slug || tenant.id;
        const plan = planLabel(tenant, platformConfig);
        const guests = await guestCountFor(slug);
        const limit = asInt(tenant.limits?.guests || plan.maxGuests || tenant.maxGuests, 0) || null;
        const revenue = money(
          payments
            .filter(
              (row) =>
                subscriptionPaid(row) &&
                (row.slug === slug || row.tenantSlug === slug || row.tenantId === slug)
            )
            .reduce((sum, row) => sum + money(row.amount), 0)
        );
        return {
          id: slug,
          slug,
          parentName: tenant.parentName || tenant.parent?.name || 'â€”',
          parentPhone: tenant.parentPhone || tenant.parent?.phone || '',
          childName: tenant.childName || tenant.child?.name || 'â€”',
          planId: plan.id,
          planName: plan.name,
          planPrice: plan.price,
          status: tenantLiveStatus(tenant),
          published: tenant.published !== false,
          guestsUsed: guests.length,
          guestLimit: limit,
          expiryDate: tenant.expiryDate || null,
          daysLeft: tenant.expiryDate
            ? Math.ceil((dateValue(tenant.expiryDate) - Date.now()) / 86400000)
            : null,
          revenue,
          createdAt: tenant.createdAt || null,
          lastActivity: tenant.lastActivityAt || tenant.updatedAt || tenant.createdAt || null,
          theme: tenant.theme || tenant.themeId || '',
        };
      })
    );
  }

  function filterTenantRows(rows, query) {
    const q = clean(query.q, 120).toLowerCase();
    const status = clean(query.status, 40).toLowerCase();
    const planId = clean(query.plan, 60).toLowerCase();
    let next = rows;
    if (q) {
      next = next.filter((row) =>
        [row.slug, row.parentName, row.parentPhone, row.childName, row.planName]
          .join(' ')
          .toLowerCase()
          .includes(q)
      );
    }
    if (status) next = next.filter((row) => row.status === status);
    if (planId) next = next.filter((row) => row.planId === planId);
    const sort = clean(query.sort, 30) || 'newest';
    return [...next].sort((a, b) => {
      if (sort === 'expiry') return dateValue(a.expiryDate) - dateValue(b.expiryDate);
      if (sort === 'revenue') return b.revenue - a.revenue;
      if (sort === 'oldest') return dateValue(a.createdAt) - dateValue(b.createdAt);
      return dateValue(b.createdAt) - dateValue(a.createdAt);
    });
  }

  router.get(
    '/super/tenants',
    asyncHandler(async (req, res) => {
      const rows = filterTenantRows(await buildTenantRows(), req.query || {});
      const { rows: pageRows, pagination } = paginate(rows, req.query || {});
      const tenants = await baseStore.list(COLLECTIONS.tenants).catch(() => []);
      const plans = (await platform.get()).plans.map((plan) => ({ id: plan.id, name: plan.name }));
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        tenants: pageRows,
        pagination,
        plans,
        counts: {
          total: tenants.length,
          active: rows.filter((row) => row.status === 'active').length,
          expired: rows.filter((row) => row.status === 'expired').length,
          suspended: rows.filter((row) => row.status === 'suspended').length,
        },
      });
    })
  );

  router.get(
    '/super/tenants/export.csv',
    asyncHandler(async (req, res) => {
      const rows = filterTenantRows(await buildTenantRows(), req.query || {});
      const header = [
        'slug',
        'parent',
        'phone',
        'child',
        'plan',
        'status',
        'guests_used',
        'guest_limit',
        'expiry',
        'revenue_inr',
        'created_at',
      ];
      const csv = toCsv([
        header,
        ...rows.map((row) => [
          row.slug,
          row.parentName,
          row.parentPhone,
          row.childName,
          row.planName,
          row.status,
          row.guestsUsed,
          row.guestLimit || '',
          row.expiryDate || '',
          row.revenue,
          row.createdAt || '',
        ]),
      ]);
      await audit.logAudit(req, 'tenants.export', 'tenant', 'all', null, null, { rows: rows.length });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="tenants-${new Date().toISOString().slice(0, 10)}.csv"`
      );
      res.send(csv);
    })
  );

  router.get(
    '/super/tenants/:id',
    asyncHandler(async (req, res) => {
      const tenant = await tenantOrThrow(req.params.id);
      const platformConfig = await platform.get();
      const slug = tenant.slug;
      const [guests, rsvps, media, payments, gifts, auditRows] = await Promise.all([
        listTenantCollection('allowedUsers', slug),
        listTenantCollection('rsvps', slug),
        listTenantCollection('media', slug),
        baseStore.list(COLLECTIONS.payments).catch(() => []),
        listTenantCollection('gifts', slug),
        baseStore.list(COLLECTIONS.audit).catch(() => []),
      ]);
      const plan = planLabel(tenant, platformConfig);
      const paymentRows = payments
        .filter((row) => row.slug === slug || row.tenantSlug === slug || row.tenantId === slug)
        .sort((a, b) => dateValue(b.createdAt) - dateValue(a.createdAt));
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        tenant: {
          ...tenant,
          id: slug,
          slug,
          status: tenantLiveStatus(tenant),
          planName: plan.name,
          planPrice: plan.price,
          guestsUsed: guests.length,
          guestLimit: asInt(tenant.limits?.guests || plan.maxGuests, 0) || null,
          daysLeft: tenant.expiryDate
            ? Math.ceil((dateValue(tenant.expiryDate) - Date.now()) / 86400000)
            : null,
        },
        counts: {
          guests: guests.length,
          rsvps: rsvps.length,
          media: media.length,
          gifts: gifts.length,
          payments: paymentRows.length,
        },
        payments: paymentRows.slice(0, 10).map((row) => ({
          orderId: row.id,
          amount: money(row.amount),
          status: row.status,
          planName: row.plan?.name || row.planId || 'â€”',
          createdAt: row.createdAt,
          paidAt: row.paidAt || null,
        })),
        activity: auditRows
          .filter((row) => row.targetId === slug || row.targetId === tenant.id)
          .sort((a, b) => dateValue(b.at) - dateValue(a.at))
          .slice(0, 12),
        planOptions: platformConfig.plans.map((row) => ({ id: row.id, name: row.name, price: row.price })),
      });
    })
  );

  router.put(
    '/super/tenants/:id/extend',
    asyncHandler(async (req, res) => {
      const tenant = await tenantOrThrow(req.params.id);
      const days = clamp(asInt(req.body?.days, 30), 1, 3650);
      const base = Math.max(Date.now(), dateValue(tenant.expiryDate));
      const expiryDate = new Date(base + days * 86400000).toISOString();
      const updated = await baseStore.update(COLLECTIONS.tenants, tenant.slug, {
        expiryDate,
        updatedAt: nowIso(),
        extendedAt: nowIso(),
        extendedBy: req.superAdmin?.email || 'super-admin',
      });
      invalidateTenantCache(tenant.slug);
      invalidateData('dashboard:');
      await audit.logAudit(
        req,
        'tenant.extend',
        'tenant',
        tenant.slug,
        { expiryDate: tenant.expiryDate || null },
        { expiryDate, days },
        { days, message: `Extended by ${days} days` }
      );
      res.json({
        ok: true,
        tenant: { ...updated, id: tenant.slug, slug: tenant.slug },
        message: `Expiry extended by ${days} days.`,
      });
    })
  );

  router.put(
    '/super/tenants/:id/plan',
    asyncHandler(async (req, res) => {
      const tenant = await tenantOrThrow(req.params.id);
      const planId = clean(req.body?.planId, 60).toLowerCase();
      const platformConfig = await platform.get(true);
      const plan = platformConfig.plans.find((row) => row.id === planId);
      if (!plan) throw new HttpError(400, 'Choose a plan from the current catalogue.');
      const patch = {
        planId: plan.id,
        planName: plan.name,
        planPrice: plan.price,
        planCurrency: plan.currency || 'INR',
        limits: { ...(tenant.limits || {}), guests: plan.maxGuests || null },
        updatedAt: nowIso(),
      };
      if (req.body?.extendExpiry) {
        patch.expiryDate = new Date(Date.now() + asInt(plan.durationDays, 30) * 86400000).toISOString();
      }
      const updated = await baseStore.update(COLLECTIONS.tenants, tenant.slug, patch);
      invalidateTenantCache(tenant.slug);
      invalidateData('dashboard:');
      await audit.logAudit(
        req,
        'tenant.plan_change',
        'tenant',
        tenant.slug,
        { planId: tenant.planId, limits: tenant.limits || null },
        { planId: plan.id, limits: patch.limits, expiryDate: patch.expiryDate || tenant.expiryDate || null }
      );
      res.json({
        ok: true,
        tenant: { ...updated, id: tenant.slug, slug: tenant.slug },
        message: `Plan changed to ${plan.name}.`,
      });
    })
  );

  router.put(
    '/super/tenants/:id/suspend',
    asyncHandler(async (req, res) => {
      const tenant = await tenantOrThrow(req.params.id);
      if (tenant.slug === 'default') throw new HttpError(400, 'The legacy /default site cannot be suspended.');
      const updated = await baseStore.update(COLLECTIONS.tenants, tenant.slug, {
        status: 'suspended',
        suspendedAt: nowIso(),
        suspendedBy: req.superAdmin?.email || 'super-admin',
        updatedAt: nowIso(),
      });
      invalidateTenantCache(tenant.slug);
      invalidateData('dashboard:');
      await audit.logAudit(
        req,
        'tenant.suspend',
        'tenant',
        tenant.slug,
        { status: tenant.status || 'active' },
        { status: 'suspended' },
        { reason: clean(req.body?.reason, 300) || null }
      );
      res.json({
        ok: true,
        tenant: { ...updated, id: tenant.slug, slug: tenant.slug },
        message: 'Tenant suspended. Public traffic now receives 503.',
      });
    })
  );

  router.put(
    '/super/tenants/:id/unsuspend',
    asyncHandler(async (req, res) => {
      const tenant = await tenantOrThrow(req.params.id);
      const updated = await baseStore.update(COLLECTIONS.tenants, tenant.slug, {
        status: 'active',
        unsuspendedAt: nowIso(),
        updatedAt: nowIso(),
      });
      invalidateTenantCache(tenant.slug);
      invalidateData('dashboard:');
      await audit.logAudit(
        req,
        'tenant.unsuspend',
        'tenant',
        tenant.slug,
        { status: tenant.status },
        { status: 'active' }
      );
      res.json({
        ok: true,
        tenant: { ...updated, id: tenant.slug, slug: tenant.slug },
        message: 'Tenant is active again.',
      });
    })
  );

  router.delete(
    '/super/tenants/:id',
    asyncHandler(async (req, res) => {
      const tenant = await tenantOrThrow(req.params.id);
      if (tenant.slug === 'default') throw new HttpError(400, 'The legacy /default site cannot be deleted.');
      const updated = await baseStore.update(COLLECTIONS.tenants, tenant.slug, {
        status: 'deleted',
        deletedAt: nowIso(),
        deletedBy: req.superAdmin?.email || 'super-admin',
        updatedAt: nowIso(),
      });
      invalidateTenantCache(tenant.slug);
      invalidateData('dashboard:');
      await audit.logAudit(
        req,
        'tenant.delete',
        'tenant',
        tenant.slug,
        { status: tenant.status },
        { status: 'deleted' },
        { softDelete: true }
      );
      res.json({
        ok: true,
        tenant: { ...updated, id: tenant.slug, slug: tenant.slug },
        message: 'Tenant soft-deleted. Data is retained for recovery.',
      });
    })
  );

  router.post(
    '/super/tenants/:id/impersonate',
    asyncHandler(async (req, res) => {
      const tenant = await tenantOrThrow(req.params.id);
      if (typeof createImpersonationToken !== 'function') {
        throw new HttpError(503, 'Impersonation is not configured on this server.');
      }
      const token = createImpersonationToken(tenant.slug);
      const url = `/admin?token=${encodeURIComponent(token)}`;
      await audit.logAudit(req, 'tenant.impersonate', 'tenant', tenant.slug, null, null, {
        oneTime: true,
        expiresIn: 900,
      });
      res.json({
        ok: true,
        url,
        expiresIn: 900,
        message: 'One-time dashboard link created. It works once and expires in 15 minutes.',
      });
    })
  );

  router.post(
    '/super/tenants/bulk/extend',
    asyncHandler(async (req, res) => {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.slice(0, 100) : [];
      const days = clamp(asInt(req.body?.days, 30), 1, 3650);
      if (!ids.length) throw new HttpError(400, 'Select at least one tenant.');
      const results = [];
      for (const id of ids) {
        try {
          const tenant = await tenantOrThrow(id);
          if (tenant.slug === 'default') {
            results.push({ id: tenant.slug, ok: false, error: 'Legacy site is protected.' });
            continue;
          }
          const base = Math.max(Date.now(), dateValue(tenant.expiryDate));
          const expiryDate = new Date(base + days * 86400000).toISOString();
          await baseStore.update(COLLECTIONS.tenants, tenant.slug, {
            expiryDate,
            updatedAt: nowIso(),
            extendedAt: nowIso(),
          });
          invalidateTenantCache(tenant.slug);
          results.push({ id: tenant.slug, ok: true, before: tenant.expiryDate || null, after: expiryDate });
        } catch (err) {
          results.push({ id: String(id), ok: false, error: err.message });
        }
      }
      invalidateData('dashboard:');
      const updated = results.filter((row) => row.ok).length;
      await audit.logAudit(req, 'tenant.bulk_extend', 'tenant', `${updated} tenants`, null, results, {
        days,
        requested: ids.length,
      });
      res.json({
        ok: true,
        updated,
        results,
        message: `Extended ${updated} of ${ids.length} tenants by ${days} days.`,
      });
    })
  );

  /* ----------------------------- subscriptions ----------------------------- */

  function paymentView(row) {
    return {
      orderId: row.id,
      tenantSlug: row.slug || row.tenantSlug || row.tenantId || 'â€”',
      parentName: row.parent?.name || row.parentName || 'â€”',
      parentEmail: row.parent?.email || '',
      parentPhone: row.parent?.phone || '',
      childName: row.child?.name || row.parent?.childName || 'â€”',
      planId: row.planId || row.plan?.id || 'â€”',
      planName: row.plan?.name || row.planName || row.planId || 'â€”',
      amount: money(row.amount),
      currency: row.currency || 'INR',
      status: row.status || 'created',
      gateway: row.provider || 'cashfree',
      mock: Boolean(row.mock),
      referralCode: row.referralCode || '',
      partnerId: row.partnerId || '',
      createdAt: row.createdAt || null,
      paidAt: row.paidAt || null,
      refundedAt: row.refundedAt || null,
      refundAmount: money(row.refundAmount || 0),
      lastWebhookStatus: row.lastWebhookStatus || '',
      lastWebhookAt: row.lastWebhookAt || null,
    };
  }

  router.get(
    '/super/subscriptions',
    asyncHandler(async (req, res) => {
      const range = rangeFrom(req.query || {}, 30);
      const rows = (await baseStore.list(COLLECTIONS.payments).catch(() => []))
        .filter((row) => inRange(row.createdAt || row.paidAt, range))
        .sort((a, b) => dateValue(b.createdAt) - dateValue(a.createdAt));
      const status = clean(req.query?.status, 40).toLowerCase();
      const gateway = clean(req.query?.gateway, 40).toLowerCase();
      const q = clean(req.query?.q, 120).toLowerCase();
      let filtered = rows;
      if (status) filtered = filtered.filter((row) => String(row.status || '').toLowerCase() === status);
      if (gateway) filtered = filtered.filter((row) => String(row.provider || 'cashfree').toLowerCase() === gateway);
      if (q) {
        filtered = filtered.filter((row) =>
          [
            row.id,
            row.slug,
            row.tenantSlug,
            row.parent?.name,
            row.parent?.email,
            row.parent?.phone,
            row.plan?.name,
          ]
            .join(' ')
            .toLowerCase()
            .includes(q)
        );
      }
      const paid = filtered.filter(subscriptionPaid);
      const refunded = filtered.filter((row) => String(row.status) === 'refunded');
      const summary = {
        totalSold: paid.length,
        totalRevenue: money(paid.reduce((sum, row) => sum + money(row.amount), 0)),
        totalRefunded: money(refunded.reduce((sum, row) => sum + money(row.refundAmount || row.amount), 0)),
        conversionRate: filtered.length ? Math.round((paid.length / filtered.length) * 1000) / 10 : 0,
        orders: filtered.length,
      };
      const { rows: pageRows, pagination } = paginate(filtered, req.query || {});
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        subscriptions: pageRows.map(paymentView),
        pagination,
        summary,
        range: { from: range.fromIso, to: range.toIso },
        gateways: [...new Set(rows.map((row) => row.provider || 'cashfree'))],
      });
    })
  );

  router.get(
    '/super/subscriptions/:orderId',
    asyncHandler(async (req, res) => {
      const orderId = clean(req.params.orderId, 120);
      const row = await baseStore.get(COLLECTIONS.payments, orderId);
      if (!row) throw new HttpError(404, 'Subscription order not found.');
      const tenant = row.slug ? await baseStore.get(COLLECTIONS.tenants, row.slug).catch(() => null) : null;
      const payment = { ...row };
      // Never re-expose credentials/tokens in the control centre, even to a
      // super-admin. The gateway event itself is still visible in full.
      delete payment.returnTokenHash;
      delete payment.credentialCipher;
      delete payment.credentialExpiresAt;
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        subscription: paymentView({ ...row, id: row.id || orderId }),
        payment,
        tenant: tenant
          ? {
              slug: tenant.slug,
              parentName: tenant.parentName || tenant.parent?.name || '',
              childName: tenant.childName || tenant.child?.name || '',
              status: tenantLiveStatus(tenant),
              expiryDate: tenant.expiryDate || null,
              planId: tenant.planId || '',
            }
          : null,
      });
    })
  );

  router.post(
    '/super/subscriptions/:orderId/refund',
    asyncHandler(async (req, res) => {
      const orderId = clean(req.params.orderId, 120);
      const row = await baseStore.get(COLLECTIONS.payments, orderId);
      if (!row) throw new HttpError(404, 'Subscription order not found.');
      if (String(row.status) === 'refunded') {
        throw new HttpError(409, 'This subscription has already been refunded.');
      }
      if (!subscriptionPaid(row)) {
        throw new HttpError(400, 'Only a paid subscription can be refunded.');
      }
      const amount = money(req.body?.amount || row.amount);
      if (!(amount > 0) || amount > money(row.amount)) {
        throw new HttpError(400, 'The refund amount must be between â‚¹1 and the amount paid.');
      }
      if (typeof paymentProviderFor !== 'function') {
        throw new HttpError(503, 'The payment gateway is unavailable.');
      }
      const provider = await paymentProviderFor();
      const refund = await provider.refundOrder({
        orderId,
        amount,
        note: clean(req.body?.reason, 200) || 'Refund requested by Super Admin',
      });
      const now = nowIso();
      const updated = await baseStore.update(COLLECTIONS.payments, orderId, {
        status: 'refunded',
        refundedAt: now,
        refundAmount: amount,
        refundId: refund.refundId,
        refundStatus: refund.status,
        refundReason: clean(req.body?.reason, 300) || null,
        refundedBy: req.superAdmin?.email || 'super-admin',
        updatedAt: now,
      });
      let commissionReversal = null;
      if (typeof reversePartnerCommission === 'function') {
        commissionReversal = await reversePartnerCommission(orderId).catch((err) => ({
          error: err.message,
        }));
      }
      invalidateData('dashboard:');
      await audit.logAudit(
        req,
        'subscription.refund',
        'payment',
        orderId,
        { status: row.status, amount: money(row.amount) },
        { status: 'refunded', refundAmount: amount, refundId: refund.refundId },
        { commissionReversal, gatewayStatus: refund.status }
      );
      res.json({
        ok: true,
        subscription: paymentView({ ...updated, id: orderId }),
        refund,
        commissionReversal,
        message: 'Refund sent through the gateway and the partner commission was reversed.',
      });
    })
  );

  router.post(
    '/super/subscriptions/:orderId/retry-webhook',
    asyncHandler(async (req, res) => {
      const orderId = clean(req.params.orderId, 120);
      if (typeof retrySubscriptionOrder !== 'function') {
        throw new HttpError(503, 'Webhook retry is not configured.');
      }
      const before = await baseStore.get(COLLECTIONS.payments, orderId);
      if (!before) throw new HttpError(404, 'Subscription order not found.');
      const result = await retrySubscriptionOrder(orderId);
      const after = await baseStore.get(COLLECTIONS.payments, orderId);
      invalidateData('dashboard:');
      await audit.logAudit(
        req,
        'subscription.retry_webhook',
        'payment',
        orderId,
        { status: before.status, slug: before.slug || null },
        { status: after?.status || null, slug: after?.slug || null },
        result
      );
      res.json({ ok: true, result, subscription: paymentView({ ...(after || before), id: orderId }) });
    })
  );

  /* ------------------------- vendor bank reveal ---------------------------- */

  async function revealBank(req, res) {
    const id = clean(req.params.id, 120);
    const application = await baseStore.get(COLLECTIONS.vendorApplications, id).catch(() => null);
    const vendor = application ? null : await baseStore.get(COLLECTIONS.vendors, id).catch(() => null);
    const record = application || vendor;
    if (!record) throw new HttpError(404, 'Vendor record not found.');
    if (!record.bankDetails) throw new HttpError(404, 'No bank details are stored for this record.');
    if (!marketplaceModel || typeof marketplaceModel.decryptBankDetails !== 'function') {
      throw new HttpError(503, 'Bank decryption is not configured.');
    }
    let bank;
    try {
      bank = marketplaceModel.decryptBankDetails(record.bankDetails);
    } catch (err) {
      throw new HttpError(500, `Could not decrypt these bank details (${err.message}).`);
    }
    await audit.logAudit(
      req,
      'vendor.bank_reveal',
      'vendor',
      application ? application.id : vendor.id,
      null,
      { accountLast4: String(bank.accountNumber || '').slice(-4), ifsc: bank.ifsc },
      { application: Boolean(application) }
    );
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      bank: { accountName: bank.accountName, accountNumber: bank.accountNumber, ifsc: bank.ifsc },
      recordType: application ? 'application' : 'vendor',
    });
  }

  router.post('/super/vendor-applications/:id/reveal-bank', asyncHandler(revealBank));
  router.post('/super/vendors/:id/reveal-bank', asyncHandler(revealBank));

  /* -------------------------------- partners ------------------------------- */

  router.get(
    '/super/partners/summary',
    asyncHandler(async (req, res) => {
      const [partners, referrals, commissions] = await Promise.all([
        baseStore.list(COLLECTIONS.partners).catch(() => []),
        baseStore.list(COLLECTIONS.referrals).catch(() => []),
        baseStore.list(COLLECTIONS.partnerCommissions).catch(() => []),
      ]);
      const rows = partners.map((partner) => {
        const ownReferrals = referrals.filter((row) => row.partnerId === partner.id);
        const ownCommissions = commissions.filter((row) => row.partnerId === partner.id);
        return {
          partnerId: partner.id,
          businessName: partner.businessName,
          referralCode: partner.referralCode,
          status: partner.status,
          signups: ownReferrals.filter((row) => ['signed_up', 'converted'].includes(row.status)).length,
          conversions: ownReferrals.filter((row) => row.status === 'converted').length,
          clicks: ownReferrals.filter((row) => row.status === 'clicked').length,
          commissionOwed: money(
            ownCommissions
              .filter((row) => !row.payoutId && !row.reversedAt && row.status !== 'reversed')
              .reduce((sum, row) => sum + money(row.commissionAmount), 0)
          ),
          lifetimeCommission: money(
            ownCommissions
              .filter((row) => row.status !== 'reversed')
              .reduce((sum, row) => sum + money(row.commissionAmount), 0)
          ),
        };
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, partners: rows });
    })
  );

  router.get(
    '/super/partners/:id/referrals',
    asyncHandler(async (req, res) => {
      const partnerId = clean(req.params.id, 120);
      const partner = await baseStore.get(COLLECTIONS.partners, partnerId);
      if (!partner) throw new HttpError(404, 'Partner not found.');
      const [referrals, commissions] = await Promise.all([
        baseStore.list(COLLECTIONS.referrals).catch(() => []),
        baseStore.list(COLLECTIONS.partnerCommissions).catch(() => []),
      ]);
      const own = referrals
        .filter((row) => row.partnerId === partnerId)
        .sort((a, b) => dateValue(b.createdAt) - dateValue(a.createdAt));
      const ownCommissions = commissions
        .filter((row) => row.partnerId === partnerId)
        .sort((a, b) => dateValue(b.createdAt) - dateValue(a.createdAt));
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        partner: {
          id: partner.id,
          businessName: partner.businessName,
          contactName: partner.contactName,
          email: partner.email,
          referralCode: partner.referralCode,
          commissionType: partner.commissionType,
          commissionValue: partner.commissionValue,
          status: partner.status,
        },
        referrals: own,
        commissions: ownCommissions,
        summary: {
          clicked: own.filter((row) => row.status === 'clicked').length,
          signups: own.filter((row) => ['signed_up', 'converted'].includes(row.status)).length,
          conversions: own.filter((row) => row.status === 'converted').length,
          earned: money(
            ownCommissions
              .filter((row) => row.status !== 'reversed')
              .reduce((sum, row) => sum + money(row.commissionAmount), 0)
          ),
          owed: money(
            ownCommissions
              .filter((row) => !row.payoutId && !row.reversedAt && row.status !== 'reversed')
              .reduce((sum, row) => sum + money(row.commissionAmount), 0)
          ),
        },
      });
    })
  );

  router.get(
    '/super/commission/partner',
    asyncHandler(async (req, res) => {
      const config = await platform.get(true);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        commission: config.commission.partner,
        defaults: platform.defaults.commission.partner,
      });
    })
  );

  router.put(
    '/super/commission/partner',
    asyncHandler(async (req, res) => {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const before = (await platform.get(true)).commission.partner;
      const next = { ...before };
      if (body.percentage !== undefined) {
        let value = Number(body.percentage);
        if (!Number.isFinite(value) || value < 0) {
          throw new HttpError(400, 'Partner percentage must be 0 or more.');
        }
        if (value > 1) value /= 100;
        if (value >= 1) throw new HttpError(400, 'Partner percentage must be below 100%.');
        next.percentage = Math.round(value * 10000) / 10000;
      }
      for (const [key, max] of [
        ['fixedPerReferral', 1000000],
        ['fixedPerConversion', 1000000],
        ['payoutMinAmount', 1000000],
      ]) {
        if (body[key] !== undefined) {
          const value = Number(body[key]);
          if (!Number.isFinite(value) || value < 0 || value > max) {
            throw new HttpError(400, `${key} must be between 0 and ${max}.`);
          }
          next[key] = money(value);
        }
      }
      if (body.holdDays !== undefined) {
        next.holdDays = clamp(asInt(body.holdDays, before.holdDays), 0, 180);
      }
      if (body.attributionDays !== undefined) {
        next.attributionDays = clamp(asInt(body.attributionDays, before.attributionDays), 1, 180);
      }
      const config = await platform.get(true);
      const currentDoc = (await baseStore.get('config', 'platform')) || {};
      await baseStore.set(
        'config',
        'platform',
        { ...currentDoc, commission: { ...config.commission, partner: next }, updatedAt: nowIso() },
        { merge: true }
      );
      platform.invalidate();
      invalidateData();
      await audit.logAudit(req, 'commission.partner_update', 'config', 'commission.partner', before, next);
      res.json({ ok: true, commission: next, message: 'Partner commission terms saved.' });
    })
  );

  /* -------------------------------- security ------------------------------- */

  async function securitySnapshot(force = false) {
    const config = await platform.get(force);
    return {
      security: config.security,
      securityOverrides: config.securityOverrides || {},
      defaults: platform.defaults.security,
      trial: config.trial,
    };
  }

  function securitySiteSlug(value) {
    return clean(value, 80)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 63);
  }

  async function securitySites() {
    const rows = await baseStore.list(COLLECTIONS.tenants).catch(() => []);
    return rows
      .map((tenant) => {
        const slug = securitySiteSlug(tenant && tenant.slug);
        const name =
          slug === 'default'
            ? 'Little Munchkins (reference site)'
            : clean((tenant && (tenant.childName || (tenant.child && tenant.child.name) || tenant.name)) || slug, 80) ||
              slug;
        return { slug, name, status: tenantLiveStatus(tenant) };
      })
      .filter((row) => row.slug)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  router.get(
    '/super/security/config',
    asyncHandler(async (req, res) => {
      const config = await securitySnapshot(true);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, ...config, overrides: config.securityOverrides, tenants: await securitySites() });
    })
  );

  router.put(
    '/super/security/config',
    asyncHandler(async (req, res) => {
      const incoming = req.body?.security && typeof req.body.security === 'object' ? req.body.security : req.body;
      if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
        throw new HttpError(400, 'Send a security object with numeric limits.');
      }
      const config = await platform.get(true);
      const before = { ...config.security };
      const next = { ...before };
      for (const [key, value] of Object.entries(incoming)) {
        if (!/^[a-zA-Z][a-zA-Z0-9]{1,60}$/.test(key)) continue;
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw new HttpError(400, `Security limit "${key}" must be a number.`);
        }
        next[key] = clamp(Math.trunc(value), 1, 100000);
      }
      const currentDoc = (await baseStore.get('config', 'platform')) || {};
      await baseStore.set(
        'config',
        'platform',
        { ...currentDoc, security: next, updatedAt: nowIso() },
        { merge: true }
      );
      platform.invalidate();
      invalidateData();
      await audit.logAudit(req, 'security.limits_update', 'config', 'platform.security', before, next);
      res.json({ ok: true, security: next, defaults: platform.defaults.security, message: 'Rate limits saved and applied immediately.' });
    })
  );

  router.put(
    '/super/security/overrides/:tenant',
    asyncHandler(async (req, res) => {
      const tenant = securitySiteSlug(req.params.tenant);
      if (!tenant) throw new HttpError(400, 'Choose a site.');
      const exists = await baseStore.get(COLLECTIONS.tenants, tenant);
      if (!exists) throw new HttpError(404, 'That site does not exist.');
      const currentDoc = (await baseStore.get('config', 'platform')) || {};
      const before = (await platform.get(true)).securityOverrides || {};
      const overrides = { ...before };
      const incoming =
        req.body?.security && typeof req.body.security === 'object' ? req.body.security : req.body || {};
      const inherit = req.body?.inherit === true || req.body?.inherit === 'true';
      const row = inherit ? {} : { ...(overrides[tenant] || {}) };
      for (const [key, value] of Object.entries(incoming)) {
        if (key === 'inherit') continue;
        if (!/^[a-zA-Z][a-zA-Z0-9]{1,60}$/.test(key)) continue;
        if (value === null || value === 'inherit') {
          delete row[key];
          continue;
        }
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw new HttpError(400, `Security limit "${key}" must be a number.`);
        }
        row[key] = clamp(Math.trunc(value), 1, 100000);
      }
      if (Object.keys(row).length) overrides[tenant] = row;
      else delete overrides[tenant];
      await baseStore.set(
        'config',
        'platform',
        { ...currentDoc, securityOverrides: overrides, updatedAt: nowIso() },
        { merge: true }
      );
      platform.invalidate();
      invalidateData();
      await audit.logAudit(
        req,
        'security.override.update',
        'config',
        `platform.securityOverrides.${tenant}`,
        before[tenant] || null,
        overrides[tenant] || null
      );
      const config = await securitySnapshot(true);
      res.json({
        ok: true,
        security: config.security,
        overrides: config.securityOverrides,
        tenants: await securitySites(),
        message: overrides[tenant] ? `Security limits overridden for ${tenant}.` : `${tenant} now follows the global limits.`,
      });
    })
  );

  router.delete(
    '/super/security/overrides/:tenant',
    asyncHandler(async (req, res) => {
      const tenant = securitySiteSlug(req.params.tenant);
      const currentDoc = (await baseStore.get('config', 'platform')) || {};
      const before = (await platform.get(true)).securityOverrides || {};
      if (!before[tenant]) throw new HttpError(404, 'That site has no security override.');
      const overrides = { ...before };
      delete overrides[tenant];
      await baseStore.set(
        'config',
        'platform',
        { ...currentDoc, securityOverrides: overrides, updatedAt: nowIso() },
        { merge: true }
      );
      platform.invalidate();
      invalidateData();
      await audit.logAudit(
        req,
        'security.override.delete',
        'config',
        `platform.securityOverrides.${tenant}`,
        before[tenant],
        null
      );
      const config = await securitySnapshot(true);
      res.json({
        ok: true,
        security: config.security,
        overrides: config.securityOverrides,
        tenants: await securitySites(),
        message: `${tenant} now follows the global limits.`,
      });
    })
  );

  router.get(
    '/super/security/rate-limit-monitor',
    asyncHandler(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!rateTelemetry) {
        return res.json({ ok: true, topIps: [], hourly: [], violations: [], snapshot: null });
      }
      res.json({
        ok: true,
        topIps: rateTelemetry.topIps(10),
        hourly: rateTelemetry.hourlySeries(24),
        violations: rateTelemetry.getViolations().slice(0, 20),
        snapshot: rateTelemetry.snapshot(),
      });
    })
  );

  router.get(
    '/super/security/violations',
    asyncHandler(async (req, res) => {
      const endpoint = clean(req.query?.endpoint, 120).toLowerCase();
      let rows = rateTelemetry?.getViolations?.() || [];
      if (endpoint) rows = rows.filter((row) => String(row.endpoint || '').toLowerCase().includes(endpoint));
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, violations: rows.slice(0, 100) });
    })
  );

  async function otpHealthPayload() {
    const settings = (await baseStore.get('settings', 'app')) || {};
    const otp = settings.otp && typeof settings.otp === 'object' ? settings.otp : {};
    const sends = (await baseStore.list('otpSends').catch(() => []))
      .sort((a, b) => dateValue(b.at || b.createdAt) - dateValue(a.at || a.createdAt))
      .slice(0, 20)
      .map((row) => ({
        id: row.id,
        phone: row.phone ? `â€¢â€¢â€¢â€¢${String(row.phone).slice(-4)}` : 'â€”',
        name: row.name || '',
        mode: row.mode || '',
        counted: Boolean(row.counted),
        at: row.at || row.createdAt || null,
      }));
    const maxSends = asInt(otp.maxSends, 0);
    const used = asInt(otp.used, 0);
    return {
      otp: {
        enabled: otp.enabled !== false,
        login: otp.login || 'both',
        maxSends,
        used,
        remaining: Math.max(0, maxSends - used),
        dailyMax: asInt(otp.dailyMax, 0),
        usedToday: asInt(otp.usedToday, 0),
        perPhoneDaily: asInt(otp.perPhoneDaily, 0),
        perIpHourly: asInt(otp.perIpHourly, 0),
        cooldownSeconds: asInt(otp.cooldownSeconds, 0),
        fallbackEnabled: otp.fallbackEnabled !== false,
        dayKey: otp.dayKey || '',
        resetAt: otp.resetAt || null,
        updatedAt: otp.updatedAt || null,
      },
      sends,
      pendingRequests: Array.isArray(otp.requests)
        ? otp.requests.filter((row) => row.status === 'pending').length
        : 0,
    };
  }

  router.get(
    '/super/security/otp-health',
    asyncHandler(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, ...(await otpHealthPayload()) });
    })
  );

  router.post(
    '/super/security/otp/reset',
    asyncHandler(async (req, res) => {
      const reset = clean(req.body?.reset, 20) === 'today' ? 'today' : 'all';
      const before = await otpHealthPayload();
      await baseStore.transaction(async (tx) => {
        const settings = (await tx.get('settings', 'app')) || {};
        const otp = settings.otp && typeof settings.otp === 'object' ? { ...settings.otp } : {};
        otp.usedToday = 0;
        otp.dayKey = new Date().toISOString().slice(0, 10);
        otp.phones = {};
        otp.ips = {};
        otp.failures = {};
        if (reset === 'all') {
          otp.used = 0;
          otp.boost = {};
          otp.resetAt = nowIso();
        }
        otp.updatedAt = nowIso();
        tx.set('settings', 'app', { ...settings, otp, updatedAt: nowIso() });
      });
      const after = await otpHealthPayload();
      await audit.logAudit(
        req,
        'security.otp_reset',
        'config',
        'sms_budget',
        { used: before.otp.used, usedToday: before.otp.usedToday },
        { used: after.otp.used, usedToday: after.otp.usedToday },
        { reset }
      );
      res.json({ ok: true, ...after, message: 'OTP budget reset.' });
    })
  );

  return router;
}






module.exports = registerSuperRoutes;
module.exports.SUPER_COOKIE = SUPER_COOKIE;
module.exports.SUPER_TOKEN_TTL = SUPER_TOKEN_TTL;
module.exports.LOGIN_MAX_FAILURES = LOGIN_MAX_FAILURES;
module.exports.LOGIN_WINDOW_MS = LOGIN_WINDOW_MS;
