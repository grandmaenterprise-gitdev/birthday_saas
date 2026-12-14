'use strict';

/**
 * Phase 3 commercial control-centre APIs: themes, plans, marketplace orders,
 * the unified financial ledger, manual payouts, coupons and the audit viewer.
 *
 * Mounted after the `/api/super` RBAC gate in server.js. Every mutation writes
 * `auditLogs`; read-heavy aggregates use a five-minute in-process cache.
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const coupons = require('../coupons');
const marketplaceModel = require('../marketplace/model');
const partnerModel = require('../partners/model');
const { sendPayoutInitiated } = require('../email');
const { normalizeAiSettings, normalizeTheme, generateTheme, AiThemeError } = require('../ai-themes');
const { AI_ELEMENTS, normalizeAiElements, elementCatalogue } = require('../ai-elements');
const { compileTheme } = require('../theme-compiler');
const { normalizePlanAccess, catalogue: partyPanelCatalogue } = require('../party-panels');
const { normalizeAddon, normalizeAddonList, ADDON_KINDS, planOffer } = require('../platform');

const THEMES_DIR = path.join(__dirname, '..', '..', 'public', 'themes');
const THEME_VIDEO_DIR = path.join(__dirname, '..', '..', 'public', 'generated', 'theme-video');
const DEFAULT_THEME_ID = 'happy-cloud';
const THEME_DEFS = {
  'little-star': { name: 'Little Star', category: 'Playful', tags: ['stars', 'pastel', 'kids'], tier: 'free' },
  'happy-cloud': { name: 'Happy Cloud', category: 'Soft', tags: ['clouds', 'calm', 'pastel'], tier: 'free' },
  'confetti-pop': { name: 'Confetti Pop', category: 'Playful', tags: ['confetti', 'bright', 'party'], tier: 'free' },
  'once-upon-time': { name: 'Once Upon a Time', category: 'Storybook', tags: ['storybook', 'whimsical'], tier: 'premium' },
  'mission-space': { name: 'Mission Space', category: 'Adventure', tags: ['space', 'rocket', 'bold'], tier: 'premium' },
  'jurassic-party': { name: 'Jurassic Party', category: 'Adventure', tags: ['dinosaur', 'jungle', 'bold'], tier: 'premium' },
};
const THEME_STATUSES = new Set(['published', 'hidden']);
const THEME_TIERS = new Set(['free', 'premium']);
const PLAN_FEATURE_CHOICES = [
  'RSVP',
  'Photo Gallery',
  'Video Gallery',
  'Add to Calendar',
  'Custom Theme',
  'Premium Themes',
  'Custom Domain',
  'AI Theme',
  'AI Invitation Pack',
  'AI Image Card',
  'AI Party Reel',
  'AI Cutout Studio',
  'AI Intro Video',
  'AI Menu Planner',
  'AI Special Touch',
  'AI Background',
  'AI Website Song',
  'AI WhatsApp Status',
  'Priority Support',
  'Gift Marketplace',
];
const PAYOUT_STATUSES = new Set(['initiated', 'completed', 'failed']);
const CACHE_MS = 5 * 60 * 1000;

function registerCommercialRoutes(ctx) {
  const { app, baseStore, HttpError, asyncHandler, audit, platform, invalidateTenant } = ctx;
  const router = express.Router();
  const cache = new Map();

  const nowIso = () => new Date().toISOString();
  const asInt = (value, fallback = 0) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.trunc(n) : fallback;
  };
  const money = (value) => {
    const n = Number(value);
    return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
  };
  const clean = (value, max = 200) =>
    String(value === undefined || value === null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
  const dateValue = (value) => {
    const time = value ? new Date(value).getTime() : 0;
    return Number.isFinite(time) ? time : 0;
  };
  const lower = (value) => clean(value, 80).toLowerCase();
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const slugify = (value, fallback = 'theme') => {
    const slug = clean(value, 80)
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 54);
    return slug || fallback;
  };
  const actorEmail = (req) =>
    clean(req && req.superAdmin && req.superAdmin.email, 120) || 'super-admin';
  const tenantThemeId = (tenant) =>
    clean(tenant && (tenant.theme || tenant.themeId), 60).toLowerCase();

  function memo(key, loader, ttlMs = CACHE_MS) {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value;
    const value = loader();
    cache.set(key, { value, expiresAt: Date.now() + ttlMs });
    return value;
  }
  function invalidate(prefix = '') {
    for (const key of cache.keys()) if (!prefix || key.startsWith(prefix)) cache.delete(key);
  }
  async function auditWrite(req, action, targetType, targetId, before, after, meta = {}) {
    return audit.logAudit(req, action, targetType, targetId, before, after, meta);
  }

  async function platformDoc() {
    return (await baseStore.get('config', 'platform')) || {};
  }
  async function writePlatformDoc(patch) {
    const current = await platformDoc();
    const next = { ...current, ...patch, updatedAt: nowIso() };
    await baseStore.set('config', 'platform', next);
    if (platform && typeof platform.invalidate === 'function') platform.invalidate();
    return next;
  }

  function rangeFrom(query = {}, fallbackDays = 30) {
    const safeTo = query.to ? new Date(`${String(query.to).slice(0, 10)}T23:59:59.999Z`) : new Date();
    const to = Number.isFinite(safeTo.getTime()) ? safeTo : new Date();
    const safeFrom = query.from
      ? new Date(`${String(query.from).slice(0, 10)}T00:00:00.000Z`)
      : new Date(to.getTime() - fallbackDays * 86400000);
    const from = Number.isFinite(safeFrom.getTime()) ? safeFrom : new Date(to.getTime() - fallbackDays * 86400000);
    return {
      fromIso: from.toISOString().slice(0, 10),
      toIso: to.toISOString().slice(0, 10),
      contains: (value) => {
        const time = dateValue(value);
        return time >= from.getTime() && time <= to.getTime();
      },
    };
  }

  function paginate(rows, query = {}, defaultLimit = 25) {
    const page = Math.max(1, asInt(query.page, 1));
    const limit = Math.min(200, Math.max(1, asInt(query.limit, defaultLimit)));
    const total = rows.length;
    const pages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, pages);
    const start = (safePage - 1) * limit;
    return {
      rows: rows.slice(start, start + limit),
      pagination: { page: safePage, limit, total, pages, hasNext: safePage < pages, hasPrev: safePage > 1 },
    };
  }

  const csvCell = (value) => {
    const text = value === null || value === undefined ? '' : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const toCsv = (headers, rows) =>
    [headers.map(csvCell).join(','), ...rows.map((row) => row.map(csvCell).join(','))].join('\r\n');
  function sendCsv(res, filename, headers, rows) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(`\uFEFF${toCsv(headers, rows)}`);
  }

  function pdfEscape(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/[\\()]/g, (ch) => `\\${ch}`)
      .replace(/[^\x20-\x7E]/g, '?');
  }
  /** Minimal valid single-page PDF; no external dependency is installed. */
  function simplePdf(lines, { title = 'Invoice' } = {}) {
    const content = [
      'BT',
      '/F1 18 Tf',
      '50 790 Td',
      `(${pdfEscape(title)}) Tj`,
      '/F1 10 Tf',
      '0 -30 Td',
      ...lines.flatMap((line) => [`(${pdfEscape(line)}) Tj`, '0 -16 Td']),
      'ET',
    ].join('\n');
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
      `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    objects.forEach((object, index) => {
      offsets.push(Buffer.byteLength(pdf, 'latin1'));
      pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    });
    const xref = Buffer.byteLength(pdf, 'latin1');
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    offsets.slice(1).forEach((offset) => {
      pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
    });
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return Buffer.from(pdf, 'latin1');
  }

  function scanThemes() {
    let files = [];
    try {
      files = fs.readdirSync(THEMES_DIR).filter((file) => file.endsWith('.css'));
    } catch {
      files = [];
    }
    return files
      .map((file) => file.replace(/\.css$/, ''))
      .filter((slug) => /^[a-z0-9-]+$/.test(slug))
      .sort();
  }

  function readThemeCss(slug) {
    const safe = String(slug || '').toLowerCase();
    if (!/^[a-z0-9-]{1,64}$/.test(safe)) return '';
    try {
      return fs.readFileSync(path.join(THEMES_DIR, `${safe}.css`), 'utf8');
    } catch {
      return '';
    }
  }

  function themePalette(slug) {
    try {
      const css = readThemeCss(slug);
      const block = /:root\s*\{([\s\S]*?)\}/.exec(css);
      const body = block ? block[1] : '';
      const pick = (name) => {
        const found = new RegExp(`--${name}\\s*:\\s*([^;]+);`).exec(body);
        return found ? found[1].trim() : '';
      };
      return {
        primary: pick('pink') || pick('primary') || '',
        secondary: pick('purple') || pick('secondary') || '',
        accent: pick('yellow') || pick('accent') || pick('teal') || '',
        background: pick('cream') || pick('bg') || pick('paper') || '',
        text: pick('ink') || pick('text') || '',
      };
    } catch {
      return {};
    }
  }

  /**
   * A theme-level video is just a backdrop, never executable content. Accept an
   * https URL or a local public path; everything else is dropped.
   */
  function themeMediaUrl(value) {
    const raw = clean(value, 800);
    if (!raw) return '';
    if (/^https?:\/\/[^\s"'<>]+$/i.test(raw)) return raw;
    if (/^\/(?:uploads|themes|assets|generated)\/[^\s"'<>]+$/i.test(raw)) return raw;
    return '';
  }

  function themeAppearance(value) {
    const source = value && typeof value === 'object' ? value : {};
    const colour = (key) => {
      const raw = clean(source[key], 16).replace(/^#/, '');
      return /^[0-9a-f]{6}$/i.test(raw) ? `#${raw.toLowerCase()}` : '';
    };
    const font = (key) => {
      const raw = clean(source[key], 40).toLowerCase();
      return /^[a-z0-9-]{2,40}$/.test(raw) ? raw : '';
    };
    const motion = clean(source.motion, 20).toLowerCase();
    return {
      headingFont: font('headingFont'),
      bodyFont: font('bodyFont'),
      accentColor: colour('accentColor'),
      accentAltColor: colour('accentAltColor'),
      paperColor: colour('paperColor'),
      motion: ['full', 'subtle', 'off'].includes(motion) ? motion : '',
    };
  }

  function themeMeta(slug, overrides = {}) {
    const override = overrides[slug] && typeof overrides[slug] === 'object' ? overrides[slug] : {};
    const base = THEME_DEFS[slug] || {
      name: slug.replace(/-/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase()),
      category: 'Other',
      tags: [],
      tier: 'free',
    };
    const status = override.status === 'hidden' || override.status === 'published' ? override.status : 'published';
    const tier = override.tier === 'premium' || override.tier === 'free' ? override.tier : base.tier;
    return {
      id: slug,
      slug,
      isDefault: slug === DEFAULT_THEME_ID,
      deleted: override.deleted === true || override.status === 'deleted',
      name: clean(override.name || base.name, 80),
      description: clean(override.description || '', 240),
      category: clean(override.category || base.category, 40),
      tags: Array.isArray(override.tags)
        ? override.tags.map((tag) => clean(tag, 24)).filter(Boolean).slice(0, 8)
        : base.tags.slice(),
      tier: THEME_TIERS.has(tier) ? tier : 'free',
      status: THEME_STATUSES.has(status) ? status : 'published',
      palette: themePalette(slug),
      css: `/themes/${slug}.css`,
      source: clean(override.source || (slug.startsWith('ai-') ? 'ai' : 'preset'), 20),
      global: override.global === true || Boolean(override.source === 'ai'),
      // Theme 3.0: a Super Admin can attach one backdrop video and freeze the
      // theme's look before handing it to a plan. The menu and page structure
      // never change; only the visual layer is locked.
      backgroundVideo: themeMediaUrl(override.backgroundVideo),
      backgroundVideoEnabled: override.backgroundVideoEnabled === true,
      backgroundVideoOverlay: Number.isFinite(Number(override.backgroundVideoOverlay))
        ? Math.min(0.9, Math.max(0, Number(override.backgroundVideoOverlay)))
        : 0.35,
      backgroundVideoFit: override.backgroundVideoFit === 'contain' ? 'contain' : 'cover',
      lockAppearance: override.lockAppearance === true,
      appearance: themeAppearance(override.appearance),
      createdAt: override.createdAt || null,
      createdBy: clean(override.createdBy || '', 120),
    };
  }

  async function themeList() {
    const doc = await platformDoc();
    const overrides = doc.themes && typeof doc.themes === 'object' ? doc.themes : {};
    return scanThemes()
      .map((slug) => themeMeta(slug, overrides))
      .filter((theme) => !theme.deleted);
  }
  async function findTheme(slug) {
    return (await themeList()).find((theme) => theme.slug === slug) || null;
  }

  router.get(
    '/super/themes',
    asyncHandler(async (req, res) => {
      let themes = await themeList();
      const status = clean(req.query.status, 20);
      const tier = clean(req.query.tier, 20);
      const search = lower(req.query.q);
      if (status) themes = themes.filter((theme) => theme.status === status);
      if (tier) themes = themes.filter((theme) => theme.tier === tier);
      if (search) {
        themes = themes.filter(
          (theme) =>
            theme.name.toLowerCase().includes(search) ||
            theme.category.toLowerCase().includes(search) ||
            theme.tags.some((tag) => tag.toLowerCase().includes(search))
        );
      }
      res.json({ ok: true, themes, total: themes.length });
    })
  );

  router.post(
    '/super/themes/generate',
    asyncHandler(async (req, res) => {
      const config = await platform.get(true);
      const ai = normalizeAiSettings(config.ai);
      if (!ai.enabled) throw new HttpError(403, 'AI theme generation is switched off.');
      const body = req.body || {};
      const prompt = clean(body.prompt, 1200);
      if (prompt.length < 8) {
        throw new HttpError(400, 'Describe the theme in at least 8 characters.');
      }
      const provider = clean(body.provider, 40).toLowerCase();
      if (provider && !Object.prototype.hasOwnProperty.call(ai.providers, provider)) {
        throw new HttpError(400, 'Unknown AI provider.');
      }
      try {
        const generated = await generateTheme({ prompt, settings: ai, ...(provider ? { provider } : {}) });
        const css = compileTheme(generated.theme);
        if (!css.trim()) throw new HttpError(500, 'The compiler returned an empty stylesheet.');
        await auditWrite(req, 'theme.ai_generate', 'theme', slugify(generated.theme.name), null, {
          prompt,
          provider: generated.provider,
          model: generated.model,
          mock: generated.mock,
        });
        res.json({
          ok: true,
          generatedTheme: generated.theme,
          css,
          cssBytes: Buffer.byteLength(css),
          provider: generated.provider,
          model: generated.model,
          mock: generated.mock,
          attempts: generated.attempts,
          suggestedId: `ai-${slugify(generated.theme.name)}`.slice(0, 64),
        });
      } catch (err) {
        if (err instanceof AiThemeError) throw new HttpError(err.status, err.message, err.details);
        throw err;
      }
    })
  );

  router.post(
    '/super/themes/save',
    asyncHandler(async (req, res) => {
      const body = req.body || {};
      const validated = normalizeTheme(body.generatedTheme || body.theme || body);
      if (!validated.ok) {
        throw new HttpError(400, `The generated theme is invalid: ${validated.errors.join(' ')}`);
      }
      const theme = {
        ...validated.theme,
        name: clean(body.name, 80) || validated.theme.name,
        description: clean(body.description, 240) || validated.theme.description,
      };
      let css;
      try {
        css = compileTheme(theme);
      } catch (err) {
        throw new HttpError(Number(err.status) || 400, err.message, err.details);
      }
      if (!css.trim()) throw new HttpError(500, 'The compiler returned an empty stylesheet.');

      const doc = await platformDoc();
      const overrides = doc.themes && typeof doc.themes === 'object' ? { ...doc.themes } : {};
      const explicitId = Boolean(clean(body.id, 80));
      const baseSlug = (clean(body.id, 80)
        ? slugify(body.id, 'global-theme')
        : `ai-${slugify(theme.name, 'global-theme')}`).replace(/^ai-ai-/, 'ai-');
      const wanted = (baseSlug.startsWith('ai-') ? baseSlug : `ai-${baseSlug}`).slice(0, 64);
      let slug = wanted;
      let suffix = 2;
      while (
        overrides[slug] ||
        fs.existsSync(path.join(THEMES_DIR, `${slug}.css`)) ||
        scanThemes().includes(slug)
      ) {
        if (explicitId) throw new HttpError(409, `Theme id "${wanted}" is already in use.`);
        slug = `${wanted.slice(0, 60)}-${suffix++}`;
      }

      const now = nowIso();
      try {
        fs.mkdirSync(THEMES_DIR, { recursive: true });
        fs.writeFileSync(path.join(THEMES_DIR, `${slug}.css`), css);
      } catch (err) {
        throw new HttpError(500, `Could not write the theme stylesheet: ${err.message}`);
      }

      const tier = THEME_TIERS.has(clean(body.tier, 20)) ? clean(body.tier, 20) : 'premium';
      const status = THEME_STATUSES.has(clean(body.status, 20)) ? clean(body.status, 20) : 'published';
      const requestedTags = Array.isArray(body.tags)
        ? body.tags.map((tag) => clean(tag, 24)).filter(Boolean)
        : String(body.tags || '')
            .split(/[\r\n,]/)
            .map((tag) => clean(tag, 24))
            .filter(Boolean);
      const catalogTheme = {
        name: theme.name,
        description: theme.description,
        category: clean(body.category, 40) || 'AI generated',
        status,
        tier,
        tags: [...new Set(['ai', 'generated', ...requestedTags])].slice(0, 8),
        source: 'ai',
        global: true,
        colors: theme.colors,
        fonts: theme.fonts,
        decorations: theme.decorations,
        borderRadius: theme.borderRadius,
        buttonStyle: theme.buttonStyle,
        prompt: clean(body.prompt, 1200),
        provider: clean(body.provider, 40),
        model: clean(body.model, 80),
        mock: Boolean(body.mock),
        backgroundVideo: themeMediaUrl(body.backgroundVideo),
        backgroundVideoEnabled: Boolean(body.backgroundVideoEnabled),
        backgroundVideoOverlay: Math.min(0.9, Math.max(0, Number(body.backgroundVideoOverlay) || 0.35)),
        backgroundVideoFit: body.backgroundVideoFit === 'contain' ? 'contain' : 'cover',
        lockAppearance: Boolean(body.lockAppearance),
        appearance: themeAppearance(body.appearance),
        createdBy: actorEmail(req),
        createdAt: now,
        updatedAt: now,
      };

      try {
        await writePlatformDoc({ themes: { ...overrides, [slug]: catalogTheme } });
      } catch (err) {
        try {
          fs.unlinkSync(path.join(THEMES_DIR, `${slug}.css`));
        } catch {
          /* the stylesheet may not have been written */
        }
        throw err;
      }

      invalidate('themes');
      const saved = await findTheme(slug);
      await auditWrite(req, 'theme.create', 'theme', slug, null, saved, {
        source: 'ai',
        tier,
        status,
        bytes: Buffer.byteLength(css),
      });
      res.status(201).json({ ok: true, theme: saved, slug, css: `/themes/${slug}.css` });
    })
  );

  router.get(
    '/super/themes/:slug',
    asyncHandler(async (req, res) => {
      const theme = await findTheme(clean(req.params.slug, 60));
      if (!theme) throw new HttpError(404, 'Theme not found.');
      const tenants = (await baseStore.list('tenants')).filter(
        (tenant) => clean(tenant.theme || tenant.themeId, 60) === theme.slug
      );
      const css = readThemeCss(theme.slug);
      res.json({
        ok: true,
        theme: { ...theme, css },
        cssBytes: Buffer.byteLength(css),
        usage: { tenants: tenants.length, recent: tenants.slice(-5).reverse().map((t) => ({
          id: t.id,
          name: t.name || t.childName || t.id,
          createdAt: t.createdAt || null,
        })) },
      });
    })
  );

  router.put(
    '/super/themes/:slug',
    asyncHandler(async (req, res) => {
      const slug = clean(req.params.slug, 60);
      const existing = await findTheme(slug);
      if (!existing) throw new HttpError(404, 'Theme not found.');
      const body = req.body || {};
      if (slug === DEFAULT_THEME_ID && body.status === 'hidden') {
        throw new HttpError(400, 'The site-wide default theme cannot be hidden.');
      }
      const doc = await platformDoc();
      const themes = doc.themes && typeof doc.themes === 'object' ? { ...doc.themes } : {};
      const stored = themes[slug] && typeof themes[slug] === 'object' ? themes[slug] : {};
      const next = {
        // Preserve AI theme metadata (palette, fonts, prompt, source, version)
        // when the editor or a quick Hide/Publish action only changes a few fields.
        ...stored,
        name: clean(body.name !== undefined ? body.name : existing.name, 80),
        description: clean(body.description !== undefined ? body.description : existing.description, 240),
        status: THEME_STATUSES.has(body.status) ? body.status : existing.status,
        tier: THEME_TIERS.has(body.tier) ? body.tier : existing.tier,
        tags: Array.isArray(body.tags)
          ? body.tags.map((tag) => clean(tag, 24)).filter(Boolean).slice(0, 8)
          : existing.tags,
        backgroundVideo:
          body.backgroundVideo !== undefined
            ? themeMediaUrl(body.backgroundVideo)
            : existing.backgroundVideo,
        backgroundVideoEnabled:
          body.backgroundVideoEnabled !== undefined
            ? Boolean(body.backgroundVideoEnabled)
            : existing.backgroundVideoEnabled === true,
        backgroundVideoOverlay:
          body.backgroundVideoOverlay !== undefined
            ? Math.min(0.9, Math.max(0, Number(body.backgroundVideoOverlay) || 0))
            : existing.backgroundVideoOverlay,
        backgroundVideoFit: body.backgroundVideoFit === 'contain' ? 'contain' : body.backgroundVideoFit === 'cover' ? 'cover' : existing.backgroundVideoFit,
        lockAppearance:
          body.lockAppearance !== undefined ? Boolean(body.lockAppearance) : existing.lockAppearance === true,
        appearance:
          body.appearance !== undefined ? themeAppearance(body.appearance) : themeAppearance(existing.appearance),
        updatedAt: nowIso(),
        updatedBy: actorEmail(req),
      };
      themes[slug] = next;
      await writePlatformDoc({ themes });
      invalidate('themes');
      await auditWrite(req, 'theme.update', 'theme', slug, existing, next);
      res.json({ ok: true, theme: await findTheme(slug) });
    })
  );

  /**
   * Deleting a theme is a catalogue operation, not just a file delete: every
   * tenant still pointing at it is moved to the site-wide default so no guest
   * page can keep linking a stylesheet that no longer exists.
   */
  router.delete(
    '/super/themes/:slug',
    asyncHandler(async (req, res) => {
      const slug = clean(req.params.slug, 60);
      if (slug === DEFAULT_THEME_ID) {
        throw new HttpError(400, 'The site-wide default theme cannot be deleted.');
      }
      const existing = await findTheme(slug);
      if (!existing) throw new HttpError(404, 'Theme not found.');

      const tenants = (await baseStore.list('tenants')).filter(
        (tenant) => tenantThemeId(tenant) === slug
      );
      for (const tenant of tenants) {
        const id = tenant.slug || tenant.id;
        if (!id) continue;
        const patch = { theme: DEFAULT_THEME_ID, updatedAt: nowIso() };
        if (clean(tenant.themeId, 60).toLowerCase() === slug) {
          patch.themeId = DEFAULT_THEME_ID;
        }
        await baseStore.update('tenants', id, patch);
        if (typeof invalidateTenant === 'function') invalidateTenant(id);
      }

      const themeFile = path.join(THEMES_DIR, `${existing.slug}.css`);
      try {
        fs.unlinkSync(themeFile);
      } catch (err) {
        if (err.code !== 'ENOENT') {
          throw new HttpError(500, `Could not delete the theme stylesheet: ${err.message}`);
        }
      }

      const doc = await platformDoc();
      const themes = doc.themes && typeof doc.themes === 'object' ? { ...doc.themes } : {};
      const stored = themes[slug] && typeof themes[slug] === 'object' ? themes[slug] : {};
      const deletedAt = nowIso();
      // Keep a tombstone. A tracked preset stylesheet can return on the next
      // deploy, but the catalogue must not resurrect a theme Super Admin deleted.
      themes[slug] = {
        ...stored,
        deleted: true,
        status: 'hidden',
        deletedAt,
        deletedBy: actorEmail(req),
        updatedAt: deletedAt,
      };
      await writePlatformDoc({ themes });
      invalidate('themes');

      if (/^\/generated\/theme-video\//.test(existing.backgroundVideo || '')) {
        try {
          fs.unlinkSync(path.join(THEME_VIDEO_DIR, path.basename(existing.backgroundVideo)));
        } catch {
          /* the uploaded video may already be gone */
        }
      }

      const result = {
        deleted: slug,
        fallbackTheme: DEFAULT_THEME_ID,
        tenantsUpdated: tenants.length,
      };
      await auditWrite(req, 'theme.delete', 'theme', slug, existing, result, result);
      res.json({
        ok: true,
        ...result,
        message: `${existing.name || slug} deleted. ${
          tenants.length
            ? `${tenants.length} site${tenants.length === 1 ? '' : 's'} moved to ${DEFAULT_THEME_ID}.`
            : 'No sites were using it.'
        }`,
      });
    })
  );

  /**
   * Upload a direct mp4/webm backdrop for a theme. The browser sends the file as
   * the raw request body (no multipart dependency) with its real Content-Type.
   * The stored URL is a local `/generated/theme-video/...` path, which is
   * already accepted by themeMediaUrl and ignored by git.
   */
  router.post(
    '/super/themes/:slug/video',
    express.raw({ type: () => true, limit: '25mb' }),
    asyncHandler(async (req, res) => {
      const slug = clean(req.params.slug, 60);
      const theme = await findTheme(slug);
      if (!theme) throw new HttpError(404, 'Theme not found.');
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        throw new HttpError(400, 'Choose an mp4 or webm video to upload.');
      }
      const mp4 = req.body.length >= 8 && req.body.subarray(4, 8).toString('ascii') === 'ftyp';
      const webm =
        req.body.length >= 4 &&
        req.body[0] === 0x1a &&
        req.body[1] === 0x45 &&
        req.body[2] === 0xdf &&
        req.body[3] === 0xa3;
      if (!mp4 && !webm) {
        throw new HttpError(400, 'The backdrop must be an mp4 or webm video.');
      }
      const ext = webm ? 'webm' : 'mp4';
      const fileName = `${slug}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
      try {
        fs.mkdirSync(THEME_VIDEO_DIR, { recursive: true });
        fs.writeFileSync(path.join(THEME_VIDEO_DIR, fileName), req.body);
      } catch (err) {
        throw new HttpError(500, `Could not save the theme video: ${err.message}`);
      }
      // Replacing a generated video should not leave the old file behind.
      if (/^\/generated\/theme-video\//.test(theme.backgroundVideo || '')) {
        try {
          fs.unlinkSync(path.join(THEME_VIDEO_DIR, path.basename(theme.backgroundVideo)));
        } catch {
          /* the previous upload may already be gone */
        }
      }
      const url = `/generated/theme-video/${fileName}`;
      await auditWrite(req, 'theme.video_upload', 'theme', slug, theme.backgroundVideo || '', url);
      res.status(201).json({
        ok: true,
        url,
        bytes: req.body.length,
        message: 'Video uploaded. Save the theme to apply it.',
      });
    })
  );

  /** Published vs premium helper reused by the public plan/theme endpoints. */
  function themeAllowed(theme, plan) {
    if (!theme || theme.status !== 'published') return false;
    return theme.tier !== 'premium' || Boolean(plan && plan.premiumThemes);
  }

  function planFeatures(value) {
    return Array.isArray(value)
      ? value.map((item) => clean(item, 120)).filter(Boolean).slice(0, 20)
      : String(value || '')
          .split(/\r?\n|,/)
          .map((item) => clean(item, 120))
          .filter(Boolean)
          .slice(0, 20);
  }

  function planView(plan, tenantCount = 0) {
    const premiumThemes = Boolean(plan.premiumThemes);
    const offer = planOffer(plan);
    const aiElements = normalizeAiElements(plan.aiElements, {
      id: plan.id,
      premiumThemes,
      aiTheme: plan.aiTheme,
    });
    return {
      id: plan.id,
      name: plan.name,
      price: money(plan.price),
      compareAtPrice: money(offer.compareAtPrice),
      offerLabel: offer.offerLabel,
      savings: money(offer.savings),
      discountPercent: offer.discountPercent,
      currency: plan.currency || 'INR',
      durationDays: Math.max(1, asInt(plan.durationDays, 30)),
      maxGuests: Math.max(1, asInt(plan.maxGuests, 50)),
      mediaQuota: Math.max(1, asInt(plan.mediaQuota, 20)),
      aiTokens: Math.max(0, asInt(plan.aiTokens, 25000)),
      aiDailyRequests: Math.max(1, asInt(plan.aiDailyRequests, 40)),
      aiImageCredits: Math.max(0, asInt(plan.aiImageCredits, 10)),
      active: plan.active !== false,
      premiumThemes,
      aiTheme: aiElements.theme,
      aiElements,
      adminPanels: normalizePlanAccess(plan.adminPanels),
      multipleGuestPhones: plan.multipleGuestPhones !== false,
      customDomain: Boolean(plan.customDomain),
      addToCalendar: plan.addToCalendar !== false,
      trial: Boolean(plan.trial),
      description: clean(plan.description, 240),
      features: plan.features || [],
      tenantCount,
      createdAt: plan.createdAt || null,
      updatedAt: plan.updatedAt || null,
    };
  }
  function normalizePlanInput(body = {}, existing = null) {
    const id = clean(body.id !== undefined ? body.id : existing && existing.id, 40)
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(id)) {
      throw new HttpError(400, 'Plan id must be 2-40 lowercase characters.');
    }
    const name = clean(body.name !== undefined ? body.name : existing && existing.name, 60);
    if (!name) throw new HttpError(400, 'Plan name is required.');
    const price = money(body.price !== undefined ? body.price : existing && existing.price);
    if (price < 0) throw new HttpError(400, 'Plan price cannot be negative.');
    const originalInput =
      body.compareAtPrice !== undefined
        ? body.compareAtPrice
        : body.originalPrice !== undefined
          ? body.originalPrice
          : existing && existing.compareAtPrice;
    const compareAtPrice = money(originalInput);
    if (compareAtPrice < 0) throw new HttpError(400, 'Original price cannot be negative.');
    if (compareAtPrice > 0 && compareAtPrice <= price) {
      throw new HttpError(400, 'Original price must be higher than the sale price.');
    }
    const offerLabel = compareAtPrice
      ? clean(body.offerLabel !== undefined ? body.offerLabel : existing && existing.offerLabel, 40)
      : '';
    const durationDays = asInt(body.durationDays !== undefined ? body.durationDays : existing && existing.durationDays, 30);
    const maxGuests = asInt(body.maxGuests !== undefined ? body.maxGuests : existing && existing.maxGuests, 50);
    const mediaQuota = asInt(
      body.mediaQuota !== undefined ? body.mediaQuota : existing && existing.mediaQuota,
      20
    );
    if (durationDays < 1 || durationDays > 3650) throw new HttpError(400, 'Duration must be 1-3650 days.');
    if (maxGuests < 1 || maxGuests > 100000) throw new HttpError(400, 'Guest limit must be between 1 and 100000.');
    if (mediaQuota < 1 || mediaQuota > 5000) {
      throw new HttpError(400, 'Photo quota must be between 1 and 5000.');
    }
    const aiTokens = asInt(
      body.aiTokens !== undefined ? body.aiTokens : existing && existing.aiTokens,
      25000
    );
    const aiDailyRequests = asInt(
      body.aiDailyRequests !== undefined ? body.aiDailyRequests : existing && existing.aiDailyRequests,
      40
    );
    const aiImageCredits = asInt(
      body.aiImageCredits !== undefined ? body.aiImageCredits : existing && existing.aiImageCredits,
      10
    );
    if (aiTokens < 0 || aiTokens > 100000000) {
      throw new HttpError(400, 'AI token budget must be between 0 and 100,000,000.');
    }
    if (aiDailyRequests < 1 || aiDailyRequests > 100000) {
      throw new HttpError(400, 'AI daily requests must be between 1 and 100,000.');
    }
    if (aiImageCredits < 0 || aiImageCredits > 100000) {
      throw new HttpError(400, 'AI image credits must be between 0 and 100,000.');
    }
    const premiumThemes =
      body.premiumThemes === undefined
        ? Boolean(existing && existing.premiumThemes)
        : Boolean(body.premiumThemes);
    const multipleGuestPhones =
      body.multipleGuestPhones === undefined
        ? existing
          ? existing.multipleGuestPhones !== false
          : true
        : Boolean(body.multipleGuestPhones);
    const aiElements = normalizeAiElements(
      body.aiElements !== undefined ? body.aiElements : existing && existing.aiElements,
      {
        id,
        premiumThemes,
        aiTheme:
          body.aiTheme === undefined
            ? existing && existing.aiTheme
            : Boolean(body.aiTheme),
      }
    );
    return {
      id,
      name,
      price,
      compareAtPrice,
      offerLabel,
      currency: clean(body.currency || (existing && existing.currency) || 'INR', 8).toUpperCase(),
      durationDays,
      maxGuests,
      mediaQuota,
      aiTokens,
      aiDailyRequests,
      aiImageCredits,
      active: body.active === undefined ? (existing ? existing.active !== false : true) : Boolean(body.active),
      premiumThemes,
      aiTheme: aiElements.theme,
      aiElements,
      adminPanels:
        body.adminPanels !== undefined
          ? normalizePlanAccess(body.adminPanels)
          : normalizePlanAccess(existing && existing.adminPanels),
      multipleGuestPhones,
      customDomain:
        body.customDomain === undefined
          ? Boolean(existing && existing.customDomain)
          : Boolean(body.customDomain),
      addToCalendar:
        body.addToCalendar === undefined
          ? existing
            ? existing.addToCalendar !== false
            : true
          : Boolean(body.addToCalendar),
      trial: body.trial === undefined ? Boolean(existing && existing.trial) : Boolean(body.trial),
      description: clean(body.description !== undefined ? body.description : existing && existing.description, 240),
      features: body.features !== undefined ? planFeatures(body.features) : (existing && existing.features) || [],
      updatedAt: nowIso(),
    };
  }

  router.get(
    '/super/plans/summary',
    asyncHandler(async (req, res) => {
      const config = await platform.get(true);
      const tenants = await baseStore.list('tenants');
      const counts = tenants.reduce((acc, tenant) => {
        const planId = clean(tenant.planId || tenant.plan, 40);
        acc[planId] = (acc[planId] || 0) + 1;
        return acc;
      }, {});
      res.json({
        ok: true,
        total: config.plans.length,
        active: config.plans.filter((plan) => plan.active !== false).length,
        plans: config.plans.map((plan) => ({ id: plan.id, name: plan.name, tenants: counts[plan.id] || 0 })),
        choices: PLAN_FEATURE_CHOICES,
      });
    })
  );

  async function panelDefaultsDoc() {
    try {
      const doc = await baseStore.get('config', 'adminPanels');
      return doc && typeof doc === 'object' ? doc : null;
    } catch {
      return null;
    }
  }

  router.get(
    '/super/plans',
    asyncHandler(async (req, res) => {
      const config = await platform.get(true);
      const tenants = await baseStore.list('tenants');
      const counts = tenants.reduce((acc, tenant) => {
        const planId = clean(tenant.planId || tenant.plan, 40);
        acc[planId] = (acc[planId] || 0) + 1;
        return acc;
      }, {});
      // The plan editor shows the same Party HQ tree as Admin panels. The
      // platform default is the inherit value; a plan stores only overrides.
      const partyPanels = partyPanelCatalogue(await panelDefaultsDoc());
      res.json({
        ok: true,
        plans: config.plans.map((plan) => planView(plan, counts[plan.id] || 0)),
        addons: normalizeAddonList(config.addons),
        choices: {
          features: PLAN_FEATURE_CHOICES,
          aiElements: elementCatalogue(config.aiElements).map(({ id, name, outputKind }) => ({
            id,
            name,
            outputKind,
          })),
          adminPanels: partyPanels,
          addonKinds: ADDON_KINDS,
        },
      });
    })
  );

  router.get(
    '/super/plans/:id/tenants',
    asyncHandler(async (req, res) => {
      const id = clean(req.params.id, 40);
      const tenants = (await baseStore.list('tenants')).filter(
        (tenant) => clean(tenant.planId || tenant.plan, 40) === id
      );
      res.json({
        ok: true,
        tenants: tenants.slice(0, 100).map((t) => ({
          id: t.id,
          name: t.name || t.childName || t.id,
          email: t.email || '',
          status: t.status || 'active',
          createdAt: t.createdAt || null,
          expiresAt: t.expiresAt || t.paidUntil || null,
        })),
        total: tenants.length,
      });
    })
  );

  router.post(
    '/super/plans',
    asyncHandler(async (req, res) => {
      const current = await platform.get(true);
      const plan = normalizePlanInput(req.body || {});
      if (current.plans.some((item) => item.id === plan.id)) {
        throw new HttpError(409, 'A plan with that id already exists.');
      }
      await writePlatformDoc({ plans: [...current.plans, plan] });
      invalidate();
      await auditWrite(req, 'plan.create', 'plan', plan.id, null, plan);
      res.status(201).json({ ok: true, plan: planView(plan) });
    })
  );

  router.post(
    '/super/plans/:id/duplicate',
    asyncHandler(async (req, res) => {
      const current = await platform.get(true);
      const source = current.plans.find((item) => item.id === clean(req.params.id, 40));
      if (!source) throw new HttpError(404, 'Plan not found.');
      const baseId = `${source.id}-copy`.slice(0, 36);
      let id = baseId;
      let n = 2;
      while (current.plans.some((plan) => plan.id === id)) id = `${baseId}-${n++}`;
      const plan = normalizePlanInput(
        { ...clone(source), id, name: `${source.name} (copy)`.slice(0, 60), active: false },
        null
      );
      await writePlatformDoc({ plans: [...current.plans, plan] });
      invalidate();
      await auditWrite(req, 'plan.duplicate', 'plan', plan.id, source, plan);
      res.status(201).json({ ok: true, plan: planView(plan) });
    })
  );

  router.put(
    '/super/plans/:id',
    asyncHandler(async (req, res) => {
      const current = await platform.get(true);
      const existing = current.plans.find((item) => item.id === clean(req.params.id, 40));
      if (!existing) throw new HttpError(404, 'Plan not found.');
      const plan = normalizePlanInput(req.body || {}, existing);
      if (plan.id !== existing.id) throw new HttpError(400, 'A plan id cannot be changed once created.');
      await writePlatformDoc({ plans: current.plans.map((item) => (item.id === existing.id ? plan : item)) });
      invalidate();
      await auditWrite(req, 'plan.update', 'plan', existing.id, existing, plan);
      res.json({ ok: true, plan: planView(plan) });
    })
  );

  async function setPlanSuspended(req, res, suspended) {
    const id = clean(req.params.id, 40);
    const current = await platform.get(true);
    const existing = current.plans.find((item) => item.id === id);
    if (!existing) throw new HttpError(404, 'Plan not found.');
    const active = existing.active !== false;
    if (active !== suspended) {
      const tenants = await baseStore.list('tenants');
      const tenantCount = tenants.filter(
        (tenant) => clean(tenant.planId || tenant.plan, 40) === id
      ).length;
      return res.json({
        ok: true,
        plan: planView(existing, tenantCount),
        message: suspended
          ? `${existing.name} is already suspended. Existing tenants stay on it.`
          : `${existing.name} is already available for sale.`,
      });
    }

    const next = { ...existing, active: !suspended, updatedAt: nowIso() };
    await writePlatformDoc({
      plans: current.plans.map((item) => (item.id === existing.id ? next : item)),
    });
    invalidate();
    await auditWrite(
      req,
      suspended ? 'plan.suspend' : 'plan.resume',
      'plan',
      existing.id,
      existing,
      next
    );

    const tenants = await baseStore.list('tenants');
    const tenantCount = tenants.filter(
      (tenant) => clean(tenant.planId || tenant.plan, 40) === existing.id
    ).length;
    res.json({
      ok: true,
      plan: planView(next, tenantCount),
      message: suspended
        ? `${existing.name} suspended. New signups cannot see or buy it; its ${tenantCount} existing tenant${
            tenantCount === 1 ? '' : 's'
          } keep the plan until you change them.`
        : `${existing.name} resumed. New signups can see and buy it again.`,
    });
  }

  router.post(
    '/super/plans/:id/suspend',
    asyncHandler((req, res) => setPlanSuspended(req, res, true))
  );

  router.post(
    '/super/plans/:id/resume',
    asyncHandler((req, res) => setPlanSuspended(req, res, false))
  );

  router.delete(
    '/super/plans/:id',
    asyncHandler(async (req, res) => {
      const id = clean(req.params.id, 40);
      const current = await platform.get(true);
      const existing = current.plans.find((item) => item.id === id);
      if (!existing) throw new HttpError(404, 'Plan not found.');
      const tenants = (await baseStore.list('tenants')).filter(
        (tenant) => clean(tenant.planId || tenant.plan, 40) === id
      );
      if (tenants.length) {
        throw new HttpError(409, `${tenants.length} tenant(s) still use this plan. Disable it instead.`);
      }
      await writePlatformDoc({ plans: current.plans.filter((item) => item.id !== id) });
      invalidate();
      await auditWrite(req, 'plan.delete', 'plan', id, existing, null);
      res.json({ ok: true, deleted: id });
    })
  );

  /* ------------------------------- add-ons -------------------------------- */

  function addonInput(body = {}, existing = null) {
    const id = clean(body.id !== undefined ? body.id : existing && existing.id, 40)
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '');
    const row = normalizeAddon(
      {
        ...(existing || {}),
        ...(body || {}),
        id,
        name: body.name !== undefined ? body.name : existing && existing.name,
        kind: body.kind !== undefined ? body.kind : existing && existing.kind,
        amount: body.amount !== undefined ? body.amount : existing && existing.amount,
        price: body.price !== undefined ? body.price : existing && existing.price,
        planIds: body.planIds !== undefined ? body.planIds : existing && existing.planIds,
        elementIds: body.elementIds !== undefined ? body.elementIds : existing && existing.elementIds,
        updatedAt: nowIso(),
      },
      0
    );
    if (!row) throw new HttpError(400, 'Add-on id must be 2-40 lowercase characters.');
    if (body.createdAt === undefined) row.createdAt = (existing && existing.createdAt) || nowIso();
    return row;
  }

  router.get(
    '/super/addons',
    asyncHandler(async (req, res) => {
      const config = await platform.get(true);
      res.json({ ok: true, addons: normalizeAddonList(config.addons), kinds: ADDON_KINDS });
    })
  );

  router.post(
    '/super/addons',
    asyncHandler(async (req, res) => {
      const config = await platform.get(true);
      const addon = addonInput(req.body || {});
      if ((config.addons || []).some((row) => row.id === addon.id)) {
        throw new HttpError(409, 'An add-on with that id already exists.');
      }
      await writePlatformDoc({ addons: [...normalizeAddonList(config.addons), addon] });
      invalidate();
      await auditWrite(req, 'addon.create', 'addon', addon.id, null, addon);
      res.status(201).json({ ok: true, addon });
    })
  );

  router.put(
    '/super/addons/:id',
    asyncHandler(async (req, res) => {
      const config = await platform.get(true);
      const existing = (config.addons || []).find((row) => row.id === clean(req.params.id, 40));
      if (!existing) throw new HttpError(404, 'Add-on not found.');
      const addon = addonInput(req.body || {}, existing);
      if (addon.id !== existing.id) throw new HttpError(400, 'An add-on id cannot be changed once created.');
      await writePlatformDoc({
        addons: normalizeAddonList(config.addons).map((row) => (row.id === existing.id ? addon : row)),
      });
      invalidate();
      await auditWrite(req, 'addon.update', 'addon', existing.id, existing, addon);
      res.json({ ok: true, addon });
    })
  );

  router.delete(
    '/super/addons/:id',
    asyncHandler(async (req, res) => {
      const config = await platform.get(true);
      const id = clean(req.params.id, 40);
      const existing = (config.addons || []).find((row) => row.id === id);
      if (!existing) throw new HttpError(404, 'Add-on not found.');
      await writePlatformDoc({ addons: normalizeAddonList(config.addons).filter((row) => row.id !== id) });
      invalidate();
      await auditWrite(req, 'addon.delete', 'addon', id, existing, null);
      res.json({ ok: true, deleted: id });
    })
  );

  router.get(
    '/super/settings/commercial',
    asyncHandler(async (req, res) => {
      const config = await platform.get(true);
      res.json({ ok: true, commission: config.commission, tax: config.tax });
    })
  );

  router.put(
    '/super/settings/commission',
    asyncHandler(async (req, res) => {
      const config = await platform.get(true);
      const body = req.body || {};
      const current = config.commission;
      const number = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
      const percent = (value, fallback) => Math.min(0.9, Math.max(0, number(value, fallback)));
      const next = {
        vendor: {
          ...current.vendor,
          percentage: percent(body.vendor && body.vendor.percentage, current.vendor.percentage),
          holdDays: Math.max(0, Math.min(180, asInt(body.vendor && body.vendor.holdDays, current.vendor.holdDays))),
        },
        partner: {
          percentage: percent(body.partner && body.partner.percentage, current.partner.percentage),
          fixedPerReferral: Math.max(0, money(number(body.partner && body.partner.fixedPerReferral, current.partner.fixedPerReferral))),
          fixedPerConversion: Math.max(0, money(number(body.partner && body.partner.fixedPerConversion, current.partner.fixedPerConversion))),
          holdDays: Math.max(0, Math.min(180, asInt(body.partner && body.partner.holdDays, current.partner.holdDays))),
          payoutMinAmount: Math.max(0, money(number(body.partner && body.partner.payoutMinAmount, current.partner.payoutMinAmount))),
          attributionDays: Math.max(1, Math.min(180, asInt(body.partner && body.partner.attributionDays, current.partner.attributionDays))),
        },
      };
      await writePlatformDoc({ commission: next });
      invalidate('finance');
      await auditWrite(req, 'settings.commission', 'settings', 'commission', current, next);
      res.json({ ok: true, commission: next });
    })
  );

  /* --------------------------- vendor commission --------------------------- */

  function vendorCommissionRows(vendors, globalPolicy) {
    return vendors.map((vendor) => {
      const override =
        vendor.commissionPolicy && typeof vendor.commissionPolicy === 'object' ? vendor.commissionPolicy : null;
      const effective = marketplaceModel.effectiveVendorCommissionPolicy(globalPolicy, vendor);
      return {
        id: vendor.id,
        businessName: vendor.businessName || vendor.id,
        status: vendor.status || 'active',
        categoryLabel: vendor.categoryLabel || marketplaceModel.CATEGORY_LABELS[vendor.category] || 'Other',
        override,
        effective,
        legacyRate: Number(vendor.commissionRate) || null,
      };
    });
  }

  router.get(
    '/super/commission/vendor',
    asyncHandler(async (req, res) => {
      const config = await platform.get(true);
      const vendors = await baseStore.list(marketplaceModel.COLLECTIONS.vendors).catch(() => []);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        commission: config.commission.vendor,
        defaults: platform.defaults.commission.vendor,
        modes: marketplaceModel.VENDOR_COMMISSION_MODES.map((id) => ({
          id,
          label: marketplaceModel.VENDOR_COMMISSION_MODE_LABELS[id],
        })),
        vendors: vendorCommissionRows(vendors, config.commission.vendor),
      });
    })
  );

  router.put(
    '/super/commission/vendor',
    asyncHandler(async (req, res) => {
      const config = await platform.get(true);
      const before = config.commission.vendor;
      const next = marketplaceModel.normalizeVendorCommissionPolicy(req.body || {}, before);
      const currentDoc = (await baseStore.get('config', 'platform')) || {};
      await baseStore.set(
        'config',
        'platform',
        { ...currentDoc, commission: { ...config.commission, vendor: next }, updatedAt: nowIso() },
        { merge: true }
      );
      platform.invalidate();
      invalidate('finance');
      await auditWrite(req, 'commission.vendor_update', 'config', 'commission.vendor', before, next);
      res.json({ ok: true, commission: next, message: 'Vendor commission policy saved.' });
    })
  );

  router.put(
    '/super/commission/vendor/:id',
    asyncHandler(async (req, res) => {
      const id = clean(req.params.id, 120);
      const vendor = await baseStore.get(marketplaceModel.COLLECTIONS.vendors, id);
      if (!vendor) throw new HttpError(404, 'Vendor not found.');
      const config = await platform.get(true);
      const globalPolicy = config.commission.vendor;
      const reset = req.body && req.body.reset === true;
      const next = reset
        ? null
        : marketplaceModel.normalizeVendorCommissionPolicy(req.body || {}, globalPolicy);
      const rate =
        next && next.mode === 'percentage' ? next.percentage : Number(vendor.commissionRate) || undefined;
      const updated = await baseStore.update(marketplaceModel.COLLECTIONS.vendors, id, {
        commissionPolicy: next,
        ...(rate !== undefined ? { commissionRate: rate } : {}),
        updatedAt: nowIso(),
      });
      invalidate('finance');
      await auditWrite(req, 'commission.vendor_override', 'vendor', id, vendor.commissionPolicy || null, next);
      res.json({
        ok: true,
        vendor: {
          id,
          commissionPolicy: next,
          effective: marketplaceModel.effectiveVendorCommissionPolicy(globalPolicy, updated || vendor),
        },
        message: reset ? 'Vendor now uses the platform policy.' : 'Vendor commission updated.',
      });
    })
  );

  router.post(
    '/super/commission/vendor/bulk',
    asyncHandler(async (req, res) => {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const ids = [...new Set((Array.isArray(body.vendorIds) ? body.vendorIds : []).map((id) => clean(id, 120)).filter(Boolean))];
      if (!ids.length) throw new HttpError(400, 'Choose at least one vendor.');
      if (ids.length > 100) throw new HttpError(400, 'Apply commission to 100 vendors or fewer at a time.');
      const reset = body.reset === true;
      const config = await platform.get(true);
      const next = reset
        ? null
        : marketplaceModel.normalizeVendorCommissionPolicy(body, config.commission.vendor);
      const vendors = await baseStore.list(marketplaceModel.COLLECTIONS.vendors);
      const byId = new Map(vendors.map((row) => [row.id, row]));
      const updated = [];
      for (const id of ids) {
        const vendor = byId.get(id);
        if (!vendor) continue;
        const rate =
          next && next.mode === 'percentage' ? next.percentage : Number(vendor.commissionRate) || undefined;
        await baseStore.update(marketplaceModel.COLLECTIONS.vendors, id, {
          commissionPolicy: next,
          ...(rate !== undefined ? { commissionRate: rate } : {}),
          updatedAt: nowIso(),
        });
        updated.push(id);
      }
      if (!updated.length) throw new HttpError(404, 'None of the selected vendors exist.');
      invalidate('finance');
      await auditWrite(req, 'commission.vendor_bulk', 'vendors', `${updated.length} vendors`, null, {
        vendorIds: updated,
        policy: next,
      });
      res.json({
        ok: true,
        updated: updated.length,
        policy: next,
        message: `Vendor commission ${reset ? 'reset to platform policy' : 'updated'} for ${updated.length} vendor${
          updated.length === 1 ? '' : 's'
        }.`,
      });
    })
  );

  router.put(
    '/super/settings/tax',
    asyncHandler(async (req, res) => {
      const config = await platform.get(true);
      const body = req.body || {};
      const gstRate = Number(body.gstRate);
      if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 50) {
        throw new HttpError(400, 'GST rate must be between 0 and 50.');
      }
      const next = {
        gstRate: Math.round(gstRate * 100) / 100,
        gstInclusive: body.gstInclusive === undefined ? config.tax.gstInclusive : Boolean(body.gstInclusive),
        gstNumber: clean(body.gstNumber !== undefined ? body.gstNumber : config.tax.gstNumber, 40),
        currency: clean(body.currency || config.tax.currency || 'INR', 8).toUpperCase(),
        currencySymbol: clean(body.currencySymbol || config.tax.currencySymbol || '₹', 8),
      };
      await writePlatformDoc({ tax: next });
      invalidate('finance');
      await auditWrite(req, 'settings.tax', 'settings', 'tax', config.tax, next);
      res.json({ ok: true, tax: next });
    })
  );

  function orderView(order, vendor) {
    return {
      id: order.id,
      orderNumber: order.orderNumber || order.id,
      checkoutId: order.checkoutId || '',
      vendorId: order.vendorId || '',
      vendorName: order.vendorName || (vendor && vendor.businessName) || '',
      tenantId: order.tenantId || '',
      buyerName: (order.buyer && order.buyer.name) || '',
      buyerEmail: (order.buyer && order.buyer.email) || '',
      buyerPhone: (order.buyer && order.buyer.phone) || '',
      items: Array.isArray(order.items) ? order.items : [],
      itemCount: (order.items || []).reduce((sum, line) => sum + asInt(line.qty, 0), 0),
      subtotal: money(order.subtotal),
      subtotalBeforeDiscount:
        order.subtotalBeforeDiscount === undefined ? null : money(order.subtotalBeforeDiscount),
      couponCode: order.couponCode || '',
      couponDiscount: order.couponDiscount === undefined ? 0 : money(order.couponDiscount),
      shippingFee: money(order.shippingFee),
      total: money(order.total),
      platformCommission: money(order.platformCommission),
      vendorPayout: money(order.vendorPayout),
      commissionRate: Number(order.commissionRate) || 0,
      status: order.status || 'pending_payment',
      paymentProvider: order.paymentProvider || 'cashfree',
      paymentOrderId: order.paymentOrderId || '',
      refundId: order.refundId || null,
      refundAmount: order.refundAmount === undefined ? null : money(order.refundAmount),
      refundedAt: order.refundedAt || null,
      refundReason: order.refundReason || null,
      trackingNumber: order.trackingNumber || null,
      carrier: order.carrier || '',
      deliveryType: marketplaceModel.DELIVERY_TYPES.includes(order.deliveryType) ? order.deliveryType : 'invitee',
      deliveryTypeLabel:
        marketplaceModel.DELIVERY_TYPE_LABELS[order.deliveryType] || marketplaceModel.DELIVERY_TYPE_LABELS.invitee,
      shippingProvider: order.shippingProvider || 'manual',
      shippingProviderName: order.shippingProviderName || 'Manual shipping',
      shippingMode: order.shippingMode || 'flat',
      shippingEta: order.shippingEta || '',
      createdAt: order.createdAt || null,
      paidAt: order.paidAt || null,
      deliveredAt: order.deliveredAt || null,
      timeline: Array.isArray(order.timeline) ? order.timeline : [],
    };
  }

  router.get(
    '/super/marketplace-orders',
    asyncHandler(async (req, res) => {
      const range = rangeFrom(req.query, 90);
      const status = clean(req.query.status, 30);
      const vendorId = clean(req.query.vendorId, 80);
      const search = lower(req.query.q);
      const vendors = await baseStore.list(marketplaceModel.COLLECTIONS.vendors);
      const vendorMap = new Map(vendors.map((vendor) => [vendor.id, vendor]));
      const rows = (await baseStore.list(marketplaceModel.COLLECTIONS.orders))
        .filter((order) => range.contains(order.createdAt))
        .filter((order) => !status || order.status === status)
        .filter((order) => !vendorId || order.vendorId === vendorId)
        .filter((order) => {
          if (!search) return true;
          const haystack = [
            order.id,
            order.orderNumber,
            order.vendorName,
            order.buyer && order.buyer.name,
            order.buyer && order.buyer.email,
            order.buyer && order.buyer.phone,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return haystack.includes(search);
        })
        .sort((a, b) => dateValue(b.createdAt) - dateValue(a.createdAt))
        .map((order) => orderView(order, vendorMap.get(order.vendorId)));
      const page = paginate(rows, req.query, 25);
      const summary = rows.reduce(
        (acc, row) => {
          acc.orders += 1;
          if (['paid', 'processing', 'shipped', 'delivered'].includes(row.status)) {
            acc.gross = money(acc.gross + row.total);
            acc.commission = money(acc.commission + row.platformCommission);
            acc.payout = money(acc.payout + row.vendorPayout);
          }
          if (row.status === 'refunded') acc.refunded = money(acc.refunded + (row.refundAmount || row.total));
          return acc;
        },
        { orders: 0, gross: 0, commission: 0, payout: 0, refunded: 0 }
      );
      res.json({
        ok: true,
        orders: page.rows,
        pagination: page.pagination,
        summary,
        range: { from: range.fromIso, to: range.toIso },
        statuses: marketplaceModel.ORDER_STATUSES,
        vendors: vendors.map((vendor) => ({ id: vendor.id, name: vendor.businessName || vendor.id })),
      });
    })
  );

  router.get(
    '/super/marketplace-orders/:id',
    asyncHandler(async (req, res) => {
      const id = clean(req.params.id, 120);
      const orders = await baseStore.list(marketplaceModel.COLLECTIONS.orders);
      const order = orders.find((row) => row.id === id || row.orderNumber === id);
      if (!order) throw new HttpError(404, 'Marketplace order not found.');
      const vendors = await baseStore.list(marketplaceModel.COLLECTIONS.vendors);
      const vendor = vendors.find((row) => row.id === order.vendorId) || null;
      const ledger = (await baseStore.list(marketplaceModel.COLLECTIONS.ledger)).filter((row) => row.orderId === order.id);
      res.json({
        ok: true,
        order: {
          ...orderView(order, vendor),
          shippingAddress: order.shippingAddress || {},
          buyer: order.buyer || {},
          giftNote: order.giftNote || '',
          events: Array.isArray(order.timeline) ? order.timeline : [],
        },
        vendor: vendor
          ? { id: vendor.id, name: vendor.businessName, email: vendor.email, status: vendor.status }
          : null,
        ledger,
      });
    })
  );

  async function findOrder(id) {
    const wanted = clean(id, 120);
    const rows = await baseStore.list(marketplaceModel.COLLECTIONS.orders);
    return rows.find((row) => row.id === wanted || row.orderNumber === wanted) || null;
  }

  router.get(
    '/super/marketplace-orders/:id/invoice',
    asyncHandler(async (req, res) => {
      const order = await findOrder(req.params.id);
      if (!order) throw new HttpError(404, 'Marketplace order not found.');
      const config = await platform.get(true);
      const taxes = config.tax || {};
      const symbol = taxes.currencySymbol || '₹';
      const address = order.shippingAddress || {};
      const lines = [
        `Invoice: INV-${String(order.orderNumber || order.id).replace(/[^A-Za-z0-9-]/g, '')}`,
        `Order: ${order.orderNumber || order.id}`,
        `Date: ${String(order.paidAt || order.createdAt || nowIso()).slice(0, 10)}`,
        `Vendor: ${order.vendorName || order.vendorId || ''}`,
        `Buyer: ${(order.buyer && order.buyer.name) || ''} (${(order.buyer && order.buyer.email) || ''})`,
        `Delivery: ${marketplaceModel.DELIVERY_TYPE_LABELS[order.deliveryType] || 'Order placer / invitee'}`,
        `Ship to: ${[address.line1, address.line2, address.city, address.state, address.pincode].filter(Boolean).join(', ')}`,
        `Shipping via: ${order.shippingProviderName || order.shippingProvider || 'Manual shipping'}`,
        '',
        ...(order.items || []).map(
          (line) => `${line.name} x${line.qty} @ ${symbol}${money(line.unitPrice)} = ${symbol}${money(line.lineTotal)}`
        ),
        '',
        `Subtotal: ${symbol}${money(order.subtotal)}`,
        `Shipping: ${symbol}${money(order.shippingFee)}`,
        `Total: ${symbol}${money(order.total)}`,
        `GST (${taxes.gstRate || 0}%${taxes.gstInclusive ? ' inclusive' : ''}): ${symbol}${money(
          taxes.gstInclusive
            ? (money(order.total) * (Number(taxes.gstRate) || 0)) / (100 + (Number(taxes.gstRate) || 0))
            : (money(order.total) * (Number(taxes.gstRate) || 0)) / 100
        )}`,
        `Payment: ${order.paymentProvider || 'cashfree'} / ${order.paymentOrderId || ''}`,
        `Status: ${order.status || ''}`,
        taxes.gstNumber ? `GSTIN: ${taxes.gstNumber}` : '',
      ].filter((line) => line !== '');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="invoice-${order.orderNumber || order.id}.pdf"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(simplePdf(lines, { title: 'Marketplace Tax Invoice' }));
    })
  );

  router.post(
    '/super/marketplace-orders/:id/refund',
    asyncHandler(async (req, res) => {
      const order = await findOrder(req.params.id);
      if (!order) throw new HttpError(404, 'Marketplace order not found.');
      if (order.status === 'refunded') throw new HttpError(409, 'This order has already been refunded.');
      if (!['paid', 'processing', 'shipped', 'delivered'].includes(order.status)) {
        throw new HttpError(400, 'Only a paid marketplace order can be refunded.');
      }
      const amount = money(req.body && req.body.amount ? req.body.amount : order.total);
      if (!(amount > 0) || amount > money(order.total)) {
        throw new HttpError(400, 'The refund amount must be between ₹1 and the order total.');
      }
      if (typeof ctx.paymentProviderFor !== 'function') {
        throw new HttpError(503, 'The payment gateway is unavailable.');
      }
      const provider = await ctx.paymentProviderFor();
      const refund = await provider.refundOrder({
        orderId: order.paymentOrderId || order.checkoutId,
        amount,
        note: clean(req.body && req.body.reason, 200) || 'Marketplace refund by Super Admin',
      });
      const now = nowIso();
      const updated = await baseStore.update(marketplaceModel.COLLECTIONS.orders, order.id, {
        status: 'refunded',
        refundedAt: now,
        refundAmount: amount,
        refundId: refund.refundId,
        refundStatus: refund.status,
        refundReason: clean(req.body && req.body.reason, 300) || null,
        refundedBy: actorEmail(req) || 'super-admin',
        timeline: [
          ...(Array.isArray(order.timeline) ? order.timeline : []),
          { status: 'refunded', at: now, by: 'super-admin', note: clean(req.body && req.body.reason, 300) },
        ],
        updatedAt: now,
      });
      const ledgerRows = (await baseStore.list(marketplaceModel.COLLECTIONS.ledger)).filter(
        (row) => row.orderId === order.id && row.type === 'sale'
      );
      await Promise.all(
        ledgerRows.map((row) =>
          baseStore.update(marketplaceModel.COLLECTIONS.ledger, row.id, {
            status: 'refunded',
            refundedAt: now,
          })
        )
      );
      invalidate('finance');
      await auditWrite(
        req,
        'marketplace-order.refund',
        'marketplaceOrder',
        order.id,
        { status: order.status, total: money(order.total) },
        { status: 'refunded', refundAmount: amount, refundId: refund.refundId }
      );
      res.json({ ok: true, order: orderView(updated), gatewayStatus: refund.status });
    })
  );

  async function financeData(range) {
    const [payments, orders, ledger, commissions, vendorPayouts, partnerPayouts, vendors, partners, tenants] =
      await Promise.all([
        baseStore.list('payments'),
        baseStore.list(marketplaceModel.COLLECTIONS.orders),
        baseStore.list(marketplaceModel.COLLECTIONS.ledger),
        baseStore.list(partnerModel.COLLECTIONS.commissions),
        baseStore.list(marketplaceModel.COLLECTIONS.payouts),
        baseStore.list(partnerModel.COLLECTIONS.payouts),
        baseStore.list(marketplaceModel.COLLECTIONS.vendors),
        baseStore.list(partnerModel.COLLECTIONS.partners),
        baseStore.list('tenants'),
      ]);
    const inRange = (row, ...fields) => {
      const value = fields.map((field) => row[field]).find(Boolean);
      return range.contains(value);
    };
    const subs = payments.filter((row) => inRange(row, 'paidAt', 'createdAt'));
    const mkOrders = orders.filter((row) => inRange(row, 'paidAt', 'createdAt'));
    const partnerComms = commissions.filter((row) => inRange(row, 'createdAt'));
    const vendorPayoutRows = vendorPayouts.filter((row) => inRange(row, 'paidAt', 'requestedAt', 'createdAt'));
    const partnerPayoutRows = partnerPayouts.filter((row) => inRange(row, 'paidAt', 'requestedAt', 'createdAt'));

    const paidSubs = subs.filter(
      (row) =>
        ['paid', 'provisioned', 'refunded'].includes(String(row.status || '').toLowerCase()) ||
        row.provisioned === true
    );
    const subscriptionGross = money(paidSubs.reduce((sum, row) => sum + money(row.amount), 0));
    const subscriptionRefunds = money(
      subs
        .filter((row) => String(row.status || '').toLowerCase() === 'refunded')
        .reduce((sum, row) => sum + money(row.refundAmount || row.amount), 0)
    );
    const subscriptionNet = money(subscriptionGross - subscriptionRefunds);

    const paidOrders = mkOrders.filter((row) =>
      ['paid', 'processing', 'shipped', 'delivered', 'refunded'].includes(String(row.status || ''))
    );
    const marketplaceGross = money(paidOrders.reduce((sum, row) => sum + money(row.total), 0));
    const marketplaceRefunds = money(
      paidOrders
        .filter((row) => row.status === 'refunded')
        .reduce((sum, row) => sum + money(row.refundAmount || row.total), 0)
    );
    const commissionEarned = money(
      ledger
        .filter((row) => row.type === 'sale' && row.status !== 'refunded' && range.contains(row.createdAt))
        .reduce((sum, row) => sum + money(row.commission), 0)
    );
    const vendorPayoutTotal = money(
      vendorPayoutRows.filter((row) => row.status === 'paid').reduce((sum, row) => sum + money(row.amount), 0)
    );
    const partnerCommissionEarned = money(
      partnerComms.filter((row) => row.status !== 'reversed').reduce((sum, row) => sum + money(row.commissionAmount), 0)
    );
    const partnerPayoutTotal = money(
      partnerPayoutRows.filter((row) => row.status === 'paid').reduce((sum, row) => sum + money(row.amount), 0)
    );
    const partnerPending = money(
      partnerComms.filter((row) => ['pending', 'approved'].includes(String(row.status || ''))).reduce(
        (sum, row) => sum + money(row.commissionAmount),
        0
      )
    );
    const vendorPending = money(
      vendorPayoutRows
        .filter((row) => ['requested', 'approved'].includes(String(row.status || '')))
        .reduce((sum, row) => sum + money(row.amount), 0)
    );
    const netRevenue = money(subscriptionNet + commissionEarned - partnerCommissionEarned);
    const config = await platform.get(true);
    const gstRate = Number(config.tax && config.tax.gstRate) || 0;
    return {
      subs,
      paidSubs,
      mkOrders,
      partnerComms,
      vendorPayoutRows,
      partnerPayoutRows,
      vendors,
      partners,
      tenants,
      metrics: {
        subscriptionGross,
        subscriptionRefunds,
        subscriptionNet,
        marketplaceGross,
        marketplaceRefunds,
        commissionEarned,
        vendorPayoutTotal,
        partnerCommissionEarned,
        partnerPayoutTotal,
        partnerPending,
        vendorPending,
        netRevenue,
        gstRate,
        transactionCount: paidSubs.length + paidOrders.length,
      },
    };
  }

  function monthKey(value) {
    const date = new Date(value || 0);
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  function monthsBetween(fromIso, toIso) {
    const out = [];
    const cursor = new Date(`${fromIso.slice(0, 7)}-01T00:00:00.000Z`);
    const end = new Date(`${toIso.slice(0, 7)}-01T00:00:00.000Z`);
    while (cursor <= end && out.length < 24) {
      out.push(`${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`);
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    return out;
  }

  router.get(
    '/super/finance/summary',
    asyncHandler(async (req, res) => {
      const range = rangeFrom(req.query, 30);
      const data = await financeData(range);
      const config = await platform.get(true);
      const months = monthsBetween(range.fromIso, range.toIso).map((month) => ({
        month,
        subscription: 0,
        marketplaceGmv: 0,
        commission: 0,
        partnerCommission: 0,
        refunds: 0,
      }));
      const monthMap = new Map(months.map((row) => [row.month, row]));
      const add = (value, field, amount) => {
        const bucket = monthMap.get(monthKey(value));
        if (bucket) bucket[field] = money(bucket[field] + money(amount));
      };
      data.subs.forEach((row) => {
        if (['paid', 'provisioned', 'refunded'].includes(String(row.status || '').toLowerCase()) || row.provisioned) {
          add(row.paidAt || row.createdAt, 'subscription', row.amount);
        }
        if (String(row.status || '').toLowerCase() === 'refunded') {
          add(row.refundedAt || row.paidAt || row.createdAt, 'refunds', row.refundAmount || row.amount);
        }
      });
      data.mkOrders.forEach((order) => {
        if (['paid', 'processing', 'shipped', 'delivered', 'refunded'].includes(order.status)) {
          add(order.paidAt || order.createdAt, 'marketplaceGmv', order.total);
          add(order.paidAt || order.createdAt, 'commission', order.platformCommission);
        }
        if (order.status === 'refunded') add(order.refundedAt || order.createdAt, 'refunds', order.refundAmount || order.total);
      });
      data.partnerComms
        .filter((row) => row.status !== 'reversed')
        .forEach((row) => add(row.createdAt, 'partnerCommission', row.commissionAmount));
      const gstRate = Number(config.tax && config.tax.gstRate) || 0;
      const gstCollected = money(
        (data.metrics.subscriptionNet * gstRate) / (config.tax && config.tax.gstInclusive ? 100 + gstRate : 100)
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        range: { from: range.fromIso, to: range.toIso },
        metrics: {
          ...data.metrics,
          gstCollected,
          activeTenants: data.tenants.filter((tenant) => !tenant.suspended && !tenant.deleted).length,
          activeVendors: data.vendors.filter((vendor) => vendor.status === 'approved' || vendor.status === 'active').length,
          activePartners: data.partners.filter((partner) => partner.status === 'approved').length,
        },
        months,
        settings: { commission: config.commission, tax: config.tax },
      });
    })
  );

  function ledgerEntries(data) {
    const entries = [];
    data.subs.forEach((row) => {
      const status = String(row.status || '').toLowerCase();
      if (['paid', 'provisioned', 'refunded'].includes(status) || row.provisioned) {
        entries.push({
          id: `sub_${row.id}`,
          refId: row.id,
          type: 'subscription',
          date: row.paidAt || row.createdAt || null,
          party: row.customerName || row.customerEmail || row.email || row.slug || '',
          description: `Subscription ${row.planName || row.planId || ''} ${row.slug || ''}`.trim(),
          gross: money(row.amount),
          fee: 0,
          net: money(row.amount),
          status: status || 'paid',
          currency: row.currency || 'INR',
        });
      }
      if (status === 'refunded') {
        entries.push({
          id: `sub_refund_${row.id}`,
          refId: row.id,
          type: 'refund',
          date: row.refundedAt || row.paidAt || row.createdAt || null,
          party: row.customerName || row.customerEmail || row.slug || '',
          description: `Subscription refund ${row.slug || ''}`.trim(),
          gross: 0,
          fee: 0,
          net: -money(row.refundAmount || row.amount),
          status: 'refunded',
          currency: row.currency || 'INR',
        });
      }
    });
    data.mkOrders
      .filter((row) => ['paid', 'processing', 'shipped', 'delivered', 'refunded'].includes(row.status))
      .forEach((row) => {
        entries.push({
          id: `mkt_${row.id}`,
          refId: row.id,
          type: 'marketplace_sale',
          date: row.paidAt || row.createdAt || null,
          party: row.vendorName || row.vendorId || '',
          description: `Marketplace order ${row.orderNumber || row.id}`,
          gross: money(row.total),
          fee: money(row.platformCommission),
          net: money(row.total),
          status: row.status,
          currency: row.currency || 'INR',
        });
        if (row.status === 'refunded') {
          entries.push({
            id: `mkt_refund_${row.id}`,
            refId: row.id,
            type: 'refund',
            date: row.refundedAt || row.createdAt || null,
            party: row.vendorName || row.vendorId || '',
            description: `Marketplace refund ${row.orderNumber || row.id}`,
            gross: 0,
            fee: 0,
            net: -money(row.refundAmount || row.total),
            status: 'refunded',
            currency: row.currency || 'INR',
          });
        }
      });
    data.partnerComms
      .filter((row) => row.status !== 'reversed')
      .forEach((row) => {
        entries.push({
          id: `pc_${row.id}`,
          refId: row.id,
          type: 'partner_commission',
          date: row.createdAt || null,
          party: row.partnerId || '',
          description: `Partner commission for ${row.tenantSlug || row.orderId || ''}`.trim(),
          gross: 0,
          fee: money(row.commissionAmount),
          // Accrual only: the cash leaves when the matching partner payout is
          // marked paid. Counting both here would expense the same money twice.
          net: 0,
          memo: true,
          status: row.status || 'pending',
          currency: 'INR',
        });
      });
    data.vendorPayoutRows
      .filter((row) => row.status === 'paid')
      .forEach((row) => {
        entries.push({
          id: `vp_${row.id}`,
          refId: row.id,
          type: 'vendor_payout',
          date: row.paidAt || row.requestedAt || null,
          party: row.vendorName || row.vendorId || '',
          description: `Vendor payout ${row.reference || ''}`.trim(),
          gross: 0,
          fee: 0,
          net: -money(row.amount),
          status: row.status,
          currency: 'INR',
        });
      });
    data.partnerPayoutRows
      .filter((row) => row.status === 'paid')
      .forEach((row) => {
        entries.push({
          id: `pp_${row.id}`,
          refId: row.id,
          type: 'partner_payout',
          date: row.paidAt || row.requestedAt || null,
          party: row.partnerId || '',
          description: 'Partner payout',
          gross: 0,
          fee: 0,
          net: -money(row.amount),
          status: row.status,
          currency: 'INR',
        });
      });
    return entries.sort((a, b) => dateValue(b.date) - dateValue(a.date));
  }

  function filterLedger(entries, query) {
    const type = clean(query.type, 40);
    const status = clean(query.status, 30);
    const search = lower(query.q);
    return entries
      .filter((entry) => !type || entry.type === type)
      .filter((entry) => !status || entry.status === status)
      .filter((entry) => {
        if (!search) return true;
        return [entry.id, entry.refId, entry.party, entry.description, entry.status]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(search);
      });
  }
  function ledgerTotals(entries) {
    return entries.reduce(
      (acc, entry) => {
        if (entry.net >= 0) acc.inflow = money(acc.inflow + entry.net);
        else acc.outflow = money(acc.outflow + Math.abs(entry.net));
        acc.net = money(acc.inflow - acc.outflow);
        return acc;
      },
      { inflow: 0, outflow: 0, net: 0 }
    );
  }

  router.get(
    '/super/finance/ledger',
    asyncHandler(async (req, res) => {
      const range = rangeFrom(req.query, 30);
      const data = await financeData(range);
      const entries = filterLedger(ledgerEntries(data), req.query);
      const page = paginate(entries, req.query, 50);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        entries: page.rows,
        pagination: page.pagination,
        totals: ledgerTotals(entries),
        range: { from: range.fromIso, to: range.toIso },
        types: ['subscription', 'marketplace_sale', 'partner_commission', 'refund', 'vendor_payout', 'partner_payout'],
      });
    })
  );

  router.get(
    '/super/finance/export',
    asyncHandler(async (req, res) => {
      const range = rangeFrom(req.query, 30);
      const data = await financeData(range);
      const entries = filterLedger(ledgerEntries(data), req.query);
      sendCsv(
        res,
        `finance-ledger-${range.fromIso}-to-${range.toIso}.csv`,
        ['Entry', 'Reference', 'Date', 'Type', 'Party', 'Description', 'Gross', 'Fee', 'Net', 'Status', 'Currency'],
        entries.map((entry) => [
          entry.id,
          entry.refId,
          String(entry.date || '').slice(0, 19),
          entry.type,
          entry.party,
          entry.description,
          entry.gross,
          entry.fee,
          entry.net,
          entry.status,
          entry.currency,
        ])
      );
    })
  );

  async function vendorPayoutRows() {
    const config = await platform.get(true);
    const holdDays = Math.max(0, Number(config.commission.vendor.holdDays) || 0);
    const [vendors, orders, payouts] = await Promise.all([
      baseStore.list(marketplaceModel.COLLECTIONS.vendors),
      baseStore.list(marketplaceModel.COLLECTIONS.orders),
      baseStore.list(marketplaceModel.COLLECTIONS.payouts),
    ]);
    const cutoff = Date.now() - holdDays * 86400000;
    return vendors.map((vendor) => {
      const mine = payouts.filter((row) => row.vendorId === vendor.id);
      const reserved = mine
        .filter((row) => ['requested', 'approved', 'paid'].includes(String(row.status || '')))
        .reduce((sum, row) => sum + money(row.amount), 0);
      const eligible = orders.filter(
        (order) =>
          order.vendorId === vendor.id &&
          order.status === 'delivered' &&
          dateValue(order.deliveredAt) <= cutoff
      );
      const earned = money(eligible.reduce((sum, order) => sum + money(order.vendorPayout), 0));
      const paid = money(
        mine.filter((row) => row.status === 'paid').reduce((sum, row) => sum + money(row.amount), 0)
      );
      const available = money(Math.max(0, earned - reserved));
      const lifetime = money(
        orders
          .filter((order) => order.vendorId === vendor.id && order.status !== 'refunded' && order.status !== 'cancelled')
          .reduce((sum, order) => sum + money(order.vendorPayout), 0)
      );
      return {
        id: vendor.id,
        name: vendor.businessName || vendor.id,
        email: vendor.email || '',
        status: vendor.status || 'pending',
        bank: vendor.bankSummary || null,
        earned,
        paid,
        reserved: money(reserved),
        available,
        lifetime,
        lastPayoutAt: mine
          .filter((row) => row.paidAt)
          .sort((a, b) => dateValue(b.paidAt) - dateValue(a.paidAt))[0]?.paidAt || null,
      };
    });
  }

  async function partnerPayoutRows() {
    const config = await platform.get(true);
    const [partners, commissions, payouts] = await Promise.all([
      baseStore.list(partnerModel.COLLECTIONS.partners),
      baseStore.list(partnerModel.COLLECTIONS.commissions),
      baseStore.list(partnerModel.COLLECTIONS.payouts),
    ]);
    const now = Date.now();
    return partners.map((partner) => {
      const mine = payouts.filter((row) => row.partnerId === partner.id);
      const live = commissions.filter(
        (row) => row.partnerId === partner.id && String(row.status || '') !== 'reversed'
      );
      const eligible = live.filter(
        (row) =>
          ['pending', 'approved'].includes(String(row.status || 'pending')) &&
          !row.payoutId &&
          dateValue(row.holdUntil) <= now
      );
      const held = live.filter(
        (row) =>
          ['pending', 'approved'].includes(String(row.status || 'pending')) &&
          !row.payoutId &&
          dateValue(row.holdUntil) > now
      );
      const paid = money(
        mine.filter((row) => row.status === 'paid').reduce((sum, row) => sum + money(row.amount), 0)
      );
      return {
        id: partner.id,
        name: partner.businessName || partner.contactName || partner.id,
        email: partner.email || '',
        status: partner.status || 'pending',
        referralCode: partner.referralCode || '',
        commissionType: partner.commissionType || 'percentage',
        account: partner.payoutAccountSummary || null,
        available: money(eligible.reduce((sum, row) => sum + money(row.commissionAmount), 0)),
        onHold: money(held.reduce((sum, row) => sum + money(row.commissionAmount), 0)),
        pendingPayouts: money(
          mine
            .filter((row) => ['requested', 'approved'].includes(String(row.status || '')))
            .reduce((sum, row) => sum + money(row.amount), 0)
        ),
        settled: money(
          live.filter((row) => row.status === 'settled').reduce((sum, row) => sum + money(row.commissionAmount), 0)
        ),
        paid,
        minimum: money(config.commission.partner.payoutMinAmount),
        commissionIds: eligible.map((row) => row.id),
        lastPayoutAt: mine
          .filter((row) => row.paidAt)
          .sort((a, b) => dateValue(b.paidAt) - dateValue(a.paidAt))[0]?.paidAt || null,
      };
    });
  }

  router.get(
    '/super/payouts/vendors',
    asyncHandler(async (req, res) => {
      const search = lower(req.query.q);
      const rows = (await vendorPayoutRows())
        .filter(
          (row) =>
            !search ||
            [row.name, row.email, row.id].filter(Boolean).join(' ').toLowerCase().includes(search)
        )
        .sort((a, b) => b.available - a.available);
      res.json({
        ok: true,
        vendors: rows,
        totals: {
          available: money(rows.reduce((sum, row) => sum + row.available, 0)),
          reserved: money(rows.reduce((sum, row) => sum + row.reserved, 0)),
          paid: money(rows.reduce((sum, row) => sum + row.paid, 0)),
        },
      });
    })
  );

  router.get(
    '/super/payouts/partners',
    asyncHandler(async (req, res) => {
      const search = lower(req.query.q);
      const rows = (await partnerPayoutRows())
        .filter(
          (row) =>
            !search ||
            [row.name, row.email, row.referralCode, row.id].filter(Boolean).join(' ').toLowerCase().includes(search)
        )
        .sort((a, b) => b.available - a.available);
      res.json({
        ok: true,
        partners: rows,
        totals: {
          available: money(rows.reduce((sum, row) => sum + row.available, 0)),
          onHold: money(rows.reduce((sum, row) => sum + row.onHold, 0)),
          paid: money(rows.reduce((sum, row) => sum + row.paid, 0)),
        },
      });
    })
  );

  async function payoutContext(kind) {
    if (kind === 'vendor') {
      const rows = await vendorPayoutRows();
      const vendors = await baseStore.list(marketplaceModel.COLLECTIONS.vendors);
      return {
        rows,
        people: new Map(vendors.map((vendor) => [vendor.id, vendor])),
        collection: marketplaceModel.COLLECTIONS.payouts,
        commissionCollection: null,
      };
    }
    if (kind === 'partner') {
      const rows = await partnerPayoutRows();
      const partners = await baseStore.list(partnerModel.COLLECTIONS.partners);
      return {
        rows,
        people: new Map(partners.map((partner) => [partner.id, partner])),
        collection: partnerModel.COLLECTIONS.payouts,
        commissionCollection: partnerModel.COLLECTIONS.commissions,
      };
    }
    return null;
  }

  router.post(
    '/super/payouts/initiate',
    asyncHandler(async (req, res) => {
      const body = req.body || {};
      const kind = clean(body.kind, 20).toLowerCase();
      const context = await payoutContext(kind);
      if (!context) throw new HttpError(400, 'Payout kind must be vendor or partner.');
      const payeeId = clean(body.payeeId || body.vendorId || body.partnerId, 120);
      const row = context.rows.find((candidate) => candidate.id === payeeId);
      if (!row) throw new HttpError(404, `No ${kind} found for this payout.`);
      const reference = clean(body.reference, 120);
      const note = clean(body.note, 300);
      const markPaid = body.markPaid !== false;
      if (kind === 'vendor') {
        if (!row.bank) throw new HttpError(409, 'Add the vendor bank/UPI details before paying out.');
        if (!['approved', 'active'].includes(row.status)) {
          throw new HttpError(409, 'Only approved vendors can be paid.');
        }
        const amount = money(body.amount || row.available);
        if (amount <= 0) throw new HttpError(400, 'Payout amount must be greater than zero.');
        if (amount > row.available) throw new HttpError(400, `Available balance is only ${money(row.available)}.`);
        if (markPaid && !reference) throw new HttpError(400, 'Add the bank/UPI transaction reference.');
        const now = nowIso();
        const payout = {
          vendorId: row.id,
          vendorName: row.name,
          amount,
          currency: 'INR',
          status: markPaid ? 'paid' : 'requested',
          method: 'manual',
          bankSummary: row.bank,
          reference,
          note,
          requestedAt: now,
          approvedAt: markPaid ? now : null,
          paidAt: markPaid ? now : null,
          initiatedBy: actorEmail(req),
          createdAt: now,
          updatedAt: now,
        };
        const id = `po_${crypto.randomBytes(6).toString('hex')}`;
        const saved = await baseStore.set(context.collection, id, payout);
        invalidate('finance:');
        invalidate('payouts:');
        await auditWrite(req, 'payout.initiate', kind, row.id, null, { ...payout, id }, { amount, reference });
        if (markPaid) {
          sendPayoutInitiated({ to: row.email, name: row.name, kind, amount, reference, note }).catch(() => {});
        }
        return res.status(201).json({ ok: true, payout: { ...saved, kind } });
      }
      const commissionIds = Array.isArray(body.commissionIds)
        ? body.commissionIds.map((id) => clean(id, 120)).filter(Boolean)
        : row.commissionIds;
      const commissions = await baseStore.list(context.commissionCollection);
      const selected = commissions.filter(
        (commission) =>
          commissionIds.includes(commission.id) &&
          commission.partnerId === row.id &&
          ['pending', 'approved'].includes(String(commission.status || 'pending')) &&
          !commission.payoutId
      );
      if (!selected.length) throw new HttpError(409, 'No settled commissions are ready for payout.');
      if (selected.length !== commissionIds.length) {
        throw new HttpError(409, 'Some commissions are no longer eligible. Refresh and retry.');
      }
      const amount = money(selected.reduce((sum, commission) => sum + money(commission.commissionAmount), 0));
      if (amount <= 0) throw new HttpError(400, 'Payout amount must be greater than zero.');
      if (markPaid && !reference) throw new HttpError(400, 'Add the bank/UPI transaction reference.');
      const now = nowIso();
      const id = `pp_${crypto.randomBytes(6).toString('hex')}`;
      const payout = {
        partnerId: row.id,
        partnerName: row.name,
        amount,
        currency: 'INR',
        commissionIds: selected.map((commission) => commission.id),
        status: markPaid ? 'paid' : 'requested',
        method: 'manual',
        accountSummary: row.account,
        reference,
        note,
        requestedAt: now,
        approvedAt: markPaid ? now : null,
        paidAt: markPaid ? now : null,
        initiatedBy: actorEmail(req),
        createdAt: now,
        updatedAt: now,
      };
      await baseStore.set(context.collection, id, payout);
      await Promise.all(
        selected.map((commission) =>
          baseStore
            .update(context.commissionCollection, commission.id, {
              payoutId: id,
              status: markPaid ? 'settled' : commission.status || 'pending',
              settledAt: markPaid ? now : commission.settledAt || null,
              updatedAt: now,
            })
            .catch(() => {})
        )
      );
      invalidate('finance:');
      invalidate('payouts:');
      await auditWrite(req, 'payout.initiate', kind, row.id, null, { ...payout, id }, { amount, reference });
      if (markPaid) {
        sendPayoutInitiated({ to: row.email, name: row.name, kind, amount, reference, note }).catch(() => {});
      }
      return res.status(201).json({ ok: true, payout: { ...payout, id, kind } });
    })
  );

  function payoutHistoryRow(payout, kind, people) {
    const payeeId = kind === 'vendor' ? payout.vendorId : payout.partnerId;
    const person = people.get(payeeId) || {};
    return {
      id: payout.id,
      kind,
      payeeId,
      payeeName:
        payout.vendorName ||
        payout.partnerName ||
        person.businessName ||
        person.contactName ||
        payeeId ||
        '',
      email: person.email || '',
      amount: money(payout.amount),
      currency: payout.currency || 'INR',
      status: payout.status || 'requested',
      method: payout.method || 'manual',
      reference: payout.reference || '',
      note: payout.note || '',
      initiatedBy: payout.initiatedBy || '',
      requestedAt: payout.requestedAt || payout.createdAt || null,
      paidAt: payout.paidAt || null,
      commissionCount: Array.isArray(payout.commissionIds) ? payout.commissionIds.length : 0,
    };
  }

  router.get(
    '/super/payouts/history',
    asyncHandler(async (req, res) => {
      const [vendorPayouts, partnerPayouts, vendors, partners] = await Promise.all([
        baseStore.list(marketplaceModel.COLLECTIONS.payouts),
        baseStore.list(partnerModel.COLLECTIONS.payouts),
        baseStore.list(marketplaceModel.COLLECTIONS.vendors),
        baseStore.list(partnerModel.COLLECTIONS.partners),
      ]);
      const people = new Map([
        ...vendors.map((vendor) => [vendor.id, vendor]),
        ...partners.map((partner) => [partner.id, partner]),
      ]);
      const kind = clean(req.query.kind, 20).toLowerCase();
      const status = clean(req.query.status, 20).toLowerCase();
      const search = lower(req.query.q);
      let rows = [
        ...vendorPayouts.map((row) => payoutHistoryRow(row, 'vendor', people)),
        ...partnerPayouts.map((row) => payoutHistoryRow(row, 'partner', people)),
      ];
      if (kind) rows = rows.filter((row) => row.kind === kind);
      if (status) rows = rows.filter((row) => row.status === status);
      if (search) {
        rows = rows.filter((row) =>
          [row.payeeName, row.email, row.reference, row.id, row.note]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .includes(search)
        );
      }
      rows.sort((a, b) => dateValue(b.requestedAt) - dateValue(a.requestedAt));
      const page = paginate(rows, req.query, 50);
      res.json({
        ok: true,
        payouts: page.rows,
        pagination: page.pagination,
        totals: {
          paid: money(rows.filter((row) => row.status === 'paid').reduce((sum, row) => sum + row.amount, 0)),
          pending: money(
            rows
              .filter((row) => ['requested', 'approved', 'initiated'].includes(row.status))
              .reduce((sum, row) => sum + row.amount, 0)
          ),
          count: rows.length,
        },
      });
    })
  );

  router.get(
    '/super/payouts/history/:kind/:id',
    asyncHandler(async (req, res) => {
      const kind = clean(req.params.kind, 20).toLowerCase();
      if (!['vendor', 'partner'].includes(kind)) throw new HttpError(400, 'Unknown payout kind.');
      const context = await payoutContext(kind);
      const payout = await baseStore.get(context.collection, clean(req.params.id, 120));
      if (!payout) throw new HttpError(404, 'Payout not found.');
      const detail = payoutHistoryRow(payout, kind, context.people);
      if (kind === 'partner' && context.commissionCollection) {
        const commissions = await baseStore.list(context.commissionCollection);
        detail.commissions = commissions
          .filter((row) => row.payoutId === payout.id)
          .map((row) => ({
            id: row.id,
            tenantSlug: row.tenantSlug || '',
            commissionAmount: money(row.commissionAmount),
            status: row.status || 'pending',
            createdAt: row.createdAt || null,
          }));
      }
      res.json({ ok: true, payout: detail });
    })
  );

  router.post(
    '/super/payouts/history/:kind/:id/paid',
    asyncHandler(async (req, res) => {
      const kind = clean(req.params.kind, 20).toLowerCase();
      if (!['vendor', 'partner'].includes(kind)) throw new HttpError(400, 'Unknown payout kind.');
      const context = await payoutContext(kind);
      const payout = await baseStore.get(context.collection, clean(req.params.id, 120));
      if (!payout) throw new HttpError(404, 'Payout not found.');
      if (payout.status === 'paid') return res.json({ ok: true, payout: payoutHistoryRow(payout, kind, context.people) });
      if (['rejected', 'failed'].includes(payout.status)) {
        throw new HttpError(409, 'This payout is closed and cannot be marked paid.');
      }
      const reference = clean(req.body && req.body.reference, 120);
      if (!reference) throw new HttpError(400, 'Add the bank/UPI transaction reference.');
      const now = nowIso();
      const updated = await baseStore.update(context.collection, payout.id, {
        status: 'paid',
        approvedAt: payout.approvedAt || now,
        paidAt: now,
        reference,
        note: clean(req.body && req.body.note, 300) || payout.note || '',
        updatedAt: now,
      });
      if (kind === 'partner' && context.commissionCollection && Array.isArray(payout.commissionIds)) {
        await Promise.all(
          payout.commissionIds.map((commissionId) =>
            baseStore
              .update(context.commissionCollection, commissionId, {
                status: 'settled',
                settledAt: now,
                updatedAt: now,
              })
              .catch(() => {})
          )
        );
      }
      invalidate('finance:');
      invalidate('payouts:');
      await auditWrite(req, 'payout.paid', kind, payout.id, payout, updated, { reference });
      const person = context.people.get(kind === 'vendor' ? payout.vendorId : payout.partnerId) || {};
      sendPayoutInitiated({
        to: person.email,
        name: payout.vendorName || payout.partnerName || person.businessName,
        kind,
        amount: payout.amount,
        reference,
        note: updated.note,
      }).catch(() => {});
      res.json({ ok: true, payout: payoutHistoryRow(updated, kind, context.people) });
    })
  );

  /* --------------------------------- coupons -------------------------------- */

  async function couponPlans() {
    const config = await platform.get(true);
    return (config.plans || []).map((plan) => ({ id: plan.id, name: plan.name }));
  }
  async function couponRows() {
    const [rows, plans] = await Promise.all([baseStore.list(coupons.COLLECTION), couponPlans()]);
    const names = new Map(plans.map((plan) => [plan.id, plan.name]));
    return rows
      .map((row) => ({
        ...coupons.view(row),
        planNames: (row.applicablePlans || []).map((id) => names.get(id) || id),
      }))
      .sort((a, b) => dateValue(b.createdAt) - dateValue(a.createdAt));
  }
  function assertCouponDates(input) {
    const pattern = /^\d{4}-\d{2}-\d{2}$/;
    if (input.validFrom && !pattern.test(input.validFrom)) {
      throw new HttpError(400, 'The start date must be a valid date.');
    }
    if (input.validUntil && !pattern.test(input.validUntil)) {
      throw new HttpError(400, 'The end date must be a valid date.');
    }
    if (input.validFrom && input.validUntil && input.validFrom > input.validUntil) {
      throw new HttpError(400, 'The end date must be after the start date.');
    }
  }
  async function assertCouponPlans(input) {
    if (!input.applicablePlans.length) return;
    const known = new Set((await couponPlans()).map((plan) => plan.id));
    const missing = input.applicablePlans.filter((id) => !known.has(id));
    if (missing.length) throw new HttpError(400, `Unknown plan: ${missing.join(', ')}.`);
  }
  async function assertCouponCodeFree(code, exceptId = '') {
    const wanted = coupons.normalizeCode(code);
    const rows = await baseStore.list(coupons.COLLECTION);
    if (rows.some((row) => row.id !== exceptId && coupons.normalizeCode(row.code) === wanted)) {
      throw new HttpError(409, 'A coupon with this code already exists.');
    }
  }

  router.get(
    '/super/coupons',
    asyncHandler(async (req, res) => {
      const status = clean(req.query.status, 20).toLowerCase();
      const search = lower(req.query.q);
      let rows = await couponRows();
      if (status) rows = rows.filter((row) => row.status === status);
      if (search) {
        rows = rows.filter((row) =>
          [row.code, ...(row.planNames || [])].filter(Boolean).join(' ').toLowerCase().includes(search)
        );
      }
      const page = paginate(rows, req.query, 50);
      res.json({
        ok: true,
        coupons: page.rows,
        pagination: page.pagination,
        plans: await couponPlans(),
        stats: {
          total: rows.length,
          active: rows.filter((row) => row.status === 'active').length,
          scheduled: rows.filter((row) => row.status === 'scheduled').length,
          expired: rows.filter((row) => row.status === 'expired').length,
          disabled: rows.filter((row) => row.status === 'disabled').length,
          redemptions: rows.reduce((sum, row) => sum + row.usedCount, 0),
        },
      });
    })
  );

  router.get(
    '/super/coupons/:id',
    asyncHandler(async (req, res) => {
      const row = await baseStore.get(coupons.COLLECTION, clean(req.params.id, 120));
      if (!row) throw new HttpError(404, 'Coupon not found.');
      const view = coupons.view(row);
      const plans = await couponPlans();
      const names = new Map(plans.map((plan) => [plan.id, plan.name]));
      res.json({
        ok: true,
        coupon: { ...view, planNames: view.applicablePlans.map((id) => names.get(id) || id) },
        plans,
      });
    })
  );

  router.post(
    '/super/coupons',
    asyncHandler(async (req, res) => {
      let input;
      try {
        input = coupons.normalizeInput(req.body);
      } catch (err) {
        throw new HttpError(err.status || 400, err.message);
      }
      if (!input.code || input.code.length < 3) {
        throw new HttpError(400, 'A coupon code needs at least three letters or numbers.');
      }
      assertCouponDates(input);
      await assertCouponPlans(input);
      await assertCouponCodeFree(input.code);
      const now = nowIso();
      const row = {
        ...input,
        usedCount: 0,
        createdAt: now,
        updatedAt: now,
        createdBy: actorEmail(req),
      };
      const id = `cp_${crypto.randomBytes(6).toString('hex')}`;
      const saved = await baseStore.set(coupons.COLLECTION, id, row);
      await auditWrite(req, 'coupon.create', 'coupon', id, null, { ...row, id });
      res.status(201).json({ ok: true, coupon: coupons.view(saved), message: 'Coupon created.' });
    })
  );

  router.put(
    '/super/coupons/:id',
    asyncHandler(async (req, res) => {
      const existing = await baseStore.get(coupons.COLLECTION, clean(req.params.id, 120));
      if (!existing) throw new HttpError(404, 'Coupon not found.');
      let input;
      try {
        input = coupons.normalizeInput(req.body, existing);
      } catch (err) {
        throw new HttpError(err.status || 400, err.message);
      }
      if (!input.code || input.code.length < 3) {
        throw new HttpError(400, 'A coupon code needs at least three letters or numbers.');
      }
      assertCouponDates(input);
      await assertCouponPlans(input);
      await assertCouponCodeFree(input.code, existing.id);
      if (input.maxUses !== null && input.maxUses < coupons.view(existing).usedCount) {
        throw new HttpError(400, 'The usage limit cannot be lower than the redemptions already made.');
      }
      const now = nowIso();
      const updated = await baseStore.update(coupons.COLLECTION, existing.id, {
        ...input,
        updatedAt: now,
        updatedBy: actorEmail(req),
      });
      await auditWrite(req, 'coupon.update', 'coupon', existing.id, coupons.view(existing), coupons.view(updated));
      res.json({ ok: true, coupon: coupons.view(updated), message: 'Coupon updated.' });
    })
  );

  router.post(
    '/super/coupons/:id/toggle',
    asyncHandler(async (req, res) => {
      const existing = await baseStore.get(coupons.COLLECTION, clean(req.params.id, 120));
      if (!existing) throw new HttpError(404, 'Coupon not found.');
      const requested = clean(req.body && req.body.status, 20).toLowerCase();
      const status = ['active', 'disabled'].includes(requested)
        ? requested
        : existing.status === 'disabled'
          ? 'active'
          : 'disabled';
      const updated = await baseStore.update(coupons.COLLECTION, existing.id, {
        status,
        updatedAt: nowIso(),
      });
      await auditWrite(req, 'coupon.toggle', 'coupon', existing.id, { status: existing.status }, { status });
      res.json({
        ok: true,
        coupon: coupons.view(updated),
        message: status === 'disabled' ? 'Coupon disabled.' : 'Coupon enabled.',
      });
    })
  );

  router.delete(
    '/super/coupons/:id',
    asyncHandler(async (req, res) => {
      const existing = await baseStore.get(coupons.COLLECTION, clean(req.params.id, 120));
      if (!existing) throw new HttpError(404, 'Coupon not found.');
      const usedCount = Math.max(0, asInt(existing.usedCount, 0));
      if (usedCount > 0) {
        const updated = await baseStore.update(coupons.COLLECTION, existing.id, {
          status: 'disabled',
          updatedAt: nowIso(),
        });
        await auditWrite(req, 'coupon.disable', 'coupon', existing.id, coupons.view(existing), coupons.view(updated), {
          reason: 'delete-with-redemptions',
        });
        return res.json({
          ok: true,
          deleted: false,
          coupon: coupons.view(updated),
          message: 'Coupon has redemptions, so it was disabled instead of deleted.',
        });
      }
      await baseStore.delete(coupons.COLLECTION, existing.id);
      await auditWrite(req, 'coupon.delete', 'coupon', existing.id, coupons.view(existing), null);
      res.json({ ok: true, deleted: true, message: 'Coupon deleted.' });
    })
  );

  router.post(
    '/super/coupons/preview',
    asyncHandler(async (req, res) => {
      const body = req.body || {};
      const amount = money(body.amount);
      if (!(amount > 0)) throw new HttpError(400, 'Enter an order amount to test the coupon.');
      const result = await coupons.quote(baseStore, {
        code: body.code,
        planId: clean(body.planId, 60),
        amount,
      });
      res.json({ ok: true, ...result });
    })
  );

  /* ------------------------------- audit viewer ----------------------------- */

  const AUDIT_COLLECTION = (audit && audit.COLLECTION) || 'auditLogs';

  async function auditRows(query) {
    const rows = await baseStore.list(AUDIT_COLLECTION);
    const action = lower(query.action);
    const actor = lower(query.actor);
    const targetType = lower(query.targetType);
    const targetId = lower(query.targetId);
    const search = lower(query.q);
    const from = dateValue(query.from);
    const to = dateValue(query.to);
    return rows
      .filter((row) => !action || String(row.action || '').toLowerCase().includes(action))
      .filter((row) => !actor || String(row.actor || '').toLowerCase().includes(actor))
      .filter((row) => !targetType || String(row.targetType || '').toLowerCase() === targetType)
      .filter((row) => !targetId || String(row.targetId || '').toLowerCase() === targetId)
      .filter((row) => !from || dateValue(row.at) >= from)
      .filter((row) => !to || dateValue(row.at) <= to + 86399999)
      .filter((row) => {
        if (!search) return true;
        return [row.action, row.actor, row.targetType, row.targetId, JSON.stringify(row.metadata || {})]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(search);
      })
      .sort((a, b) => dateValue(b.at) - dateValue(a.at));
  }

  router.get(
    '/super/audit-logs',
    asyncHandler(async (req, res) => {
      const rows = await auditRows(req.query);
      const page = paginate(rows, req.query, 50);
      const actions = new Map();
      const actors = new Map();
      for (const row of rows) {
        actions.set(row.action, (actions.get(row.action) || 0) + 1);
        actors.set(row.actor, (actors.get(row.actor) || 0) + 1);
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        logs: page.rows,
        pagination: page.pagination,
        stats: {
          total: rows.length,
          topActions: [...actions.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8)
            .map(([action, count]) => ({ action, count })),
          topActors: [...actors.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8)
            .map(([actor, count]) => ({ actor, count })),
        },
      });
    })
  );

  router.get(
    '/super/audit-logs/export',
    asyncHandler(async (req, res) => {
      const rows = await auditRows(req.query);
      sendCsv(
        res,
        `audit-logs-${nowIso().slice(0, 10)}.csv`,
        ['Id', 'At', 'Action', 'Actor', 'Role', 'Target Type', 'Target Id', 'IP', 'Metadata', 'Before', 'After'],
        rows.map((row) => [
          row.id,
          String(row.at || '').slice(0, 19),
          row.action,
          row.actor,
          row.actorRole,
          row.targetType,
          row.targetId,
          row.ip,
          JSON.stringify(row.metadata || {}),
          JSON.stringify(row.before || null),
          JSON.stringify(row.after || null),
        ])
      );
    })
  );

  router.get(
    '/super/audit-logs/:id',
    asyncHandler(async (req, res) => {
      const row = await baseStore.get(AUDIT_COLLECTION, clean(req.params.id, 160));
      if (!row) throw new HttpError(404, 'Audit entry not found.');
      res.json({ ok: true, log: row });
    })
  );

  // Mounted at /api *after* server.js has installed the /api/super RBAC gate, so
  // every /super/* path below is authenticated but the helper itself adds no
  // second gate.
  app.use('/api', router);
  return router;
}

module.exports = registerCommercialRoutes;
