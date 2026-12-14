'use strict';

/**
 * Parent-facing AI theme endpoints (Task 8B).
 *
 *   GET  /api/dashboard/ai-theme
 *   POST /api/dashboard/ai-theme              { prompt }
 *   POST /api/dashboard/ai-theme/:id/confirm  verify a created payment
 *
 * The AI provider, price and master switch come from config/platform.ai.
 * Payment is skipped when the tenant's plan includes `aiTheme: true`; otherwise
 * a Cashfree order is created (auto-paid in mock mode so local testing works).
 */

const crypto = require('crypto');
const { normalizeAiSettings, generateTheme, resolveApiKey, AiThemeError, PROVIDER_DEFS } = require('./ai-themes');
const { compileTheme } = require('./theme-compiler');

const nowIso = () => new Date().toISOString();
const clean = (value, max = 400) =>
  String(value === undefined || value === null ? '' : value).trim().slice(0, max);
const cleanMultiline = (value, max = 2000) =>
  String(value === undefined || value === null ? '' : value).replace(/\r\n?/g, '\n').trim().slice(0, max);
const money = (value) => {
  const number = Number(value);
  return Math.round((Number.isFinite(number) ? number : 0) * 100) / 100;
};

function registerAiThemeRoutes(ctx) {
  const {
    app,
    baseStore,
    platform,
    HttpError,
    asyncHandler,
    requireTenantOwnership,
    invalidateTenant,
    paymentProviderFor,
    publicBaseUrl,
    logEvent,
  } = ctx;

  async function aiContext(tenant) {
    const config = await platform.get(true);
    const ai = normalizeAiSettings(config.ai);
    const plan = config.plans.find((row) => row.id === clean(tenant.planId, 60).toLowerCase()) || null;
    const included = Boolean(plan && plan.aiTheme);
    return {
      ai,
      plan,
      included,
      // config/platform.ai.enabled is the single master switch (Task 8C).
      enabled: ai.enabled,
      cost: included ? 0 : ai.costToParent,
    };
  }

  function publicTheme(row) {
    const theme = row.generatedTheme && typeof row.generatedTheme === 'object' ? row.generatedTheme : {};
    return {
      id: clean(row.id, 80),
      name: clean(row.name || theme.name, 80) || 'Custom theme',
      description: clean(row.description || theme.description, 200),
      prompt: clean(row.prompt || row.parentPrompt, 400),
      status: ['pending', 'approved', 'rejected'].includes(row.status) ? row.status : 'pending',
      provider: clean(row.provider, 20),
      cost: money(row.cost),
      reviewNote: clean(row.reviewNote, 500),
      createdAt: row.createdAt || null,
      updatedAt: row.updatedAt || null,
      approvedThemeId: clean(row.approvedThemeId, 80),
      palette: theme.colors
        ? {
            primary: theme.colors.primary,
            secondary: theme.colors.secondary,
            background: theme.colors.background,
            text: theme.colors.text,
          }
        : row.palette && typeof row.palette === 'object'
          ? row.palette
          : {},
      fonts: theme.fonts || null,
    };
  }

  async function pendingFor(tenantSlug) {
    try {
      const rows = await baseStore.list('aiThemes');
      return rows.filter((row) => clean(row.tenantSlug, 80) === tenantSlug && row.status === 'pending');
    } catch {
      return [];
    }
  }

  async function generateAndQueue({ tenant, prompt, ai, payment = null }) {
    const generated = await generateTheme({ prompt, settings: ai });
    const css = compileTheme(generated.theme);
    const id = `aith_${crypto.randomBytes(6).toString('hex')}`;
    const now = nowIso();
    const doc = {
      id,
      tenantId: tenant.id || tenant.slug,
      tenantSlug: tenant.slug,
      parentPrompt: prompt,
      prompt,
      generatedTheme: generated.theme,
      name: generated.theme.name,
      description: generated.theme.description,
      css,
      cssBytes: Buffer.byteLength(css),
      palette: {
        primary: generated.theme.colors.primary,
        secondary: generated.theme.colors.secondary,
        background: generated.theme.colors.background,
        text: generated.theme.colors.text,
      },
      status: 'pending',
      provider: generated.provider,
      model: generated.model,
      mock: generated.mock,
      tokensUsed: Math.max(0, Number(generated.usage && generated.usage.totalTokens) || 0),
      usage: generated.usage || null,
      cost: payment ? money(payment.amount) : 0,
      payment: payment || null,
      submittedBy: clean((tenant.parent && (tenant.parent.email || tenant.parent.phone)) || tenant.ownerId, 160),
      notes: '',
      approvedThemeId: '',
      createdAt: now,
      updatedAt: now,
    };
    await baseStore.set('aiThemes', id, doc);
    if (typeof logEvent === 'function') {
      logEvent(
        'ai_theme',
        `AI theme queued for ${tenant.slug} via ${generated.provider}${generated.mock ? ' (mock)' : ''}`
      );
    }
    return doc;
  }

  function generationError(err) {
    if (err instanceof AiThemeError) return new HttpError(err.status, err.message, err.details);
    return err;
  }
  app.get(
    '/api/dashboard/ai-theme',
    requireTenantOwnership,
    asyncHandler(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const tenant = req.tenant;
      const context = await aiContext(tenant);
      let rows = [];
      try {
        rows = await baseStore.list('aiThemes');
      } catch {
        rows = [];
      }
      const themes = rows
        .filter((row) => clean(row.tenantSlug, 80) === tenant.slug)
        .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
        .map(publicTheme);
      res.json({
        ok: true,
        enabled: context.enabled,
        included: context.included,
        cost: context.cost,
        provider: context.ai.activeProvider,
        providerLabel:
          (PROVIDER_DEFS[context.ai.activeProvider] && PROVIDER_DEFS[context.ai.activeProvider].label) || '',
        mock: !resolveApiKey(context.ai, context.ai.activeProvider),
        plan: context.plan ? { id: context.plan.id, name: context.plan.name } : null,
        themes,
        pending: themes.filter((row) => row.status === 'pending').length,
      });
    })
  );

  app.post(
    '/api/dashboard/ai-theme',
    requireTenantOwnership,
    asyncHandler(async (req, res) => {
      const tenant = req.tenant;
      const context = await aiContext(tenant);
      if (!context.enabled) throw new HttpError(403, 'Custom AI themes are not available right now.');
      if (tenant.status && !['active', 'trial'].includes(String(tenant.status).toLowerCase())) {
        throw new HttpError(403, 'Renew your plan before creating a custom theme.');
      }

      const prompt = cleanMultiline(req.body && req.body.prompt, 1200);
      if (prompt.length < 8) throw new HttpError(400, 'Tell us a little more about the theme you are dreaming of.');

      const pending = await pendingFor(tenant.slug);
      if (pending.length) {
        throw new HttpError(409, 'You already have a custom theme waiting for review.');
      }
      try {
        const all = await baseStore.list('aiThemes');
        const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
        const recent = all.filter(
          (row) =>
            clean(row.tenantSlug, 80) === tenant.slug &&
            new Date(row.createdAt || 0).getTime() > dayAgo
        );
        if (recent.length >= 5) throw new HttpError(429, 'That is 5 custom themes in 24 hours. Please try again tomorrow.');
      } catch (err) {
        if (err instanceof HttpError) throw err;
      }

      if (context.cost <= 0) {
        try {
          const queued = await generateAndQueue({ tenant, prompt, ai: context.ai });
          return res.status(201).json({
            ok: true,
            queueId: queued.id,
            status: 'pending',
            theme: publicTheme(queued),
            cost: 0,
            included: true,
            provider: queued.provider,
            mock: queued.mock,
          });
        } catch (err) {
          throw generationError(err);
        }
      }
      // Paid custom theme: create a Cashfree order for config/platform.ai.costToParent.
      let provider;
      try {
        provider = await paymentProviderFor();
      } catch (err) {
        throw new HttpError(503, `Custom themes need a payment gateway: ${err.message}`);
      }
      if (!provider) throw new HttpError(503, 'The payment gateway is unavailable.');

      const orderId = `ai_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      const customer = {
        name: clean((tenant.parent && tenant.parent.name) || '', 120),
        email: clean((tenant.parent && tenant.parent.email) || '', 160),
        phone: clean((tenant.parent && tenant.parent.phone) || '', 20),
      };
      const base = typeof publicBaseUrl === 'function' ? publicBaseUrl(req) : clean(process.env.PUBLIC_URL, 300);
      let order;
      try {
        order = await provider.createOrder({
          orderId,
          amount: context.cost,
          currency: 'INR',
          customer,
          notes: { kind: 'ai_theme', tenantSlug: tenant.slug },
          returnUrl: `${base}/admin#theme`,
          notifyUrl: `${base}/api/checkout/webhook`,
        });
      } catch (err) {
        throw new HttpError(err.status || 502, `Could not start the payment: ${err.message}`);
      }

      const paid = Boolean(order.mock);
      const now = nowIso();
      const payment = {
        id: orderId,
        orderId,
        kind: 'ai_theme',
        tenantId: tenant.id || tenant.slug,
        tenantSlug: tenant.slug,
        prompt,
        amount: context.cost,
        currency: 'INR',
        status: paid ? 'paid' : 'created',
        provider: paid ? 'mock' : 'cashfree',
        paymentSessionId: clean(order.paymentSessionId, 200),
        checkoutUrl: clean(order.checkoutUrl, 500),
        customer,
        createdAt: now,
        paidAt: paid ? now : null,
        updatedAt: now,
      };
      await baseStore.set('payments', orderId, payment);

      if (!paid) {
        return res.json({
          ok: true,
          paymentRequired: true,
          orderId,
          amount: context.cost,
          currency: 'INR',
          paymentSessionId: payment.paymentSessionId,
          checkoutUrl: payment.checkoutUrl,
          provider: 'cashfree',
          message: 'Complete the payment to generate your custom theme.',
        });
      }

      try {
        const queued = await generateAndQueue({ tenant, prompt, ai: context.ai, payment });
        await baseStore.update('payments', orderId, { queueId: queued.id, updatedAt: nowIso() });
        return res.status(201).json({
          ok: true,
          queueId: queued.id,
          status: 'pending',
          theme: publicTheme(queued),
          cost: context.cost,
          included: false,
          provider: queued.provider,
          mock: queued.mock,
        });
      } catch (err) {
        const mockRefund = payment.provider === 'mock';
        await baseStore
          .update('payments', orderId, {
            status: mockRefund ? 'refunded' : 'paid',
            generationFailedAt: nowIso(),
            generationError: clean(err.message, 300),
            refundStatus: mockRefund ? 'MOCK_PROCESSED' : 'pending_manual',
            refundAmount: mockRefund ? context.cost : 0,
            refundedAt: mockRefund ? nowIso() : null,
            updatedAt: nowIso(),
          })
          .catch(() => {});
        throw generationError(err);
      }
    })
  );
  app.post(
    '/api/dashboard/ai-theme/:orderId/confirm',
    requireTenantOwnership,
    asyncHandler(async (req, res) => {
      const tenant = req.tenant;
      const orderId = clean(req.params.orderId, 80);
      const payment = await baseStore.get('payments', orderId);
      if (!payment || clean(payment.tenantSlug, 80) !== tenant.slug || payment.kind !== 'ai_theme') {
        throw new HttpError(404, 'Unknown AI theme payment.');
      }

      if (payment.queueId) {
        const existing = await baseStore.get('aiThemes', payment.queueId);
        return res.json({ ok: true, queueId: payment.queueId, status: existing ? existing.status : 'pending' });
      }
      if (payment.status === 'refunded') {
        throw new HttpError(409, 'This payment was refunded. Start a new theme request.');
      }
      if (payment.generatingAt && Date.now() - new Date(payment.generatingAt).getTime() < 5 * 60 * 1000) {
        return res.json({ ok: true, pending: true, message: 'Your theme is already being generated.' });
      }

      let paid = payment.status === 'paid';
      if (!paid) {
        let provider;
        try {
          provider = await paymentProviderFor();
        } catch (err) {
          throw new HttpError(503, `The payment gateway is unavailable: ${err.message}`);
        }
        if (provider.usingMock) {
          paid = true;
        } else {
          let state;
          try {
            state = await provider.fetchOrder(orderId);
          } catch (err) {
            throw new HttpError(502, `Could not check the payment: ${err.message}`);
          }
          const status = clean(state && state.status, 40).toUpperCase();
          paid = ['PAID', 'SUCCESS', 'COMPLETED', 'CAPTURED'].includes(status);
        }
        if (!paid) {
          return res.json({
            ok: true,
            pending: true,
            orderId,
            checkoutUrl: payment.checkoutUrl || '',
            paymentSessionId: payment.paymentSessionId || '',
            message: 'The payment has not reached us yet. Finish the checkout and try again.',
          });
        }
        await baseStore.update('payments', orderId, {
          status: 'paid',
          paidAt: nowIso(),
          updatedAt: nowIso(),
        });
      }

      await baseStore.update('payments', orderId, { generatingAt: nowIso(), updatedAt: nowIso() });
      const context = await aiContext(tenant);
      try {
        const queued = await generateAndQueue({
          tenant,
          prompt: payment.prompt,
          ai: context.ai,
          payment: { ...payment, status: 'paid' },
        });
        await baseStore.update('payments', orderId, {
          queueId: queued.id,
          generatingAt: null,
          updatedAt: nowIso(),
        });
        res.status(201).json({
          ok: true,
          queueId: queued.id,
          status: 'pending',
          theme: publicTheme(queued),
          provider: queued.provider,
          mock: queued.mock,
        });
      } catch (err) {
        const mockRefund = payment.provider === 'mock';
        await baseStore
          .update('payments', orderId, {
            generatingAt: null,
            status: mockRefund ? 'refunded' : 'paid',
            generationFailedAt: nowIso(),
            generationError: clean(err.message, 300),
            refundStatus: mockRefund ? 'MOCK_PROCESSED' : 'pending_manual',
            refundAmount: mockRefund ? payment.amount : 0,
            refundedAt: mockRefund ? nowIso() : null,
            updatedAt: nowIso(),
          })
          .catch(() => {});
        throw generationError(err);
      }
    })
  );



}

module.exports = { registerAiThemeRoutes };
