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
const {
  normalizeAiSettings,
  resolveApiKey,
  AiThemeError,
  PROVIDER_DEFS,
  completeJson,
} = require('./ai-themes');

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

  /** Facts the content writer may use. It never invents missing venue/date data. */
  function pageContentDetails(tenant) {
    const details = tenantDetails(tenant);
    const kids = (Array.isArray(tenant && tenant.kids) ? tenant.kids : [])
      .map((kid, index) => ({
        id: clean(kid && (kid.id || `kid-${index + 1}`), 40).toLowerCase(),
        name: clean(kid && (kid.name || kid.displayName), 60),
        turningAge: Number(kid && (kid.turningAge !== undefined ? kid.turningAge : kid.age)) || null,
      }))
      .filter((kid) => kid.name);
    return { ...details, kids };
  }

  function pageJson(text) {
    let value = String(text || '').trim();
    value = value.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const start = value.indexOf('{');
    const end = value.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('The AI response did not contain a JSON object.');
    return JSON.parse(value.slice(start, end + 1));
  }

  function pageText(value, max) {
    return cleanMultiline(value, max).replace(/[<>]/g, '');
  }

  function pageList(value, maxItems = 4, maxLength = 180) {
    return (Array.isArray(value) ? value : [])
      .map((item) => pageText(item, maxLength))
      .filter(Boolean)
      .slice(0, maxItems);
  }

  /**
   * Only copy fields are accepted from the model. Dates, prices, phone numbers
   * and venue facts stay exactly as the host entered them.
   */
  function normalizePageContent(raw, details = {}) {
    const doc = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const knownKids = new Map(
      (Array.isArray(details.kids) ? details.kids : []).map((kid) => [kid.id, kid])
    );
    const byName = new Map(
      (Array.isArray(details.kids) ? details.kids : []).map((kid) => [kid.name.toLowerCase(), kid])
    );
    const kids = (Array.isArray(doc.kids) ? doc.kids : [])
      .map((row) => {
        const id = clean(row && row.id, 40).toLowerCase();
        const name = clean(row && row.name, 60);
        const known = knownKids.get(id) || byName.get(name.toLowerCase()) || null;
        if (!known) return null;
        return {
          id: known.id,
          tagline: pageText(row && row.tagline, 120),
          wish: pageText(row && row.wish, 160),
        };
      })
      .filter(Boolean)
      .slice(0, 6);

    return {
      brandName: pageText(doc.brandName, 60),
      heroEyebrow: pageText(doc.heroEyebrow, 80),
      heroTitle: pageText(doc.heroTitle, 160),
      heroSubtitle: pageText(doc.heroSubtitle, 600),
      introNotes: pageText(doc.introNotes, 1200),
      footerNote: pageText(doc.footerNote, 160),
      dressCode: pageText(doc.dressCode, 200),
      parking: pageText(doc.parking, 300),
      notesTitle: pageText(doc.notesTitle, 120),
      notesBullets: pageList(doc.notesBullets),
      journeyEyebrow: pageText(doc.journeyEyebrow, 80),
      journeyTitle: pageText(doc.journeyTitle, 160),
      journeyLede: pageText(doc.journeyLede, 400),
      venueEyebrow: pageText(doc.venueEyebrow, 80),
      venueTitle: pageText(doc.venueTitle, 160),
      giftsEyebrow: pageText(doc.giftsEyebrow, 80),
      giftsTitle: pageText(doc.giftsTitle, 160),
      giftsLede: pageText(doc.giftsLede, 400),
      clipsEyebrow: pageText(doc.clipsEyebrow, 80),
      clipsTitle: pageText(doc.clipsTitle, 160),
      clipsLede: pageText(doc.clipsLede, 400),
      photosEyebrow: pageText(doc.photosEyebrow, 80),
      photosTitle: pageText(doc.photosTitle, 160),
      photosLede: pageText(doc.photosLede, 400),
      rsvpEyebrow: pageText(doc.rsvpEyebrow, 80),
      rsvpTitle: pageText(doc.rsvpTitle, 160),
      rsvpHint: pageText(doc.rsvpHint, 400),
      gateIntro: pageText(doc.gateIntro, 400),
      gateNotFound: pageText(doc.gateNotFound, 240),
      kids,
    };
  }

  function mockPageContent(details, prompt, tone) {
    const child =
      details.childName ||
      (Array.isArray(details.kids) && details.kids[0] && details.kids[0].name) ||
      'Birthday star';
    const age = details.turningAge || 7;
    const venue = details.venueName || 'our party venue';
    const vibe = clean(prompt, 100) || clean(tone, 40) || 'warm';
    return normalizePageContent(
      {
        brandName: `${child}'s birthday`,
        heroEyebrow: "You're invited 🎈",
        heroTitle: `${child} is turning ${age}!`,
        heroSubtitle: `Cake, giggles and a room full of favourite people — join us at ${venue} for a ${vibe} celebration.`,
        introNotes: `We cannot wait to celebrate ${child}'s ${age}th birthday with you. Come for the cake, stay for the memories, and please RSVP so we can plan every little detail.`,
        footerNote: `With love, ${child}'s family`,
        dressCode: 'Comfortable party clothes and your brightest smile',
        parking: 'Please allow a few extra minutes for parking and follow the venue signs.',
        notesTitle: 'A few things before the big day',
        notesBullets: [
          'Please reply before the RSVP deadline so we can plan the food.',
          'Gifts are optional — your presence is the best present.',
          'Bring your camera; we would love to see the party through your eyes.',
        ],
        journeyEyebrow: 'Meet the birthday star',
        journeyTitle: `A little more about ${child}`,
        journeyLede: `A few of the things that make ${child} the star of this celebration.`,
        venueEyebrow: 'Where the magic happens',
        venueTitle: 'Venue & directions',
        giftsEyebrow: 'Gift wishlist',
        giftsTitle: 'Small gifts, big smiles',
        giftsLede: 'If you would like to bring a gift, here are a few ideas the birthday star will love.',
        clipsEyebrow: 'Little moments',
        clipsTitle: 'Clips worth replaying',
        clipsLede: 'Press play for a few favourite memories from previous birthdays.',
        photosEyebrow: 'Photo album',
        photosTitle: 'Snapshots we love',
        photosLede: 'A little gallery of giggles, cake and the people who make it special.',
        rsvpEyebrow: 'Will you join us?',
        rsvpTitle: 'RSVP',
        rsvpHint: 'Please reply before the deadline so we can save you a slice of cake.',
        gateIntro: 'Enter the mobile number that received this invitation.',
        gateNotFound: 'That number is not on the guest list. Ask the host for an invitation.',
        kids: (details.kids || []).map((kid) => ({
          id: kid.id,
          tagline: 'Birthday star, chief cake tester and captain of the fun',
          wish: `Anything that makes ${kid.name} smile, plus a day full of favourite people.`,
        })),
      },
      details
    );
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

  /**
   * The "fill the invitation page" helper. It shares the AI Elements budget and
   * provider configuration, but writes only the copy fields on the content tab.
   */
  app.post(
    '/api/dashboard/content/generate',
    requireTenantOwnership,
    asyncHandler(async (req, res) => {
      const tenant = req.tenant;
      const context = await aiContext(tenant);
      if (!context.ai.enabled) throw new HttpError(403, 'AI generation is switched off right now.');
      if (!context.flags.invitation) {
        throw new HttpError(
          403,
          'AI invitation copy is not included in your current plan. Upgrade the plan or buy the Invitation Pack top-up.'
        );
      }
      if (tenant.status && !['active', 'trial'].includes(String(tenant.status).toLowerCase())) {
        throw new HttpError(403, 'Renew your plan before generating invitation copy.');
      }

      let rows = [];
      try {
        rows = rowsFor(await baseStore.list('aiElements'), tenant.slug);
      } catch {
        rows = [];
      }
      const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
      const dayRows = rows.filter((row) => asDate(row.createdAt) > dayAgo);
      const usedToday = dayRows.filter((row) => row.elementId === 'pageContent').length;
      if (usedToday >= 12) {
        throw new HttpError(429, 'Invitation copy has reached its daily limit (12). Please try again tomorrow.');
      }
      const budget = budgetFor(tenant, context.plan, rows);
      if (budget.requestsRemaining <= 0) {
        throw new HttpError(429, 'You have reached the AI requests limit for today. Please try again tomorrow or top up.');
      }
      if (budget.tokenLimit > 0 && budget.tokensRemaining <= 0) {
        throw new HttpError(429, 'Your AI token budget is used up. Buy a token top-up to keep creating.');
      }

      const details = pageContentDetails(tenant);
      // The form may hold edits the tenant record has not caught up with yet.
      // These are facts only: they inform the wording but are never returned.
      const suppliedFacts =
        req.body && req.body.facts && typeof req.body.facts === 'object' ? req.body.facts : {};
      const facts = {
        ...details,
        partyDate: clean(suppliedFacts.partyDate, 64) || details.partyDate,
        venueName: clean(suppliedFacts.venueName, 120) || details.venueName,
        venueAddress: clean(suppliedFacts.venueAddress, 240) || details.venueAddress,
      };
      const prompt = cleanMultiline(req.body && req.body.prompt, 1200);
      const tone = clean(req.body && req.body.tone, 40) || 'warm';
      const system = [
        'You write the editable copy for one birthday invitation website.',
        'Return ONE valid JSON object only. No markdown, code fences, HTML or commentary.',
        'Use only the supplied party facts. Never invent a date, venue address, phone number, price, URL or gift availability.',
        'Do not rename the birthday children. Keep copy warm, specific and practical.',
        'Every string must be plain text. Use notesBullets for short bullet points.',
        'JSON shape: {',
        '"brandName":"", "heroEyebrow":"", "heroTitle":"", "heroSubtitle":"", "introNotes":"", "footerNote":"",',
        '"dressCode":"", "parking":"", "notesTitle":"", "notesBullets":[""],',
        '"journeyEyebrow":"", "journeyTitle":"", "journeyLede":"",',
        '"venueEyebrow":"", "venueTitle":"", "giftsEyebrow":"", "giftsTitle":"", "giftsLede":"",',
        '"clipsEyebrow":"", "clipsTitle":"", "clipsLede":"",',
        '"photosEyebrow":"", "photosTitle":"", "photosLede":"",',
        '"rsvpEyebrow":"", "rsvpTitle":"", "rsvpHint":"", "gateIntro":"", "gateNotFound":"",',
        '"kids":[{"id":"known child id", "tagline":"", "wish":""}]',
        '}',
      ].join('\n');
      const user = [
        `Party facts: ${JSON.stringify(facts)}`,
        `Tone: ${tone}`,
        `Extra direction from the host: ${prompt || 'none'}`,
        'Fill every field with polished wording. Leave a field empty if there is not enough information to write it honestly.',
      ].join('\n');

      let content;
      let generated;
      try {
        const completion = await completeJson({
          settings: context.ai,
          provider: context.ai.activeProvider,
          system,
          user,
          maxTokens: 1900,
          temperature: 0.72,
        });
        if (completion.mock) {
          content = mockPageContent(facts, prompt, tone);
        } else {
          content = normalizePageContent(pageJson(completion.text), details);
          if (!content.heroTitle) {
            throw new Error('The AI response was missing a hero title.');
          }
        }
        generated = completion;
      } catch (err) {
        if (err instanceof AiThemeError) throw new HttpError(err.status, err.message, err.details);
        throw new HttpError(422, `The AI could not write the invitation copy (${err.message}).`);
      }

      const id = `aiel_${crypto.randomBytes(6).toString('hex')}`;
      const now = nowIso();
      const tokensUsed = generated.mock
        ? 0
        : Math.max(0, Number(generated.usage && generated.usage.totalTokens) || 0);
      const record = {
        id,
        tenantId: tenant.id || tenant.slug,
        tenantSlug: tenant.slug,
        elementId: 'pageContent',
        title: clean(content.heroTitle, 120) || 'Invitation page copy',
        prompt,
        options: { tone },
        content,
        tokensUsed,
        usage: generated.usage || null,
        provider: generated.provider,
        model: generated.model,
        mock: Boolean(generated.mock),
        createdAt: now,
        updatedAt: now,
        createdBy: clean((tenant.parent && (tenant.parent.email || tenant.parent.phone)) || tenant.ownerId, 160),
      };
      await baseStore.set('aiElements', id, record);
      if (typeof logEvent === 'function') {
        logEvent(
          'ai_element',
          `Invitation page copy generated for ${tenant.slug} via ${generated.provider}${
            generated.mock ? ' (mock)' : ''
          }`
        );
      }

      res.status(201).json({
        ok: true,
        id,
        content,
        provider: generated.provider,
        providerLabel: (PROVIDER_DEFS[generated.provider] && PROVIDER_DEFS[generated.provider].label) || '',
        model: generated.model,
        mock: Boolean(generated.mock),
        tokensUsed,
        createdAt: now,
        remaining: Math.max(0, 12 - usedToday - 1),
        budget: budgetFor(tenant, context.plan, [...rows, record]),
      });
    })
  );
}

module.exports = { registerAiElementRoutes, DAILY_TOTAL };

