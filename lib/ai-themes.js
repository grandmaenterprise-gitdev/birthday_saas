'use strict';

/**
 * AI theme generation (Task 8A).
 *
 * One provider-agnostic interface for OpenAI, DeepSeek and Anthropic. Every
 * provider is asked for the *same* JSON shape and the answer is validated here
 * before it can reach the database - the AI never writes HTML or CSS.
 *
 *   const { theme, provider, model, mock } = await generateTheme({
 *     prompt: 'Underwater mermaid party',
 *     settings: platformConfig.ai,
 *   });
 *
 * If no API key is configured (config/platform.ai or the environment) the
 * generator returns a hard-coded mermaid theme so the whole flow stays testable
 * before a key is bought.
 */

const PROVIDER_DEFS = {
  openai: {
    id: 'openai',
    label: 'OpenAI',
    envKey: 'OPENAI_API_KEY',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1'],
    defaultEnabled: false,
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    envKey: 'DEEPSEEK_API_KEY',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    defaultEnabled: true,
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic',
    envKey: 'ANTHROPIC_API_KEY',
    defaultModel: 'claude-3-haiku-20240307',
    models: ['claude-3-haiku-20240307', 'claude-3-5-haiku-latest', 'claude-3-5-sonnet-latest'],
    defaultEnabled: false,
  },
};

const PROVIDER_IDS = Object.keys(PROVIDER_DEFS);
const DEFAULT_PROVIDER = 'deepseek';
const DEFAULT_AI = {
  enabled: true,
  activeProvider: DEFAULT_PROVIDER,
  costToParent: 499,
  providers: Object.fromEntries(
    PROVIDER_IDS.map((id) => [
      id,
      {
        apiKey: '',
        model: PROVIDER_DEFS[id].defaultModel,
        enabled: PROVIDER_DEFS[id].defaultEnabled,
      },
    ])
  ),
};

/** Fonts the AI may choose. Anything else is rejected before compilation. */
const FONT_ALLOWLIST = {
  'Baloo 2': "'Baloo 2', 'Trebuchet MS', cursive",
  'Bricolage Grotesque': "'Bricolage Grotesque', 'Segoe UI', sans-serif",
  'Caveat': "'Caveat', 'Segoe Script', cursive",
  'Chewy': "'Chewy', 'Trebuchet MS', cursive",
  'Comfortaa': "'Comfortaa', 'Trebuchet MS', sans-serif",
  'Comic Neue': "'Comic Neue', 'Comic Sans MS', cursive",
  'Cormorant Garamond': "'Cormorant Garamond', Georgia, serif",
  'DM Sans': "'DM Sans', 'Segoe UI', sans-serif",
  'Fredoka': "'Fredoka', 'Trebuchet MS', sans-serif",
  'Inter': "'Inter', 'Segoe UI', system-ui, sans-serif",
  'Lobster': "'Lobster', 'Brush Script MT', cursive",
  'Lora': "'Lora', Georgia, serif",
  'Merriweather': "'Merriweather', Georgia, serif",
  'Montserrat': "'Montserrat', 'Segoe UI', sans-serif",
  'Nunito': "'Nunito', 'Segoe UI', system-ui, sans-serif",
  'Pacifico': "'Pacifico', 'Brush Script MT', cursive",
  'Playfair Display': "'Playfair Display', Georgia, serif",
  'Poppins': "'Poppins', 'Segoe UI', sans-serif",
  'Quicksand': "'Quicksand', 'Trebuchet MS', sans-serif",
  'Raleway': "'Raleway', 'Segoe UI', sans-serif",
  'Righteous': "'Righteous', 'Trebuchet MS', sans-serif",
  'Space Grotesk': "'Space Grotesk', 'Segoe UI', sans-serif",
};

const FONT_NAMES = Object.keys(FONT_ALLOWLIST);
const DECORATION_TOKENS = [
  'balloons',
  'bubbles',
  'clouds',
  'confetti',
  'flowers',
  'hearts',
  'leaves',
  'rainbow',
  'snowflakes',
  'sparkles',
  'stars',
  'waves',
];
const BUTTON_STYLES = ['pill', 'rounded', 'square'];

/**
 * Layout "vibes" (Theme 2.0). The AI may not invent new values here - the
 * compiler only knows these keyframes, so anything else is rejected and the
 * provider gets one retry with the errors in the prompt. Explicit "none" /
 * "static" answers degrade to the calmest option instead, because motion is a
 * nice-to-have and should never throw away an otherwise valid theme.
 */
const HERO_ENTRANCE_STYLES = ['bounce-in', 'fade-in', 'slide-up'];
const DECORATION_ANIMATIONS = ['float', 'pulse', 'spin'];
const BUTTON_HOVER_STYLES = ['grow', 'bounce', 'shine'];
const HERO_ENTRANCE_ALIASES = {
  bounce: 'bounce-in',
  bouncein: 'bounce-in',
  'bounce-in': 'bounce-in',
  fade: 'fade-in',
  fadein: 'fade-in',
  'fade-in': 'fade-in',
  slide: 'slide-up',
  slideup: 'slide-up',
  'slide-up': 'slide-up',
  // "no motion" is a common model answer; the compiler still needs a keyframe
  // name, so it degrades to the calmest entrance instead of failing review.
  none: 'fade-in',
  off: 'fade-in',
  static: 'fade-in',
  'no-animation': 'fade-in',
};
const DECORATION_ANIMATION_ALIASES = {
  float: 'float',
  floating: 'float',
  sway: 'float',
  pulse: 'pulse',
  pulsing: 'pulse',
  twinkle: 'pulse',
  spin: 'spin',
  spinning: 'spin',
  rotate: 'spin',
  none: 'float',
  off: 'float',
  static: 'float',
  'no-animation': 'float',
};
const BUTTON_HOVER_ALIASES = {
  grow: 'grow',
  scale: 'grow',
  bounce: 'bounce',
  shine: 'shine',
  shimmer: 'shine',
  none: 'grow',
  off: 'grow',
  static: 'grow',
  'no-animation': 'grow',
};
const HEX_RE = /^#?[0-9a-f]{6}$/i;

const MOCK_THEME = Object.freeze({
  name: 'Underwater Mermaid',
  description: 'Shimmering teal and coral tones for a deep-sea birthday.',
  colors: {
    primary: '#00B4D8',
    secondary: '#F72585',
    background: '#F8F9FA',
    text: '#023047',
    muted: '#6C757D',
  },
  fonts: { heading: 'Pacifico', body: 'Quicksand' },
  decorations: ['bubbles', 'waves', 'sparkles'],
  backgrounds: {
    mainImageQuery: 'underwater mermaid ocean background',
    patternQuery: 'bubble polka dot pattern',
  },
  animations: { heroEntrance: 'fade-in', decorations: 'float', buttonHover: 'shine' },
  borderRadius: '20px',
  buttonStyle: 'pill',
});

/**
 * Offline "AI" themes used when no provider key is configured. Kept small on
 * purpose: they exist so the generate -> review -> approve flow works in tests
 * and demos, and so a prompt naming a well-known character still shows the
 * background/decoration pipeline (Theme 2.0) instead of the default mermaid.
 */
const MOCK_THEMES = [
  {
    match: /bheem|dholakpur|chhota/i,
    theme: {
      name: 'Chhota Bheem Adventure',
      description: 'Warm village oranges and greens with a playground full of energy.',
      colors: {
        primary: '#E8590C',
        secondary: '#2F9E44',
        background: '#FFF8EC',
        text: '#3B2410',
        muted: '#6B5B45',
      },
      fonts: { heading: 'Baloo 2', body: 'Comic Neue' },
      decorations: ['leaves', 'stars', 'sparkles'],
      backgrounds: {
        mainImageQuery: 'chhota bheem indian village playground background',
        patternQuery: 'indian village bandhani dot pattern',
      },
      animations: { heroEntrance: 'bounce-in', decorations: 'float', buttonHover: 'bounce' },
      borderRadius: '22px',
      buttonStyle: 'rounded',
    },
  },
  {
    match: /doraemon|doremon/i,
    theme: {
      name: 'Doraemon Blue Sky',
      description: 'Bright sky blue, white clouds and a bell-shaped red accent.',
      colors: {
        primary: '#1C7ED6',
        secondary: '#E03131',
        background: '#F4FAFF',
        text: '#102A43',
        muted: '#52667A',
      },
      fonts: { heading: 'Chewy', body: 'Nunito' },
      decorations: ['clouds', 'stars', 'sparkles'],
      backgrounds: {
        mainImageQuery: 'doraemon blue sky white clouds background',
        patternQuery: 'sky blue polka dot pattern',
      },
      animations: { heroEntrance: 'bounce-in', decorations: 'float', buttonHover: 'shine' },
      borderRadius: '18px',
      buttonStyle: 'pill',
    },
  },
  {
    match: /space|rocket|galaxy|astronaut|planet/i,
    theme: {
      name: 'Neon Space Adventure',
      description: 'Midnight navy with rocket orange and neon lime highlights.',
      colors: {
        primary: '#FF6B00',
        secondary: '#7CFF6B',
        background: '#0B1026',
        text: '#F4F7FF',
        muted: '#AAB4D4',
      },
      fonts: { heading: 'Space Grotesk', body: 'DM Sans' },
      decorations: ['stars', 'sparkles', 'rainbow'],
      backgrounds: {
        mainImageQuery: 'rocket launch night sky galaxy background',
        patternQuery: 'tiny star speckle pattern',
      },
      animations: { heroEntrance: 'slide-up', decorations: 'pulse', buttonHover: 'shine' },
      borderRadius: '14px',
      buttonStyle: 'rounded',
    },
  },
];

function mockThemeFor(prompt) {
  const text = clean(prompt, 1200);
  const hit = MOCK_THEMES.find((row) => row.match.test(text));
  return hit ? hit.theme : MOCK_THEME;
}
class AiThemeError extends Error {
  constructor(message, status = 502, details = {}) {
    super(message);
    this.name = 'AiThemeError';
    this.status = status;
    this.details = details;
  }
}

const clean = (value, max = 500) =>
  String(value === undefined || value === null ? '' : value).trim().slice(0, max);

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const asBool = (value, fallback = false) => {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'string') return ['1', 'true', 'on', 'yes', 'enabled'].includes(value.toLowerCase());
  return Boolean(value);
};

function maskSecret(value) {
  const secret = clean(value, 400);
  if (!secret) return '';
  if (secret.length <= 4) return '••••';
  return `••••••••${secret.slice(-4)}`;
}

function expandHex(value) {
  const raw = clean(value, 16);
  if (!HEX_RE.test(raw)) return '';
  return `#${raw.replace('#', '').toLowerCase()}`;
}

function hexToRgb(hex) {
  const value = expandHex(hex);
  if (!value) return null;
  return {
    r: parseInt(value.slice(1, 3), 16),
    g: parseInt(value.slice(3, 5), 16),
    b: parseInt(value.slice(5, 7), 16),
  };
}

function relativeLuminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const channel = (value) => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

function contrastRatio(foreground, background) {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return lighter === darker ? 1 : (lighter + 0.05) / (darker + 0.05);
}

function canonicalFont(value) {
  const wanted = clean(value, 60).toLowerCase();
  return FONT_NAMES.find((name) => name.toLowerCase() === wanted) || '';
}

/**
 * Background queries are never written to CSS as-is: the compiler matches them
 * against the bundled artwork and pattern builders. They are still restricted
 * to plain words so a prompt or a manually edited record cannot smuggle in
 * CSS/URL syntax.
 */
function normalizeImageQuery(value) {
  return clean(value, 120)
    .replace(/[^a-zA-Z0-9\s#&+,.'’()\/-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function canonicalAnimation(value, aliases, allowed, label, errors) {
  const raw = clean(value, 40)
    .toLowerCase()
    .replace(/[_\s]+/g, '-');
  if (!raw) return '';
  const canonical = aliases[raw] || (allowed.includes(raw) ? raw : '');
  if (!canonical) errors.push(`${label} must be one of: ${allowed.join(', ')}.`);
  return canonical;
}

function normalizeRadius(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return `${clamp(Math.round(value), 0, 40)}px`;
  const match = /^(\d{1,2})\s*px$/i.exec(clean(value, 20));
  if (match) return `${clamp(Number(match[1]), 0, 40)}px`;
  return '';
}

/**
 * Strict validation of the JSON shape the AI returns.
 * @returns {{ ok: boolean, theme: object|null, errors: string[] }}
 */
function normalizeTheme(raw) {
  const errors = [];
  const doc = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  if (!Object.keys(doc).length) return { ok: false, theme: null, errors: ['The theme must be a JSON object.'] };

  const name = clean(doc.name, 80);
  if (name.length < 2) errors.push('A theme name (2-80 characters) is required.');
  const description = clean(doc.description, 160);

  const colorsIn = doc.colors && typeof doc.colors === 'object' ? doc.colors : {};
  const colors = {};
  for (const key of ['primary', 'secondary', 'background', 'text', 'muted']) {
    const value = expandHex(colorsIn[key]);
    if (!value) errors.push(`colors.${key} must be a hex colour like #00B4D8.`);
    else colors[key] = value;
  }

  const fontsIn = doc.fonts && typeof doc.fonts === 'object' ? doc.fonts : {};
  const fonts = {};
  for (const key of ['heading', 'body']) {
    const font = canonicalFont(fontsIn[key]);
    if (!font) errors.push(`fonts.${key} must be one of: ${FONT_NAMES.join(', ')}.`);
    else fonts[key] = font;
  }

  const decorations = Array.isArray(doc.decorations)
    ? [...new Set(doc.decorations.map((item) => clean(item, 24).toLowerCase()).filter((item) => DECORATION_TOKENS.includes(item)))].slice(0, 6)
    : [];

  const borderRadius = normalizeRadius(doc.borderRadius) || '16px';
  const buttonStyle = clean(doc.buttonStyle, 20).toLowerCase() || 'pill';
  if (!BUTTON_STYLES.includes(buttonStyle)) errors.push(`buttonStyle must be one of: ${BUTTON_STYLES.join(', ')}.`);

  // Theme 2.0: a background scene + repeating pattern, and the three layout
  // animations the CSS compiler knows. Missing values use friendly defaults so
  // themes saved before this schema existed still compile.
  const backgroundsIn = doc.backgrounds && typeof doc.backgrounds === 'object' ? doc.backgrounds : {};
  const backgrounds = {
    mainImageQuery: normalizeImageQuery(backgroundsIn.mainImageQuery),
    patternQuery: normalizeImageQuery(backgroundsIn.patternQuery),
  };

  const animationsIn = doc.animations && typeof doc.animations === 'object' ? doc.animations : {};
  const animations = {
    heroEntrance:
      canonicalAnimation(
        animationsIn.heroEntrance,
        HERO_ENTRANCE_ALIASES,
        HERO_ENTRANCE_STYLES,
        'animations.heroEntrance',
        errors
      ) || 'fade-in',
    decorations:
      canonicalAnimation(
        animationsIn.decorations,
        DECORATION_ANIMATION_ALIASES,
        DECORATION_ANIMATIONS,
        'animations.decorations',
        errors
      ) || 'float',
    buttonHover:
      canonicalAnimation(
        animationsIn.buttonHover,
        BUTTON_HOVER_ALIASES,
        BUTTON_HOVER_STYLES,
        'animations.buttonHover',
        errors
      ) || 'grow',
  };

  if (colors.text && colors.background) {
    const ratio = contrastRatio(colors.text, colors.background);
    if (ratio < 4.5) {
      errors.push(
        `colors.text and colors.background only reach a ${ratio.toFixed(2)}:1 contrast ratio (minimum 4.5:1).`
      );
    }
  }

  if (errors.length) return { ok: false, theme: null, errors };
  return {
    ok: true,
    errors: [],
    theme: {
      name,
      description,
      colors,
      fonts,
      decorations,
      backgrounds,
      animations,
      borderRadius,
      buttonStyle,
    },
  };
}

/** Normalises config/platform.ai (or a whole platform document) for use in code. */
function normalizeAiSettings(raw) {
  const doc = raw && typeof raw === 'object' ? (raw.ai && typeof raw.ai === 'object' ? raw.ai : raw) : {};
  const rawProviders = doc.providers && typeof doc.providers === 'object' ? doc.providers : {};
  const providers = {};
  for (const id of PROVIDER_IDS) {
    const def = PROVIDER_DEFS[id];
    const row = rawProviders[id] && typeof rawProviders[id] === 'object' ? rawProviders[id] : {};
    const model = clean(row.model, 80);
    providers[id] = {
      apiKey: clean(row.apiKey, 400),
      model: /^[a-zA-Z0-9._:\/-]{2,80}$/.test(model) ? model : def.defaultModel,
      enabled: row.enabled === undefined ? def.defaultEnabled : asBool(row.enabled),
    };
  }
  const active = clean(doc.activeProvider, 40).toLowerCase();
  const fallback = PROVIDER_IDS.find((id) => providers[id].enabled) || DEFAULT_PROVIDER;
  const cost = Number(doc.costToParent);
  return {
    enabled: doc.enabled === undefined ? DEFAULT_AI.enabled : asBool(doc.enabled),
    activeProvider: PROVIDER_IDS.includes(active) ? active : fallback,
    costToParent: Number.isFinite(cost) ? clamp(Math.round(cost), 0, 100000) : DEFAULT_AI.costToParent,
    providers,
  };
}

function resolveApiKey(settings, provider, env = process.env) {
  const def = PROVIDER_DEFS[provider];
  if (!def) return '';
  const cfg = settings.providers[provider] || {};
  return clean(cfg.apiKey, 400) || clean(env[def.envKey], 400);
}

/** Safe payload for the Super Admin UI: keys are masked, never returned raw. */
function aiSettingsView(raw, env = process.env) {
  const settings = normalizeAiSettings(raw);
  const providers = {};
  for (const id of PROVIDER_IDS) {
    const def = PROVIDER_DEFS[id];
    const cfg = settings.providers[id];
    const key = resolveApiKey(settings, id, env);
    providers[id] = {
      id,
      label: def.label,
      model: cfg.model,
      models: def.models,
      enabled: cfg.enabled,
      hasKey: Boolean(key),
      keyMask: maskSecret(key),
      keySource: cfg.apiKey ? 'config' : clean(env[def.envKey], 400) ? 'env' : '',
      envVar: def.envKey,
      envConfigured: Boolean(clean(env[def.envKey], 400)),
    };
  }
  return {
    enabled: settings.enabled,
    activeProvider: settings.activeProvider,
    costToParent: settings.costToParent,
    providers,
  };
}

function systemPrompt() {
  return [
    "You are a careful theme designer for a children's birthday invitation website.",
    'Return ONLY one JSON object. Do not wrap it in markdown and do not add commentary.',
    'The object must have exactly this shape:',
    '{"name":"Underwater Mermaid","description":"Shimmering teal and coral tones",',
    '"colors":{"primary":"#00B4D8","secondary":"#F72585","background":"#F8F9FA","text":"#023047","muted":"#6C757D"},',
    '"fonts":{"heading":"Pacifico","body":"Quicksand"},',
    '"decorations":["bubbles","waves","sparkles"],',
    '"backgrounds":{"mainImageQuery":"underwater mermaid ocean background","patternQuery":"bubble polka dot pattern"},',
    '"animations":{"heroEntrance":"fade-in","decorations":"float","buttonHover":"shine"},',
    '"borderRadius":"20px","buttonStyle":"pill"}',
    '- Every colour must be a six-digit hex value (#RRGGBB).',
    '- colors.text and colors.background must have a WCAG contrast ratio of at least 4.5:1.',
    `- fonts.heading and fonts.body must each be one of: ${FONT_NAMES.join(', ')}.`,
    `- decorations may only contain: ${DECORATION_TOKENS.join(', ')} (maximum 6).`,
    '- borderRadius is 0-40px. buttonStyle is pill, rounded or square.',
    '- Keep the name under 60 characters and the description under 140 characters.',
    '- backgrounds.mainImageQuery is a 2-8 word scene description for the full-page background (e.g. "chhota bheem indian village background"). Never put a URL, filename or CSS in it. Use "" only when no scene makes sense.',
    '- backgrounds.patternQuery is a short repeating pattern description (e.g. "orange polka dots", "diagonal stripes", "tiny star speckles") or "".',
    `- animations.heroEntrance is one of: ${HERO_ENTRANCE_STYLES.join(', ')}.`,
    `- animations.decorations is one of: ${DECORATION_ANIMATIONS.join(', ')}.`,
    `- animations.buttonHover is one of: ${BUTTON_HOVER_STYLES.join(', ')}.`,
    '- Match the mood: playful characters get bounce-in and bounce/grow; elegant or underwater themes get fade-in and shine.',
    '- Never describe a real logo or trademark pixel-for-pixel; describe the world, colours and shapes instead.',
  ].join('\n');
}

function userPrompt(prompt) {
  return `Design a birthday invitation theme for: ${clean(prompt, 1200)}

Make it feel like the idea, not just a recoloured template:
- choose colours and fonts that fit the character or place;
- fill backgrounds.mainImageQuery with a short scene for the page background;
- fill backgrounds.patternQuery with a repeating texture;
- pick decorations and the three animations that match the energy of the party.`;
}

function extractJson(text) {
  let value = String(text === undefined || text === null ? '' : text).trim();
  value = value.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = value.indexOf('{');
  const end = value.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The response did not contain a JSON object.');
  return JSON.parse(value.slice(start, end + 1));
}

async function postJson(url, headers, body, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    throw new AiThemeError(
      err && err.name === 'AbortError'
        ? 'The AI provider took too long to answer.'
        : `Could not reach the AI provider (${err.message}).`,
      502,
      { retryable: true }
    );
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  let payload = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const detail = clean(
      (payload.error && (payload.error.message || payload.error.code)) || payload.message || text,
      240
    );
    const fatal = response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404;
    throw new AiThemeError(
      `The AI provider rejected the request (HTTP ${response.status}${detail ? `: ${detail}` : ''}).`,
      502,
      { retryable: !fatal, fatal, httpStatus: response.status }
    );
  }
  return payload;
}
/**
 * Shared chat-completion transport for every AI feature. Themes were the first
 * consumer; AI Elements use the same provider/model/key configuration so there
 * is still exactly one place that talks to OpenAI/DeepSeek/Anthropic.
 */
async function requestCompletion(provider, apiKey, model, messages, options = {}) {
  const json = options.json !== false;
  const temperature = Number.isFinite(options.temperature) ? options.temperature : 0.8;
  const maxTokens = Math.max(200, Math.min(4096, Number(options.maxTokens) || 1200));

  if (provider === 'deepseek') {
    const payload = await postJson(
      'https://api.deepseek.com/chat/completions',
      { authorization: `Bearer ${apiKey}` },
      {
        model: model || PROVIDER_DEFS.deepseek.defaultModel,
        messages,
        ...(json ? { response_format: { type: 'json_object' } } : {}),
        temperature,
        max_tokens: maxTokens,
      }
    );
    return payload.choices && payload.choices[0] && payload.choices[0].message
      ? payload.choices[0].message.content
      : '';
  }

  if (provider === 'openai') {
    const payload = await postJson(
      'https://api.openai.com/v1/chat/completions',
      { authorization: `Bearer ${apiKey}` },
      {
        model: model || PROVIDER_DEFS.openai.defaultModel,
        messages,
        ...(json ? { response_format: { type: 'json_object' } } : {}),
        temperature,
        max_tokens: maxTokens,
      }
    );
    return payload.choices && payload.choices[0] && payload.choices[0].message
      ? payload.choices[0].message.content
      : '';
  }

  if (provider === 'anthropic') {
    const system = messages
      .filter((message) => message && message.role === 'system')
      .map((message) => String(message.content || ''))
      .join('\n\n');
    const user = messages
      .filter((message) => message && message.role === 'user')
      .map((message) => String(message.content || ''))
      .join('\n\n');
    const payload = await postJson(
      'https://api.anthropic.com/v1/messages',
      {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      {
        model: model || PROVIDER_DEFS.anthropic.defaultModel,
        system,
        messages: [{ role: 'user', content: user }],
        temperature,
        max_tokens: maxTokens,
      }
    );
    const block = Array.isArray(payload.content)
      ? payload.content.find((item) => item && item.type === 'text')
      : null;
    return block ? block.text : '';
  }

  throw new AiThemeError(`Unknown AI provider "${provider}".`, 400);
}

async function callProvider(provider, apiKey, model, promptText, extraNote = '') {
  const system = `${systemPrompt()}${extraNote ? `\n\nIMPORTANT: ${extraNote}` : ''}`;
  return requestCompletion(
    provider,
    apiKey,
    model,
    [
      { role: 'system', content: system },
      { role: 'user', content: userPrompt(promptText) },
    ],
    { json: true, temperature: 0.8, maxTokens: 1200 }
  );
}

/**
 * Provider-agnostic JSON completion used by AI Elements. It returns `mock: true`
 * with empty text when no API key exists, so callers can serve deterministic
 * demo content without guessing which provider is configured.
 */
async function completeJson({
  settings,
  provider = '',
  system = '',
  user = '',
  temperature = 0.7,
  maxTokens = 1400,
  env = process.env,
} = {}) {
  const ai = normalizeAiSettings(settings);
  if (!ai.enabled) throw new AiThemeError('AI generation is switched off.', 403);

  const wanted = clean(provider, 40).toLowerCase() || ai.activeProvider;
  const def = PROVIDER_DEFS[wanted];
  if (!def) throw new AiThemeError('Unknown AI provider.', 400);
  const cfg = ai.providers[wanted];
  if (!cfg.enabled) {
    throw new AiThemeError(`${def.label} is disabled. Enable it in Super Admin - AI themes first.`, 503);
  }

  const apiKey = resolveApiKey(ai, wanted, env);
  if (!apiKey) {
    return { text: '', provider: wanted, model: cfg.model, mock: true };
  }

  const text = await requestCompletion(
    wanted,
    apiKey,
    cfg.model,
    [
      { role: 'system', content: clean(system, 8000) },
      { role: 'user', content: clean(user, 12000) },
    ],
    { json: true, temperature, maxTokens }
  );
  return { text, provider: wanted, model: cfg.model, mock: false };
}

/**
 * Generates and validates one theme. Throws AiThemeError on failure; retries once
 * when the provider returns bad JSON or a theme that fails the contrast check.
 */
async function generateTheme({ prompt, provider = '', settings, env = process.env } = {}) {
  const ai = normalizeAiSettings(settings);
  const text = clean(prompt, 1200);
  if (text.length < 8) throw new AiThemeError('Tell us a little more about the theme you want.', 400);
  if (!ai.enabled) throw new AiThemeError('AI theme generation is switched off.', 403);

  const wanted = clean(provider, 40).toLowerCase() || ai.activeProvider;
  const def = PROVIDER_DEFS[wanted];
  if (!def) throw new AiThemeError('Unknown AI provider.', 400);
  const cfg = ai.providers[wanted];
  if (!cfg.enabled) {
    throw new AiThemeError(`${def.label} is disabled. Enable it in Super Admin - AI themes first.`, 503);
  }

  const apiKey = resolveApiKey(ai, wanted, env);
  if (!apiKey) {
    const validated = normalizeTheme(mockThemeFor(text));
    if (!validated.ok) throw new AiThemeError('The built-in mock theme is invalid.', 500);
    return {
      theme: validated.theme,
      provider: wanted,
      model: cfg.model,
      mock: true,
      attempts: 0,
    };
  }

  let previousErrors = [];
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const extra =
        attempt === 2 && previousErrors.length
          ? `The previous answer was rejected: ${previousErrors.join(' ')} Fix every problem and return valid JSON.`
          : '';
      const content = await callProvider(wanted, apiKey, cfg.model, text, extra);
      const parsed = typeof content === 'string' ? extractJson(content) : content;
      const validated = normalizeTheme(parsed);
      if (!validated.ok) {
        previousErrors = validated.errors;
        lastError = new AiThemeError(
          `The AI theme did not pass validation: ${validated.errors.join(' ')}`,
          422,
          { errors: validated.errors, retryable: true }
        );
        continue;
      }
      return {
        theme: validated.theme,
        provider: wanted,
        model: cfg.model,
        mock: false,
        attempts: attempt,
      };
    } catch (err) {
      lastError =
        err instanceof AiThemeError
          ? err
          : new AiThemeError(`The AI provider returned unusable JSON (${err.message}).`, 422, {
              retryable: true,
            });
      previousErrors = [lastError.message];
      if (lastError.details && lastError.details.fatal) break;
    }
  }

  throw lastError || new AiThemeError('The AI provider did not return a theme.', 502);
}

module.exports = {
  PROVIDER_DEFS,
  PROVIDER_IDS,
  DEFAULT_AI,
  FONT_ALLOWLIST,
  FONT_NAMES,
  DECORATION_TOKENS,
  BUTTON_STYLES,
  HERO_ENTRANCE_STYLES,
  DECORATION_ANIMATIONS,
  BUTTON_HOVER_STYLES,
  MOCK_THEME,
  MOCK_THEMES,
  mockThemeFor,
  AiThemeError,
  normalizeTheme,
  normalizeAiSettings,
  resolveApiKey,
  aiSettingsView,
  maskSecret,
  expandHex,
  hexToRgb,
  relativeLuminance,
  contrastRatio,
  completeJson,
  generateTheme,
};



