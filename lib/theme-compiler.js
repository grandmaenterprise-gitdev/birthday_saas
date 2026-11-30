'use strict';

/**
 * AI JSON theme -> CSS (Task 8E, extended by Theme 2.0).
 *
 * The compiler is the only place that turns an AI theme into CSS. It emits a
 * small, deterministic stylesheet that overrides the variables already used by
 * public/themes/*.css, so the invitation markup never changes.
 *
 * Theme 2.0 adds three extra layers on top of the colour/font variables:
 *   1. a full-page background image chosen from the bundled artwork (or a CSS
 *      pattern when no artwork matches the AI's scene description),
 *   2. floating emoji decorations rendered with body::before/::after,
 *   3. a small set of keyframes for the hero, balloons and buttons.
 *
 * Nothing from the AI is written into the CSS verbatim: queries are matched
 * against the artwork table and pattern builders, and animation names are
 * looked up in the keyframe tables below.
 */

const { normalizeTheme, FONT_ALLOWLIST, hexToRgb } = require('./ai-themes');

const clean = (value, max = 400) =>
  String(value === undefined || value === null ? '' : value).trim().slice(0, max);

function toHex({ r, g, b }) {
  const clamp = (value) => Math.max(0, Math.min(255, Math.round(value)));
  return `#${[r, g, b].map((value) => clamp(value).toString(16).padStart(2, '0')).join('')}`;
}

function mix(a, b, amount) {
  const left = hexToRgb(a);
  const right = hexToRgb(b);
  if (!left || !right) return a;
  const ratio = Math.max(0, Math.min(1, Number(amount) || 0));
  return toHex({
    r: left.r + (right.r - left.r) * ratio,
    g: left.g + (right.g - left.g) * ratio,
    b: left.b + (right.b - left.b) * ratio,
  });
}

function rgba(hex, alpha) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 'transparent';
  const value = Math.max(0, Math.min(1, Number(alpha) || 0));
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${value})`;
}

function fontStack(name) {
  return FONT_ALLOWLIST[name] || FONT_ALLOWLIST['Nunito'];
}

function fontImportUrl(theme) {
  const families = [...new Set([theme.fonts.heading, theme.fonts.body])]
    .map((name) => `family=${encodeURIComponent(name).replace(/%20/g, '+')}`)
    .join('&');
  return `https://fonts.googleapis.com/css2?${families}&display=swap`;
}


/* --------------------- background artwork + CSS patterns -------------------- */

/**
 * Bundled placeholder artwork. The AI only supplies words, so a prompt that
 * mentions a character we have artwork for maps to a local image. Everything
 * else falls back to a CSS pattern generated from the theme's own colours.
 * Add new images to public/assets/themes and one row here.
 */
const BACKGROUND_ASSETS = [
  { match: /bheem|dholakpur|chhota/i, url: '/assets/themes/chhota-bheem-bg.jpg' },
  { match: /doraemon|doremon/i, url: '/assets/themes/doraemon-bg.jpg' },
  {
    match: /\b(mermaid|mermaids|underwater|ocean|oceans|sea|seas|aquatic|coral|reef)\b/i,
    url: '/assets/themes/mermaid-bg.jpg',
  },
];

function hashText(text) {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) | 0;
  }
  return Math.abs(hash);
}

const PATTERN_BUILDERS = {
  dots: (colors) => ({
    image: `radial-gradient(circle at 50% 50%, ${rgba(colors.primary, 0.22)} 0 3px, transparent 3.5px)`,
    size: '26px 26px',
    repeat: 'repeat',
  }),
  stripes: (colors) => ({
    image: `repeating-linear-gradient(45deg, ${rgba(colors.primary, 0.16)} 0 10px, transparent 10px 22px)`,
    size: 'auto',
    repeat: 'repeat',
  }),
  checks: (colors) => ({
    image:
      `linear-gradient(90deg, ${rgba(colors.primary, 0.12)} 50%, transparent 50%), ` +
      `linear-gradient(0deg, ${rgba(colors.secondary, 0.12)} 50%, transparent 50%)`,
    size: '32px 32px, 32px 32px',
    repeat: 'repeat, repeat',
  }),
  waves: (colors) => ({
    image: `repeating-radial-gradient(ellipse at 50% 118%, transparent 0 34px, ${rgba(
      colors.primary,
      0.14
    )} 36px 39px)`,
    size: 'auto',
    repeat: 'repeat',
  }),
  leaves: (colors) => ({
    image:
      `radial-gradient(ellipse 7px 11px at 30% 30%, ${rgba(colors.secondary, 0.22)} 0 70%, transparent 72%), ` +
      `radial-gradient(ellipse 6px 9px at 78% 68%, ${rgba(colors.primary, 0.18)} 0 70%, transparent 72%)`,
    size: '46px 46px, 46px 46px',
    repeat: 'repeat, repeat',
  }),
  // Tiny speckles for night skies, glitter and confetti - deliberately sparse
  // and on three different tile sizes so the field never looks gridded.
  stars: (colors) => ({
    image:
      `radial-gradient(circle at 20% 20%, ${rgba(colors.primary, 0.45)} 0 2px, transparent 3px), ` +
      `radial-gradient(circle at 80% 12%, ${rgba(colors.secondary, 0.36)} 0 1.5px, transparent 2.5px), ` +
      `radial-gradient(circle at 64% 88%, ${rgba(colors.primary, 0.3)} 0 2px, transparent 3px)`,
    size: '120px 120px, 90px 90px, 160px 160px',
    repeat: 'repeat, repeat, repeat',
  }),
};

function patternKind(query) {
  const text = clean(query, 120).toLowerCase();
  if (/star|speckle|glitter|snow|confetti|sparkle|twinkle|firefl/.test(text)) return 'stars';
  if (/dot|polka|bubble|bandhani|rangoli/.test(text)) return 'dots';
  if (/stripe|line|zebra|diagonal|rainbow/.test(text)) return 'stripes';
  if (/check|grid|plaid|gingham|square|tile/.test(text)) return 'checks';
  if (/wave|water|ocean|sea|ripple|river/.test(text)) return 'waves';
  if (/leaf|leaves|nature|forest|garden|village|plant|flower/.test(text)) return 'leaves';
  // Unknown descriptions still produce something deterministic and on-palette.
  return ['dots', 'stripes', 'checks', 'waves', 'leaves'][hashText(text) % 5];
}

/** Public helper: a repeating CSS pattern for a free-text description. */
function patternForQuery(query, colors = {}) {
  const palette = {
    primary: colors.primary || '#e9407b',
    secondary: colors.secondary || '#7a5af8',
  };
  return PATTERN_BUILDERS[patternKind(query)](palette);
}

/** Returns the bundled image URL for a theme, or '' when no artwork matches. */
function resolveBackgroundImage(theme) {
  const scene = clean(theme && theme.backgrounds && theme.backgrounds.mainImageQuery, 120);
  // Older themes predate `backgrounds`; their name still carries the character
  // ("Doraemon Blue Birthday"), so fall back to it before giving up on artwork.
  const query = scene || clean(theme && theme.name, 80);
  if (!query) return '';
  const hit = BACKGROUND_ASSETS.find((row) => row.match.test(query));
  return hit ? hit.url : '';
}

/**
 * A pattern is always drawn when patternQuery is set. When there is no artwork
 * for mainImageQuery we also turn that scene description into a pattern, so a
 * "chhota bheem village" prompt still gets a decorated page.
 */
function resolvePattern(theme) {
  if (!theme || !theme.backgrounds) return null;
  const image = resolveBackgroundImage(theme);
  const query = theme.backgrounds.patternQuery || (image ? '' : theme.backgrounds.mainImageQuery);
  if (!query) return null;
  return patternForQuery(query, theme.colors);
}

/* ------------------------------- decorations ------------------------------- */

const DECORATIONS = {
  balloons: (primary) => [
    `radial-gradient(ellipse 14px 20px at 12% 22%, ${rgba(primary, 0.28)} 0 70%, transparent 72%)`,
    `radial-gradient(ellipse 12px 18px at 88% 30%, ${rgba(primary, 0.22)} 0 70%, transparent 72%)`,
  ],
  bubbles: (primary) => [
    `radial-gradient(circle at 14% 18%, ${rgba(primary, 0.26)} 0 10px, transparent 11px)`,
    `radial-gradient(circle at 82% 28%, ${rgba(primary, 0.18)} 0 16px, transparent 17px)`,
    `radial-gradient(circle at 68% 82%, ${rgba(primary, 0.14)} 0 7px, transparent 8px)`,
  ],
  clouds: (primary) => [
    `radial-gradient(ellipse 26rem 9rem at 15% 12%, ${rgba(primary, 0.14)}, transparent 70%)`,
    `radial-gradient(ellipse 22rem 8rem at 90% 20%, ${rgba(primary, 0.12)}, transparent 70%)`,
  ],
  confetti: (primary) => [
    `radial-gradient(circle at 18% 24%, ${rgba(primary, 0.5)} 0 2px, transparent 3px)`,
    `radial-gradient(circle at 72% 16%, ${rgba(primary, 0.4)} 0 2px, transparent 3px)`,
    `radial-gradient(circle at 88% 64%, ${rgba(primary, 0.35)} 0 2px, transparent 3px)`,
  ],
  flowers: (primary) => [
    `radial-gradient(circle at 10% 84%, ${rgba(primary, 0.22)} 0 12px, transparent 13px)`,
    `radial-gradient(circle at 92% 76%, ${rgba(primary, 0.18)} 0 9px, transparent 10px)`,
  ],
  hearts: (primary) => [
    `radial-gradient(circle at 16% 26%, ${rgba(primary, 0.24)} 0 8px, transparent 9px)`,
    `radial-gradient(circle at 84% 18%, ${rgba(primary, 0.2)} 0 6px, transparent 7px)`,
  ],
  leaves: (primary) => [
    `radial-gradient(ellipse 12px 22px at 8% 30%, ${rgba(primary, 0.2)} 0 70%, transparent 72%)`,
    `radial-gradient(ellipse 10px 18px at 93% 72%, ${rgba(primary, 0.16)} 0 70%, transparent 72%)`,
  ],
  rainbow: (primary) => [
    `linear-gradient(135deg, ${rgba(primary, 0.16)}, transparent 46%)`,
    `linear-gradient(315deg, ${rgba(primary, 0.12)}, transparent 52%)`,
  ],
  snowflakes: (primary) => [
    `radial-gradient(circle at 22% 18%, ${rgba(primary, 0.3)} 0 1.5px, transparent 2.5px)`,
    `radial-gradient(circle at 78% 44%, ${rgba(primary, 0.24)} 0 1.5px, transparent 2.5px)`,
  ],
  sparkles: (primary) => [
    `radial-gradient(circle at 20% 20%, ${rgba(primary, 0.45)} 0 2px, transparent 3px)`,
    `radial-gradient(circle at 80% 12%, ${rgba(primary, 0.36)} 0 1.5px, transparent 2.5px)`,
    `radial-gradient(circle at 64% 88%, ${rgba(primary, 0.3)} 0 2px, transparent 3px)`,
  ],
  stars: (primary) => [
    `radial-gradient(circle at 12% 16%, ${rgba(primary, 0.4)} 0 2px, transparent 3px)`,
    `radial-gradient(circle at 86% 22%, ${rgba(primary, 0.32)} 0 1.5px, transparent 2.5px)`,
    `radial-gradient(circle at 46% 92%, ${rgba(primary, 0.28)} 0 2px, transparent 3px)`,
  ],
  waves: (primary) => [
    `repeating-radial-gradient(ellipse at 50% 120%, transparent 0 38px, ${rgba(primary, 0.12)} 40px 42px)`,
  ],
};

/** Emoji used for the floating body::before/::after decorations. */
const DECORATION_EMOJI = {
  balloons: '🎈',
  bubbles: '🫧',
  clouds: '☁️',
  confetti: '🎊',
  flowers: '🌸',
  hearts: '💗',
  leaves: '🍃',
  rainbow: '🌈',
  snowflakes: '❄️',
  sparkles: '✨',
  stars: '⭐',
  waves: '🌊',
};

function decorationLayers(theme) {
  return (theme.decorations || [])
    .map((token) => (DECORATIONS[token] ? DECORATIONS[token](theme.colors.primary) : []))
    .reduce((all, row) => all.concat(row), [])
    .slice(0, 8);
}

function decorationPseudoElements(theme) {
  const tokens = (theme.decorations || []).filter((token) => DECORATION_EMOJI[token]).slice(0, 2);
  const animation = (theme.animations && theme.animations.decorations) || 'float';
  return tokens
    .map((token, index) => {
      const first = index === 0;
      const selector = first ? 'body::before' : 'body::after';
      const top = first ? 'top: 11%;' : 'bottom: 9%;';
      const side = first ? 'left: 3%;' : 'right: 4%;';
      const size = first ? 'font-size: 2.6rem;' : 'font-size: 2.1rem;';
      const delay = first ? 'animation-delay: 0s;' : 'animation-delay: 1.6s;';
      return `${selector} {
  content: '${DECORATION_EMOJI[token]}';
  position: fixed;
  ${top}
  ${side}
  z-index: 0;
  ${size}
  line-height: 1;
  opacity: 0.55;
  pointer-events: none;
  filter: drop-shadow(0 8px 12px ${rgba(theme.colors.text, 0.18)});
  animation-name: theme-deco-${animation};
  animation-duration: 9s;
  animation-timing-function: ease-in-out;
  animation-iteration-count: infinite;
  ${delay}
}`;
    })
    .join('\n\n');
}

/* -------------------------------- animations ------------------------------- */

const HERO_KEYFRAMES = {
  'bounce-in': {
    name: 'theme-hero-bounce',
    duration: '0.9s',
    easing: 'cubic-bezier(0.22, 1.2, 0.36, 1)',
    frames: `0% { opacity: 0; transform: translateY(38px) scale(0.96); }
  55% { opacity: 1; transform: translateY(-10px) scale(1.02); }
  78% { transform: translateY(4px) scale(0.995); }
  100% { opacity: 1; transform: translateY(0) scale(1); }`,
  },
  'fade-in': {
    name: 'theme-hero-fade',
    duration: '1.1s',
    easing: 'ease-out',
    frames: `0% { opacity: 0; }
  100% { opacity: 1; }`,
  },
  'slide-up': {
    name: 'theme-hero-slide',
    duration: '0.85s',
    easing: 'cubic-bezier(0.22, 0.85, 0.3, 1)',
    frames: `0% { opacity: 0; transform: translateY(48px); }
  100% { opacity: 1; transform: translateY(0); }`,
  },
};

const DECORATION_KEYFRAMES = {
  float: {
    name: 'theme-deco-float',
    frames: `0%, 100% { transform: translateY(0) rotate(-2deg); }
  50% { transform: translateY(-16px) rotate(2deg); }`,
  },
  pulse: {
    name: 'theme-deco-pulse',
    frames: `0%, 100% { transform: scale(1); opacity: 0.55; }
  50% { transform: scale(1.14); opacity: 0.9; }`,
  },
  spin: {
    name: 'theme-deco-spin',
    frames: `0% { transform: rotate(0deg); }
  100% { transform: rotate(360deg); }`,
  },
};

const BUTTON_KEYFRAMES = {
  bounce: {
    name: 'theme-btn-bounce',
    frames: `0% { transform: translateY(0) scale(1); }
  40% { transform: translateY(-4px) scale(1.06); }
  70% { transform: translateY(0) scale(0.98); }
  100% { transform: translateY(0) scale(1); }`,
  },
  shine: {
    name: 'theme-btn-shine',
    frames: `0% { filter: brightness(1); }
  45% { filter: brightness(1.22); }
  100% { filter: brightness(1); }`,
  },
};

const BUTTON_HOVER_RULES = {
  grow: `.btn:hover,
.btn:focus-visible {
  transform: translateY(-2px) scale(1.05);
}`,
  bounce: `.btn:hover,
.btn:focus-visible {
  animation: theme-btn-bounce 0.6s cubic-bezier(0.3, 1.4, 0.5, 1);
}`,
  shine: `.btn:hover,
.btn:focus-visible {
  animation: theme-btn-shine 0.9s ease;
}`,
};

function animationCss(theme) {
  const choices = theme.animations || {};
  const hero = HERO_KEYFRAMES[choices.heroEntrance] || HERO_KEYFRAMES['fade-in'];
  const decoration = DECORATION_KEYFRAMES[choices.decorations] || DECORATION_KEYFRAMES.float;
  const buttonHover = BUTTON_KEYFRAMES[choices.buttonHover] ? choices.buttonHover : 'grow';

  const blocks = [
    `/* Layout vibe: hero entrance, decoration and button-hover motion. */
@keyframes ${hero.name} {
  ${hero.frames}
}

@keyframes ${decoration.name} {
  ${decoration.frames}
}

.hero {
  animation: ${hero.name} ${hero.duration} ${hero.easing} both;
}

.balloon {
  animation-name: ${decoration.name};
  animation-duration: 6s;
  animation-timing-function: ease-in-out;
  animation-iteration-count: infinite;
}

body::before,
body::after {
  animation-name: ${decoration.name};
  animation-duration: 9s;
  animation-timing-function: ease-in-out;
  animation-iteration-count: infinite;
}`,
  ];

  if (buttonHover === 'bounce') {
    blocks.push(`@keyframes ${BUTTON_KEYFRAMES.bounce.name} {
  ${BUTTON_KEYFRAMES.bounce.frames}
}`);
  }
  if (buttonHover === 'shine') {
    blocks.push(`@keyframes ${BUTTON_KEYFRAMES.shine.name} {
  ${BUTTON_KEYFRAMES.shine.frames}
}`);
  }
  blocks.push(BUTTON_HOVER_RULES[buttonHover]);

  blocks.push(`@media (prefers-reduced-motion: reduce) {
  .hero,
  .balloon,
  body::before,
  body::after {
    animation: none !important;
  }
  .btn:hover,
  .btn:focus-visible {
    animation: none !important;
    transform: none !important;
  }
}`);

  return blocks.join('\n\n');
}

/* -------------------------------- background ------------------------------- */

function baseGradient(theme) {
  return `linear-gradient(180deg, ${theme.colors.background} 0%, ${mix(
    theme.colors.background,
    theme.colors.primary,
    0.08
  )} 100%)`;
}

/**
 * Builds the ordered CSS background layers. Each layer carries its own
 * background-size/background-repeat so a repeating pattern keeps its tile size
 * while the photo still uses `cover`.
 */
function backgroundLayers(theme) {
  const layers = [];
  const pattern = resolvePattern(theme);
  if (pattern) layers.push(pattern);

  for (const image of decorationLayers(theme)) {
    layers.push({ image, size: 'auto', repeat: 'no-repeat' });
  }

  const image = resolveBackgroundImage(theme);
  if (image) {
    // A soft veil keeps body text readable over busy artwork.
    layers.push({
      image: `linear-gradient(${rgba(theme.colors.background, 0.26)}, ${rgba(
        theme.colors.background,
        0.26
      )})`,
      size: 'cover',
      repeat: 'no-repeat',
    });
    layers.push({ image: `url("${image}")`, size: 'cover', repeat: 'no-repeat' });
  }

  layers.push({ image: baseGradient(theme), size: 'cover', repeat: 'no-repeat' });
  return layers;
}

function buttonRadius(theme) {
  if (theme.buttonStyle === 'pill') return '999px';
  if (theme.buttonStyle === 'square') return '2px';
  return `${Math.min(12, Number.parseInt(theme.borderRadius, 10) || 12)}px`;
}

/** Compiles a validated JSON theme into a self-contained stylesheet string. */
function compileTheme(rawTheme) {
  const result = normalizeTheme(rawTheme);
  if (!result.ok) {
    const error = new Error(`The theme is not valid: ${result.errors.join(' ')}`);
    error.status = 400;
    error.details = { errors: result.errors };
    throw error;
  }
  const theme = result.theme;
  const { primary, secondary, background, text, muted } = theme.colors;
  const radius = Number.parseInt(theme.borderRadius, 10) || 16;
  const line = mix(background, text, 0.14);
  const paperVeil = rgba(background, 0.9);
  const layers = backgroundLayers(theme);
  const pseudo = decorationPseudoElements(theme);
  const image = resolveBackgroundImage(theme);
  const scene = clean(theme.backgrounds.mainImageQuery, 80) || clean(theme.name, 80);
  const patternLabel =
    clean(theme.backgrounds.patternQuery, 80) || (image ? 'none' : `${patternKind(scene)} (auto)`);

  return `/*
 * AI theme: ${clean(theme.name, 60).replace(/\*\//g, '')}
 * Generated from validated JSON. Do not edit by hand - regenerate instead.
 * Background scene: ${scene || 'theme pattern'}
 * Bundled artwork: ${image || 'none - CSS pattern in use'}
 * Background pattern: ${patternLabel}
 * Animations: ${theme.animations.heroEntrance} / ${theme.animations.decorations} / ${theme.animations.buttonHover}
 */
@import url('${fontImportUrl(theme)}');

:root {
  --pink: ${primary};
  --purple: ${secondary};
  --teal: ${secondary};
  --yellow: ${mix(secondary, '#ffffff', 0.55)};
  --ink: ${text};
  --ink-soft: ${muted};
  --paper: ${background};
  --paper-veil: ${paperVeil};
  --white: #ffffff;
  --line: ${line};
  --radius: ${radius}px;
  --radius-sm: ${Math.max(0, radius - 6)}px;
  --btn-radius: ${buttonRadius(theme)};
  --shadow: 0 18px 45px ${rgba(text, 0.16)};
  --shadow-sm: 0 8px 20px ${rgba(text, 0.1)};
  --font-display: ${fontStack(theme.fonts.heading)};
  --font-body: ${fontStack(theme.fonts.body)};
  --heading-colour: ${text};
}

body {
  background-color: ${background};
  background-image: ${layers.map((layer) => layer.image).join(',\n    ')};
  background-size: ${layers.map((layer) => layer.size).join(', ')};
  background-repeat: ${layers.map((layer) => layer.repeat).join(', ')};
  background-position: center center;
  background-attachment: fixed;
}

.next-step,
.btn,
.btn-primary,
.btn-secondary,
button.btn {
  border-radius: var(--btn-radius);
}
${pseudo ? `\n${pseudo}\n` : ''}
${animationCss(theme)}
`;
}

module.exports = {
  compileTheme,
  compileThemeToCSS: compileTheme,
  fontImportUrl,
  resolveBackgroundImage,
  resolvePattern,
  patternForQuery,
  patternKind,
  backgroundLayers,
};
