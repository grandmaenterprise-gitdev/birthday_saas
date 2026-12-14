'use strict';

/**
 * Partner portal HTTP surface.
 *
 * Mounted under /api by server.js:
 *
 *   /api/partner/*     partner signup, auth, referrals, earnings, consent
 *   /api/super/*       platform approval of partner applications and payouts
 *   /api/referrals/*   public click tracking for a ?ref= link
 *   /api/consent/*     the parent's magic-link approval page
 *
 * The module also returns hooks that server.js calls from the subscription
 * checkout/webhook: one to claim a referral when a payment lands, one to reverse
 * it on a refund, and one to create the delegation after a site is provisioned.
 */

const crypto = require('crypto');
const express = require('express');

const model = require('./model');
const applicationOtp = require('../application-otp');
const { SUPER_COOKIE } = require('../super/session-cookie');
const { SESSION_COOKIE, clearSessionCookies } = require('../session-cookie');
const {
  sendPartnerApplicationReceived,
  sendPartnerApproved,
  sendPartnerCommissionEarned,
  sendDelegatedSiteLive,
  sendPartnerSiteCreated,
  sendPartnerConsentRequest,
} = require('../email');

const PARTNER_TOKEN_TTL = 7 * 24 * 60 * 60;
// Firebase Hosting only forwards `__session`; the partner id lives in the
// platform account token instead of a second cookie.
const PARTNER_COOKIE = SESSION_COOKIE;
const LEGACY_PARTNER_COOKIE = 'partner_session';
const DELEGATION_DAYS = 90;
const CONSENT_MAX_ATTEMPTS = 5;

function registerPartnerRoutes({
  app,
  baseStore,
  HttpError,
  asyncHandler,
  auth,
  accounts,
  platform,
  limitByIp,
  verifyAdminPassword,
  sendConsentSms,
  logEvent,
  createCheckoutOrder,
  applicationOtp,
}) {
  const ctx = createContext({
    app,
    baseStore,
    HttpError,
    asyncHandler,
    auth,
    accounts,
    platform,
    limitByIp,
    verifyAdminPassword,
    sendConsentSms,
    logEvent,
    createCheckoutOrder,
    applicationOtp,
  });

  applyHooks(ctx);
  registerPublicRoutes(ctx);
  registerPartnerAuthRoutes(ctx);
  registerPartnerSettingsRoutes(ctx);
  registerReferralRoutes(ctx);
  registerConsentRoutes(ctx);
  registerConsentParentRoutes(ctx);
  registerSuperAdminRoutes(ctx);

  ctx.router.use((err, req, res, next) => {
    if (err && Number(err.status) >= 400 && !(err instanceof ctx.HttpError)) {
      return next(new ctx.HttpError(Number(err.status), err.message));
    }
    return next(err);
  });

  app.use('/api', ctx.router);

  return {
    attachReferral: ctx.attachReferral,
    completeReferral: ctx.completeReferral,
    reverseCommission: ctx.reverseCommission,
    delegationAfterProvision: ctx.delegationAfterProvision,
    canManageTenant: ctx.canManageTenant,
    PARTNER_COOKIE,
  };
}

function createContext(deps) {
  const { app, baseStore, HttpError, asyncHandler, auth, platform, limitByIp, verifyAdminPassword } = deps;
  const { signToken, verifyToken, parseCookieHeader, publicBaseUrl } = auth;

  const router = express.Router();

  const cookieOptions = (req) => ({
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure || process.env.NODE_ENV === 'production',
    maxAge: PARTNER_TOKEN_TTL * 1000,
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

  const partnerById = (id) => baseStore.get(model.COLLECTIONS.partners, String(id || ''));
  const applicationById = async (id) => {
    const application = await baseStore.get(model.COLLECTIONS.applications, String(id || ''));
    if (!application) throw new HttpError(404, 'Partner application not found.');
    return application;
  };

  /** Partner terms from config/platform; defaults keep a fresh store working. */
  async function commissionSettings() {
    let doc = null;
    try {
      doc = platform ? await platform.get(true) : null;
    } catch {
      doc = null;
    }
    return model.commissionConfig(doc && doc.commission ? doc.commission.partner : null);
  }

  function requestToken(req) {
    const header = String(req.headers.authorization || '');
    if (header.startsWith('Bearer ')) return header.slice(7).trim();
    const cookies = parseCookieHeader(req.headers.cookie);
    const canonical = cookies[PARTNER_COOKIE];
    if (canonical && verifyToken(canonical)) return canonical;
    return cookies[LEGACY_PARTNER_COOKIE] || String(req.headers['x-partner-token'] || '').trim();
  }

  /**
   * Task 14A: the partner record is written as `approved` today, but older rows
   * (and the vendor-style tooling) can say `active`. Both may sign in.
   */
  function isPartnerActive(partner) {
    const status = String((partner && partner.status) || '').toLowerCase();
    return status === 'approved' || status === 'active';
  }

  /**
   * Resolves a partner from the shared `__session` account token. `pid` is
   * preferred (written when they last signed in here); otherwise the phone or
   * email on the account must match the partner row.
   */
  async function partnerFromAccount(req) {
    if (!deps.accounts) return null;
    const account = deps.accounts.read(req);
    if (!account) return null;
    if (account.pid) {
      const byId = await partnerById(account.pid);
      if (byId) return byId;
    }
    const wantedPhone = model.normalizePhone(account.phone);
    const wantedEmail = model.normalizeEmail(account.email);
    if (!wantedPhone && !wantedEmail) return null;
    const rows = await baseStore.list(model.COLLECTIONS.partners);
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

  /** Resolves the signed partner session; every /api/partner route uses it. */
  async function requirePartner(req, res, next) {
    try {
      const token = requestToken(req);
      let partner = null;
      if (token) {
        const payload = verifyToken(token);
        if (payload && payload.role === 'partner' && payload.pid) {
          partner = await partnerById(payload.pid);
        }
      }
      // A shared `__session` account token whose phone/email belongs to a
      // partner is a valid sign-in, so `/start` or `/vendor` opens this
      // dashboard without asking for a code again.
      if (!partner) partner = await partnerFromAccount(req);
      if (!partner) throw new HttpError(401, 'Please sign in to your partner dashboard.');
      if (!isPartnerActive(partner)) {
        throw new HttpError(403, 'This partner account is suspended. Contact Little Munchkins support.');
      }
      req.partner = partner;
      req.partnerId = partner.id;
      return next();
    } catch (err) {
      return next(modelError(err));
    }
  }

  async function requireSuperAdmin(req, res, next) {
    try {
      const cookies = parseCookieHeader(req.headers.cookie);
      const superPayload = verifyToken(cookies[SUPER_COOKIE] || '');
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
      const payload = verifyToken(cookies.tenant_session || '');
      if (payload && payload.role === 'admin') return next();
      throw new HttpError(401, 'Platform admin sign-in is required.');
    } catch (err) {
      return next(modelError(err));
    }
  }

  const appUrl = (req) => publicBaseUrl(req);

  /** A partner is only visible in the dashboard once approved. */
  const activePartner = async (partnerId) => {
    const partner = await partnerById(partnerId);
    return partner && String(partner.status || '').toLowerCase() === 'approved' ? partner : null;
  };

  return {
    ...deps,
    router,
    signToken,
    verifyToken,
    parseCookieHeader,
    publicBaseUrl,
    cookieOptions,
    modelError,
    validate,
    partnerById,
    applicationById,
    commissionSettings,
    requestToken,
    requirePartner,
    requireSuperAdmin,
    isPartnerActive,
    activePartner,
    appUrl,
    attachReferral: null,
    completeReferral: null,
    reverseCommission: null,
    canManageTenant: null,
    delegationAfterProvision: null,
  };
}

/* ------------------------------- public routes ------------------------------ */

function registerPublicRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, limitByIp, validate } = ctx;

  router.get('/partner/business-types', (req, res) => {
    res.json({
      ok: true,
      businessTypes: model.BUSINESS_TYPES.map((id) => ({ id, label: model.BUSINESS_TYPE_LABELS[id] })),
    });
  });

  /** Public terms shown on the signup page and in partner Settings. */
  router.get(
    '/partner/config',
    asyncHandler(async (req, res) => {
      const settings = await ctx.commissionSettings();
      res.json({
        ok: true,
        commission: {
          percentage: settings.percentage,
          fixedPerReferral: settings.fixedPerReferral,
          fixedPerConversion: settings.fixedPerConversion,
          holdDays: settings.holdDays,
          payoutMinAmount: settings.payoutMinAmount,
          attributionDays: settings.attributionDays,
        },
      });
    })
  );

  router.post(
    '/partner/apply',
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 10, 60 * 60 * 1000, 'partner-apply');
      const input = validate(() => model.normalizeApplication(req.body));
      // Task 14B: no OTP, no application. The wizard verifies in-step; a direct
      // API client must exchange the code for a ticket first.
      if (
        !applicationOtp.ticketMatches(ctx.applicationOtp, {
          phone: input.phone,
          journey: 'partner',
          ticket: req.body && req.body.phoneTicket,
        })
      ) {
        throw new HttpError(
          400,
          'Verify your mobile number with the OTP before submitting your application.'
        );
      }
      const applications = await baseStore.list(model.COLLECTIONS.applications);
      const partners = await baseStore.list(model.COLLECTIONS.partners);

      const emailTaken =
        applications.some((row) => row.status !== 'rejected' && model.lower(row.email) === input.email) ||
        partners.some((row) => model.lower(row.email) === input.email);
      if (emailTaken) {
        throw new HttpError(409, 'An application or partner account already exists for this email.');
      }
      const phoneTaken =
        applications.some(
          (row) => row.status !== 'rejected' && model.normalizePhone(row.phone) === input.phone
        ) || partners.some((row) => model.normalizePhone(row.phone) === input.phone);
      if (phoneTaken) {
        throw new HttpError(409, 'An application or partner account already exists for this phone number.');
      }

      const now = model.nowIso();
      const id = model.randomId('papp');
      const record = {
        id,
        ...input,
        status: 'submitted',
        // Task 14B: this number answered an OTP before the row was written.
        phoneVerified: true,
        phoneVerifiedAt: now,
        submittedAt: now,
        reviewedAt: null,
        reviewedBy: null,
        reviewNotes: null,
        rejectionReason: null,
        partnerId: null,
      };
      await baseStore.set(model.COLLECTIONS.applications, id, record);

      let emailStatus = 'missing';
      try {
        const sent = await sendPartnerApplicationReceived({
          to: record.email,
          contactName: record.contactName,
          businessName: record.businessName,
          applicationId: id,
        });
        emailStatus = sent && sent.ok ? 'sent' : sent && sent.skipped ? 'skipped' : 'failed';
      } catch (err) {
        emailStatus = 'failed';
        console.warn(`[partner] application email failed for ${id}: ${err.message}`);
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
        message: 'Application received. We review new partners within 2 working days.',
      });
    })
  );

  /**
   * Records a referral-link click. Only the code is kept until the parent
   * checks out; the returned clickId lets the checkout upgrade this same row
   * instead of counting a second referral.
   */
  router.post(
    '/referrals/track',
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 120, 60 * 60 * 1000, 'partner-click');
      const code = model.clean((req.body || {}).code || req.query.code, 20).toUpperCase();
      if (!code) throw new HttpError(400, 'A referral code is required.');
      const partner = (await baseStore.list(model.COLLECTIONS.partners)).find(
        (row) =>
          String(row.referralCode || '').toUpperCase() === code &&
          String(row.status || '').toLowerCase() === 'approved'
      );
      if (!partner) {
        // Do not tell a stranger whether a code exists.
        return res.json({ ok: true, tracked: false });
      }
      const id = model.randomId('ref');
      await baseStore.set(model.COLLECTIONS.referrals, id, {
        id,
        partnerId: partner.id,
        referralCode: partner.referralCode,
        referredName: '',
        referredEmail: '',
        referredPhone: '',
        tenantId: null,
        tenantSlug: null,
        status: 'clicked',
        commissionAmount: null,
        source: 'link',
        createdAt: model.nowIso(),
        convertedAt: null,
      });
      res.status(201).json({ ok: true, tracked: true, clickId: id, code: partner.referralCode });
    })
  );
}

/* ------------------------- referral + delegation hooks ---------------------- */

/** Wires the checkout/webhook hooks onto the shared context. */
function applyHooks(ctx) {
  ctx.attachReferral = (input) => attachReferral(ctx, input);
  ctx.completeReferral = (input) => completeReferral(ctx, input);
  ctx.reverseCommission = (input) => reverseCommission(ctx, input);
  ctx.canManageTenant = (partnerId, tenantId) => canManageTenant(ctx, partnerId, tenantId);
  ctx.delegationAfterProvision = (input) => delegationAfterProvision(ctx, input);
}

/**
 * Links a checkout to the partner who sent the parent. Anti-fraud rules:
 *   - a partner can never refer themselves (email or phone match)
 *   - one phone number is credited once, ever
 *   - an unknown or suspended code is ignored, never rejected
 * The caller stores the returned referralId on the payment document.
 */
async function attachReferral(ctx, { code, phone, email, name, clickId } = {}) {
  const referralCode = model.clean(code, 20).toUpperCase();
  if (!referralCode) return null;

  const partner = (await ctx.baseStore.list(model.COLLECTIONS.partners)).find(
    (row) =>
      String(row.referralCode || '').toUpperCase() === referralCode &&
      String(row.status || '').toLowerCase() === 'approved'
  );
  if (!partner) return null;

  const referredPhone = model.normalizePhone(phone);
  const referredEmail = model.normalizeEmail(email);
  if (referredPhone && referredPhone === model.normalizePhone(partner.phone)) return null;
  if (referredEmail && referredEmail === model.normalizeEmail(partner.email)) return null;

  const referrals = await ctx.baseStore.list(model.COLLECTIONS.referrals);

  // One conversion per number: the first referrer keeps the credit.
  if (referredPhone) {
    const existing = referrals.find(
      (row) =>
        model.normalizePhone(row.referredPhone) === referredPhone &&
        ['signed_up', 'converted'].includes(String(row.status || ''))
    );
    if (existing) {
      return { referralId: existing.id, partnerId: existing.partnerId, referralCode: existing.referralCode };
    }
  }

  // Upgrade the click this browser made, so the funnel stays one row.
  if (clickId) {
    const clicked = await ctx.baseStore.get(model.COLLECTIONS.referrals, String(clickId));
    if (
      clicked &&
      clicked.partnerId === partner.id &&
      String(clicked.status || '') === 'clicked' &&
      !clicked.referredPhone
    ) {
      const updated = await ctx.baseStore.update(model.COLLECTIONS.referrals, clicked.id, {
        referredName: model.clean(name, 120),
        referredPhone,
        referredEmail,
        status: 'signed_up',
        signedUpAt: model.nowIso(),
      });
      return { referralId: updated.id, partnerId: partner.id, referralCode: partner.referralCode };
    }
  }

  const id = model.randomId('ref');
  await ctx.baseStore.set(model.COLLECTIONS.referrals, id, {
    id,
    partnerId: partner.id,
    referralCode: partner.referralCode,
    referredName: model.clean(name, 120),
    referredEmail,
    referredPhone,
    tenantId: null,
    tenantSlug: null,
    status: 'signed_up',
    commissionAmount: null,
    commissionId: null,
    source: 'checkout',
    createdAt: model.nowIso(),
    signedUpAt: model.nowIso(),
    convertedAt: null,
  });
  return { referralId: id, partnerId: partner.id, referralCode: partner.referralCode };
}

/**
 * Called after a subscription order is paid. Idempotent: a retried webhook
 * finds the commission by orderId and returns it without paying twice.
 */
async function completeReferral(ctx, { orderId, order, result } = {}) {
  const referralId = order && order.referralId;
  if (!referralId) return null;

  const referral = await ctx.baseStore.get(model.COLLECTIONS.referrals, String(referralId));
  if (!referral) return null;

  const existing = (await ctx.baseStore.list(model.COLLECTIONS.commissions)).find(
    (row) => row.orderId === orderId
  );
  if (existing) {
    // A refunded commission must stay reversed even if Cashfree retries the
    // original PAID webhook after the refund.
    if (String(existing.status || '') !== 'reversed' && String(referral.status || '') !== 'converted') {
      await ctx.baseStore
        .update(model.COLLECTIONS.referrals, referral.id, {
          status: 'converted',
          tenantId: result && result.tenantId,
          tenantSlug: result && result.slug,
          convertedAt: existing.createdAt || model.nowIso(),
          commissionAmount: existing.commissionAmount,
          commissionId: existing.id,
        })
        .catch(() => {});
    }
    return existing;
  }
  if (String(referral.status || '') === 'converted') return null;

  const partner = await ctx.activePartner(referral.partnerId);
  if (!partner) return null;

  const settings = await ctx.commissionSettings();
  const grossAmount = model.money(order.amount);
  const commissionValue = model.commissionAmount(partner, grossAmount, settings);
  const now = new Date();
  const holdUntil = new Date(now.getTime() + settings.holdDays * 24 * 60 * 60 * 1000).toISOString();
  const id = model.randomId('pc');
  const commission = {
    id,
    partnerId: partner.id,
    referralId: referral.id,
    tenantId: (result && result.tenantId) || '',
    tenantSlug: (result && result.slug) || '',
    orderId,
    grossAmount,
    commissionAmount: commissionValue,
    commissionType: partner.commissionType || 'percentage',
    commissionRate: partner.commissionValue,
    status: 'pending',
    holdUntil,
    settledAt: null,
    payoutId: null,
    reversedAt: null,
    createdAt: now.toISOString(),
  };
  await ctx.baseStore.set(model.COLLECTIONS.commissions, id, commission);
  await ctx.baseStore.update(model.COLLECTIONS.referrals, referral.id, {
    status: 'converted',
    tenantId: commission.tenantId,
    tenantSlug: commission.tenantSlug,
    convertedAt: commission.createdAt,
    commissionAmount: commissionValue,
    commissionId: id,
  });

  const baseUrl = String((order && order.siteBaseUrl) || process.env.PUBLIC_URL || '').replace(/\/+$/, '');
  try {
    await sendPartnerCommissionEarned({
      to: partner.email,
      contactName: partner.contactName,
      businessName: partner.businessName,
      commissionAmount: commissionValue,
      grossAmount,
      parentLabel: referral.referredName
        ? `${String(referral.referredName).split(' ')[0]}'s family`
        : 'The family you referred',
      holdUntil,
      dashboardUrl: `${baseUrl}/partner/dashboard`,
    });
  } catch (err) {
    console.warn(`[partner] commission email failed for ${id}: ${err.message}`);
  }

  if (typeof ctx.logEvent === 'function') {
    ctx.logEvent('partner', `Commission ${id} earned by ${partner.referralCode}`, {
      orderId,
      commissionAmount: commissionValue,
    }).catch(() => {});
  }
  return commission;
}

/** A refunded subscription must not leave a payable commission behind. */
async function reverseCommission(ctx, { orderId } = {}) {
  if (!orderId) return false;
  const commission = (await ctx.baseStore.list(model.COLLECTIONS.commissions)).find(
    (row) => row.orderId === orderId && String(row.status || '') !== 'reversed'
  );
  if (!commission) return false;
  await ctx.baseStore.update(model.COLLECTIONS.commissions, commission.id, {
    status: 'reversed',
    reversedAt: model.nowIso(),
  });
  if (commission.referralId) {
    await ctx.baseStore
      .update(model.COLLECTIONS.referrals, commission.referralId, {
        status: 'expired',
        commissionAmount: 0,
      })
      .catch(() => {});
  }
  return true;
}

/** True when this partner has an active delegation for the tenant. */
async function canManageTenant(ctx, partnerId, tenantId) {
  if (!partnerId || !tenantId) return false;
  const partner = await ctx.activePartner(partnerId);
  if (!partner) return false;
  const delegation = await ctx.baseStore.get(
    model.COLLECTIONS.delegatedTenants,
    model.delegationId(partnerId, tenantId)
  );
  if (!delegation || String(delegation.status || '') !== 'active') return false;
  if (delegation.expiresAt && new Date(delegation.expiresAt).getTime() < Date.now()) return false;
  return true;
}

/**
 * After provisioning: create the 90-day delegation when the order carries a
 * verified consent, then claim the referral (if any). Both are idempotent.
 */
async function delegationAfterProvision(ctx, { orderId, order, result } = {}) {
  const delegation = order && order.delegation;
  let delegated = null;

  if (delegation && delegation.partnerId && delegation.consentId && result) {
    const partner = await ctx.activePartner(delegation.partnerId);
    const consent = await ctx.baseStore.get(model.COLLECTIONS.consents, String(delegation.consentId));
    if (partner && consent && ['verified', 'approved'].includes(String(consent.status || ''))) {
      const now = model.nowIso();
      const expiresAt = new Date(Date.now() + DELEGATION_DAYS * 24 * 60 * 60 * 1000).toISOString();
      const id = model.delegationId(partner.id, result.tenantId);
      const existing = await ctx.baseStore.get(model.COLLECTIONS.delegatedTenants, id);
      const record = {
        id,
        partnerId: partner.id,
        partnerName: partner.contactName || '',
        partnerBusinessName: partner.businessName || '',
        tenantId: result.tenantId,
        tenantSlug: result.slug,
        childName: consent.childName || '',
        parentName: consent.parentName || '',
        parentPhone: consent.parentPhone || '',
        parentEmail: consent.parentEmail || '',
        status: 'active',
        parentConsentAt: consent.approvedAt || consent.codeVerifiedAt || now,
        parentConsentBy: `consent:${consent.id}`,
        consentId: consent.id,
        orderId,
        expiresAt,
        revokedAt: null,
        revokedBy: null,
        createdAt: now,
        updatedAt: now,
      };
      await ctx.baseStore.set(model.COLLECTIONS.delegatedTenants, id, record);
      await ctx.baseStore
        .update(model.COLLECTIONS.consents, consent.id, {
          status: 'approved',
          approvedAt: consent.approvedAt || now,
          orderId,
          tenantId: result.tenantId,
          usedAt: now,
        })
        .catch(() => {});
      delegated = record;

      const baseUrl = String((order && order.siteBaseUrl) || process.env.PUBLIC_URL || '').replace(/\/+$/, '');
      if (existing) return { delegated: existing, commission: await completeReferral(ctx, { orderId, order, result }) };
      await sendDelegatedSiteLive({
        to: consent.parentEmail,
        parentName: consent.parentName,
        childName: consent.childName,
        siteUrl: `${baseUrl}/${result.slug}`,
        dashboardUrl: `${baseUrl}/admin`,
        partnerName: partner.businessName,
      }).catch(() => {});
      await sendPartnerSiteCreated({
        to: partner.email,
        contactName: partner.contactName,
        businessName: partner.businessName,
        childName: consent.childName,
        parentName: consent.parentName,
        siteUrl: `${baseUrl}/${result.slug}`,
        dashboardUrl: `${baseUrl}/admin`,
        expiresAt,
      }).catch(() => {});
    }
  }

  const commission = await completeReferral(ctx, { orderId, order, result }).catch((err) => {
    console.warn(`[partner] referral completion failed for ${orderId}: ${err.message}`);
    return null;
  });
  return { delegated, commission };
}

/* --------------------------- partner auth + profile ------------------------- */

function registerPartnerAuthRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, limitByIp, requirePartner } = ctx;

  router.post(
    '/partner/auth/login',
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 20, 15 * 60 * 1000, 'partner-login');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const email = model.normalizeEmail(body.email);
      const password = String(body.password || '');
      if (!email || !password) throw new HttpError(400, 'Enter your email and password.');

      // Task 14A: sign in by `loginEmail` (written at approval) and fall back to
      // `email` for accounts created before this fix.
      const partners = await baseStore.list(model.COLLECTIONS.partners);
      const partner = partners.find(
        (row) =>
          model.normalizeEmail(row.loginEmail) === email ||
          model.lower(row.email) === email
      );
      if (!partner || !model.verifyPassword(password, partner.passwordHash)) {
        throw new HttpError(401, 'That email and password do not match a partner account.');
      }
      if (!ctx.isPartnerActive(partner)) {
        throw new HttpError(403, 'This partner account is not active yet. Check your approval email.');
      }

      const token = ctx.signToken({ role: 'partner', pid: partner.id, email: partner.email }, PARTNER_TOKEN_TTL);
      // Task 16: the same sign-in is the platform identity, so `/admin` and the
      // vendor dashboard open without another code when this phone/email owns one.
      // The response token remains a partner-scoped Bearer token for API clients.
      if (ctx.accounts) {
        ctx.accounts.set(req, res, {
          phone: partner.phone,
          email: model.normalizeEmail(partner.loginEmail) || email,
          name: partner.contactName || partner.businessName || '',
          pid: partner.id,
        });
      } else {
        res.cookie(PARTNER_COOKIE, token, ctx.cookieOptions(req));
      }
      const patch = {
        lastLoginAt: model.nowIso(),
        updatedAt: model.nowIso(),
        ...(model.normalizeEmail(partner.loginEmail) ? {} : { loginEmail: email }),
      };
      await baseStore.update(model.COLLECTIONS.partners, partner.id, patch).catch(() => {});

      res.json({ ok: true, token, partner: model.publicPartner({ ...partner, ...patch }) });
    })
  );

  /**
   * Task 14D: phone + OTP sign-in for partners. Same session cookie as email.
   */
  router.post(
    '/partner/auth/phone',
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 20, 15 * 60 * 1000, 'partner-phone-login');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      if (!ctx.applicationOtp) throw new HttpError(503, 'Phone sign-in is not available right now.');

      let verified = null;
      if (body.ticket) {
        const ok = applicationOtp.ticketMatches(ctx.applicationOtp, {
          phone: body.phone,
          journey: 'partner',
          ticket: body.ticket,
        });
        if (!ok) throw new HttpError(401, 'That phone verification expired. Ask for a new code.');
        verified = { phone: ctx.applicationOtp.normalize(body.phone) };
      } else {
        verified = await ctx.applicationOtp.verify({
          phone: body.phone,
          countryCode: body.countryCode,
          code: body.code,
          journey: 'partner',
        });
      }
      if (!verified || !verified.phone) {
        throw new HttpError(401, 'That phone verification expired. Ask for a new code.');
      }

      const partner = (await baseStore.list(model.COLLECTIONS.partners)).find(
        (row) => model.normalizePhone(row.phone) === verified.phone
      );
      if (!partner) {
        throw new HttpError(
          404,
          'No partner account uses that number yet. Apply to the programme or sign in with email.'
        );
      }
      if (!ctx.isPartnerActive(partner)) {
        throw new HttpError(403, 'This partner account is not active yet. Check your approval email.');
      }

      const token = ctx.signToken({ role: 'partner', pid: partner.id, email: partner.email }, PARTNER_TOKEN_TTL);
      if (ctx.accounts) {
        ctx.accounts.set(req, res, {
          phone: partner.phone || verified.phone,
          email: model.normalizeEmail(partner.loginEmail) || model.normalizeEmail(partner.email),
          name: partner.contactName || partner.businessName || '',
          pid: partner.id,
        });
      } else {
        res.cookie(PARTNER_COOKIE, token, ctx.cookieOptions(req));
      }
      await baseStore
        .update(model.COLLECTIONS.partners, partner.id, {
          lastLoginAt: model.nowIso(),
          updatedAt: model.nowIso(),
          phoneVerified: true,
        })
        .catch(() => {});

      res.json({ ok: true, token, partner: model.publicPartner({ ...partner, phoneVerified: true }) });
    })
  );

  router.post('/partner/auth/logout', (req, res) => {
    // One person, one sign-out: the shared identity goes with the portal cookie.
    if (ctx.accounts) ctx.accounts.clear(req, res);
    else clearSessionCookies(req, res, ctx.cookieOptions(req));
    res.json({ ok: true });
  });

  router.get(
    '/partner/me',
    requirePartner,
    asyncHandler(async (req, res) => {
      const [referrals, commissions, payouts, delegations] = await Promise.all([
        baseStore.list(model.COLLECTIONS.referrals),
        baseStore.list(model.COLLECTIONS.commissions),
        baseStore.list(model.COLLECTIONS.payouts),
        baseStore.list(model.COLLECTIONS.delegatedTenants),
      ]);
      const myReferrals = referrals.filter((row) => row.partnerId === req.partnerId);
      const myCommissions = commissions.filter((row) => row.partnerId === req.partnerId);
      const myPayouts = payouts.filter((row) => row.partnerId === req.partnerId);
      const myDelegations = delegations.filter((row) => row.partnerId === req.partnerId);

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        partner: model.publicPartner(req.partner),
        stats: partnerStats(myReferrals, myCommissions, myPayouts, myDelegations),
      });
    })
  );
}

/* ------------------------------- settings + money --------------------------- */

function registerPartnerSettingsRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, limitByIp, validate, requirePartner } = ctx;

  router.put(
    '/partner/profile',
    requirePartner,
    asyncHandler(async (req, res) => {
      const patch = validate(() => model.normalizeProfile(req.body));
      const account = req.body && req.body.payoutAccount;
      if (account && (account.method || account.upiId || account.accountNumber)) {
        const normalized = validate(() => model.normalizePayoutAccount(account));
        patch.payoutAccountCipher = model.encryptPayoutAccount(normalized);
        patch.payoutAccountSummary = model.payoutSummary(normalized);
      }
      patch.updatedAt = model.nowIso();
      const updated = await baseStore.update(model.COLLECTIONS.partners, req.partnerId, patch);
      res.json({
        ok: true,
        partner: model.publicPartner(updated),
        message: account ? 'Profile saved. Your payout account is updated.' : 'Profile saved.',
      });
    })
  );

  router.post(
    '/partner/auth/password',
    requirePartner,
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 8, 60 * 60 * 1000, 'partner-password');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      if (!model.verifyPassword(body.currentPassword, req.partner.passwordHash)) {
        throw new HttpError(401, 'Your current password is incorrect.');
      }
      const next = String(body.newPassword || '');
      if (next.length < 8) throw new HttpError(400, 'Use a new password of at least 8 characters.');
      if (next === String(body.currentPassword || '')) {
        throw new HttpError(400, 'Choose a password different from your current one.');
      }
      await baseStore.update(model.COLLECTIONS.partners, req.partnerId, {
        passwordHash: model.hashPassword(next),
        passwordChangedAt: model.nowIso(),
        updatedAt: model.nowIso(),
      });
      res.json({ ok: true, message: 'Password updated.' });
    })
  );

  router.get(
    '/partner/earnings',
    requirePartner,
    asyncHandler(async (req, res) => {
      const [commissions, payouts, referrals, delegations, settings] = await Promise.all([
        baseStore.list(model.COLLECTIONS.commissions),
        baseStore.list(model.COLLECTIONS.payouts),
        baseStore.list(model.COLLECTIONS.referrals),
        baseStore.list(model.COLLECTIONS.delegatedTenants),
        ctx.commissionSettings(),
      ]);
      const mine = commissions
        .filter((row) => row.partnerId === req.partnerId)
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      const myPayouts = payouts
        .filter((row) => row.partnerId === req.partnerId)
        .sort((a, b) => String(b.requestedAt || '').localeCompare(String(a.requestedAt || '')));
      const myReferrals = referrals.filter((row) => row.partnerId === req.partnerId);
      const myDelegations = delegations.filter((row) => row.partnerId === req.partnerId);

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        stats: partnerStats(myReferrals, mine, myPayouts, myDelegations),
        minimumPayout: settings.payoutMinAmount,
        holdDays: settings.holdDays,
        commissions: mine.map(model.commissionView),
        payouts: myPayouts.map(model.payoutView),
      });
    })
  );

  router.post(
    '/partner/payout/request',
    requirePartner,
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 10, 60 * 60 * 1000, 'partner-payout');
      const settings = await ctx.commissionSettings();
      const [commissions, payouts] = await Promise.all([
        baseStore.list(model.COLLECTIONS.commissions),
        baseStore.list(model.COLLECTIONS.payouts),
      ]);
      const inFlight = payouts.find(
        (row) => row.partnerId === req.partnerId && ['requested', 'approved'].includes(String(row.status || ''))
      );
      if (inFlight) {
        throw new HttpError(409, 'A payout request is already being processed. We will settle it first.');
      }

      const now = Date.now();
      const available = commissions
        .filter(
          (row) =>
            row.partnerId === req.partnerId &&
            String(row.status || '') === 'pending' &&
            !row.payoutId &&
            (!row.holdUntil || new Date(row.holdUntil).getTime() <= now)
        )
        .sort((a, b) => String(a.holdUntil || '').localeCompare(String(b.holdUntil || '')));
      const total = model.money(available.reduce((sum, row) => sum + model.money(row.commissionAmount), 0));

      if (!total) throw new HttpError(400, 'No commission is ready to pay out yet. Check the hold dates.');
      if (total < settings.payoutMinAmount) {
        throw new HttpError(
          400,
          `The minimum payout is ₹${settings.payoutMinAmount}. You have ₹${total} available.`
        );
      }
      if (!req.partner.payoutAccountSummary || !req.partner.payoutAccountSummary.method) {
        throw new HttpError(400, 'Add a UPI ID or bank account in Settings before requesting a payout.');
      }

      const requested = Number((req.body || {}).amount);
      if (Number.isFinite(requested) && requested > 0 && model.money(requested) > total) {
        throw new HttpError(400, `You can request at most ₹${total} right now.`);
      }

      const id = model.randomId('pp');
      const nowIso = model.nowIso();
      const payout = {
        id,
        partnerId: req.partnerId,
        amount: total,
        status: 'requested',
        note: model.clean((req.body || {}).note, 300),
        accountSummary: req.partner.payoutAccountSummary,
        commissionIds: available.map((row) => row.id),
        requestedAt: nowIso,
        approvedAt: null,
        paidAt: null,
        rejectionReason: null,
        createdAt: nowIso,
      };
      await baseStore.set(model.COLLECTIONS.payouts, id, payout);
      await Promise.all(
        available.map((row) =>
          baseStore
            .update(model.COLLECTIONS.commissions, row.id, { payoutId: id, payoutRequestedAt: nowIso })
            .catch(() => {})
        )
      );

      res.status(201).json({
        ok: true,
        payout: model.payoutView(payout),
        message: `Payout of ₹${total} requested. Finance reviews partner payouts within 3 working days.`,
      });
    })
  );
}

/** Shared totals for /me and /earnings. */
function partnerStats(referrals, commissions, payouts, delegations) {
  const now = Date.now();
  const countable = referrals.filter((row) => ['signed_up', 'converted'].includes(String(row.status || '')));
  const converted = referrals.filter((row) => String(row.status || '') === 'converted');
  const live = commissions.filter((row) => String(row.status || '') !== 'reversed');
  const available = live.filter(
    (row) =>
      String(row.status || '') === 'pending' &&
      !row.payoutId &&
      (!row.holdUntil || new Date(row.holdUntil).getTime() <= now)
  );
  const held = live.filter(
    (row) =>
      String(row.status || '') === 'pending' &&
      !row.payoutId &&
      row.holdUntil &&
      new Date(row.holdUntil).getTime() > now
  );
  const requested = payouts
    .filter((row) => ['requested', 'approved'].includes(String(row.status || '')))
    .reduce((sum, row) => sum + model.money(row.amount), 0);
  const settled = live
    .filter((row) => String(row.status || '') === 'settled')
    .reduce((sum, row) => sum + model.money(row.commissionAmount), 0);
  const lifetime = live.reduce((sum, row) => sum + model.money(row.commissionAmount), 0);
  return {
    referrals: countable.length,
    clicked: referrals.filter((row) => String(row.status || '') === 'clicked').length,
    converted: converted.length,
    conversionRate: countable.length ? Math.round((converted.length / countable.length) * 1000) / 10 : 0,
    lifetimeEarnings: model.money(lifetime),
    availableEarnings: model.money(available.reduce((sum, row) => sum + model.money(row.commissionAmount), 0)),
    heldEarnings: model.money(held.reduce((sum, row) => sum + model.money(row.commissionAmount), 0)),
    settledEarnings: model.money(settled),
    requestedPayouts: model.money(requested),
    managedSites: delegations.filter((row) => String(row.status || '') === 'active').length,
  };
}

/* ---------------------------- referrals + sites ----------------------------- */

function registerReferralRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, requirePartner } = ctx;

  router.get(
    '/partner/referrals',
    requirePartner,
    asyncHandler(async (req, res) => {
      const status = model.clean(req.query.status, 40);
      const rows = (await baseStore.list(model.COLLECTIONS.referrals))
        .filter((row) => row.partnerId === req.partnerId && (!status || row.status === status))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        referrals: rows.map(model.referralView),
        counts: model.REFERRAL_STATUSES.reduce((counts, key) => {
          counts[key] = rows.filter((row) => row.status === key).length;
          return counts;
        }, {}),
      });
    })
  );

  /** Partner sharing details (the link is built from the request's own host). */
  router.get(
    '/partner/referral-link',
    requirePartner,
    asyncHandler(async (req, res) => {
      const baseUrl = ctx.appUrl(req);
      const code = req.partner.referralCode;
      res.json({
        ok: true,
        code,
        url: `${baseUrl}/?ref=${encodeURIComponent(code)}`,
        whatsappText: `I'm using Little Munchkins for birthday websites — RSVPs, a photo gallery and a gift registry in one link. Book through me: ${baseUrl}/?ref=${encodeURIComponent(code)}`,
      });
    })
  );

  router.get(
    '/partner/delegated-tenants',
    requirePartner,
    asyncHandler(async (req, res) => {
      const rows = (await baseStore.list(model.COLLECTIONS.delegatedTenants))
        .filter((row) => row.partnerId === req.partnerId)
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        delegatedTenants: rows.map(model.delegationView),
        active: rows.filter((row) => String(row.status || '') === 'active').length,
      });
    })
  );

  /** The partner can hand management back at any time. */
  router.delete(
    '/partner/delegated-tenants/:tenantId',
    requirePartner,
    asyncHandler(async (req, res) => {
      const tenantId = model.clean(req.params.tenantId, 80);
      const id = model.delegationId(req.partnerId, tenantId);
      const delegation = await baseStore.get(model.COLLECTIONS.delegatedTenants, id);
      if (!delegation) throw new HttpError(404, 'That managed site was not found.');
      if (String(delegation.status || '') !== 'active') {
        return res.json({ ok: true, message: 'Access was already removed.' });
      }
      const updated = await baseStore.update(model.COLLECTIONS.delegatedTenants, id, {
        status: 'revoked',
        revokedAt: model.nowIso(),
        revokedBy: `partner:${req.partnerId}`,
        updatedAt: model.nowIso(),
      });
      res.json({
        ok: true,
        delegation: model.delegationView(updated),
        message: 'You no longer have access to that site. The parent keeps full control.',
      });
    })
  );
}

/* -------------------------- consent (partner side) -------------------------- */

function consentIdFor(token) {
  return `con_${String(token || '').slice(0, 48)}`;
}

function consentCodeHash(token, code) {
  return crypto.createHash('sha256').update(`partner-consent:${token}:${code}`).digest('hex');
}

function registerConsentRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, limitByIp, requirePartner } = ctx;

  /**
   * Step 1 of partner-on-behalf: create a 6-digit consent code and send it to
   * the parent. Nothing is created for the parent yet - the partner still needs
   * the code (or the parent's magic link) before checkout is allowed.
   */
  router.post(
    '/partner/consent/request',
    requirePartner,
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 20, 60 * 60 * 1000, 'partner-consent');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const parentName = model.clean(body.parentName, 120);
      const parentPhone = model.normalizePhone(body.parentPhone);
      const parentEmail = body.parentEmail ? model.normalizeEmail(body.parentEmail) : '';
      const childName = model.clean(body.childName, 60);
      const partyDate = model.clean(body.partyDate, 40);
      const planId = model.clean(body.planId, 60).toLowerCase();

      if (parentName.length < 2) throw new HttpError(400, "Enter the parent's name.");
      if (!parentPhone) throw new HttpError(400, "Enter the parent's mobile number.");
      if (body.parentEmail && !parentEmail) throw new HttpError(400, 'Enter a valid parent email address.');
      if (childName.length < 2) throw new HttpError(400, "Enter the birthday child's name.");

      const plan = ctx.platform ? await ctx.platform.plan(planId) : null;
      if (!plan || !plan.active) throw new HttpError(400, 'Choose a plan for the site.');

      const token = crypto.randomBytes(24).toString('hex');
      const code = String(crypto.randomInt(100000, 1000000));
      const now = model.nowIso();
      const expiresAt = new Date(Date.now() + model.CONSENT_TTL_MS).toISOString();
      const id = consentIdFor(token);
      const consent = {
        id,
        token,
        codeHash: consentCodeHash(token, code),
        attempts: 0,
        partnerId: req.partnerId,
        partnerName: req.partner.businessName || req.partner.contactName || 'Your party organizer',
        parentName,
        parentPhone,
        parentEmail,
        childName,
        partyDate,
        planId: plan.id,
        planName: plan.name,
        status: 'pending',
        delivery: 'pending',
        codeVerifiedAt: null,
        approvedAt: null,
        declinedAt: null,
        orderId: null,
        tenantId: null,
        expiresAt,
        createdAt: now,
        updatedAt: now,
      };

      const consentUrl = `${ctx.appUrl(req)}/partner/consent?token=${token}`;
      let delivery = 'sms';
      let devCode = '';
      try {
        if (typeof ctx.sendConsentSms !== 'function') throw new Error('SMS delivery is not configured.');
        await ctx.sendConsentSms(parentPhone, code, { childName, partnerName: consent.partnerName });
      } catch (err) {
        if (String(process.env.DEV_OTP || '').trim()) {
          delivery = 'dev';
          devCode = code;
          console.log(`[partner] consent code for ${parentPhone} is ${code} (DEV_OTP mode)`);
        } else {
          throw new HttpError(
            502,
            `We could not send the consent SMS (${err.message}). Ask the parent for their email and try again, or contact support.`
          );
        }
      }

      if (parentEmail) {
        sendPartnerConsentRequest({
          to: parentEmail,
          parentName,
          childName,
          partnerName: consent.partnerName,
          code,
          consentUrl,
          expiresInMinutes: Math.round(model.CONSENT_TTL_MS / 60000),
        }).catch(() => {});
      }

      consent.delivery = delivery;
      await baseStore.set(model.COLLECTIONS.consents, id, consent);

      res.status(201).json({
        ok: true,
        consent: model.consentView(consent),
        consentUrl,
        delivery,
        ...(devCode ? { devCode } : {}),
        message: 'We sent a consent code to the parent. Ask them to share it with you.',
      });
    })
  );

  router.get(
    '/partner/consents',
    requirePartner,
    asyncHandler(async (req, res) => {
      const rows = (await baseStore.list(model.COLLECTIONS.consents))
        .filter((row) => row.partnerId === req.partnerId)
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, consents: rows.map(model.consentView) });
    })
  );

  const loadConsent = async (token, partnerId) => {
    const consent = await baseStore.get(model.COLLECTIONS.consents, consentIdFor(token));
    if (!consent || (partnerId && consent.partnerId !== partnerId)) {
      throw new HttpError(404, 'That consent request was not found.');
    }
    return consent;
  };

  router.get(
    '/partner/consent/status/:token',
    requirePartner,
    asyncHandler(async (req, res) => {
      const consent = await loadConsent(req.params.token, req.partnerId);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, consent: model.consentView(consent), expired: isExpired(consent) });
    })
  );

  /** Step 2: the partner enters the code the parent read out to them. */
  router.post(
    '/partner/consent/verify',
    requirePartner,
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 30, 60 * 60 * 1000, 'partner-consent-verify');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const token = model.clean(body.token, 80);
      const code = model.clean(body.code, 10).replace(/\D/g, '');
      if (!token || code.length !== 6) throw new HttpError(400, 'Enter the 6-digit consent code.');

      const consent = await loadConsent(token, req.partnerId);
      if (isExpired(consent)) throw new HttpError(410, 'That consent code has expired. Send a new request.');
      if (!['pending', 'verified'].includes(String(consent.status || ''))) {
        throw new HttpError(409, `This consent is already ${consent.status}.`);
      }
      if (model.asInt(consent.attempts, 0) >= CONSENT_MAX_ATTEMPTS) {
        throw new HttpError(429, 'Too many wrong codes. Send a fresh consent request.');
      }

      const expected = String(consent.codeHash || '');
      const supplied = consentCodeHash(token, code);
      const matches =
        expected.length === supplied.length &&
        crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(supplied));
      if (!matches) {
        await baseStore
          .update(model.COLLECTIONS.consents, consent.id, { attempts: model.asInt(consent.attempts, 0) + 1 })
          .catch(() => {});
        throw new HttpError(401, 'That consent code is not correct.');
      }

      const updated = await baseStore.update(model.COLLECTIONS.consents, consent.id, {
        status: 'verified',
        codeVerifiedAt: model.nowIso(),
        updatedAt: model.nowIso(),
      });
      res.json({
        ok: true,
        consent: model.consentView(updated),
        message: 'Consent verified. You can now create and pay for the site.',
      });
    })
  );
}

function isExpired(consent) {
  return Boolean(consent && consent.expiresAt && new Date(consent.expiresAt).getTime() < Date.now());
}

/* --------------------- consent (parent magic link) + checkout ---------------- */

function registerConsentParentRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, limitByIp, requirePartner } = ctx;

  const loadByToken = async (token) => {
    const clean = model.clean(token, 90);
    const consent = await baseStore.get(model.COLLECTIONS.consents, consentIdFor(clean));
    if (!consent) throw new HttpError(404, 'That approval link is not valid.');
    return consent;
  };

  /** The parent's page: what exactly is being requested, no codes exposed. */
  router.get(
    '/consent/:token',
    asyncHandler(async (req, res) => {
      const consent = await loadByToken(req.params.token);
      const status = isExpired(consent) && consent.status === 'pending' ? 'expired' : consent.status;
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        consent: {
          partnerName: consent.partnerName,
          parentName: consent.parentName,
          childName: consent.childName,
          partyDate: consent.partyDate,
          planName: consent.planName,
          status,
          expiresAt: consent.expiresAt,
        },
      });
    })
  );

  router.post(
    '/consent/:token/approve',
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 20, 60 * 60 * 1000, 'partner-consent-approve');
      const consent = await loadByToken(req.params.token);
      if (String(consent.status || '') === 'approved') {
        return res.json({ ok: true, status: 'approved', message: 'You already approved this request.' });
      }
      if (String(consent.status || '') === 'declined') {
        throw new HttpError(409, 'This request was declined. Ask the partner to send a new one.');
      }
      if (isExpired(consent)) throw new HttpError(410, 'This approval link has expired.');
      const updated = await baseStore.update(model.COLLECTIONS.consents, consent.id, {
        status: 'approved',
        approvedAt: model.nowIso(),
        approvedBy: 'parent-link',
        parentConsentBy: `consent:${consent.id}`,
        updatedAt: model.nowIso(),
      });
      res.json({
        ok: true,
        status: 'approved',
        consent: model.consentView(updated),
        message: 'Thank you. The partner can now create and pay for your site.',
      });
    })
  );

  router.post(
    '/consent/:token/decline',
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 20, 60 * 60 * 1000, 'partner-consent-decline');
      const consent = await loadByToken(req.params.token);
      if (String(consent.status || '') === 'approved') {
        throw new HttpError(409, 'This request was already approved.');
      }
      const updated = await baseStore.update(model.COLLECTIONS.consents, consent.id, {
        status: 'declined',
        declinedAt: model.nowIso(),
        declinedBy: 'parent-link',
        updatedAt: model.nowIso(),
      });
      res.json({ ok: true, status: 'declined', consent: model.consentView(updated) });
    })
  );

  /**
   * Step 3: the partner creates the subscription order with the consent on
   * file. Provisioning is identical to a normal checkout; server.js adds the
   * delegatedTenants row after the payment webhook.
   */
  router.post(
    '/partner/checkout/create-order',
    requirePartner,
    asyncHandler(async (req, res) => {
      limitByIp(req.ip, 20, 60 * 60 * 1000, 'partner-checkout');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const token = model.clean(body.token, 90);
      if (!token) throw new HttpError(400, 'A consent token is required.');

      const consent = await baseStore.get(model.COLLECTIONS.consents, consentIdFor(token));
      if (!consent || consent.partnerId !== req.partnerId) {
        throw new HttpError(404, 'That consent request was not found.');
      }
      if (consent.orderId) throw new HttpError(409, 'This consent has already been used for an order.');
      if (isExpired(consent)) throw new HttpError(410, 'That consent has expired. Send a new request.');
      if (!['verified', 'approved'].includes(String(consent.status || ''))) {
        throw new HttpError(
          403,
          'The parent has not approved this request yet. Verify their consent code first.'
        );
      }

      const email = model.normalizeEmail(body.parentEmail || consent.parentEmail);
      if (!email) {
        throw new HttpError(400, "Add the parent's email so we can send them the site link and password.");
      }
      const planId = model.clean(body.planId || consent.planId, 60).toLowerCase();

      const created = await ctx.createCheckoutOrder({
        req,
        planId,
        parent: {
          name: consent.parentName,
          phone: consent.parentPhone,
          email,
          childName: consent.childName,
          partyDate: consent.partyDate,
        },
        extra: {
          delegation: {
            partnerId: req.partnerId,
            consentId: consent.id,
            partnerName: consent.partnerName,
          },
        },
      });

      await baseStore.update(model.COLLECTIONS.consents, consent.id, {
        orderId: created.order.id,
        status: consent.status === 'approved' ? 'approved' : 'verified',
        updatedAt: model.nowIso(),
      });

      res.status(201).json({
        ok: true,
        order: created.order,
        message: 'Order created. Complete the payment to launch the site.',
      });
    })
  );
}

/* -------------------------------- super admin ------------------------------- */

function registerSuperAdminRoutes(ctx) {
  const { router, baseStore, HttpError, asyncHandler, requireSuperAdmin } = ctx;

  /** Commission terms shared by "approve application" and "add partner". */
  function commissionFromBody(body, settings) {
    const commissionType = model.COMMISSION_TYPES.includes(body.commissionType)
      ? body.commissionType
      : 'percentage';
    const defaultCommission =
      commissionType === 'percentage'
        ? settings.percentage
        : commissionType === 'fixed_per_referral'
          ? settings.fixedPerReferral
          : settings.fixedPerConversion;
    const requested = Number(body.commissionValue);
    const commissionValue =
      Number.isFinite(requested) && requested >= 0
        ? commissionType === 'percentage' && requested > 1
          ? requested / 100
          : requested
        : defaultCommission;
    if (commissionType === 'percentage' && !(commissionValue >= 0 && commissionValue < 1)) {
      throw new HttpError(400, 'A percentage commission must be between 0 and 1 (for example 0.10).');
    }
    return { commissionType, commissionValue };
  }

  /** Task 14C: is this code free across partners and pending applications? */
  async function codeTaken(code) {
    return model.referralCodeExists(
      () => baseStore.list(model.COLLECTIONS.partners),
      () => baseStore.list(model.COLLECTIONS.applications),
      code
    );
  }

  /** Generates a secure code and keeps trying until Firestore says it is free. */
  async function freshReferralCode() {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const candidate = model.generateSecureReferralCode();
      if (!(await codeTaken(candidate))) return candidate;
    }
    throw new HttpError(409, 'Could not find a free referral code. Please try again.');
  }

  /**
   * Task 14C: the Super Admin "🎲 Generate" button. Returns a code that is
   * already checked for uniqueness but does not reserve it - saving the partner
   * re-checks in the same write path as a manually typed code.
   */
  router.get(
    '/super/partners/referral-code',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const requested = req.query && req.query.code ? String(req.query.code) : '';
      if (requested) {
        const code = model.normalizeReferralCode(requested);
        const taken = await codeTaken(code);
        return res.json({
          ok: true,
          code,
          available: !taken,
          message: taken ? `${code} is already in use.` : `${code} is available.`,
        });
      }
      const code = await freshReferralCode();
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, code, available: true, message: `${code} is available.` });
    })
  );

  router.get(
    '/super/partner-applications',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const status = model.clean(req.query.status, 40);
      const rows = (await baseStore.list(model.COLLECTIONS.applications))
        .filter((row) => !status || row.status === status)
        .sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        applications: rows.map(model.applicationView),
        counts: model.APPLICATION_STATUSES.reduce((counts, key) => {
          counts[key] = rows.filter((row) => row.status === key).length;
          return counts;
        }, {}),
      });
    })
  );

  router.get(
    '/super/partner-applications/:id',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const application = await ctx.applicationById(String(req.params.id || ''));
      res.json({ ok: true, application: model.applicationView(application) });
    })
  );

  router.get(
    '/super/partners',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const rows = (await baseStore.list(model.COLLECTIONS.partners)).sort((a, b) =>
        String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, partners: rows.map(model.publicPartner) });
    })
  );

  /** Shared commission update used by one partner and a selected group. */
  function commissionPatch(body, current, settings) {
    const commissionType = model.COMMISSION_TYPES.includes(body.commissionType)
      ? body.commissionType
      : model.COMMISSION_TYPES.includes(current && current.commissionType)
        ? current.commissionType
        : 'percentage';
    const fallbackValue =
      current &&
      current.commissionType === commissionType &&
      Number.isFinite(Number(current.commissionValue))
        ? Number(current.commissionValue)
        : undefined;
    const valueBody =
      body.commissionValue === undefined || body.commissionValue === ''
        ? fallbackValue === undefined
          ? { commissionType }
          : { commissionType, commissionValue: fallbackValue }
        : { commissionType, commissionValue: body.commissionValue };
    const { commissionValue } = commissionFromBody(valueBody, settings);
    return {
      commissionType,
      commissionValue,
      commissionGroup:
        body.commissionGroup === undefined
          ? model.clean(current && current.commissionGroup, 60)
          : model.clean(body.commissionGroup, 60),
      updatedAt: model.nowIso(),
    };
  }

  router.put(
    '/super/partners/:id/commission',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const partnerId = model.clean(req.params.id, 120);
      const partner = await baseStore.get(model.COLLECTIONS.partners, partnerId);
      if (!partner) throw new HttpError(404, 'Partner not found.');
      const settings = await ctx.commissionSettings();
      const patch = commissionPatch(req.body || {}, partner, settings);
      const updated = await baseStore.update(model.COLLECTIONS.partners, partnerId, patch);
      if (typeof ctx.logEvent === 'function') {
        ctx.logEvent('partner', `Commission terms updated for ${partner.referralCode || partnerId}`, {
          commissionType: patch.commissionType,
          commissionValue: patch.commissionValue,
          commissionGroup: patch.commissionGroup,
        });
      }
      res.json({
        ok: true,
        partner: model.publicPartner({ ...partner, ...patch, ...(updated || {}) }),
        message: 'Partner commission updated.',
      });
    })
  );

  router.post(
    '/super/partners/commission/bulk',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const ids = [...new Set((Array.isArray(body.partnerIds) ? body.partnerIds : []).map((id) => model.clean(id, 120)).filter(Boolean))];
      if (!ids.length) throw new HttpError(400, 'Choose at least one partner.');
      if (ids.length > 100) throw new HttpError(400, 'Apply commission to 100 partners or fewer at a time.');
      const settings = await ctx.commissionSettings();
      const partners = await baseStore.list(model.COLLECTIONS.partners);
      const byId = new Map(partners.map((row) => [row.id, row]));
      const updated = [];
      for (const id of ids) {
        const partner = byId.get(id);
        if (!partner) continue;
        const patch = commissionPatch(body, partner, settings);
        await baseStore.update(model.COLLECTIONS.partners, id, patch);
        updated.push(model.publicPartner({ ...partner, ...patch }));
      }
      if (!updated.length) throw new HttpError(404, 'None of the selected partners exist.');
      if (typeof ctx.logEvent === 'function') {
        ctx.logEvent('partner', `Commission terms applied to ${updated.length} partner(s)`, {
          partnerIds: updated.map((row) => row.id),
          commissionType: updated[0].commissionType,
          commissionValue: updated[0].commissionValue,
          commissionGroup: updated[0].commissionGroup,
        });
      }
      res.json({
        ok: true,
        partners: updated,
        updated: updated.length,
        message: `Commission terms applied to ${updated.length} partner${updated.length === 1 ? '' : 's'}.`,
      });
    })
  );

  /**
   * Task 14C: "Add partner" in Super Admin. Creates an approved partner without
   * an application, with a generated or hand-typed referral code.
   */
  router.post(
    '/super/partners',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const input = (() => {
        try {
          return model.normalizeAdminPartner(body);
        } catch (err) {
          throw new HttpError(Number(err.status) || 400, err.message);
        }
      })();

      const partners = await baseStore.list(model.COLLECTIONS.partners);
      if (partners.some((row) => model.lower(row.email) === input.email)) {
        throw new HttpError(409, 'A partner account already exists for this email.');
      }
      if (partners.some((row) => model.normalizePhone(row.phone) === input.phone)) {
        throw new HttpError(409, 'A partner account already exists for this phone number.');
      }

      let referralCode;
      if (body.referralCode) {
        referralCode = model.normalizeReferralCode(body.referralCode);
        if (await codeTaken(referralCode)) {
          throw new HttpError(409, `The code ${referralCode} is already in use. Pick another.`);
        }
      } else {
        referralCode = await freshReferralCode();
      }

      const settings = await ctx.commissionSettings();
      const { commissionType, commissionValue } = commissionFromBody(body, settings);

      let password = String(body.password || '');
      if (password && password.length < 8) {
        throw new HttpError(400, 'A temporary password must be at least 8 characters.');
      }
      const generated = !password;
      if (!password) password = model.generatePassword();

      const now = model.nowIso();
      const partnerId = model.randomId('partner');
      const partner = {
        id: partnerId,
        applicationId: null,
        ...input,
        loginEmail: input.email,
        emailVerified: true,
        phoneVerified: true,
        referralCode,
        commissionType,
        commissionValue,
        status: 'approved',
        passwordHash: model.hashPassword(password),
        payoutAccountCipher: null,
        payoutAccountSummary: { method: '' },
        approvedAt: now,
        approvedBy: 'platform',
        addedBy: 'super-admin',
        createdAt: now,
        updatedAt: now,
      };
      await baseStore.set(model.COLLECTIONS.partners, partnerId, partner);

      res.status(201).json({
        ok: true,
        partner: model.publicPartner(partner),
        ...(generated ? { temporaryPassword: password } : {}),
        message: 'Partner created. Share the sign-in details and referral code.',
      });
    })
  );

  router.post(
    '/super/partner-applications/:id/approve',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const application = await ctx.applicationById(String(req.params.id || ''));
      if (application.status === 'approved' || application.partnerId) {
        throw new HttpError(409, 'This application has already been approved.');
      }

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const settings = await ctx.commissionSettings();
      const { commissionType, commissionValue } = commissionFromBody(body, settings);

      const partners = await baseStore.list(model.COLLECTIONS.partners);
      if (partners.some((row) => model.lower(row.email) === model.lower(application.email))) {
        throw new HttpError(409, 'A partner account already exists for this email.');
      }

      let password = String(body.password || '');
      if (password && password.length < 8) {
        throw new HttpError(400, 'A temporary password must be at least 8 characters.');
      }
      const generated = !password;
      if (!password) password = model.generatePassword();

      // Task 14C: the Super Admin may type a code (PRIYA10) or let us generate
      // one. Either way it is validated and checked for uniqueness here.
      let referralCode;
      if (body.referralCode) {
        referralCode = model.normalizeReferralCode(body.referralCode);
        if (await codeTaken(referralCode)) {
          throw new HttpError(409, `The code ${referralCode} is already in use. Pick another.`);
        }
      } else {
        referralCode = await model.uniqueReferralCode(application.businessName, (candidate) => {
          if (partners.some((row) => String(row.referralCode || '').toUpperCase() === candidate)) return true;
          return baseStore
            .list(model.COLLECTIONS.applications)
            .then((rows) => rows.some((row) => String(row.referralCode || '').toUpperCase() === candidate));
        });
      }

      const now = model.nowIso();
      const partnerId = model.randomId('partner');
      const partner = {
        id: partnerId,
        applicationId: application.id,
        businessName: application.businessName,
        contactName: application.contactName,
        email: application.email,
        // Task 14A: explicit sign-in identity, plus the verified phone for 14D.
        loginEmail: model.normalizeEmail(application.email),
        emailVerified: true,
        phone: application.phone,
        phoneVerified: application.phoneVerified === true,
        businessType: application.businessType,
        address: application.address,
        city: application.city,
        panNumber: application.panNumber || '',
        gstNumber: application.gstNumber || '',
        website: application.website || '',
        referralCode,
        commissionType,
        commissionValue,
        commissionGroup: model.clean(body.commissionGroup, 60),
        status: 'approved',
        passwordHash: model.hashPassword(password),
        payoutAccountCipher: null,
        payoutAccountSummary: { method: '' },
        approvedAt: now,
        approvedBy: 'platform',
        createdAt: now,
        updatedAt: now,
      };
      await baseStore.set(model.COLLECTIONS.partners, partnerId, partner);
      const updatedApplication = await baseStore.update(model.COLLECTIONS.applications, application.id, {
        status: 'approved',
        partnerId,
        referralCode,
        reviewedAt: now,
        reviewedBy: 'platform',
        reviewNotes: model.clean(body.notes, 500),
        updatedAt: now,
      });

      let emailStatus = 'missing';
      try {
        const sent = await sendPartnerApproved({
          to: application.email,
          contactName: application.contactName,
          businessName: application.businessName,
          email: application.email,
          password,
          referralCode,
          loginUrl: `${ctx.appUrl(req)}/partner/dashboard`,
          commissionLabel: model.publicPartner(partner).commissionLabel,
        });
        emailStatus = sent && sent.ok ? 'sent' : sent && sent.skipped ? 'skipped' : 'failed';
      } catch (err) {
        emailStatus = 'failed';
        console.warn(`[partner] approval email failed for ${application.id}: ${err.message}`);
      }

      res.status(201).json({
        ok: true,
        partner: model.publicPartner(partner),
        application: model.applicationView(updatedApplication),
        emailStatus,
        ...(generated ? { temporaryPassword: password } : {}),
        message: 'Partner approved. Share the login details if email delivery is not configured.',
      });
    })
  );

  router.post(
    '/super/partner-applications/:id/reject',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const application = await ctx.applicationById(String(req.params.id || ''));
      if (application.status === 'approved') throw new HttpError(409, 'Approved applications cannot be rejected.');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const reason = model.clean(body.reason || body.notes, 500);
      if (!reason) throw new HttpError(400, 'Add a reason so the partner knows what to fix.');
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
    '/super/partner-applications/:id/request-info',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const application = await ctx.applicationById(String(req.params.id || ''));
      if (application.status === 'approved') throw new HttpError(409, 'This application is already approved.');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const note = model.clean(body.notes || body.reason, 500);
      if (!note) throw new HttpError(400, 'Describe the information you need from the partner.');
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

  router.post(
    '/super/partners/:id/status',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const partner = await ctx.partnerById(String(req.params.id || ''));
      if (!partner) throw new HttpError(404, 'Partner not found.');
      const status = model.lower((req.body || {}).status, 20);
      if (!['approved', 'suspended'].includes(status)) {
        throw new HttpError(400, 'Status must be approved or suspended.');
      }
      const updated = await baseStore.update(model.COLLECTIONS.partners, partner.id, {
        status,
        updatedAt: model.nowIso(),
      });
      res.json({ ok: true, partner: model.publicPartner(updated) });
    })
  );

  router.get(
    '/super/partner-payouts',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const status = model.clean(req.query.status, 40);
      const rows = (await baseStore.list(model.COLLECTIONS.payouts))
        .filter((row) => !status || row.status === status)
        .sort((a, b) => String(b.requestedAt || '').localeCompare(String(a.requestedAt || '')));
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, payouts: rows.map(model.payoutView) });
    })
  );

  router.post(
    '/super/partner-payouts/:id/paid',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const payout = await baseStore.get(model.COLLECTIONS.payouts, String(req.params.id || ''));
      if (!payout) throw new HttpError(404, 'Payout not found.');
      if (payout.status === 'paid') return res.json({ ok: true, payout: model.payoutView(payout) });
      if (payout.status === 'rejected') throw new HttpError(409, 'This payout was rejected.');
      const now = model.nowIso();
      const updated = await baseStore.update(model.COLLECTIONS.payouts, payout.id, {
        status: 'paid',
        approvedAt: payout.approvedAt || now,
        paidAt: now,
        reference: model.clean((req.body || {}).reference, 120),
        updatedAt: now,
      });
      const commissions = await baseStore.list(model.COLLECTIONS.commissions);
      await Promise.all(
        commissions
          .filter((row) => row.payoutId === payout.id)
          .map((row) =>
            baseStore
              .update(model.COLLECTIONS.commissions, row.id, {
                status: 'settled',
                settledAt: now,
                updatedAt: now,
              })
              .catch(() => {})
          )
      );
      res.json({ ok: true, payout: model.payoutView(updated) });
    })
  );

  router.post(
    '/super/partner-payouts/:id/reject',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const payout = await baseStore.get(model.COLLECTIONS.payouts, String(req.params.id || ''));
      if (!payout) throw new HttpError(404, 'Payout not found.');
      if (payout.status === 'paid') throw new HttpError(409, 'A paid payout cannot be rejected.');
      const now = model.nowIso();
      const updated = await baseStore.update(model.COLLECTIONS.payouts, payout.id, {
        status: 'rejected',
        rejectionReason: model.clean((req.body || {}).reason, 500) || 'Rejected by finance.',
        updatedAt: now,
      });
      const commissions = await baseStore.list(model.COLLECTIONS.commissions);
      await Promise.all(
        commissions
          .filter((row) => row.payoutId === payout.id)
          .map((row) =>
            baseStore
              .update(model.COLLECTIONS.commissions, row.id, { payoutId: null, updatedAt: now })
              .catch(() => {})
          )
      );
      res.json({ ok: true, payout: model.payoutView(updated) });
    })
  );
}

module.exports = registerPartnerRoutes;
