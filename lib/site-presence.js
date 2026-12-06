'use strict';

/**
 * Public site presence: Live, Maintenance and Upcoming.
 *
 * The public gate lives in lib/runtime-config.js. This module owns the shape of
 * config/maintenance, the draft/published comparison used by the Super Admin
 * studio, and the self-contained holding page template. Everything rendered
 * here is escaped: the editor accepts copy and colours, never raw HTML.
 */

const MODES = ['live', 'maintenance', 'upcoming'];
const PAGE_KINDS = ['maintenance', 'upcoming'];
const MODE_LABELS = {
  live: 'Live',
  maintenance: 'Maintenance',
  upcoming: 'Coming soon',
};
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const SAFE_HREF_RE = /^(https?:\/\/|\/|mailto:|tel:)/i;

const clean = (value, max = 2000) =>
  String(value === undefined || value === null ? '' : value)
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, max);

const cleanMultiline = (value, max = 4000) =>
  String(value === undefined || value === null ? '' : value)
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);

const bool = (value, fallback = false) => {
  if (value === undefined || value === null || value === '') return fallback;
  if (value === true || value === 1 || value === '1') return true;
  if (value === false || value === 0 || value === '0') return false;
  return ['true', 'yes', 'on', '1'].includes(String(value).toLowerCase());
};

const nowIso = () => new Date().toISOString();

function isoOrEmpty(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

function safeHref(value, fallback = '') {
  const href = clean(value, 500);
  if (!href || href.startsWith('//')) return fallback;
  return SAFE_HREF_RE.test(href) ? href : fallback;
}

function safeColor(value, fallback) {
  const color = clean(value, 7);
  return HEX_COLOR_RE.test(color) ? color : fallback;
}

const DEFAULT_PAGES = {
  maintenance: {
    eyebrow: 'Tiny timeout',
    badge: 'Back very soon',
    title: 'We are fluffing the balloons',
    highlight: 'fluffing the balloons',
    message:
      'A quick sprinkle of maintenance is happening behind the scenes. The party will be back before the confetti settles.',
    countdownAt: '',
    countdownLabel: 'Back in',
    primaryCtaLabel: 'Try again',
    primaryCtaHref: '/',
    secondaryCtaLabel: 'Say hello',
    secondaryCtaHref: 'mailto:hello@littlemunchkins.in',
    footerNote: 'Thanks for your patience. Something lovely is being polished just for you.',
    accent: '#ff5c93',
    showCountdown: false,
    showConfetti: true,
    showBalloons: true,
    showSparkles: true,
    progressLabel: 'Sprinkles being added',
  },
  upcoming: {
    eyebrow: 'Something amazing is cooking',
    badge: 'Coming soon',
    title: 'The most delightful birthday HQ is almost ready',
    highlight: 'almost ready',
    message:
      'We are mixing confetti, sprinkles and a little bit of code behind the scenes. Something wonderful is about to pop.',
    countdownAt: '',
    countdownLabel: 'Launching in',
    primaryCtaLabel: 'Get a launch reminder',
    primaryCtaHref: 'mailto:hello@littlemunchkins.in?subject=Tell%20me%20when%20Little%20Munchkins%20launches',
    secondaryCtaLabel: 'Peek at our story',
    secondaryCtaHref: '/contact',
    footerNote: 'Made with love, late nights and an unreasonable amount of glitter.',
    accent: '#7a5af8',
    showCountdown: true,
    showConfetti: true,
    showBalloons: true,
    showSparkles: true,
    progressLabel: 'Magic level',
  },
};

const DEFAULT_SUPPORT = {
  enabled: false,
  label: 'Buy me a coffee',
  url: '',
  emoji: '☕',
  note: 'Support the late-night confetti engineering.',
  showInSuperAdmin: true,
  showOnHoldingPage: false,
};

function pickText(doc, fallback, key, max, { multiline = false, base = '' } = {}) {
  const read = (row) => {
    if (!row || !Object.prototype.hasOwnProperty.call(row, key)) return undefined;
    return multiline ? cleanMultiline(row[key], max) : clean(row[key], max);
  };
  const own = read(doc);
  if (own !== undefined) return own;
  const inherited = read(fallback);
  if (inherited !== undefined) return inherited;
  return base;
}

function normalizePage(kind, raw, fallback = {}) {
  const key = PAGE_KINDS.includes(kind) ? kind : 'maintenance';
  const base = DEFAULT_PAGES[key];
  const doc = raw && typeof raw === 'object' ? raw : {};
  const inherited = fallback && typeof fallback === 'object' ? fallback : {};
  return {
    eyebrow: pickText(doc, inherited, 'eyebrow', 100, { base: base.eyebrow }),
    badge: pickText(doc, inherited, 'badge', 60, { base: base.badge }),
    title: pickText(doc, inherited, 'title', 140, { base: base.title }) || base.title,
    highlight: pickText(doc, inherited, 'highlight', 80, { base: base.highlight }),
    message:
      pickText(doc, inherited, 'message', 1200, { multiline: true, base: base.message }) ||
      base.message,
    countdownAt: isoOrEmpty(pickText(doc, inherited, 'countdownAt', 40, { base: base.countdownAt })),
    countdownLabel: pickText(doc, inherited, 'countdownLabel', 60, { base: base.countdownLabel }),
    primaryCtaLabel: pickText(doc, inherited, 'primaryCtaLabel', 60, { base: base.primaryCtaLabel }),
    primaryCtaHref: safeHref(
      pickText(doc, inherited, 'primaryCtaHref', 500, { base: base.primaryCtaHref }),
      base.primaryCtaHref
    ),
    secondaryCtaLabel: pickText(doc, inherited, 'secondaryCtaLabel', 60, {
      base: base.secondaryCtaLabel,
    }),
    secondaryCtaHref: safeHref(
      pickText(doc, inherited, 'secondaryCtaHref', 500, { base: base.secondaryCtaHref }),
      base.secondaryCtaHref
    ),
    footerNote: pickText(doc, inherited, 'footerNote', 240, {
      multiline: true,
      base: base.footerNote,
    }),
    accent: safeColor(pickText(doc, inherited, 'accent', 7, { base: base.accent }), base.accent),
    showCountdown: bool(
      pickText(doc, inherited, 'showCountdown', 10, { base: String(base.showCountdown) }),
      base.showCountdown
    ),
    showConfetti: bool(
      pickText(doc, inherited, 'showConfetti', 10, { base: String(base.showConfetti) }),
      base.showConfetti
    ),
    showBalloons: bool(
      pickText(doc, inherited, 'showBalloons', 10, { base: String(base.showBalloons) }),
      base.showBalloons
    ),
    showSparkles: bool(
      pickText(doc, inherited, 'showSparkles', 10, { base: String(base.showSparkles) }),
      base.showSparkles
    ),
    progressLabel: pickText(doc, inherited, 'progressLabel', 80, { base: base.progressLabel }),
  };
}

function normalizeSupport(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const url = safeHref(doc.url, '');
  return {
    enabled: bool(doc.enabled, DEFAULT_SUPPORT.enabled) && Boolean(url),
    label: clean(doc.label, 50) || DEFAULT_SUPPORT.label,
    url,
    emoji: clean(doc.emoji, 8) || DEFAULT_SUPPORT.emoji,
    note: cleanMultiline(doc.note, 180) || DEFAULT_SUPPORT.note,
    showInSuperAdmin: bool(doc.showInSuperAdmin, DEFAULT_SUPPORT.showInSuperAdmin),
    showOnHoldingPage: bool(doc.showOnHoldingPage, DEFAULT_SUPPORT.showOnHoldingPage),
  };
}

function normalizePresence(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const declaredMode = clean(doc.mode, 20).toLowerCase();
  const mode = MODES.includes(declaredMode)
    ? declaredMode
    : bool(doc.enabled, false)
      ? 'maintenance'
      : 'live';
  const sourcePages = doc.pages && typeof doc.pages === 'object' ? doc.pages : {};
  const maintenanceSource =
    sourcePages.maintenance && typeof sourcePages.maintenance === 'object'
      ? { ...sourcePages.maintenance }
      : {};
  // Older documents stored only a visitor `message`; fold that into the
  // maintenance page so no existing deployment loses its copy.
  if (!maintenanceSource.message && doc.message) maintenanceSource.message = doc.message;
  const pages = {
    maintenance: normalizePage('maintenance', maintenanceSource),
    upcoming: normalizePage('upcoming', sourcePages.upcoming),
  };
  const sourceDrafts = doc.drafts && typeof doc.drafts === 'object' ? doc.drafts : {};
  const drafts = {};
  for (const kind of PAGE_KINDS) {
    const draft = sourceDrafts[kind];
    drafts[kind] =
      draft && typeof draft === 'object' ? normalizePage(kind, draft, pages[kind]) : null;
  }
  const startsAt = mode === 'live' ? null : doc.startsAt || doc.updatedAt || nowIso();
  return {
    version: 2,
    mode,
    modeLabel: MODE_LABELS[mode],
    enabled: mode !== 'live',
    allowAdminIps: doc.allowAdminIps !== false,
    startsAt,
    pages,
    drafts,
    hasDraft: Object.fromEntries(PAGE_KINDS.map((kind) => [kind, Boolean(drafts[kind])])),
    draftUpdatedAt: doc.draftUpdatedAt || null,
    draftUpdatedBy: clean(doc.draftUpdatedBy, 160),
    publishedAt: doc.publishedAt || null,
    publishedBy: clean(doc.publishedBy, 160),
    support: normalizeSupport(doc.support),
    // Kept for the pre-studio API/health consumers and old maintenance tests.
    message: pages.maintenance.message,
    updatedAt: doc.updatedAt || null,
    updatedBy: clean(doc.updatedBy, 160),
  };
}

function pageFor(presence, kind, { draft = false } = {}) {
  const model = normalizePresence(presence);
  const key = PAGE_KINDS.includes(kind) ? kind : model.mode === 'upcoming' ? 'upcoming' : 'maintenance';
  return {
    kind: key,
    page: (draft && model.drafts[key]) || model.pages[key],
    isDraft: Boolean(draft && model.drafts[key]),
    presence: model,
  };
}

function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function titleMarkup(title, highlight) {
  const full = clean(title, 140);
  const focus = clean(highlight, 80);
  if (!focus) return escapeHtml(full);
  const index = full.toLowerCase().indexOf(focus.toLowerCase());
  if (index < 0) return escapeHtml(full);
  return [
    escapeHtml(full.slice(0, index)),
    `<span class="shine">${escapeHtml(full.slice(index, index + focus.length))}</span>`,
    escapeHtml(full.slice(index + focus.length)),
  ].join('');
}

function countdownMarkup(page) {
  if (!page.showCountdown) return '';
  return `<div class="countdown" data-countdown="${escapeHtml(page.countdownAt)}"
      data-soon="${escapeHtml(page.countdownLabel)}: soon" data-live="It is party time!">
      <div class="countdown-head">${escapeHtml(page.countdownLabel)}</div>
      <div class="countdown-grid">
        <span><strong data-days>00</strong><small>days</small></span>
        <span><strong data-hours>00</strong><small>hours</small></span>
        <span><strong data-minutes>00</strong><small>mins</small></span>
        <span><strong data-seconds>00</strong><small>secs</small></span>
      </div>
    </div>`;
}

function actionsMarkup(page) {
  const rows = [];
  if (page.primaryCtaLabel && page.primaryCtaHref) {
    rows.push(
      `<a class="button primary" href="${escapeHtml(page.primaryCtaHref)}">${escapeHtml(
        page.primaryCtaLabel
      )}</a>`
    );
  }
  if (page.secondaryCtaLabel && page.secondaryCtaHref) {
    rows.push(
      `<a class="button ghost" href="${escapeHtml(page.secondaryCtaHref)}">${escapeHtml(
        page.secondaryCtaLabel
      )}</a>`
    );
  }
  if (page.showConfetti) {
    rows.push('<button class="button ghost" type="button" data-confetti>Pop the confetti 🎉</button>');
  }
  return rows.length ? `<div class="actions">${rows.join('')}</div>` : '';
}

function supportMarkup(presence) {
  const link = presence.support;
  if (!link.enabled || !link.showOnHoldingPage || !link.url) return '';
  return `<a class="coffee" href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer">
      <span aria-hidden="true">${escapeHtml(link.emoji)}</span>
      <span><strong>${escapeHtml(link.label)}</strong><small>${escapeHtml(link.note)}</small></span>
    </a>`;
}

function holdingCss(accent) {
  return `
@font-face{font-family:'Fredoka';src:url('/fonts/fredoka-latin.woff2') format('woff2');font-weight:300 700;font-display:swap}
@font-face{font-family:'Nunito';src:url('/fonts/nunito-latin.woff2') format('woff2');font-weight:200 1000;font-display:swap}
:root{--accent:${accent};--accent-soft:${accent}33;--ink:#fff;--muted:#d7cce8;--panel:rgba(31,20,53,.82)}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%;background:#1a102d;color:var(--ink);font-family:'Nunito',system-ui,sans-serif}
body{min-height:100vh;overflow-x:hidden;display:grid;place-items:center;padding:32px 18px;
  background:
    radial-gradient(700px 520px at 8% 8%,var(--accent-soft),transparent 66%),
    radial-gradient(800px 600px at 96% 92%,rgba(116,87,255,.35),transparent 65%),
    linear-gradient(145deg,#170d2a 0%,#24143f 48%,#351b4d 100%)}
a{color:inherit}
.aurora{position:fixed;inset:-20%;pointer-events:none;filter:blur(60px);opacity:.55;
  background:conic-gradient(from 90deg at 50% 50%,var(--accent),#7a5af8,#34d5c5,var(--accent));
  animation:spin 26s linear infinite}
.grain{position:fixed;inset:0;pointer-events:none;opacity:.14;background-image:radial-gradient(#fff 1px,transparent 1px);background-size:22px 22px}
.balloons{position:fixed;inset:0;pointer-events:none;overflow:hidden}
.balloon{position:absolute;bottom:-140px;width:58px;height:72px;border-radius:50% 50% 46% 46%;
  background:radial-gradient(circle at 32% 26%,#fff8,transparent 34%),linear-gradient(145deg,var(--accent),#7a5af8);
  box-shadow:inset -10px -12px 18px #0003;animation:float 13s linear infinite;animation-delay:var(--delay,0s);opacity:.72;cursor:pointer;pointer-events:auto}
.balloon::after{content:'';position:absolute;left:50%;top:100%;width:1px;height:90px;background:#fff5}
.balloon.popped{animation:pop .3s ease forwards!important}
.balloon:nth-child(2n){background:radial-gradient(circle at 32% 26%,#fff8,transparent 34%),linear-gradient(145deg,#ffd166,#ff5c93)}
.balloon:nth-child(3n){background:radial-gradient(circle at 32% 26%,#fff8,transparent 34%),linear-gradient(145deg,#78f0d0,#2bb3c0)}
.shell{position:relative;z-index:2;width:min(720px,100%)}
.ribbon{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:18px;
  padding:9px 14px;border:1px solid #ffffff24;border-radius:999px;background:#ffffff12;backdrop-filter:blur(12px);font-size:.76rem}
.ribbon a{color:#fff;font-weight:800;text-decoration:none}
.card{position:relative;overflow:hidden;border:1px solid #ffffff2b;border-radius:30px;padding:clamp(26px,5vw,54px);
  background:linear-gradient(155deg,rgba(255,255,255,.14),rgba(255,255,255,.04)),var(--panel);
  box-shadow:0 30px 90px #08010f66,inset 0 1px #ffffff38;backdrop-filter:blur(18px)}
.card::before{content:'';position:absolute;width:280px;height:280px;right:-90px;top:-110px;border-radius:50%;background:var(--accent);filter:blur(75px);opacity:.45}
.brand{display:inline-flex;align-items:center;gap:10px;font:600 1rem 'Fredoka',sans-serif;letter-spacing:.01em}
.brand-mark{width:40px;height:40px;display:grid;place-items:center;border-radius:13px;background:linear-gradient(145deg,var(--accent),#ff9d5c);box-shadow:0 10px 24px var(--accent-soft);font-size:20px}
.badge{display:inline-flex;align-items:center;gap:7px;margin-left:auto;padding:6px 11px;border-radius:999px;
  background:var(--accent-soft);border:1px solid #ffffff26;color:#fff;font-size:.68rem;font-weight:900;letter-spacing:.12em;text-transform:uppercase}
.dot{width:7px;height:7px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 4px var(--accent-soft);animation:pulse 1.8s ease infinite}
.topline{display:flex;align-items:center;gap:12px;margin-bottom:34px}
.eyebrow{margin:0 0 12px;color:var(--accent);font-size:.74rem;font-weight:900;letter-spacing:.18em;text-transform:uppercase}
h1{margin:0;max-width:13ch;font:600 clamp(2.2rem,7vw,4.6rem)/.98 'Fredoka',sans-serif;letter-spacing:-.035em;text-wrap:balance}
.shine{background:linear-gradient(100deg,#fff 8%,var(--accent) 32%,#ffe3a4 58%,#fff 84%);background-size:220% auto;
  -webkit-background-clip:text;background-clip:text;color:transparent;animation:shimmer 5s linear infinite}
.message{max-width:56ch;margin:22px 0 0;color:var(--muted);font-size:clamp(.98rem,2.5vw,1.12rem);line-height:1.72;white-space:pre-line}
.countdown{margin-top:28px;padding:16px 18px;border:1px solid #ffffff1f;border-radius:18px;background:#0f071e66}
.countdown-head{color:var(--muted);font-size:.68rem;font-weight:900;letter-spacing:.16em;text-transform:uppercase}
.countdown-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:10px}
.countdown-grid span{display:grid;gap:2px;text-align:center}
.countdown-grid strong{font:600 clamp(1.5rem,5vw,2.3rem) 'Fredoka',sans-serif}
.countdown-grid small{color:var(--muted);font-size:.62rem;font-weight:800;letter-spacing:.1em;text-transform:uppercase}
.countdown-soon{display:block;padding:8px 0 3px;font:600 1.2rem 'Fredoka',sans-serif}
.actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:30px}
.button{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:11px 20px;border-radius:999px;
  border:1px solid transparent;font:800 .9rem 'Nunito',sans-serif;text-decoration:none;transition:transform .18s,box-shadow .18s,background .18s}
.button:hover{transform:translateY(-2px);text-decoration:none}
.button.primary{background:var(--accent);color:#fff;box-shadow:0 12px 30px var(--accent-soft)}
.button.ghost{border-color:#ffffff2f;background:#ffffff0d;color:#fff}
.button.ghost:hover{background:#ffffff1a}
.coffee{display:inline-flex;align-items:center;gap:11px;margin-top:24px;padding:11px 14px;border-radius:15px;
  border:1px solid #ffffff1f;background:#0f071e66;text-decoration:none;max-width:100%}
.coffee>span:first-child{font-size:22px}
.coffee strong{display:block;font-size:.82rem}
.coffee small{display:block;color:var(--muted);font-size:.7rem;line-height:1.35}
.footer{display:flex;justify-content:space-between;align-items:center;gap:14px;margin-top:22px;padding:0 6px;color:#a99abd;font-size:.72rem}
.footer strong{color:#d9cfe7}
.progress{display:flex;align-items:center;gap:9px}
.progress-bar{width:88px;height:5px;border-radius:999px;background:#ffffff18;overflow:hidden}
.progress-bar::after{content:'';display:block;width:44%;height:100%;border-radius:inherit;background:var(--accent);animation:slide 2.4s ease-in-out infinite}
.preview{position:fixed;left:14px;bottom:14px;z-index:20;display:flex;align-items:center;gap:9px;padding:8px 12px;
  border-radius:999px;background:#fff;color:#2b2145;font-size:.72rem;font-weight:900;box-shadow:0 12px 30px #0006}
.preview span{width:8px;height:8px;border-radius:50%;background:var(--accent);animation:pulse 1.5s ease infinite}
.confetti-layer{position:fixed;inset:0;pointer-events:none;z-index:30;overflow:hidden}
.confetti-piece{position:fixed;left:var(--x);top:var(--y);width:8px;height:14px;border-radius:2px;background:var(--c);
  animation:burst 1.5s cubic-bezier(.1,.65,.35,1) forwards;animation-delay:var(--delay)}
.spark{position:fixed;z-index:1;width:4px;height:4px;border-radius:50%;background:#fff;opacity:.7;animation:twinkle 3s ease-in-out infinite}
@keyframes spin{to{transform:rotate(1turn)}}
@keyframes float{0%{transform:translate3d(0,0,0) rotate(-4deg)}50%{transform:translate3d(24px,-58vh,0) rotate(5deg)}100%{transform:translate3d(-14px,-125vh,0) rotate(-5deg)}}
@keyframes pulse{0%,100%{box-shadow:0 0 0 0 var(--accent-soft)}50%{box-shadow:0 0 0 7px transparent}}
@keyframes shimmer{to{background-position:220% center}}
@keyframes slide{0%,100%{transform:translateX(0)}50%{transform:translateX(120%)}}
@keyframes twinkle{0%,100%{opacity:.15;transform:scale(.7)}50%{opacity:.9;transform:scale(1.6)}}
@keyframes burst{to{transform:translate(var(--dx),var(--dy)) rotate(var(--rot));opacity:0}}
@keyframes pop{to{transform:scale(1.6);opacity:0}}
@keyframes rise{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:none}}
.card,.footer{animation:rise .7s ease both}
@media(max-width:560px){body{padding:14px}.card{border-radius:24px}.topline{align-items:flex-start;flex-wrap:wrap}.badge{margin-left:0}.actions .button{width:100%}.footer{flex-direction:column;align-items:flex-start}.countdown-grid{gap:2px}.preview{left:8px;bottom:8px}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.001ms!important;animation-iteration-count:1!important;scroll-behavior:auto!important}}
`;
}

function balloonsMarkup(page) {
  if (!page.showBalloons) return '';
  const rows = [
    [6, 0],
    [18, -3.2],
    [34, -6.5],
    [57, -1.6],
    [74, -8.1],
    [88, -4.4],
    [45, -10.2],
  ];
  return `<div class="balloons" aria-hidden="true">${rows
    .map(
      ([left, delay]) =>
        `<span class="balloon" style="left:${left}%;--delay:${delay}s"></span>`
    )
    .join('')}</div>`;
}

function sparklesMarkup(page) {
  if (!page.showSparkles) return '';
  const rows = [
    [9, 14],
    [16, 72],
    [28, 34],
    [43, 84],
    [63, 12],
    [72, 62],
    [84, 28],
    [91, 78],
    [52, 48],
  ];
  return rows
    .map(
      ([left, top], index) =>
        `<span class="spark" aria-hidden="true" style="left:${left}%;top:${top}%;animation-delay:${(
          index * 0.27
        ).toFixed(2)}s"></span>`
    )
    .join('');
}

function holdingJs(page) {
  if (!page.showConfetti && !page.showCountdown && !page.showBalloons) return '';
  return `<script>
(function () {
  'use strict';
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var layer = document.createElement('div');
  layer.className = 'confetti-layer';
  document.body.appendChild(layer);
  var colours = ['#ff5c93', '#ffd166', '#7a5af8', '#34d5c5', '#ffffff'];

  function burst(x, y, count) {
    if (!layer || reduce) return;
    for (var i = 0; i < count; i += 1) {
      var piece = document.createElement('i');
      piece.className = 'confetti-piece';
      piece.style.setProperty('--x', x + 'px');
      piece.style.setProperty('--y', y + 'px');
      piece.style.setProperty('--dx', Math.round((Math.random() - 0.5) * 460) + 'px');
      piece.style.setProperty('--dy', Math.round(220 + Math.random() * 420) + 'px');
      piece.style.setProperty('--rot', Math.round((Math.random() - 0.5) * 1080) + 'deg');
      piece.style.setProperty('--c', colours[i % colours.length]);
      piece.style.setProperty('--delay', (Math.random() * 0.25).toFixed(2) + 's');
      layer.appendChild(piece);
      window.setTimeout(function (node) { return function () { node.remove(); }; }(piece), 2000);
    }
  }

  document.querySelectorAll('[data-confetti]').forEach(function (button) {
    button.addEventListener('click', function () { burst(window.innerWidth / 2, window.innerHeight * 0.3, 80); });
  });
  window.setTimeout(function () {
    if (!reduce) burst(window.innerWidth / 2, window.innerHeight * 0.28, 65);
  }, 500);

  document.querySelectorAll('.balloon').forEach(function (balloon) {
    balloon.addEventListener('click', function () {
      var box = balloon.getBoundingClientRect();
      balloon.classList.add('popped');
      burst(box.left + box.width / 2, box.top + box.height / 2, 24);
    });
  });

  var counter = document.querySelector('[data-countdown]');
  if (counter) {
    var target = Date.parse(counter.getAttribute('data-countdown') || '');
    var pad = function (value) { return String(value).padStart(2, '0'); };
    if (!target || !Number.isFinite(target)) {
      var soon = document.createElement('span');
      soon.className = 'countdown-soon';
      soon.textContent = counter.getAttribute('data-soon') || 'Launching soon';
      counter.replaceChildren(soon);
    } else if (target <= Date.now()) {
      var live = document.createElement('span');
      live.className = 'countdown-soon';
      live.textContent = counter.getAttribute('data-live') || 'We are live!';
      counter.replaceChildren(live);
    } else {
      var days = counter.querySelector('[data-days]');
      var hours = counter.querySelector('[data-hours]');
      var minutes = counter.querySelector('[data-minutes]');
      var seconds = counter.querySelector('[data-seconds]');
      var tick = function () {
        var left = Math.max(0, target - Date.now());
        var total = Math.floor(left / 1000);
        if (days) days.textContent = pad(Math.floor(total / 86400));
        if (hours) hours.textContent = pad(Math.floor((total % 86400) / 3600));
        if (minutes) minutes.textContent = pad(Math.floor((total % 3600) / 60));
        if (seconds) seconds.textContent = pad(total % 60);
      };
      tick();
      window.setInterval(tick, 1000);
    }
  }
})();
</script>`;
}

function renderHoldingPage(presence, kind, { preview = false, draft = false } = {}) {
  const model = normalizePresence(presence);
  const view = pageFor(model, kind, { draft });
  const page = view.page;
  const statusLabel = page.badge || model.modeLabel;
  const previewLabel = preview
    ? view.isDraft
      ? 'Preview · draft saved, not published'
      : 'Preview · published template'
    : '';
  return `<!doctype html>

<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${escapeHtml(page.title)} · Little Munchkins</title>
  <style>${holdingCss(page.accent)}</style>
</head>
<body data-presence-mode="${escapeHtml(view.kind)}">
  <div class="aurora" aria-hidden="true"></div>
  <div class="grain" aria-hidden="true"></div>
  ${balloonsMarkup(page)}
  ${sparklesMarkup(page)}
  <main class="shell">
    ${
      preview
        ? `<div class="ribbon"><span>${escapeHtml(previewLabel)}</span><a href="/super/dashboard.html#maintenance">Back to studio</a></div>`
        : ''
    }
    <section class="card" aria-labelledby="holding-title">
      <div class="topline">
        <span class="brand"><span class="brand-mark" aria-hidden="true">🎂</span> Little Munchkins</span>
        <span class="badge"><span class="dot"></span>${escapeHtml(statusLabel)}</span>
      </div>
      <p class="eyebrow">${escapeHtml(page.eyebrow)}</p>
      <h1 id="holding-title">${titleMarkup(page.title, page.highlight)}</h1>
      <p class="message">${escapeHtml(page.message)}</p>
      ${countdownMarkup(page)}
      ${actionsMarkup(page)}
      ${supportMarkup(model)}
    </section>
    <div class="footer">
      <span class="progress"><span class="progress-bar" aria-hidden="true"></span><span>${escapeHtml(
        page.progressLabel
      )}</span></span>
      <span>${escapeHtml(page.footerNote)}</span>
    </div>
  </main>
  ${preview ? `<div class="preview"><span></span>${escapeHtml(previewLabel)}</div>` : ''}
  ${holdingJs(page)}
</body>
</html>`;
}

module.exports = {
  MODES,
  PAGE_KINDS,
  MODE_LABELS,
  DEFAULT_PAGES,
  DEFAULT_SUPPORT,
  normalizePresence,
  normalizePage,
  normalizeSupport,
  pageFor,
  renderHoldingPage,
};

