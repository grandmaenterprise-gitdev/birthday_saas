'use strict';

/**
 * Vendor marketplace HTTP surface.
 *
 * Mounted under /api by server.js. The module owns every vendor-facing route so
 * the parent invitation server stays readable:
 *
 *   /api/vendor/*       vendor signup, auth, products, orders, earnings
 *   /api/super/*        platform approval + product moderation
 *   /api/marketplace/*  public catalogue and gift-shop checkout
 */

const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const path = require('path');

const model = require('./model');
const productStorage = require('./storage');
const { SUPER_COOKIE } = require('../super/session-cookie');
const { SESSION_COOKIE, clearSessionCookies } = require('../session-cookie');
const shippingModel = require('../shipping/model');
const coupons = require('../coupons');
const applicationOtp = require('../application-otp');
const {
  sendVendorApplicationReceived,
  sendVendorApproved,
  sendVendorNewOrder,
  sendBuyerOrderConfirmation,
  sendOrderStatusUpdate,
} = require('../email');

const IMAGE_DIR = path.join(__dirname, '..', '..', '.data', 'marketplace-images');
const VENDOR_TOKEN_TTL = 7 * 24 * 60 * 60;

function registerMarketplaceRoutes({
  app,
  baseStore,
  HttpError,
  asyncHandler,
  auth,
  accounts,
  paymentProviderFor,
  limitByIp,
  verifyAdminPassword,
  applicationOtp,
  platform,
}) {
  const router = express.Router();
  const { signToken, verifyToken, parseCookieHeader, publicBaseUrl } = auth;

  // Firebase Hosting only forwards `__session`; the portal uses the platform's
  // single identity cookie and keeps the vendor id inside the account token.
  const vendorCookieName = SESSION_COOKIE;
  const legacyVendorCookieName = 'vendor_session';
  const cookieOptions = (req) => ({
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure || process.env.NODE_ENV === 'production',
    maxAge: VENDOR_TOKEN_TTL * 1000,
    path: '/',
  });

  const modelError = (err) => {
    if (err instanceof HttpError) return err;
    if (err && Number(err.status) >= 400 && Number(err.status) < 500) {
      return new HttpError(Number(err.status), err.message);
    }
    return err;
  };
  const validate = (fn) => {
    try {
      return fn();
    } catch (err) {
      throw modelError(err);
    }
  };

  const emailOf = (vendor) => model.normalizeEmail(vendor && (vendor.loginEmail || vendor.email));
  const vendorById = (id) => baseStore.get(model.COLLECTIONS.vendors, id);

  /**
   * Task 14A: approval used to be discoverable only as `active`, but Super Admin
   * tooling elsewhere writes `approved`. Both mean "this vendor may sign in".
   */
  function isVendorActive(vendor) {
    const status = String((vendor && vendor.status) || '').toLowerCase();
    return status === 'active' || status === 'approved';
  }

  function requestToken(req) {
    const header = String(req.headers.authorization || '');
    if (header.startsWith('Bearer ')) return header.slice(7).trim();
    const cookies = parseCookieHeader(req.headers.cookie);
    const canonical = cookies[vendorCookieName];
    if (canonical && verifyToken(canonical)) return canonical;
    return cookies[legacyVendorCookieName] || String(req.headers['x-vendor-token'] || '').trim();
  }

  /**
   * The shared `__session` account token is a valid vendor identity too, so a
   * sign-in at `/start` or `/partner` opens this dashboard without a second
   * login. `vid` is preferred; otherwise the account's phone/email must match
   * the vendor row (approval stores both).
   */
  async function vendorFromAccount(req) {
    if (!accounts) return null;
    const account = accounts.read(req);
    if (!account) return null;
    if (account.vid) {
      const byId = await vendorById(String(account.vid));
      if (byId) return byId;
    }
    const wantedPhone = model.normalizePhone(account.phone);
    const wantedEmail = model.normalizeEmail(account.email);
    if (!wantedPhone && !wantedEmail) return null;
    const rows = await baseStore.list(model.COLLECTIONS.vendors);
    return (
      rows.find(
        (row) =>
          (wantedPhone && model.normalizePhone(row.phone) === wantedPhone) ||
          (wantedEmail &&
            (model.normalizeEmail(row.loginEmail) === wantedEmail ||
              model.normalizeEmail(row.email) === wantedEmail))
      ) || null
    );
  }

  /** Resolves the signed vendor session; every /api/vendor route (except signup/login) uses it. */
  async function requireVendor(req, res, next) {
    try {
      const token = requestToken(req);
      let vendor = null;
      if (token) {
        const payload = verifyToken(token);
        if (payload && payload.role === 'vendor' && payload.vid) {
          vendor = await vendorById(String(payload.vid));
        }
      }
      if (!vendor) vendor = await vendorFromAccount(req);
      if (!vendor) throw new HttpError(401, 'Please sign in to your vendor dashboard.');
      if (!isVendorActive(vendor)) {
        throw new HttpError(403, 'This vendor account is not active. Contact Little Munchkins support.');
      }
      req.vendor = vendor;
      req.vendorId = vendor.id;
      return next();
    } catch (err) {
      return next(modelError(err));
    }
  }

  async function requireSuperAdmin(req, res, next) {
    try {
      const cookies = parseCookieHeader(req.headers.cookie);
      const superToken = cookies[SUPER_COOKIE] || '';
      const superPayload = verifyToken(superToken);
      if (superPayload && superPayload.role === 'super') {
        req.superAdmin = {
          email: String(superPayload.email || superPayload.sub || 'admin@littlemunchkins.in').toLowerCase(),
          legacy: false,
        };
        return next();
      }
      const provided = String(req.headers['x-super-admin-key'] || req.headers['x-admin-key'] || '').trim();
      if (provided) {
        const payload = verifyToken(provided);
        if (payload && payload.role === 'admin') return next();
        if (verifyAdminPassword && (await verifyAdminPassword(provided))) return next();
      }
      const token = cookies.tenant_session || '';
      const payload = verifyToken(token);
      if (payload && payload.role === 'admin') return next();
      throw new HttpError(401, 'Platform admin sign-in is required.');
    } catch (err) {
      return next(modelError(err));
    }
  }

  async function loadApplication(id) {
    const application = await baseStore.get(model.COLLECTIONS.applications, id);
    if (!application) throw new HttpError(404, 'Vendor application not found.');
    return application;
  }

  async function loadVendorProduct(req) {
    const product = await baseStore.get(model.COLLECTIONS.products, String(req.params.id || ''));
    if (!product || product.vendorId !== req.vendorId) throw new HttpError(404, 'Product not found.');
    return product;
  }

  const categoryPayload = () =>
    model.CATEGORIES.map((id) => ({ id, label: model.CATEGORY_LABELS[id] }));

  return mountRoutes({
    app,
    router,
    baseStore,
    HttpError,
    asyncHandler,
    auth,
    accounts,
    paymentProviderFor,
    limitByIp,
    publicBaseUrl,
    requireVendor,
    requireSuperAdmin,
    vendorCookieName,
    cookieOptions,
    emailOf,
    validate,
    modelError,
    loadApplication,
    loadVendorProduct,
    categoryPayload,
    applicationOtp,
    platform,
    isVendorActive,
  });
}

/* Route wiring is split from the helpers above so each file chunk stays small. */
function mountRoutes(ctx) {
  const { app, router } = ctx;

  registerVendorRoutes(ctx);
  registerProductRoutes(ctx);
  registerOrderRoutes(ctx);
  registerEarningsRoutes(ctx);
  registerSuperRoutes(ctx);
  registerPlatformVendorRoutes(ctx);
  registerModerationRoutes(ctx);
  registerPayoutAdminRoutes(ctx);
  registerStorefrontRoutes(ctx);
  registerCheckoutRoutes(ctx);
  registerCheckoutStatusRoutes(ctx);
  ctx.completeMarketplaceOrder = (payload) => completeMarketplaceOrder(ctx, payload);
  ctx.releaseMarketplaceCheckoutCoupon = (checkout) => releaseMarketplaceCheckoutCoupon(ctx, checkout);

  // Map the domain model's plain `{ status, message }` errors onto HttpError so
  // the parent server's error handler returns the friendly validation message.
  router.use((err, req, res, next) => {
    if (err && Number(err.status) >= 400 && !(err instanceof ctx.HttpError)) {
      return next(new ctx.HttpError(Number(err.status), err.message));
    }
    return next(err);
  });

  app.use('/api', router);

  return {
    completeMarketplaceOrder: ctx.completeMarketplaceOrder,
    releaseMarketplaceCheckoutCoupon: ctx.releaseMarketplaceCheckoutCoupon,
  };
}

/* ------------------------------ vendor signup ------------------------------ */

function registerVendorRoutes(ctx) {
  const {
    router,
    baseStore,
    HttpError,
    asyncHandler,
    limitByIp,
    requireVendor,
    vendorCookieName,
    cookieOptions,
    validate,
  } = ctx;
  const { signToken } = ctx.auth;
  const accounts = ctx.accounts;

  router.get('/vendor/categories', (req, res) => {
    res.json({ ok: true, categories: ctx.categoryPayload() });
  });

  router.post(
    '/vendor/apply',
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 8, 60 * 60 * 1000, 'vendor-apply');
      const application = validate(() => model.normalizeApplication(req.body));
      // Task 14B: only a number that answered the OTP may apply. The wizard
      // handles this in-step; a direct API client must send the ticket.
      const phoneTicket = req.body && req.body.phoneTicket;
      if (!applicationOtp.ticketMatches(ctx.applicationOtp, { phone: application.phone, journey: 'vendor', ticket: phoneTicket })) {
        throw new HttpError(
          400,
          'Verify your mobile number with the OTP before submitting your application.'
        );
      }

      const [applications, vendors] = await Promise.all([
        baseStore.list(model.COLLECTIONS.applications),
        baseStore.list(model.COLLECTIONS.vendors),
      ]);
      const activeStatuses = ['submitted', 'under_review', 'approved', 'more_info_required'];
      const duplicate = applications.find(
        (row) =>
          activeStatuses.includes(row.status) &&
          model.lower(row.email) === model.lower(application.email)
      );
      if (duplicate) {
        throw new HttpError(409, 'An application with this email is already being reviewed. We will email you soon.');
      }
      if (vendors.some((vendor) => model.lower(vendor.email) === model.lower(application.email))) {
        throw new HttpError(409, 'This email already has a vendor account. Please sign in instead.');
      }

      const id = model.randomId('vapp');
      const now = model.nowIso();
      const record = {
        id,
        businessName: application.businessName,
        contactName: application.contactName,
        email: application.email,
        phone: application.phone,
        address: application.address,
        addressParts: application.addressParts,
        category: application.category,
        gstNumber: application.gstNumber,
        panNumber: application.panNumber,
        businessRegistration: application.businessRegistration,
        bankDetails: model.encryptBankDetails(application.bankDetails),
        bankSummary: model.bankSummary(application.bankDetails),
        status: 'submitted',
        // Task 14B: this number answered an OTP before the row was written.
        phoneVerified: true,
        phoneVerifiedAt: now,
        submittedAt: now,
        reviewedAt: null,
        reviewedBy: null,
        reviewNotes: null,
        rejectionReason: null,
        vendorId: null,
      };
      await baseStore.set(model.COLLECTIONS.applications, id, record);

      let emailStatus = 'missing';
      try {
        const sent = await sendVendorApplicationReceived({
          to: record.email,
          contactName: record.contactName,
          businessName: record.businessName,
          applicationId: id,
        });
        emailStatus = sent && sent.ok ? 'sent' : sent && sent.skipped ? 'skipped' : 'failed';
      } catch (err) {
        emailStatus = 'failed';
        console.warn(`[vendor] application email failed for ${id}: ${err.message}`);
      }

      res.status(201).json({
        ok: true,
        application: {
          id,
          status: record.status,
          submittedAt: record.submittedAt,
          businessName: record.businessName,
        },
        emailStatus,
        message: 'Application received. We review new vendors within 2 working days.',
      });
    })
  );

  /* ------------------------------- vendor auth ------------------------------- */

  router.post(
    '/vendor/auth/login',
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 20, 15 * 60 * 1000, 'vendor-login');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const email = model.normalizeEmail(body.email);
      const password = String(body.password || '');
      if (!email || !password) throw new HttpError(400, 'Enter your email and password.');

      // Task 14A: sign in by `loginEmail` (written at approval) and fall back to
      // `email` so accounts created before this fix keep working.
      const vendors = await baseStore.list(model.COLLECTIONS.vendors);
      const match = (row) =>
        model.normalizeEmail(row.loginEmail) === email || model.lower(row.email) === email;
      const vendor = vendors.find(match);
      if (!vendor || !model.verifyPassword(password, vendor.passwordHash)) {
        throw new HttpError(401, 'That email and password do not match a vendor account.');
      }
      if (!ctx.isVendorActive(vendor)) {
        throw new HttpError(403, 'This vendor account is not active yet. Check your approval email.');
      }

      const token = signToken({ role: 'vendor', vid: vendor.id, email: vendor.email }, 7 * 24 * 60 * 60);
      // One sign-in is also the platform identity: `/admin` and the partner
      // dashboard reuse it when the phone/email belongs to them. The response
      // token remains a vendor-scoped Bearer token for API clients.
      if (accounts) {
        accounts.set(req, res, {
          phone: vendor.phone,
          email: model.normalizeEmail(vendor.loginEmail) || email,
          name: vendor.contactName || vendor.businessName || '',
          vid: vendor.id,
        });
      } else {
        res.cookie(vendorCookieName, token, cookieOptions(req));
      }
      // Backfill the explicit sign-in identity on the first successful login.
      const patch = {
        lastLoginAt: model.nowIso(),
        updatedAt: model.nowIso(),
        ...(model.normalizeEmail(vendor.loginEmail) ? {} : { loginEmail: email }),
        ...(vendor.status === 'approved' ? { status: 'active' } : {}),
      };
      await baseStore.update(model.COLLECTIONS.vendors, vendor.id, patch).catch(() => {});

      res.json({ ok: true, token, vendor: model.publicVendor({ ...vendor, ...patch }) });
    })
  );

  /**
   * Task 14D: phone + OTP sign-in. The code comes from /api/onboarding/send-otp
   * (journey `vendor`); a correct code creates the same session cookie as email
   * sign-in, so the dashboard does not care which method was used.
   */
  router.post(
    '/vendor/auth/phone',
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 20, 15 * 60 * 1000, 'vendor-phone-login');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      if (!ctx.applicationOtp) throw new HttpError(503, 'Phone sign-in is not available right now.');

      let verified = null;
      if (body.ticket) {
        const ok = applicationOtp.ticketMatches(ctx.applicationOtp, {
          phone: body.phone,
          journey: 'vendor',
          ticket: body.ticket,
        });
        if (!ok) throw new HttpError(401, 'That phone verification expired. Ask for a new code.');
        verified = { phone: ctx.applicationOtp.normalize(body.phone) };
      } else {
        verified = await ctx.applicationOtp.verify({
          phone: body.phone,
          countryCode: body.countryCode,
          code: body.code,
          journey: 'vendor',
        });
      }
      if (!verified || !verified.phone) {
        throw new HttpError(401, 'That phone verification expired. Ask for a new code.');
      }

      const vendor = (await baseStore.list(model.COLLECTIONS.vendors)).find(
        (row) => model.normalizePhone(row.phone) === verified.phone
      );
      if (!vendor) {
        throw new HttpError(
          404,
          'No vendor account uses that number yet. Apply to sell with us or sign in with email.'
        );
      }
      if (!ctx.isVendorActive(vendor)) {
        throw new HttpError(403, 'This vendor account is not active yet. Check your approval email.');
      }

      const token = signToken({ role: 'vendor', vid: vendor.id, email: vendor.email }, 7 * 24 * 60 * 60);
      if (accounts) {
        accounts.set(req, res, {
          phone: vendor.phone || verified.phone,
          email: model.normalizeEmail(vendor.loginEmail) || model.normalizeEmail(vendor.email),
          name: vendor.contactName || vendor.businessName || '',
          vid: vendor.id,
        });
      } else {
        res.cookie(vendorCookieName, token, cookieOptions(req));
      }
      await baseStore
        .update(model.COLLECTIONS.vendors, vendor.id, {
          lastLoginAt: model.nowIso(),
          updatedAt: model.nowIso(),
          phoneVerified: true,
        })
        .catch(() => {});
      res.json({ ok: true, token, vendor: model.publicVendor({ ...vendor, phoneVerified: true }) });
    })
  );

  router.post('/vendor/auth/logout', (req, res) => {
    // The shared identity is the same person; signing out of the portal ends it
    // for `/admin`, the parent wizard and the partner dashboard too.
    if (accounts) accounts.clear(req, res);
    else clearSessionCookies(req, res, cookieOptions(req));
    res.json({ ok: true });
  });

  router.get(
    '/vendor/me',
    requireVendor,
    asyncHandler(async (req, res) => {
      const [products, orders, payouts] = await Promise.all([
        baseStore.list(model.COLLECTIONS.products),
        baseStore.list(model.COLLECTIONS.orders),
        baseStore.list(model.COLLECTIONS.payouts),
      ]);
      const mine = products.filter((row) => row.vendorId === req.vendorId);
      const myOrders = orders.filter((row) => row.vendorId === req.vendorId);
      const myPayouts = payouts.filter((row) => row.vendorId === req.vendorId);
      const delivered = myOrders.filter((row) => row.status === 'delivered');
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        vendor: model.publicVendor(req.vendor),
        stats: {
          products: mine.length,
          publishedProducts: mine.filter((row) => row.status === 'published').length,
          suspendedProducts: mine.filter((row) => row.status === 'suspended').length,
          pendingProducts: mine.filter((row) => row.status === 'pending_moderation').length,
          newOrders: myOrders.filter((row) => row.status === 'paid').length,
          orders: myOrders.length,
          deliveredOrders: delivered.length,
          lifetimeEarnings: model.money(delivered.reduce((sum, row) => sum + model.money(row.vendorPayout), 0)),
          requestedPayouts: model.money(
            myPayouts
              .filter((row) => ['requested', 'approved', 'paid'].includes(row.status))
              .reduce((sum, row) => sum + model.money(row.amount), 0)
          ),
        },
      });
    })
  );

  router.post(
    '/vendor/auth/password',
    requireVendor,
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 8, 60 * 60 * 1000, 'vendor-password');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      if (!model.verifyPassword(body.currentPassword, req.vendor.passwordHash)) {
        throw new HttpError(401, 'Your current password is incorrect.');
      }
      const next = String(body.newPassword || '');
      if (next.length < 8) throw new HttpError(400, 'Use a new password of at least 8 characters.');
      if (next === String(body.currentPassword || '')) {
        throw new HttpError(400, 'Choose a password different from your current one.');
      }
      await baseStore.update(model.COLLECTIONS.vendors, req.vendorId, {
        passwordHash: model.hashPassword(next),
        passwordChangedAt: model.nowIso(),
        updatedAt: model.nowIso(),
      });
      res.json({ ok: true, message: 'Password updated.' });
    })
  );

  router.put(
    '/vendor/profile',
    requireVendor,
    asyncHandler(async (req, res) => {
      const patch = validate(() => model.normalizeVendorSettings(req.body));
      const bank = req.body && req.body.bankDetails;
      if (bank) {
        const normalized = validate(() => model.normalizeBankDetails(bank));
        patch.bankChangeRequest = {
          status: 'pending',
          bankDetails: model.encryptBankDetails(normalized),
          bankSummary: model.bankSummary(normalized),
          requestedAt: model.nowIso(),
        };
      }
      patch.updatedAt = model.nowIso();
      const updated = await baseStore.update(model.COLLECTIONS.vendors, req.vendorId, patch);

      if (patch.businessName) {
        const products = await baseStore.list(model.COLLECTIONS.products);
        await Promise.all(
          products
            .filter((row) => row.vendorId === req.vendorId)
            .map((row) =>
              baseStore.update(model.COLLECTIONS.products, row.id, { vendorName: patch.businessName }).catch(() => {})
            )
        );
      }

      res.json({
        ok: true,
        vendor: model.publicVendor(updated),
        message: bank
          ? 'Profile saved. Bank changes are pending platform review.'
          : 'Profile saved.',
      });
    })
  );
}


/* ------------------------------- vendor products --------------------------- */

function registerProductRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, requireVendor, validate, loadVendorProduct, categoryPayload } = ctx;

  const productStatus = (body, existing) => {
    if (body && body.submit === true) return 'pending_moderation';
    if (!existing) return 'draft';
    if (existing.status === 'published' || existing.status === 'suspended') {
      const keys = Object.keys(body || {}).filter((key) => key !== 'submit');
      if (keys.length <= 1 && keys.every((key) => key === 'stock')) return existing.status;
      return 'pending_moderation';
    }
    return existing.status || 'draft';
  };

  router.get(
    '/vendor/products',
    requireVendor,
    asyncHandler(async (req, res) => {
      const status = model.clean(req.query.status, 40);
      const q = model.lower(req.query.q, 100);
      const stock = model.lower(req.query.stock, 20);
      const sort = model.lower(req.query.sort, 30) || 'updated';
      const allMine = (await baseStore.list(model.COLLECTIONS.products)).filter(
        (row) => row.vendorId === req.vendorId
      );
      const counts = {
        all: allMine.length,
        ...model.PRODUCT_STATUSES.reduce((out, key) => {
          out[key] = allMine.filter((row) => row.status === key).length;
          return out;
        }, {}),
        low_stock: allMine.filter(
          (row) =>
            model.asInt(row.stock, 0) > 0 &&
            model.asInt(row.stock, 0) <= model.asInt(row.lowStockThreshold, 5)
        ).length,
        out_of_stock: allMine.filter((row) => model.asInt(row.stock, 0) === 0).length,
      };
      let rows = allMine
        .filter((row) => !status || row.status === status)
        .filter((row) => !q || `${row.name} ${row.sku} ${(row.tags || []).join(' ')}`.toLowerCase().includes(q))
        .filter((row) => {
          if (stock === 'low') {
            return (
              model.asInt(row.stock, 0) > 0 &&
              model.asInt(row.stock, 0) <= model.asInt(row.lowStockThreshold, 5)
            );
          }
          if (stock === 'out') return model.asInt(row.stock, 0) === 0;
          return true;
        });
      const sorters = {
        name: (a, b) => String(a.name || '').localeCompare(String(b.name || '')),
        price_asc: (a, b) => model.money(a.salePrice || a.price) - model.money(b.salePrice || b.price),
        price_desc: (a, b) => model.money(b.salePrice || b.price) - model.money(a.salePrice || a.price),
        stock: (a, b) => model.asInt(a.stock, 0) - model.asInt(b.stock, 0),
        best_selling: (a, b) => model.asInt(b.soldCount, 0) - model.asInt(a.soldCount, 0),
        updated: (a, b) =>
          String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')),
      };
      rows = rows.sort(sorters[sort] || sorters.updated);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        products: rows.map((row) => model.publicProduct(row)),
        counts,
        stats: {
          total: allMine.length,
          published: counts.published,
          suspended: counts.suspended,
          pending: counts.pending_moderation,
          lowStock: counts.low_stock,
          outOfStock: counts.out_of_stock,
          unitsSold: allMine.reduce((sum, row) => sum + model.asInt(row.soldCount, 0), 0),
        },
        categories: categoryPayload(),
        sort,
      });
    })
  );

  router.get(
    '/vendor/products/:id',
    requireVendor,
    asyncHandler(async (req, res) => {
      res.json({ ok: true, product: model.publicProduct(await loadVendorProduct(req)) });
    })
  );
  router.post(
    '/vendor/products/:id/duplicate',
    requireVendor,
    asyncHandler(async (req, res) => {
      const existing = await loadVendorProduct(req);
      const now = model.nowIso();
      const allMine = (await baseStore.list(model.COLLECTIONS.products)).filter(
        (row) => row.vendorId === req.vendorId
      );
      const used = new Set(allMine.map((row) => String(row.sku || '').toUpperCase()));
      let sku = `${existing.sku || 'SKU'}-COPY`;
      let suffix = 2;
      while (used.has(sku.toUpperCase())) {
        sku = `${existing.sku || 'SKU'}-COPY${suffix}`;
        suffix += 1;
      }
      const id = model.randomId('prod');
      const record = {
        ...model.normalizeProduct(existing, { existing }),
        id,
        vendorId: req.vendorId,
        vendorName: req.vendor.businessName,
        name: `${existing.name} (copy)`.slice(0, 160),
        sku: sku.slice(0, 60),
        stock: 0,
        soldCount: 0,
        status: 'draft',
        rejectionReason: null,
        editRequested: false,
        editRequestNote: '',
        moderatedAt: null,
        publishedAt: null,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      await baseStore.set(model.COLLECTIONS.products, id, record);
      res.status(201).json({
        ok: true,
        product: model.publicProduct(record),
        message: 'Product duplicated as a draft. Review the stock and SKU before publishing.',
      });
    })
  );



  router.post(
    '/vendor/products',
    requireVendor,
    asyncHandler(async (req, res) => {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const fields = validate(() => model.normalizeProduct(body));
      if (body.submit === true && !fields.images.length) {
        throw new HttpError(400, 'Add at least one product photo before submitting for review.');
      }
      const now = model.nowIso();
      const status = body.submit === true ? 'pending_moderation' : 'draft';
      const id = model.randomId('prod');
      const record = {
        id,
        vendorId: req.vendorId,
        vendorName: req.vendor.businessName,
        ...fields,
        status,
        rejectionReason: null,
        editRequested: false,
        editRequestNote: '',
        moderatedAt: null,
        publishedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      await baseStore.set(model.COLLECTIONS.products, id, record);
      res.status(201).json({
        ok: true,
        product: model.publicProduct(record),
        message: status === 'pending_moderation' ? 'Product submitted for review.' : 'Product saved as a draft.',
      });
    })
  );

  router.put(
    '/vendor/products/:id',
    requireVendor,
    asyncHandler(async (req, res) => {
      const existing = await loadVendorProduct(req);
      if (existing.status === 'archived') throw new HttpError(409, 'Archived products cannot be edited.');
      if (existing.status === 'pending_moderation') {
        throw new HttpError(409, 'This product is awaiting review. You can edit it after the review.');
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const fields = validate(() => model.normalizeProduct(body, { existing }));
      const status = productStatus(body, existing);
      if (status === 'pending_moderation' && !fields.images.length) {
        throw new HttpError(400, 'Add at least one product photo before submitting for review.');
      }
      const patch = { ...fields, status, updatedAt: model.nowIso() };
      if (status === 'pending_moderation') {
        patch.rejectionReason = null;
        patch.editRequested = false;
        patch.editRequestNote = '';
      }
      const updated = await baseStore.update(model.COLLECTIONS.products, existing.id, patch);
      res.json({
        ok: true,
        product: model.publicProduct(updated),
        message:
          status === 'pending_moderation'
            ? 'Changes submitted for review. The listing is paused until approved.'
            : 'Product saved.',
      });
    })
  );

  router.post(
    '/vendor/products/:id/submit',
    requireVendor,
    asyncHandler(async (req, res) => {
      const existing = await loadVendorProduct(req);
      if (existing.status === 'published') return res.json({ ok: true, product: model.publicProduct(existing) });
      if (existing.status === 'archived') throw new HttpError(409, 'Archived products cannot be submitted.');
      if (!Array.isArray(existing.images) || !existing.images.length) {
        throw new HttpError(400, 'Add at least one product photo before submitting for review.');
      }
      const updated = await baseStore.update(model.COLLECTIONS.products, existing.id, {
        status: 'pending_moderation',
        rejectionReason: null,
        submittedAt: model.nowIso(),
        updatedAt: model.nowIso(),
      });
      res.json({ ok: true, product: model.publicProduct(updated), message: 'Submitted for review.' });
    })
  );

  router.post(
    '/vendor/products/:id/suspend',
    requireVendor,
    asyncHandler(async (req, res) => {
      const existing = await loadVendorProduct(req);
      if (existing.status !== 'published') {
        throw new HttpError(409, 'Only a live product can be suspended.');
      }
      const now = model.nowIso();
      const updated = await baseStore.update(model.COLLECTIONS.products, existing.id, {
        status: 'suspended',
        suspendedAt: now,
        updatedAt: now,
      });
      res.json({
        ok: true,
        product: model.publicProduct(updated),
        message: 'Product suspended. It is hidden from the gift shop until you resume it.',
      });
    })
  );

  router.post(
    '/vendor/products/:id/resume',
    requireVendor,
    asyncHandler(async (req, res) => {
      const existing = await loadVendorProduct(req);
      if (existing.status !== 'suspended') {
        throw new HttpError(409, 'This product is not suspended.');
      }
      const now = model.nowIso();
      const updated = await baseStore.update(model.COLLECTIONS.products, existing.id, {
        status: 'published',
        suspendedAt: null,
        publishedAt: existing.publishedAt || now,
        updatedAt: now,
      });
      res.json({
        ok: true,
        product: model.publicProduct(updated),
        message: 'Product is live again.',
      });
    })
  );

  router.delete(
    '/vendor/products/:id',
    requireVendor,
    asyncHandler(async (req, res) => {
      const existing = await loadVendorProduct(req);
      const updated = await baseStore.update(model.COLLECTIONS.products, existing.id, {
        status: 'archived',
        archivedAt: model.nowIso(),
        updatedAt: model.nowIso(),
      });
      res.json({ ok: true, product: model.publicProduct(updated), message: 'Product archived.' });
    })
  );

  router.post(
    '/vendor/images',
    requireVendor,
    express.raw({ type: 'image/*', limit: model.MAX_IMAGE_BYTES }),
    asyncHandler(async (req, res) => {
      const buffer = Buffer.isBuffer(req.body) ? req.body : null;
      const info = buffer && buffer.length ? model.detectImageType(buffer) : null;
      if (!info) throw new HttpError(400, 'Upload a JPG, PNG or WebP image under 2 MB.');
      if (buffer.length > model.MAX_IMAGE_BYTES) throw new HttpError(413, 'Images must be under 2 MB.');
      const headerInfo = model.imageInfo(req.headers['content-type']);
      if (headerInfo && headerInfo.ext !== info.ext) {
        throw new HttpError(400, 'The image contents do not match its file type.');
      }

      let stored;
      try {
        stored = await productStorage.saveImage({
          baseStore,
          buffer,
          mime: info.mime,
          ext: info.ext,
          originalName: String(req.headers['x-filename'] || '').slice(0, 120),
        });
      } catch (err) {
        throw new HttpError(502, err.message);
      }
      await baseStore.set(model.COLLECTIONS.images, stored.id, {
        id: stored.id,
        vendorId: req.vendorId,
        filename: stored.provider === 'local' ? stored.filename : '',
        originalName: stored.originalName,
        provider: stored.provider,
        remoteId: stored.remoteId,
        folder: stored.folder,
        mime: info.mime,
        size: buffer.length,
        url: stored.url,
        createdAt: model.nowIso(),
      });
      res.status(201).json({
        ok: true,
        image: { id: stored.id, url: stored.url, provider: stored.provider },
      });
    })
  );

}

/* --------------------------- vendor orders & earnings ---------------------- */

function registerOrderRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, requireVendor } = ctx;

  const myOrders = async (vendorId) =>
    (await baseStore.list(model.COLLECTIONS.orders))
      .filter((row) => row.vendorId === vendorId)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

  router.get(
    '/vendor/orders',
    requireVendor,
    asyncHandler(async (req, res) => {
      const status = model.clean(req.query.status, 40);
      const rows = (await myOrders(req.vendorId)).filter((row) => !status || row.status === status);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        orders: rows.map((row) => model.orderVendorView(row)),
        counts: model.ORDER_STATUSES.reduce((counts, key) => {
          counts[key] = rows.filter((row) => row.status === key).length;
          return counts;
        }, {}),
      });
    })
  );

  router.get(
    '/vendor/orders/:id',
    requireVendor,
    asyncHandler(async (req, res) => {
      const order = await baseStore.get(model.COLLECTIONS.orders, String(req.params.id || ''));
      if (!order || order.vendorId !== req.vendorId) throw new HttpError(404, 'Order not found.');
      res.json({ ok: true, order: model.orderVendorView(order, { includeAddress: true }) });
    })
  );

  router.post(
    '/vendor/orders/:id/status',
    requireVendor,
    asyncHandler(async (req, res) => {
      const order = await baseStore.get(model.COLLECTIONS.orders, String(req.params.id || ''));
      if (!order || order.vendorId !== req.vendorId) throw new HttpError(404, 'Order not found.');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const next = model.lower(body.status, 40);
      if (!model.ORDER_STATUSES.includes(next)) throw new HttpError(400, 'Choose a valid order status.');
      if (!model.canTransitionOrder(order.status, next)) {
        throw new HttpError(409, `An order that is ${order.status.replace(/_/g, ' ')} cannot move to ${next}.`);
      }

      const patch = { status: next, updatedAt: model.nowIso() };
      if (next === 'processing') patch.processingAt = patch.updatedAt;
      if (next === 'shipped') {
        const trackingNumber = model.clean(body.trackingNumber, 80);
        const carrier = model.clean(body.carrier, 80);
        if (!trackingNumber || !carrier) {
          throw new HttpError(400, 'Add the courier name and tracking number before marking this order shipped.');
        }
        patch.trackingNumber = trackingNumber;
        patch.carrier = carrier;
        patch.shippedAt = patch.updatedAt;
      }
      if (next === 'delivered') patch.deliveredAt = patch.updatedAt;
      if (next === 'cancelled') {
        patch.cancelledAt = patch.updatedAt;
        patch.cancelReason = model.clean(body.reason, 300) || 'Cancelled by vendor';
      }
      patch.timeline = [
        ...(Array.isArray(order.timeline) ? order.timeline : []),
        { status: next, at: patch.updatedAt, by: 'vendor', note: model.clean(body.note, 300) },
      ];
      const updated = await baseStore.update(model.COLLECTIONS.orders, order.id, patch);

      try {
        await sendOrderStatusUpdate({
          to: order.buyer && order.buyer.email,
          name: order.buyer && order.buyer.name,
          order: { id: order.orderNumber || order.id },
          status: next,
          trackingNumber: patch.trackingNumber || order.trackingNumber,
        });
      } catch (err) {
        console.warn(`[vendor] status email failed for ${order.id}: ${err.message}`);
      }

      res.json({ ok: true, order: model.orderVendorView(updated, { includeAddress: true }) });
    })
  );
}


function registerEarningsRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, requireVendor } = ctx;

  const vendorOrders = async (vendorId) =>
    (await baseStore.list(model.COLLECTIONS.orders)).filter((row) => row.vendorId === vendorId);

  const payoutMath = (orders, payouts) => {
    const holdCutoff = Date.now() - model.PAYOUT_HOLD_DAYS * 24 * 60 * 60 * 1000;
    const delivered = orders.filter((row) => row.status === 'delivered');
    const eligibleOrders = delivered.filter((row) => {
      const at = Date.parse(row.deliveredAt || row.createdAt || '');
      return Number.isFinite(at) && at <= holdCutoff;
    });
    const eligibleGross = model.money(eligibleOrders.reduce((sum, row) => sum + model.money(row.vendorPayout), 0));
    const committed = model.money(
      payouts
        .filter((row) => ['requested', 'approved', 'paid'].includes(row.status))
        .reduce((sum, row) => sum + model.money(row.amount), 0)
    );
    return {
      delivered,
      eligibleGross,
      committed,
      available: model.money(Math.max(0, eligibleGross - committed)),
      deliveredGross: model.money(delivered.reduce((sum, row) => sum + model.money(row.vendorPayout), 0)),
    };
  };

  router.get(
    '/vendor/earnings',
    requireVendor,
    asyncHandler(async (req, res) => {
      const [orders, allPayouts] = await Promise.all([
        vendorOrders(req.vendorId),
        baseStore.list(model.COLLECTIONS.payouts),
      ]);
      const mine = allPayouts.filter((row) => row.vendorId === req.vendorId);
      const math = payoutMath(orders, mine);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        summary: {
          deliveredOrders: math.delivered.length,
          deliveredGross: math.deliveredGross,
          eligibleGross: math.eligibleGross,
          committed: math.committed,
          available: math.available,
          minimum: model.PAYOUT_MIN_AMOUNT,
          holdDays: model.PAYOUT_HOLD_DAYS,
          bank: req.vendor.bankSummary || null,
          bankChangePending: Boolean(req.vendor.bankChangeRequest && req.vendor.bankChangeRequest.status === 'pending'),
        },
        orders: math.delivered.map((row) => model.orderVendorView(row)),
        payouts: mine
          .sort((a, b) => String(b.requestedAt || '').localeCompare(String(a.requestedAt || '')))
          .map((row) => ({
            id: row.id,
            amount: model.money(row.amount),
            status: row.status,
            requestedAt: row.requestedAt || null,
            paidAt: row.paidAt || null,
            reference: row.reference || '',
            note: row.note || '',
            reviewNote: row.reviewNote || '',
          })),
      });
    })
  );

  router.post(
    '/vendor/payouts',
    requireVendor,
    asyncHandler(async (req, res) => {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const amount = model.money(body.amount);
      if (!Number.isFinite(amount) || amount < model.PAYOUT_MIN_AMOUNT) {
        throw new HttpError(400, `The minimum payout request is ₹${model.PAYOUT_MIN_AMOUNT}.`);
      }
      if (!req.vendor.bankSummary || !req.vendor.bankDetails) {
        throw new HttpError(400, 'Add your bank account in Settings before requesting a payout.');
      }
      if (req.vendor.bankChangeRequest && req.vendor.bankChangeRequest.status === 'pending') {
        throw new HttpError(409, 'Your bank change is still under review. Payouts resume once it is approved.');
      }

      const [orders, allPayouts] = await Promise.all([
        vendorOrders(req.vendorId),
        baseStore.list(model.COLLECTIONS.payouts),
      ]);
      const mine = allPayouts.filter((row) => row.vendorId === req.vendorId);
      if (mine.some((row) => row.status === 'requested')) {
        throw new HttpError(409, 'You already have a payout awaiting review.');
      }
      const math = payoutMath(orders, mine);
      if (amount > math.available) {
        throw new HttpError(
          400,
          `You can request up to ₹${math.available}. Orders become payable ${model.PAYOUT_HOLD_DAYS} days after delivery.`
        );
      }

      const id = model.randomId('payout');
      const record = {
        id,
        vendorId: req.vendorId,
        vendorName: req.vendor.businessName,
        amount,
        status: 'requested',
        bankSummary: req.vendor.bankSummary,
        requestedAt: model.nowIso(),
        note: model.clean(body.note, 300),
      };
      await baseStore.set(model.COLLECTIONS.payouts, id, record);
      res.status(201).json({ ok: true, payout: record, message: 'Payout requested. We process payouts weekly.' });
    })
  );
}



/* -------------------------- platform super-admin --------------------------- */

function registerSuperRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, requireSuperAdmin, validate, emailOf } = ctx;
  const publicBaseUrl = ctx.publicBaseUrl;

  router.get(
    '/super/vendors/applications',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const status = model.clean(req.query.status, 40);
      const rows = (await baseStore.list(model.COLLECTIONS.applications))
        .filter((row) => !status || row.status === status)
        .sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        applications: rows.map((row) => model.applicationView(row)),
        counts: model.APPLICATION_STATUSES.reduce((counts, key) => {
          counts[key] = rows.filter((row) => row.status === key).length;
          return counts;
        }, {}),
      });
    })
  );

  router.get(
    '/super/vendors/applications/:id',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const application = await ctx.loadApplication(String(req.params.id || ''));
      res.json({ ok: true, application: model.applicationView(application) });
    })
  );

  router.post(
    '/super/vendors/applications/:id/approve',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const application = await ctx.loadApplication(String(req.params.id || ''));
      if (application.status === 'approved' || application.vendorId) {
        throw new HttpError(409, 'This application has already been approved.');
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      let password = String(body.password || '');
      if (password && password.length < 8) {
        throw new HttpError(400, 'A temporary password must be at least 8 characters.');
      }
      const generated = !password;
      if (!password) password = model.generatePassword();

      const vendors = await baseStore.list(model.COLLECTIONS.vendors);
      if (vendors.some((row) => model.lower(row.email) === model.lower(application.email))) {
        throw new HttpError(409, 'A vendor account already exists for this email.');
      }

      const now = model.nowIso();
      const vendorId = model.randomId('vend');
      const commission = model.commissionRate();
      const vendor = {
        id: vendorId,
        applicationId: application.id,
        businessName: application.businessName,
        contactName: application.contactName,
        email: application.email,
        // Task 14A: the sign-in identity is its own field, so a later change to
        // the contact email cannot lock the vendor out of the dashboard.
        loginEmail: model.normalizeEmail(application.email),
        emailVerified: true,
        phone: application.phone,
        phoneVerified: application.phoneVerified === true,
        address: application.address,
        addressParts: application.addressParts || {},
        category: application.category,
        gstNumber: application.gstNumber || '',
        panNumber: application.panNumber || '',
        bankDetails: application.bankDetails,
        bankSummary: application.bankSummary,
        bankChangeRequest: null,
        passwordHash: model.hashPassword(password),
        status: 'active',
        commissionRate: commission,
        loginUrl: `${publicBaseUrl(req)}/vendor/`,
        approvedAt: now,
        approvedBy: 'platform',
        createdAt: now,
        updatedAt: now,
      };
      await baseStore.set(model.COLLECTIONS.vendors, vendorId, vendor);
      const updatedApplication = await baseStore.update(model.COLLECTIONS.applications, application.id, {
        status: 'approved',
        vendorId,
        reviewedAt: now,
        reviewedBy: 'platform',
        reviewNotes: model.clean(body.notes, 500),
      });

      let emailStatus = 'missing';
      try {
        const sent = await sendVendorApproved({
          to: application.email,
          contactName: application.contactName,
          businessName: application.businessName,
          email: application.email,
          password,
          loginUrl: `${publicBaseUrl(req)}/vendor/`,
          commissionRate: commission,
        });
        emailStatus = sent && sent.ok ? 'sent' : sent && sent.skipped ? 'skipped' : 'failed';
      } catch (err) {
        emailStatus = 'failed';
        console.warn(`[vendor] approval email failed for ${application.id}: ${err.message}`);
      }

      res.status(201).json({
        ok: true,
        vendor: model.publicVendor(vendor),
        application: model.applicationView(updatedApplication),
        emailStatus,
        ...(generated ? { temporaryPassword: password } : {}),
        message: 'Vendor approved. Share the login details if email delivery is not configured.',
      });
    })
  );

  router.post(
    '/super/vendors/applications/:id/reject',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const application = await ctx.loadApplication(String(req.params.id || ''));
      if (application.status === 'approved') throw new HttpError(409, 'Approved applications cannot be rejected.');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const reason = model.clean(body.reason || body.notes, 500);
      if (!reason) throw new HttpError(400, 'Add a reason so the vendor knows what to fix.');
      const updated = await baseStore.update(model.COLLECTIONS.applications, application.id, {
        status: 'rejected',
        rejectionReason: reason,
        reviewNotes: model.clean(body.notes, 500),
        reviewedAt: model.nowIso(),
        reviewedBy: 'platform',
      });
      res.json({ ok: true, application: model.applicationView(updated), message: 'Application rejected.' });
    })
  );

  router.post(
    '/super/vendors/applications/:id/request-info',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const application = await ctx.loadApplication(String(req.params.id || ''));
      if (application.status === 'approved') throw new HttpError(409, 'This application is already approved.');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const note = model.clean(body.notes || body.reason, 500);
      if (!note) throw new HttpError(400, 'Describe the information you need from the vendor.');
      const updated = await baseStore.update(model.COLLECTIONS.applications, application.id, {
        status: 'more_info_required',
        reviewNotes: note,
        reviewedAt: model.nowIso(),
        reviewedBy: 'platform',
      });
      res.json({
        ok: true,
        application: model.applicationView(updated),
        message: 'Marked as awaiting more information.',
      });
    })
  );
}

function registerPlatformVendorRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, requireSuperAdmin } = ctx;

  router.get(
    '/super/vendors',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const [vendors, products, orders] = await Promise.all([
        baseStore.list(model.COLLECTIONS.vendors),
        baseStore.list(model.COLLECTIONS.products),
        baseStore.list(model.COLLECTIONS.orders),
      ]);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        vendors: vendors
          .sort((a, b) => String(b.approvedAt || '').localeCompare(String(a.approvedAt || '')))
          .map((vendor) => {
            const ownProducts = products.filter((row) => row.vendorId === vendor.id);
            const ownOrders = orders.filter((row) => row.vendorId === vendor.id);
            const delivered = ownOrders.filter((row) => row.status === 'delivered');
            return {
              ...model.publicVendor(vendor),
              stats: {
                products: ownProducts.length,
                publishedProducts: ownProducts.filter((row) => row.status === 'published').length,
                pendingProducts: ownProducts.filter((row) => row.status === 'pending_moderation').length,
                orders: ownOrders.length,
                deliveredOrders: delivered.length,
                grossSales: model.money(delivered.reduce((sum, row) => sum + model.money(row.vendorPayout), 0)),
              },
            };
          }),
      });
    })
  );

  router.post(
    '/super/vendors/:id/status',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const vendor = await baseStore.get(model.COLLECTIONS.vendors, String(req.params.id || ''));
      if (!vendor) throw new HttpError(404, 'Vendor not found.');
      const status = model.lower(req.body && req.body.status, 40);
      if (!['active', 'suspended'].includes(status)) {
        throw new HttpError(400, 'Vendor status must be active or suspended.');
      }
      const updated = await baseStore.update(model.COLLECTIONS.vendors, vendor.id, {
        status,
        updatedAt: model.nowIso(),
      });
      res.json({ ok: true, vendor: model.publicVendor(updated), message: `Vendor marked ${status}.` });
    })
  );

  router.post(
    '/super/vendors/:id/bank/approve',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const vendor = await baseStore.get(model.COLLECTIONS.vendors, String(req.params.id || ''));
      if (!vendor) throw new HttpError(404, 'Vendor not found.');
      const change = vendor.bankChangeRequest;
      if (!change || change.status !== 'pending' || !change.bankDetails) {
        throw new HttpError(409, 'There is no pending bank change for this vendor.');
      }
      const updated = await baseStore.update(model.COLLECTIONS.vendors, vendor.id, {
        bankDetails: change.bankDetails,
        bankSummary: change.bankSummary,
        bankChangeRequest: null,
        updatedAt: model.nowIso(),
      });
      res.json({ ok: true, vendor: model.publicVendor(updated), message: 'Bank account updated.' });
    })
  );

  router.post(
    '/super/vendors/:id/bank/reject',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const vendor = await baseStore.get(model.COLLECTIONS.vendors, String(req.params.id || ''));
      if (!vendor) throw new HttpError(404, 'Vendor not found.');
      if (!vendor.bankChangeRequest) throw new HttpError(409, 'There is no pending bank change.');
      const note = model.clean(req.body && (req.body.reason || req.body.note), 300);
      const updated = await baseStore.update(model.COLLECTIONS.vendors, vendor.id, {
        bankChangeRequest: {
          status: 'rejected',
          bankSummary: vendor.bankChangeRequest.bankSummary,
          requestedAt: vendor.bankChangeRequest.requestedAt,
          reviewNote: note || 'Rejected by platform',
          reviewedAt: model.nowIso(),
        },
        updatedAt: model.nowIso(),
      });
      res.json({ ok: true, vendor: model.publicVendor(updated), message: 'Bank change rejected.' });
    })
  );
}

function registerModerationRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, requireSuperAdmin } = ctx;

  router.get(
    '/super/vendors/products',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const status = model.clean(req.query.status, 40) || 'pending_moderation';
      const vendorId = model.clean(req.query.vendorId, 80);
      const q = model.lower(req.query.q, 120);
      const all = await baseStore.list(model.COLLECTIONS.products);
      const rows = all
        .filter((row) => status === 'all' || row.status === status)
        .filter((row) => !vendorId || row.vendorId === vendorId)
        .filter((row) => {
          if (!q) return true;
          return `${row.name} ${row.sku} ${row.vendorName} ${(row.tags || []).join(' ')}`
            .toLowerCase()
            .includes(q);
        })
        .sort((a, b) =>
          String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''))
        );
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        products: rows.map((row) => model.publicProduct(row)),
        counts: {
          all: all.length,
          ...model.PRODUCT_STATUSES.reduce((counts, key) => {
            counts[key] = all.filter((row) => row.status === key).length;
            return counts;
          }, {}),
          low_stock: all.filter(
            (row) =>
              model.asInt(row.stock, 0) > 0 &&
              model.asInt(row.stock, 0) <= model.asInt(row.lowStockThreshold, 5)
          ).length,
          out_of_stock: all.filter((row) => model.asInt(row.stock, 0) === 0).length,
        },
        categories: model.CATEGORIES.map((id) => ({ id, label: model.CATEGORY_LABELS[id] })),
        statuses: model.PRODUCT_STATUSES,
      });
    })
  );

  router.get(
    '/super/vendors/products/:id',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const product = await baseStore.get(model.COLLECTIONS.products, String(req.params.id || ''));
      if (!product) throw new HttpError(404, 'Product not found.');
      const vendor = await baseStore.get(model.COLLECTIONS.vendors, product.vendorId);
      res.json({
        ok: true,
        product: model.publicProduct(product),
        vendor: vendor ? model.publicVendor(vendor) : null,
      });
    })
  );

  router.put(
    '/super/vendors/products/:id',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const product = await baseStore.get(model.COLLECTIONS.products, String(req.params.id || ''));
      if (!product) throw new HttpError(404, 'Product not found.');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const fields = ctx.validate(() => model.normalizeProduct(body, { existing: product }));
      const status = model.PRODUCT_STATUSES.includes(model.lower(body.status, 40))
        ? model.lower(body.status, 40)
        : product.status || 'draft';
      let vendorId = product.vendorId;
      let vendor = await baseStore.get(model.COLLECTIONS.vendors, vendorId);
      if (body.vendorId !== undefined && model.clean(body.vendorId, 80) !== product.vendorId) {
        vendorId = model.clean(body.vendorId, 80);
        vendor = await baseStore.get(model.COLLECTIONS.vendors, vendorId);
        if (!vendor) throw new HttpError(400, 'Choose an existing vendor.');
      }
      const now = model.nowIso();
      const patch = {
        ...fields,
        status,
        vendorId,
        vendorName: vendor ? vendor.businessName : product.vendorName,
        updatedAt: now,
      };
      if (status === 'published' && !product.publishedAt) patch.publishedAt = now;
      if (status === 'published') patch.moderatedAt = now;
      if (status === 'published') patch.suspendedAt = null;
      if (status === 'suspended') patch.suspendedAt = now;
      if (status === 'archived') patch.archivedAt = now;
      if (status === 'rejected') {
        patch.rejectionReason = model.clean(body.rejectionReason || body.reason, 500) || product.rejectionReason || null;
      }
      if (status !== 'rejected') patch.rejectionReason = null;
      const updated = await baseStore.update(model.COLLECTIONS.products, product.id, patch);
      if (ctx.audit && typeof ctx.audit.logAudit === 'function') {
        await ctx.audit.logAudit(
          req,
          'marketplace.product.master-update',
          'product',
          product.id,
          {
            name: product.name,
            status: product.status,
            vendorId: product.vendorId,
            price: model.money(product.price),
            stock: model.asInt(product.stock, 0),
          },
          {
            name: updated.name,
            status: updated.status,
            vendorId: updated.vendorId,
            price: model.money(updated.price),
            stock: model.asInt(updated.stock, 0),
          }
        );
      }
      res.json({
        ok: true,
        product: model.publicProduct(updated),
        message: 'Product updated by the platform.',
      });
    })
  );

  router.post(
    '/super/vendors/products/:id/approve',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const product = await baseStore.get(model.COLLECTIONS.products, String(req.params.id || ''));
      if (!product) throw new HttpError(404, 'Product not found.');
      const vendor = await baseStore.get(model.COLLECTIONS.vendors, product.vendorId);
      if (!vendor || vendor.status !== 'active') {
        throw new HttpError(409, 'The vendor account must be active before approving products.');
      }
      const now = model.nowIso();
      const updated = await baseStore.update(model.COLLECTIONS.products, product.id, {
        status: 'published',
        rejectionReason: null,
        editRequested: false,
        editRequestNote: '',
        moderatedAt: now,
        publishedAt: product.publishedAt || now,
        vendorName: vendor.businessName,
        updatedAt: now,
      });
      res.json({ ok: true, product: model.publicProduct(updated), message: 'Product published.' });
    })
  );

  router.post(
    '/super/vendors/products/:id/reject',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const product = await baseStore.get(model.COLLECTIONS.products, String(req.params.id || ''));
      if (!product) throw new HttpError(404, 'Product not found.');
      const reason = model.clean(req.body && (req.body.reason || req.body.notes), 500);
      if (!reason) throw new HttpError(400, 'Add a rejection reason so the vendor can fix the listing.');
      const updated = await baseStore.update(model.COLLECTIONS.products, product.id, {
        status: 'rejected',
        rejectionReason: reason,
        moderatedAt: model.nowIso(),
        updatedAt: model.nowIso(),
      });
      res.json({ ok: true, product: model.publicProduct(updated), message: 'Product rejected.' });
    })
  );

  router.post(
    '/super/vendors/products/:id/request-edits',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const product = await baseStore.get(model.COLLECTIONS.products, String(req.params.id || ''));
      if (!product) throw new HttpError(404, 'Product not found.');
      const note = model.clean(req.body && (req.body.notes || req.body.reason), 500);
      if (!note) throw new HttpError(400, 'Describe the edits the vendor needs to make.');
      const updated = await baseStore.update(model.COLLECTIONS.products, product.id, {
        status: 'draft',
        editRequested: true,
        editRequestNote: note,
        moderatedAt: model.nowIso(),
        updatedAt: model.nowIso(),
      });
      res.json({ ok: true, product: model.publicProduct(updated), message: 'Edits requested.' });
    })
  );
}

function registerPayoutAdminRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, requireSuperAdmin } = ctx;

  const payoutView = (row) => ({
    id: row.id,
    vendorId: row.vendorId,
    vendorName: row.vendorName || '',
    amount: model.money(row.amount),
    status: row.status,
    bank: row.bankSummary || null,
    requestedAt: row.requestedAt || null,
    approvedAt: row.approvedAt || null,
    paidAt: row.paidAt || null,
    reference: row.reference || '',
    note: row.note || '',
    reviewNote: row.reviewNote || '',
  });

  router.get(
    '/super/vendors/payouts',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const status = model.clean(req.query.status, 40);
      const rows = (await baseStore.list(model.COLLECTIONS.payouts))
        .filter((row) => !status || row.status === status)
        .sort((a, b) => String(b.requestedAt || '').localeCompare(String(a.requestedAt || '')));
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        payouts: rows.map(payoutView),
        counts: ['requested', 'approved', 'paid', 'rejected', 'cancelled'].reduce((counts, key) => {
          counts[key] = rows.filter((row) => row.status === key).length;
          return counts;
        }, {}),
      });
    })
  );

  router.post(
    '/super/vendors/payouts/:id/approve',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const payout = await baseStore.get(model.COLLECTIONS.payouts, String(req.params.id || ''));
      if (!payout) throw new HttpError(404, 'Payout not found.');
      if (payout.status !== 'requested') throw new HttpError(409, 'Only requested payouts can be approved.');
      const updated = await baseStore.update(model.COLLECTIONS.payouts, payout.id, {
        status: 'approved',
        approvedAt: model.nowIso(),
        approvedBy: 'platform',
      });
      res.json({ ok: true, payout: payoutView(updated), message: 'Payout approved. Mark it paid after the transfer.' });
    })
  );

  router.post(
    '/super/vendors/payouts/:id/paid',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const payout = await baseStore.get(model.COLLECTIONS.payouts, String(req.params.id || ''));
      if (!payout) throw new HttpError(404, 'Payout not found.');
      if (!['requested', 'approved'].includes(payout.status)) {
        throw new HttpError(409, 'This payout cannot be marked paid.');
      }
      const reference = model.clean(req.body && (req.body.reference || req.body.utr), 120);
      if (!reference) throw new HttpError(400, 'Add the bank transfer reference (UTR).');
      const updated = await baseStore.update(model.COLLECTIONS.payouts, payout.id, {
        status: 'paid',
        paidAt: model.nowIso(),
        reference,
        reviewNote: model.clean(req.body && req.body.note, 300),
      });
      res.json({ ok: true, payout: payoutView(updated), message: 'Payout marked paid.' });
    })
  );

  router.post(
    '/super/vendors/payouts/:id/reject',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const payout = await baseStore.get(model.COLLECTIONS.payouts, String(req.params.id || ''));
      if (!payout) throw new HttpError(404, 'Payout not found.');
      if (!['requested', 'approved'].includes(payout.status)) {
        throw new HttpError(409, 'This payout cannot be rejected.');
      }
      const reason = model.clean(req.body && (req.body.reason || req.body.note), 300);
      if (!reason) throw new HttpError(400, 'Add a reason for rejecting the payout.');
      const updated = await baseStore.update(model.COLLECTIONS.payouts, payout.id, {
        status: 'rejected',
        reviewNote: reason,
        reviewedAt: model.nowIso(),
      });
      res.json({ ok: true, payout: payoutView(updated), message: 'Payout rejected.' });
    })
  );
}

/* --------------------------- public gift shop ------------------------------ */

function registerStorefrontRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, limitByIp } = ctx;

  const activeVendors = async () =>
    (await baseStore.list(model.COLLECTIONS.vendors)).filter((row) => row.status === 'active');

  router.get('/marketplace/categories', (req, res) => {
    res.json({ ok: true, categories: ctx.categoryPayload() });
  });

  router.get(
    '/marketplace/shipping/quote',
    asyncHandler(async (req, res) => {
      let settings = null;
      try {
        settings = await baseStore.get('config', 'shipping');
      } catch {
        settings = null;
      }
      const quote = await shippingModel.quoteShipping(settings, {
        subtotal: req.query.subtotal,
        country: req.query.country || 'IN',
        pincode: req.query.pincode,
        weightGrams: req.query.weightGrams,
        deliveryType: req.query.deliveryType,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, quote, deliveryTypes: model.DELIVERY_TYPES });
    })
  );

  router.get(
    '/marketplace/products',
    asyncHandler(async (req, res) => {
      const [products, vendors] = await Promise.all([
        baseStore.list(model.COLLECTIONS.products),
        activeVendors(),
      ]);
      const activeIds = new Set(vendors.map((row) => row.id));
      const q = model.lower(req.query.q, 120);
      const category = model.normalizeCategory(req.query.category);
      const vendorId = model.clean(req.query.vendorId, 80);
      const productId = model.clean(req.query.product || req.query.productId, 80);
      const purpose = model.lower(req.query.purpose, 30);
      const state = model.normalizeStateName(req.query.state);
      const pincode = model.clean(req.query.pincode, 10).replace(/\D/g, '');
      const sort = model.lower(req.query.sort, 20) || 'newest';
      const page = Math.max(1, model.asInt(req.query.page, 1));
      const limit = Math.min(48, Math.max(1, model.asInt(req.query.limit, 24)));

      let rows = products
        .filter((row) => row.status === 'published' && activeIds.has(row.vendorId))
        .filter((row) => !productId || row.id === productId)
        .filter((row) => !category || row.category === category)
        .filter((row) => !vendorId || row.vendorId === vendorId)
        .filter((row) => purpose !== 'return-gift' || Boolean(row.returnGift && row.returnGift.enabled))
        .filter((row) => model.productServes(row, { state, pincode }))
        .filter((row) => {
          if (!q) return true;
          return `${row.name} ${row.description} ${row.sku} ${row.vendorName}`.toLowerCase().includes(q);
        });

      const priceOf = (row) => {
        const price = model.money(row.price);
        const sale = row.salePrice === null || row.salePrice === undefined ? null : model.money(row.salePrice);
        return sale && sale < price ? sale : price;
      };
      if (sort === 'price_asc') rows = rows.sort((a, b) => priceOf(a) - priceOf(b));
      else if (sort === 'price_desc') rows = rows.sort((a, b) => priceOf(b) - priceOf(a));
      else rows = rows.sort((a, b) => String(b.publishedAt || b.createdAt || '').localeCompare(String(a.publishedAt || a.createdAt || '')));

      const total = rows.length;
      const start = (page - 1) * limit;
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.json({
        ok: true,
        products: rows.slice(start, start + limit).map((row) => model.publicProduct(row)),
        pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
        categories: ctx.categoryPayload(),
        states: model.INDIAN_STATES,
        filters: { purpose: purpose || 'gift', state, pincode },
      });
    })
  );

  router.get(
    '/marketplace/vendors',
    asyncHandler(async (req, res) => {
      const [vendors, products] = await Promise.all([
        activeVendors(),
        baseStore.list(model.COLLECTIONS.products),
      ]);
      const rows = vendors
        .map((vendor) => ({
          ...model.publicVendor(vendor),
          productCount: products.filter((row) => row.vendorId === vendor.id && row.status === 'published').length,
        }))
        .filter((row) => row.productCount > 0)
        .sort((a, b) => b.productCount - a.productCount || a.businessName.localeCompare(b.businessName));
      res.setHeader('Cache-Control', 'public, max-age=120');
      res.json({ ok: true, vendors: rows });
    })
  );

  router.get(
    '/marketplace/vendors/:id',
    asyncHandler(async (req, res) => {
      const vendor = await baseStore.get(model.COLLECTIONS.vendors, String(req.params.id || ''));
      if (!vendor || vendor.status !== 'active') throw new HttpError(404, 'Vendor not found.');
      const state = model.normalizeStateName(req.query.state);
      const pincode = model.clean(req.query.pincode, 10).replace(/\D/g, '');
      const products = (await baseStore.list(model.COLLECTIONS.products))
        .filter((row) => row.vendorId === vendor.id && row.status === 'published')
        .filter((row) => model.productServes(row, { state, pincode }))
        .sort((a, b) => String(b.publishedAt || b.createdAt || '').localeCompare(String(a.publishedAt || a.createdAt || '')));
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.json({
        ok: true,
        vendor: model.publicVendor(vendor),
        products: products.map((row) => model.publicProduct(row)),
      });
    })
  );

  router.get(
    '/marketplace/images/:id',
    asyncHandler(async (req, res) => {
      const image = await baseStore.get(model.COLLECTIONS.images, String(req.params.id || ''));
      if (!image) throw new HttpError(404, 'Image not found.');
      if (/^https:\/\//i.test(String(image.url || ''))) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        return res.redirect(302, image.url);
      }
      if (!image.filename) throw new HttpError(404, 'Image not found.');
      const filename = path.basename(String(image.filename));
      const folder = image.folder && path.isAbsolute(String(image.folder)) ? String(image.folder) : IMAGE_DIR;
      const filePath = path.join(folder, filename);
      if (!fs.existsSync(filePath)) throw new HttpError(404, 'Image not found.');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.type(image.mime || 'application/octet-stream');
      res.sendFile(filePath);
    })
  );
}

function registerCheckoutRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, limitByIp, paymentProviderFor } = ctx;
  const platformClient = ctx.platform;

  const tokenHash = (token) => crypto.createHash('sha256').update(String(token || '')).digest('hex');
  const orderQuantity = (order) =>
    (Array.isArray(order && order.items) ? order.items : []).reduce(
      (sum, line) => sum + model.asInt(line && line.qty, 0),
      0
    );

  async function commissionPolicyForVendor(vendor) {
    let globalPolicy = {};
    try {
      const config = platformClient && typeof platformClient.get === 'function' ? await platformClient.get(true) : {};
      globalPolicy = (config && config.commission && config.commission.vendor) || {};
    } catch (err) {
      console.warn(`[marketplace] vendor commission config unavailable: ${err.message}`);
      globalPolicy = { percentage: model.commissionRate() };
    }
    return model.effectiveVendorCommissionPolicy(globalPolicy, vendor);
  }
  const effectivePrice = (product) => {
    const price = model.money(product.price);
    const sale = product.salePrice === null || product.salePrice === undefined ? null : model.money(product.salePrice);
    return sale && sale < price ? sale : price;
  };

  /**
   * Coupons apply to merchandise only, split across vendors in proportion to
   * their subtotal. Commission and vendor payable are recalculated on the
   * discounted subtotal so the commission ledger always reconciles.
   */
  const applyCouponDiscount = (orders, couponQuote) => {
    const baseTotal = model.money(orders.reduce((sum, order) => sum + order.subtotal, 0));
    if (!couponQuote || !(baseTotal > 0)) return 0;
    const wanted = model.money(Math.min(Number(couponQuote.discount) || 0, baseTotal));
    if (!(wanted > 0)) return 0;

    let remaining = wanted;
    let appliedTotal = 0;
    orders.forEach((order, index) => {
      const share =
        index === orders.length - 1
          ? remaining
          : model.money((wanted * order.subtotal) / baseTotal);
      const applied = model.money(Math.min(order.subtotal, share, remaining));
      remaining = model.money(remaining - applied);
      if (!(applied > 0)) return;

      const discountedSubtotal = model.money(order.subtotal - applied);
      const split = model.vendorSaleSplit(
        discountedSubtotal,
        order.commissionPolicy || { mode: 'percentage', percentage: order.commissionRate },
        orderQuantity(order)
      );
      order.subtotalBeforeDiscount = order.subtotal;
      order.subtotal = discountedSubtotal;
      order.total = model.money(discountedSubtotal + order.shippingFee);
      order.platformCommission = split.platformCommission;
      order.vendorPayout = split.vendorPayable;
      order.commissionMode = split.commissionMode;
      order.couponId = couponQuote.coupon && couponQuote.coupon.id;
      order.couponCode = couponQuote.coupon && couponQuote.coupon.code;
      order.couponDiscount = applied;
      appliedTotal = model.money(appliedTotal + applied);
    });
    return appliedTotal;
  };

  router.post(
    '/marketplace/coupon-preview',
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 60, 60 * 60 * 1000, 'marketplace-coupon-preview');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) throw new HttpError(400, 'Add a gift to your bag before applying a coupon.');
      if (items.length > 40) throw new HttpError(400, 'Too many different products in one order.');

      const code = coupons.normalizeCode(body.code || body.couponCode);
      if (!code) throw new HttpError(400, 'Enter a coupon code.');

      const products = await baseStore.list(model.COLLECTIONS.products);
      const productMap = new Map(products.map((row) => [row.id, row]));
      const wanted = new Map();
      for (const item of items) {
        const productId = model.clean(item && (item.productId || item.id), 80);
        const qty = Math.max(0, model.asInt(item && item.qty, 0));
        const purpose = model.lower(item && (item.purpose || item.channel), 30) === 'return-gift' ? 'return-gift' : 'gift';
        if (!productId || qty < 1) throw new HttpError(400, 'Each gift needs a product and a quantity of at least 1.');
        const key = `${productId}|${purpose}`;
        wanted.set(key, { productId, purpose, qty: (wanted.get(key)?.qty || 0) + qty });
      }
      if ([...wanted.values()].some((line) => line.qty > (line.purpose === 'return-gift' ? 500 : 20))) {
        throw new HttpError(
          400,
          'A normal gift is limited to 20 pieces; a return-gift line is limited to 500 pieces.'
        );
      }

      let subtotal = 0;
      for (const { productId, purpose, qty } of wanted.values()) {
        const product = productMap.get(productId);
        if (!product || product.status !== 'published') {
          throw new HttpError(409, 'One of the gifts is no longer available. Please refresh the gift shop.');
        }
        if (model.asInt(product.stock, 0) < qty) {
          throw new HttpError(409, `Only ${model.asInt(product.stock, 0)} of ${product.name} are left in stock.`);
        }
        subtotal += model.priceLine(product, qty, purpose).lineTotal;
      }
      const merchandiseTotal = model.money(subtotal);
      const quote = await coupons.quote(baseStore, {
        code,
        planId: 'marketplace',
        amount: merchandiseTotal,
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        valid: quote.valid,
        reason: quote.reason,
        code: quote.coupon ? quote.coupon.code : code,
        discount: quote.discount,
        subtotal: merchandiseTotal,
        total: quote.finalAmount,
      });
    })
  );

  router.post(
    '/marketplace/checkout',
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 12, 10 * 60 * 1000, 'marketplace-checkout');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) throw new HttpError(400, 'Your gift bag is empty.');
      if (items.length > 40) throw new HttpError(400, 'Too many different products in one order.');

      const buyerInput = body.buyer && typeof body.buyer === 'object' ? body.buyer : {};
      const buyer = {
        name: model.clean(buyerInput.name || body.buyerName || body.name, 120),
        email: model.normalizeEmail(buyerInput.email || body.email),
        phone: model.normalizePhone(buyerInput.phone || body.phone),
      };
      if (buyer.name.length < 2) throw new HttpError(400, 'Enter the name for this order.');
      if (!buyer.email) throw new HttpError(400, 'Enter a valid email so we can send the order confirmation.');
      if (!buyer.phone) throw new HttpError(400, 'Enter a valid delivery phone number.');
      const requestedDelivery = model.lower(body.deliveryType, 20);
      const deliveryType = model.DELIVERY_TYPES.includes(requestedDelivery) ? requestedDelivery : 'invitee';
      const addressInput =
        deliveryType === 'host'
          ? body.hostAddress || body.deliveryAddress || body.shippingAddress || body.address || body
          : body.shippingAddress || body.address || body;
      const shippingAddress = model.normalizePostalAddress(addressInput);
      let shippingSettings = null;
      try {
        shippingSettings = await baseStore.get('config', 'shipping');
      } catch {
        shippingSettings = null;
      }

      const [products, vendors] = await Promise.all([
        baseStore.list(model.COLLECTIONS.products),
        baseStore.list(model.COLLECTIONS.vendors),
      ]);
      const vendorMap = new Map(vendors.map((row) => [row.id, row]));
      const productMap = new Map(products.map((row) => [row.id, row]));
      const wanted = new Map();
      for (const item of items) {
        const productId = model.clean(item && (item.productId || item.id), 80);
        const qty = Math.max(0, model.asInt(item && item.qty, 0));
        // Return-gift pricing is only available when the buyer is the host.
        const purpose =
          deliveryType === 'host' && model.lower(item && (item.purpose || item.channel), 30) === 'return-gift'
            ? 'return-gift'
            : 'gift';
        if (!productId || qty < 1) throw new HttpError(400, 'Each gift needs a product and a quantity of at least 1.');
        const key = `${productId}|${purpose}`;
        wanted.set(key, { productId, purpose, qty: (wanted.get(key)?.qty || 0) + qty });
      }
      if ([...wanted.values()].some((line) => line.qty > (line.purpose === 'return-gift' ? 500 : 20))) {
        throw new HttpError(
          400,
          'A normal gift is limited to 20 pieces; a return-gift line is limited to 500 pieces.'
        );
      }

      const groups = new Map();
      for (const { productId, purpose, qty } of wanted.values()) {
        const product = productMap.get(productId);
        if (!product || product.status !== 'published') {
          throw new HttpError(409, 'One of the gifts is no longer available. Please refresh the gift shop.');
        }
        const vendor = vendorMap.get(product.vendorId);
        if (!vendor || vendor.status !== 'active') {
          throw new HttpError(409, `${product.name} is temporarily unavailable.`);
        }
        if (model.asInt(product.stock, 0) < qty) {
          throw new HttpError(409, `Only ${model.asInt(product.stock, 0)} of ${product.name} are left in stock.`);
        }
        if (!model.productServes(product, { state: shippingAddress.state, pincode: shippingAddress.pincode })) {
          throw new HttpError(
            409,
            `${product.name} is not delivered to ${shippingAddress.city || shippingAddress.state} (${shippingAddress.pincode}). Remove it or choose another address.`
          );
        }
        const pricing = model.priceLine(product, qty, purpose);
        const line = {
          productId: product.id,
          name: product.name,
          sku: product.sku || '',
          qty,
          purpose,
          purposeLabel: purpose === 'return-gift' ? 'Return gift' : 'Gift',
          unitPrice: pricing.unitPrice,
          lineTotal: pricing.lineTotal,
          bundleQty: pricing.bundleQty,
          bundlePrice: pricing.bundlePrice,
          bundleCount: pricing.bundleCount,
          image: Array.isArray(product.images) && product.images[0] ? product.images[0] : '',
          weightGrams: model.asInt(product.weightGrams, 500) * qty,
        };
        if (!groups.has(vendor.id)) groups.set(vendor.id, { vendor, items: [], weightGrams: 0 });
        const group = groups.get(vendor.id);
        group.items.push(line);
        group.weightGrams += line.weightGrams;
      }

      const now = model.nowIso();
      const checkoutId = model.randomId('mkt');
      const checkoutToken = crypto.randomBytes(24).toString('hex');
      const orders = [];
      for (const { vendor, items: lines, weightGrams } of groups.values()) {
        const subtotal = model.money(lines.reduce((sum, line) => sum + line.lineTotal, 0));
        const shipping = await shippingModel.quoteShipping(shippingSettings, {
          subtotal,
          country: shippingAddress.country,
          pincode: shippingAddress.pincode,
          weightGrams,
          deliveryType,
        });
        const shippingFee = model.money(shipping.fee);
        const policy = await commissionPolicyForVendor(vendor);
        const quantity = lines.reduce((sum, line) => sum + model.asInt(line.qty, 0), 0);
        const split = model.vendorSaleSplit(subtotal, policy, quantity);
        const rate = policy.mode === 'percentage' ? policy.percentage : 0;
        orders.push({
          id: model.randomId('mord'),
          orderNumber: `LM-${String(Date.now()).slice(-6)}-${orders.length + 1}`,
          checkoutId,
          tenantId: model.clean(body.tenantId || body.site, 80),
          tenantSlug: model.clean(body.tenantSlug || body.site, 80),
          vendorId: vendor.id,
          vendorName: vendor.businessName,
          buyer,
          shippingAddress,
          deliveryType,
          deliveryTypeLabel: model.DELIVERY_TYPE_LABELS[deliveryType],
          shippingProvider: shipping.providerId,
          shippingProviderName: shipping.providerName,
          shippingMode: shipping.mode,
          shippingEta: shipping.eta || '',
          shippingQuoteSource: shipping.source,
          shippingQuoteReason: shipping.reason || '',
          giftNote: model.clean(body.giftNote, 500),
          items: lines,
          subtotal,
          shippingFee,
          total: model.money(subtotal + shippingFee),
          platformCommission: split.platformCommission,
          vendorPayout: split.vendorPayable,
          commissionRate: rate,
          commissionMode: split.commissionMode,
          commissionPolicy: split.commissionPolicy,
          commissionWaived: split.commissionWaived || '',
          currency: 'INR',
          status: 'pending_payment',
          paymentProvider: 'cashfree',
          paymentOrderId: checkoutId,
          timeline: [{ status: 'pending_payment', at: now, by: 'buyer' }],
          createdAt: now,
          updatedAt: now,
        });
      }
      const merchandiseTotal = model.money(orders.reduce((sum, order) => sum + order.subtotal, 0));
      let couponQuote = null;
      let discountAmount = 0;
      const wantedCoupon = coupons.normalizeCode(body.couponCode || body.coupon);
      if (wantedCoupon) {
        try {
          couponQuote = await coupons.consume(baseStore, wantedCoupon, {
            // Gift-shop coupons opt in by leaving applicablePlans empty; a
            // platform-plan coupon must not leak into marketplace orders.
            planId: 'marketplace',
            amount: merchandiseTotal,
          });
        } catch (err) {
          throw new HttpError(Number(err.status) || 400, err.message);
        }
        discountAmount = applyCouponDiscount(orders, couponQuote);
      }
      const amount = model.money(orders.reduce((sum, order) => sum + order.total, 0));
      if (!(amount > 0)) {
        if (couponQuote) await coupons.release(baseStore, couponQuote.coupon && couponQuote.coupon.id);
        throw new HttpError(400, 'This coupon covers the full gift-shop order. Please adjust your bag.');
      }
      const baseUrl = String(ctx.publicBaseUrl(req)).replace(/\/+$/, '');
      const provider = await paymentProviderFor();
      let created;
      try {
        created = await provider.createOrder({
          orderId: checkoutId,
          amount,
          currency: 'INR',
          customer: { id: buyer.phone, name: buyer.name, email: buyer.email, phone: buyer.phone },
          notes: { kind: 'marketplace', vendors: String(groups.size), deliveryType },
          returnUrl: `${baseUrl}/gift-shop/?checkout=${encodeURIComponent(checkoutId)}&token=${checkoutToken}`,
          notifyUrl: `${baseUrl}/api/webhooks/cashfree`,
        });
      } catch (err) {
        if (couponQuote) await coupons.release(baseStore, couponQuote.coupon && couponQuote.coupon.id);
        throw new HttpError(Number(err.status) || 502, err.message);
      }

      const checkout = {
        id: checkoutId,
        kind: 'marketplace',
        vendorIds: [...groups.keys()],
        orderIds: orders.map((order) => order.id),
        buyer,
        shippingAddress,
        deliveryType,
        deliveryTypeLabel: model.DELIVERY_TYPE_LABELS[deliveryType],
        tenantId: model.clean(body.tenantId || body.site, 80),
        tenantSlug: model.clean(body.tenantSlug || body.site, 80),
        amount,
        currency: 'INR',
        couponId: couponQuote ? couponQuote.coupon && couponQuote.coupon.id : '',
        couponCode: couponQuote ? couponQuote.coupon && couponQuote.coupon.code : '',
        couponDiscount: discountAmount,
        couponReleasedAt: '',
        status: 'pending_payment',
        paymentProvider: 'cashfree',
        paymentSessionId: created.paymentSessionId || '',
        mock: Boolean(created.mock),
        returnTokenHash: tokenHash(checkoutToken),
        siteBaseUrl: baseUrl,
        createdAt: now,
        updatedAt: now,
      };
      await Promise.all(orders.map((order) => baseStore.set(model.COLLECTIONS.orders, order.id, order)));
      await baseStore.set(model.COLLECTIONS.pendingCarts, checkoutId, checkout);

      res.status(201).json({
        ok: true,
        checkout: {
          id: checkoutId,
          amount,
          currency: 'INR',
          discount: discountAmount,
          couponCode: couponQuote ? couponQuote.coupon && couponQuote.coupon.code : '',
          deliveryType,
          deliveryTypeLabel: model.DELIVERY_TYPE_LABELS[deliveryType],
          shipping: {
            total: model.money(orders.reduce((sum, order) => sum + order.shippingFee, 0)),
            provider: orders[0] ? orders[0].shippingProviderName : 'Manual shipping',
            eta: orders[0] ? orders[0].shippingEta : '',
          },
          provider: 'cashfree',
          paymentSessionId: created.paymentSessionId || '',
          checkoutUrl: created.checkoutUrl || '',
          environment:
            created.environment ||
            (String(process.env.CASHFREE_ENV).toLowerCase() === 'production' ? 'production' : 'sandbox'),
          mock: Boolean(created.mock),
          orders: orders.map((order) => ({
            id: order.id,
            orderNumber: order.orderNumber,
            vendorName: order.vendorName,
            total: order.total,
          })),
          ...(created.mock ? { returnToken: checkoutToken } : {}),
        },
      });
    })
  );
}

/**
 * Marks a paid gift-shop checkout as complete: paid vendor orders, stock
 * movements, commission ledger entries and the two confirmation emails.
 * Cashfree retries webhooks, so every write is guarded against a replay.
 */
async function completeMarketplaceOrder(ctx, { checkoutId, orderId, provider } = {}) {
  const { baseStore, HttpError } = ctx;
  let checkout = checkoutId
    ? await baseStore.get(model.COLLECTIONS.pendingCarts, String(checkoutId))
    : null;
  if (!checkout && orderId) {
    const order = await baseStore.get(model.COLLECTIONS.orders, String(orderId));
    if (order && order.checkoutId) {
      checkout = await baseStore.get(model.COLLECTIONS.pendingCarts, order.checkoutId);
    }
  }
  if (!checkout) throw new HttpError(404, 'Marketplace checkout not found.');
  if (checkout.status === 'paid') {
    return { ok: true, duplicate: true, checkoutId: checkout.id, orderIds: checkout.orderIds || [] };
  }
  if (provider && provider.configured && !checkout.mock) {
    let live;
    try {
      live = await provider.fetchOrder(checkout.id);
    } catch (err) {
      throw new HttpError(Number(err.status) || 502, `Cashfree order verification failed: ${err.message}`);
    }
    if (live.status !== 'PAID') {
      throw new HttpError(409, `Cashfree still reports this gift-shop order as ${live.status || 'unpaid'}.`);
    }
    if (Number(live.amount) > 0 && Number(live.amount) !== Number(checkout.amount)) {
      throw new HttpError(409, 'Cashfree reported an amount that does not match the gift-shop checkout.');
    }
  }

  await baseStore.update(model.COLLECTIONS.pendingCarts, checkout.id, {
    status: 'processing',
    updatedAt: model.nowIso(),
  });
  const orders = await Promise.all(
    (checkout.orderIds || []).map((id) => baseStore.get(model.COLLECTIONS.orders, id))
  );
  const ledger = await baseStore.list(model.COLLECTIONS.ledger);
  const paidAt = model.nowIso();

  for (const order of orders.filter(Boolean)) {
    if (['paid', 'processing', 'shipped', 'delivered'].includes(order.status)) continue;
    if (!order.stockApplied) {
      const productIds = new Set((order.items || []).map((line) => line.productId));
      const products = (await baseStore.list(model.COLLECTIONS.products)).filter((row) => productIds.has(row.id));
      await Promise.all(
        products.map((product) => {
          const line = (order.items || []).find((row) => row.productId === product.id);
          const qty = line ? model.asInt(line.qty, 0) : 0;
          const stock = model.asInt(product.stock, 0);
          return baseStore.update(model.COLLECTIONS.products, product.id, {
            stock: Math.max(0, stock - qty),
            soldCount: model.asInt(product.soldCount, 0) + qty,
            oversold: stock < qty,
            updatedAt: paidAt,
          });
        })
      );
    }

    const updatedOrder = await baseStore.update(model.COLLECTIONS.orders, order.id, {
      status: 'paid',
      paidAt,
      stockApplied: true,
      paymentVerifiedAt: paidAt,
      updatedAt: paidAt,
      timeline: [
        ...(Array.isArray(order.timeline) ? order.timeline : []),
        { status: 'paid', at: paidAt, by: 'gateway' },
      ],
    });

    if (!ledger.some((row) => row.orderId === order.id && row.type === 'sale')) {
      const ledgerId = model.randomId('ledger');
      await baseStore.set(model.COLLECTIONS.ledger, ledgerId, {
        id: ledgerId,
        type: 'sale',
        orderId: order.id,
        checkoutId: checkout.id,
        vendorId: order.vendorId,
        vendorName: order.vendorName,
        gross: model.money(order.subtotal),
        commission: model.money(order.platformCommission),
        net: model.money(order.vendorPayout),
        shippingFee: model.money(order.shippingFee),
        currency: 'INR',
        status: 'earned',
        createdAt: paidAt,
      });
    }

    try {
      const vendor = await baseStore.get(model.COLLECTIONS.vendors, order.vendorId);
      await sendVendorNewOrder({
        to: vendor && vendor.email,
        businessName: order.vendorName,
        order: { id: order.orderNumber || order.id, items: updatedOrder.items, total: updatedOrder.total },
      });
    } catch (err) {
      console.warn(`[marketplace] vendor email failed for ${order.id}: ${err.message}`);
    }
  }

  const paidCheckout = await baseStore.update(model.COLLECTIONS.pendingCarts, checkout.id, {
    status: 'paid',
    paidAt,
    updatedAt: paidAt,
  });
  try {
    await sendBuyerOrderConfirmation({
      to: checkout.buyer && checkout.buyer.email,
      name: checkout.buyer && checkout.buyer.name,
      orders: orders
        .filter(Boolean)
        .map((order) => ({ id: order.orderNumber || order.id, total: order.total })),
      amount: checkout.amount,
    });
  } catch (err) {
    console.warn(`[marketplace] buyer email failed for ${checkout.id}: ${err.message}`);
  }

  return {
    ok: true,
    checkoutId: paidCheckout.id,
    orderIds: orders.filter(Boolean).map((order) => order.id),
    amount: paidCheckout.amount,
  };
}

/**
 * Gives a reserved coupon redemption back when a checkout visibly fails before
 * payment. Safe to call from retried webhooks; the checkout row records the
 * release so a coupon is never credited twice.
 */
async function releaseMarketplaceCheckoutCoupon(ctx, checkout) {
  if (!checkout || !checkout.couponId || checkout.couponReleasedAt) return false;
  await coupons.release(ctx.baseStore, checkout.couponId);
  await ctx.baseStore.update(model.COLLECTIONS.pendingCarts, checkout.id, {
    couponReleasedAt: model.nowIso(),
    updatedAt: model.nowIso(),
  });
  return true;
}

function registerCheckoutStatusRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, paymentProviderFor } = ctx;
  const tokenHash = (token) => crypto.createHash('sha256').update(String(token || '')).digest('hex');

  const requireCheckout = async (req, res) => {
    const checkout = await baseStore.get(model.COLLECTIONS.pendingCarts, String(req.params.id || ''));
    if (!checkout) throw new HttpError(404, 'Checkout not found.');
    const token = model.clean(req.query.token || req.get('x-checkout-token'), 200);
    const supplied = Buffer.from(tokenHash(token), 'hex');
    const expected = Buffer.from(String(checkout.returnTokenHash || ''), 'hex');
    if (!token || supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
      throw new HttpError(403, 'This order link is expired or invalid.');
    }
    return checkout;
  };

  const checkoutView = async (checkout) => {
    const orders = await Promise.all(
      (checkout.orderIds || []).map((id) => baseStore.get(model.COLLECTIONS.orders, id))
    );
    return {
      id: checkout.id,
      status: checkout.status,
      amount: checkout.amount,
      currency: checkout.currency || 'INR',
      couponCode: checkout.couponCode || '',
      couponDiscount: model.money(checkout.couponDiscount || 0),
      deliveryType: checkout.deliveryType || 'invitee',
      deliveryTypeLabel: model.DELIVERY_TYPE_LABELS[checkout.deliveryType] || model.DELIVERY_TYPE_LABELS.invitee,
      mock: Boolean(checkout.mock),
      paymentSessionId: checkout.status === 'pending_payment' ? checkout.paymentSessionId || '' : '',
      orders: orders.filter(Boolean).map((order) => ({
        id: order.id,
        orderNumber: order.orderNumber,
        vendorName: order.vendorName,
        status: order.status,
        total: order.total,
        items: (order.items || []).map((line) => ({
          name: line.name,
          qty: line.qty,
          lineTotal: line.lineTotal,
        })),
      })),
    };
  };

  router.get(
    '/marketplace/checkout/:id',
    asyncHandler(async (req, res) => {
      let checkout = await requireCheckout(req, res);
      const provider = await paymentProviderFor();
      if (checkout.status === 'pending_payment' && provider.configured && !checkout.mock) {
        try {
          const live = await provider.fetchOrder(checkout.id);
          if (live.status === 'PAID') {
            await completeMarketplaceOrder(ctx, { checkoutId: checkout.id, provider });
            checkout = await baseStore.get(model.COLLECTIONS.pendingCarts, checkout.id);
          }
        } catch (err) {
          console.warn(`[marketplace] checkout status check failed: ${err.message}`);
        }
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, checkout: await checkoutView(checkout) });
    })
  );

  router.post(
    '/marketplace/checkout/:id/mock-pay',
    asyncHandler(async (req, res) => {
      const checkout = await requireCheckout(req, res);
      if (!checkout.mock) throw new HttpError(404, 'Mock payments are not available for this checkout.');
      if (!(await paymentProviderFor()).usingMock) throw new HttpError(409, 'Mock payments are disabled.');
      const result = await completeMarketplaceOrder(ctx, { checkoutId: checkout.id });
      const updated = await baseStore.get(model.COLLECTIONS.pendingCarts, checkout.id);
      res.json({ ok: true, completed: result, checkout: await checkoutView(updated) });
    })
  );
}

module.exports = registerMarketplaceRoutes;
module.exports.registerMarketplaceRoutes = registerMarketplaceRoutes;
module.exports.releaseMarketplaceCheckoutCoupon = releaseMarketplaceCheckoutCoupon;







