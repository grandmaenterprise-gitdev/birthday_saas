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
const fs = require('fs');
const path = require('path');
const {
  AI_ELEMENTS,
  AI_ELEMENT_BY_ID,
  canonicalElementId,
  normalizeAiElements,
  aiElementIncluded,
  generateElement,
  publicElement,
  elementCatalogue,
  elementFromCatalogue,
} = require('./ai-elements');
const { normalizeAiSettings, resolveApiKey, AiThemeError, PROVIDER_DEFS } = require('./ai-themes');

const GENERATED_DIR = path.join(__dirname, '..', 'public', 'generated', 'ai');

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
    const catalogue = elementCatalogue(config.aiElements);
    const flags = normalizeAiElements(plan && plan.aiElements, plan || {});
    // A purchased add-on can unlock an element for one tenant without changing
    // the plan everyone else is on.
    const extras =
      tenant && tenant.aiElements && typeof tenant.aiElements === 'object'
        ? tenant.aiElements
        : tenant && tenant.aiElementExtras && typeof tenant.aiElementExtras === 'object'
          ? tenant.aiElementExtras
          : {};
    Object.entries(extras).forEach(([key, value]) => {
      const id = clean(key, 40).toLowerCase();
      if (id) flags[id] = value === true;
    });
    return { config, ai, plan, flags, catalogue };
  }

  function activeCredits(tenant) {
    const credits = tenant && tenant.aiCredits && typeof tenant.aiCredits === 'object' ? tenant.aiCredits : {};
    const expires = credits.expiresAt ? new Date(credits.expiresAt).getTime() : 0;
    if (expires && Number.isFinite(expires) && expires < Date.now()) {
      return { tokens: 0, requests: 0, images: 0 };
    }
    return {
      tokens: Math.max(0, Number(credits.tokens) || 0),
      requests: Math.max(0, Number(credits.requests) || 0),
      images: Math.max(0, Number(credits.images) || 0),
    };
  }

  function usageOf(rows, since) {
    const recent = rows.filter((row) => asDate(row.createdAt) >= since);
    return {
      requests: recent.length,
      tokens: recent.reduce((sum, row) => sum + Math.max(0, Number(row.tokensUsed) || 0), 0),
      images: recent.filter((row) => row.imageUrl || row.elementId === 'image').length,
    };
  }

  function budgetFor(tenant, plan, rows) {
    const credits = activeCredits(tenant);
    const now = new Date();
    const dayStart = Date.now() - 24 * 60 * 60 * 1000;
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).getTime();
    const today = usageOf(rows, dayStart);
    const month = usageOf(rows, monthStart);
    const tokenLimit = Math.max(0, Number(plan && plan.aiTokens) || 0) + credits.tokens;
    const requestLimit = Math.max(1, Number(plan && plan.aiDailyRequests) || 40) + credits.requests;
    const imageLimit = Math.max(0, Number(plan && plan.aiImageCredits) || 0) + credits.images;
    return {
      tokensUsed: month.tokens,
      tokenLimit,
      tokensRemaining: Math.max(0, tokenLimit - month.tokens),
      requestsToday: today.requests,
      requestLimit,
      requestsRemaining: Math.max(0, requestLimit - today.requests),
      imagesUsed: month.images,
      imageLimit,
      imagesRemaining: Math.max(0, imageLimit - month.images),
      credits,
    };
  }

  function saveGeneratedImage(idBase, image) {
    if (!image || !image.dataUrl) return '';
    const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(String(image.dataUrl));
    if (!match) return '';
    const mime = match[1].toLowerCase();
    const ext = mime.includes('svg')
      ? 'svg'
      : mime.includes('webp')
        ? 'webp'
        : mime.includes('jpeg') || mime.includes('jpg')
          ? 'jpg'
          : 'png';
    const safe = String(idBase || 'image').replace(/[^a-z0-9_-]/gi, '').slice(0, 60) || 'image';
    const fileName = `${safe}.${ext}`;
    fs.mkdirSync(GENERATED_DIR, { recursive: true });
    fs.writeFileSync(path.join(GENERATED_DIR, fileName), Buffer.from(match[2], 'base64'));
    return `/generated/ai/${fileName}`;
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
    if (elementId === 'image') return clean(content.title, 120);
    if (elementId === 'video') return clean(content.title, 120);
    if (elementId === 'cutout') return clean(content.subject, 120);
    if (elementId === 'introVideo') return clean(content.title, 120);
    if (elementId === 'menu') return clean(content.menuName, 120);
    if (elementId === 'special') return clean(content.title, 120);
    if (elementId === 'background') return clean(content.name, 120);
    if (elementId === 'song') return clean(content.title, 120);
    if (elementId === 'status') return clean(content.status, 120);
    return clean(content.title, 120) || 'AI Element';
  }

  function optionsFor(element, body = {}) {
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

      const budget = budgetFor(tenant, context.plan, rows);
      const elements = context.catalogue.map((element) => {
        const upstream = planForElement(context.config, element.id);
        const view = publicElement(element, context.flags, latest[element.id]);
        const usedToday = dayRows.filter((row) => row.elementId === element.id).length;
        const imageBlocked = element.outputKind === 'image' && budget.imagesRemaining <= 0;
        const tokenBlocked = budget.tokenLimit > 0 && budget.tokensRemaining <= 0;
        return {
          ...view,
          includedIn: upstream
            ? { id: upstream.id, name: upstream.name, price: Number(upstream.price) || 0 }
            : null,
          usedToday,
          remaining: Math.max(0, element.dailyLimit - usedToday),
          budgetBlocked: imageBlocked || tokenBlocked || budget.requestsRemaining <= 0,
        };
      });

      const activeProvider = context.ai.activeProvider;
      const imageProvider = context.ai.activeImageProvider;
      res.json({
        ok: true,
        enabled: context.ai.enabled,
        provider: activeProvider,
        providerLabel: (PROVIDER_DEFS[activeProvider] && PROVIDER_DEFS[activeProvider].label) || '',
        imageProvider,
        imageProviderLabel:
          (PROVIDER_DEFS[imageProvider] && PROVIDER_DEFS[imageProvider].label) || imageProvider,
        mock: !resolveApiKey(context.ai, activeProvider),
        imageMock: !resolveApiKey(context.ai, imageProvider),
        plan: context.plan
          ? {
              id: context.plan.id,
              name: context.plan.name,
              aiTokens: Number(context.plan.aiTokens) || 0,
              aiDailyRequests: Number(context.plan.aiDailyRequests) || 0,
              aiImageCredits: Number(context.plan.aiImageCredits) || 0,
              aiElements: context.flags,
            }
          : null,
        elements,
        budget,
        usage: {
          today: dayRows.length,
          dailyLimit: budget.requestLimit,
          remaining: budget.requestsRemaining,
          tokensUsed: budget.tokensUsed,
          tokenLimit: budget.tokenLimit,
          imagesUsed: budget.imagesUsed,
          imageLimit: budget.imageLimit,
        },
      });
    })
  );

  app.post(
    '/api/dashboard/ai-elements/:elementId/generate',
    requireTenantOwnership,
    asyncHandler(async (req, res) => {
      const tenant = req.tenant;
      const requestedId = clean(req.params.elementId, 40).toLowerCase();
      const context = await aiContext(tenant);
      const element =
        elementFromCatalogue(context.catalogue, requestedId) ||
        elementFromCatalogue(context.catalogue, canonicalElementId(requestedId));
      if (!element) throw new HttpError(404, 'That AI element does not exist.');
      const elementId = element.id;
      if (elementId === 'theme') {
        throw new HttpError(400, 'Use the AI theme studio to generate a theme.');
      }

      if (!context.ai.enabled) throw new HttpError(403, 'AI Elements are switched off right now.');
      if (!context.flags[elementId]) {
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
      const options = optionsFor(element, req.body || {});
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
      const budget = budgetFor(tenant, context.plan, rows);
      if (budget.requestsRemaining <= 0) {
        throw new HttpError(429, 'You have reached the AI requests limit for today. Please try again tomorrow or top up.');
      }
      if (budget.tokenLimit > 0 && budget.tokensRemaining <= 0) {
        throw new HttpError(429, 'Your AI token budget is used up. Buy a token top-up to keep creating.');
      }
      if (element.outputKind === 'image' && budget.imagesRemaining <= 0) {
        throw new HttpError(429, 'Your AI picture credits are used up. Buy an image top-up to keep creating.');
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
          imageProvider: clean(req.body && req.body.imageProvider, 40).toLowerCase() || context.ai.activeImageProvider,
          catalogue: context.config.aiElements,
        });
      } catch (err) {
        if (err instanceof AiThemeError) throw new HttpError(err.status, err.message, err.details);
        throw err;
      }

      const id = `aiel_${crypto.randomBytes(6).toString('hex')}`;
      const now = nowIso();
      let content = generated.content;
      if (generated.image) {
        const imageUrl = saveGeneratedImage(id, generated.image);
        content = {
          ...content,
          imageUrl,
          mime: generated.image.mime,
          providerLabel: generated.image.providerLabel,
        };
      }
      const tokensUsed = Math.max(0, Number(generated.usage && generated.usage.totalTokens) || 0);
      const record = {
        id,
        tenantId: tenant.id || tenant.slug,
        tenantSlug: tenant.slug,
        elementId,
        title: titleFor(elementId, content),
        prompt,
        options,
        content,
        imageUrl: content.imageUrl || '',
        tokensUsed,
        usage: generated.usage || null,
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

      const nextBudget = budgetFor(tenant, context.plan, [...rows, record]);
      res.status(201).json({
        ok: true,
        id,
        elementId,
        title: record.title,
        content,
        imageUrl: content.imageUrl || '',
        provider: generated.provider,
        providerLabel: (PROVIDER_DEFS[generated.provider] && PROVIDER_DEFS[generated.provider].label) || '',
        model: generated.model,
        mock: generated.mock,
        tokensUsed,
        createdAt: now,
        remaining: Math.max(0, element.dailyLimit - usedForElement - 1),
        budget: nextBudget,
      });
    })
  );
}

module.exports = { registerAiElementRoutes, DAILY_TOTAL };

