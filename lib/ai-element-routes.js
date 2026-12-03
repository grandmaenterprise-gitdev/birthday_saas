'use strict';

/**
 * Parent-facing AI Elements endpoints.
 *
 *   GET  /api/dashboard/ai-elements
 *   POST /api/dashboard/ai-elements/:elementId/generate
 *
 * Entitlements come from config/platform.plans[].aiElements. The master AI
 * switch and provider keys are the same config/platform.ai settings used by AI
 * themes, so enabling one provider lights up the entire suite.
 */

const crypto = require('crypto');
const {
  AI_ELEMENTS,
  AI_ELEMENT_BY_ID,
  canonicalElementId,
  normalizeAiElements,
  aiElementIncluded,
  generateElement,
  publicElement,
} = require('./ai-elements');
const { normalizeAiSettings, resolveApiKey, AiThemeError, PROVIDER_DEFS } = require('./ai-themes');

const nowIso = () => new Date().toISOString();
const clean = (value, max = 400) =>
  String(value === undefined || value === null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
const cleanMultiline = (value, max = 2000) =>
  String(value === undefined || value === null ? '' : value).replace(/\r\n?/g, '\n').trim().slice(0, max);
const asDate = (value) => {
  const time = value ? new Date(value).getTime() : 0;
  return Number.isFinite(time) ? time : 0;
};

const DAILY_TOTAL = 40;

function registerAiElementRoutes(ctx) {
  const { app, baseStore, platform, HttpError, asyncHandler, requireTenantOwnership, logEvent } = ctx;

  async function aiContext(tenant) {
    const config = await platform.get(true);
    const ai = normalizeAiSettings(config.ai);
    const plan = config.plans.find((row) => row.id === clean(tenant.planId, 60).toLowerCase()) || null;
    const flags = normalizeAiElements(plan && plan.aiElements, plan || {});
    return { config, ai, plan, flags };
  }

  function tenantDetails(tenant) {
    const details = tenant && tenant.details && typeof tenant.details === 'object' ? tenant.details : {};
    const child = tenant && tenant.child && typeof tenant.child === 'object' ? tenant.child : {};
    const event = tenant && tenant.event && typeof tenant.event === 'object' ? tenant.event : {};
    return {
      childName: clean(details.childName || child.name, 60),
      turningAge: Number(details.turningAge || child.turning) || null,
      partyDate: clean(details.partyDate || event.partyDate, 64),
      venueName: clean(details.venueName || event.venueName, 120),
      venueAddress: clean(details.venueAddress || event.venueAddress, 240),
      eventDescription: cleanMultiline(details.eventDescription || event.description, 600),
    };
  }

  function rowsFor(rows, tenantSlug) {
    return rows.filter((row) => clean(row.tenantSlug, 80) === tenantSlug);
  }

  function titleFor(elementId, content = {}) {
    if (elementId === 'invitation') return clean(content.headline, 120);
    if (elementId === 'cutout') return clean(content.subject, 120);
    if (elementId === 'introVideo') return clean(content.title, 120);
    if (elementId === 'menu') return clean(content.menuName, 120);
    if (elementId === 'special') return clean(content.title, 120);
    if (elementId === 'background') return clean(content.name, 120);
    if (elementId === 'song') return clean(content.title, 120);
    if (elementId === 'status') return clean(content.status, 120);
    return 'AI Element';
  }

  function optionsFor(elementId, body = {}) {
    const element = AI_ELEMENT_BY_ID[elementId];
    if (!element) return {};
    const source = body && typeof body.options === 'object' && body.options ? body.options : body;
    const allowed = new Set((element.fields || []).map((field) => field.name));
    const options = {};
    Object.entries(source || {}).forEach(([key, value]) => {
      if (!allowed.has(key)) return;
      if (typeof value === 'boolean' || typeof value === 'number') {
        options[key] = String(value).slice(0, 160);
        return;
      }
      const text = clean(value, 160);
      if (text) options[key] = text;
    });
    return options;
  }

  function planForElement(config, elementId) {
    return (
      config.plans
        .filter((plan) => plan.active !== false && aiElementIncluded(plan, elementId))
        .sort((a, b) => Number(a.price) - Number(b.price))[0] || null
    );
  }

  app.get(
    '/api/dashboard/ai-elements',
    requireTenantOwnership,
    asyncHandler(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const tenant = req.tenant;
      const context = await aiContext(tenant);
      let rows = [];
      try {
        rows = rowsFor(await baseStore.list('aiElements'), tenant.slug);
      } catch {
        rows = [];
      }
      const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
      const dayRows = rows.filter((row) => asDate(row.createdAt) > dayAgo);
      const latest = {};
      rows
        .slice()
        .sort((a, b) => asDate(b.createdAt) - asDate(a.createdAt))
        .forEach((row) => {
          if (!latest[row.elementId]) latest[row.elementId] = row;
        });

      const elements = AI_ELEMENTS.map((element) => {
        const upstream = planForElement(context.config, element.id);
        const view = publicElement(element, context.flags, latest[element.id]);
        const usedToday = dayRows.filter((row) => row.elementId === element.id).length;
        return {
          ...view,
          includedIn: upstream
            ? { id: upstream.id, name: upstream.name, price: Number(upstream.price) || 0 }
            : null,
          usedToday,
          remaining: Math.max(0, element.dailyLimit - usedToday),
        };
      });

      const activeProvider = context.ai.activeProvider;
      res.json({
        ok: true,
        enabled: context.ai.enabled,
        provider: activeProvider,
        providerLabel: (PROVIDER_DEFS[activeProvider] && PROVIDER_DEFS[activeProvider].label) || '',
        mock: !resolveApiKey(context.ai, activeProvider),
        plan: context.plan
          ? {
              id: context.plan.id,
              name: context.plan.name,
              aiElements: context.flags,
            }
          : null,
        elements,
        usage: {
          today: dayRows.length,
          dailyLimit: DAILY_TOTAL,
          remaining: Math.max(0, DAILY_TOTAL - dayRows.length),
        },
      });
    })
  );

  app.post(
    '/api/dashboard/ai-elements/:elementId/generate',
    requireTenantOwnership,
    asyncHandler(async (req, res) => {
      const tenant = req.tenant;
      const elementId = canonicalElementId(req.params.elementId);
      const element = AI_ELEMENT_BY_ID[elementId];
      if (!element) throw new HttpError(404, 'That AI element does not exist.');
      if (elementId === 'theme') {
        throw new HttpError(400, 'Use the AI theme studio to generate a theme.');
      }

      const context = await aiContext(tenant);
      if (!context.ai.enabled) throw new HttpError(403, 'AI Elements are switched off right now.');
      if (!aiElementIncluded(context.plan, elementId)) {
        const upstream = planForElement(context.config, elementId);
        throw new HttpError(
          403,
          upstream
            ? `${element.name} is included in the ${upstream.name} plan and above.`
            : `${element.name} is not included in your current plan.`
        );
      }
      if (tenant.status && !['active', 'trial'].includes(String(tenant.status).toLowerCase())) {
        throw new HttpError(403, 'Renew your plan before creating AI elements.');
      }

      const prompt = cleanMultiline(req.body && req.body.prompt, 1200);
      const options = optionsFor(elementId, req.body || {});
      if (!prompt && !Object.keys(options).length && !tenantDetails(tenant).childName) {
        throw new HttpError(400, 'Tell us a little more about what you want to create.');
      }

      let rows = [];
      try {
        rows = rowsFor(await baseStore.list('aiElements'), tenant.slug);
      } catch {
        rows = [];
      }
      const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
      const dayRows = rows.filter((row) => asDate(row.createdAt) > dayAgo);
      if (dayRows.length >= DAILY_TOTAL) {
        throw new HttpError(429, 'You have reached the AI Elements daily limit. Please try again tomorrow.');
      }
      const usedForElement = dayRows.filter((row) => row.elementId === elementId).length;
      if (usedForElement >= element.dailyLimit) {
        throw new HttpError(
          429,
          `${element.name} has reached its daily limit (${element.dailyLimit}). Please try again tomorrow.`
        );
      }

      let generated;
      try {
        generated = await generateElement({
          elementId,
          prompt,
          details: tenantDetails(tenant),
          options,
          settings: context.ai,
        });
      } catch (err) {
        if (err instanceof AiThemeError) throw new HttpError(err.status, err.message, err.details);
        throw err;
      }

      const id = `aiel_${crypto.randomBytes(6).toString('hex')}`;
      const now = nowIso();
      const record = {
        id,
        tenantId: tenant.id || tenant.slug,
        tenantSlug: tenant.slug,
        elementId,
        title: titleFor(elementId, generated.content),
        prompt,
        options,
        content: generated.content,
        provider: generated.provider,
        model: generated.model,
        mock: generated.mock,
        createdAt: now,
        updatedAt: now,
        createdBy: clean((tenant.parent && (tenant.parent.email || tenant.parent.phone)) || tenant.ownerId, 160),
      };
      await baseStore.set('aiElements', id, record);
      if (typeof logEvent === 'function') {
        logEvent(
          'ai_element',
          `${element.name} generated for ${tenant.slug} via ${generated.provider}${generated.mock ? ' (mock)' : ''}`
        );
      }

      res.status(201).json({
        ok: true,
        id,
        elementId,
        title: record.title,
        content: generated.content,
        provider: generated.provider,
        providerLabel: (PROVIDER_DEFS[generated.provider] && PROVIDER_DEFS[generated.provider].label) || '',
        model: generated.model,
        mock: generated.mock,
        createdAt: now,
        remaining: Math.max(0, element.dailyLimit - usedForElement - 1),
      });
    })
  );
}

module.exports = { registerAiElementRoutes, DAILY_TOTAL };

