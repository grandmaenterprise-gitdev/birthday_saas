'use strict';

/**
 * AI Elements: the umbrella for every AI-powered party asset.
 *
 * AI themes used to be a single, isolated feature. AI Elements turns that into
 * a plan-aware suite: invitation packs, cutout art direction, intro-video
 * storyboards, menu planning, a special-touch idea, themes, backgrounds,
 * website songs and WhatsApp statuses all share one provider configuration,
 * one validation layer and one entitlement model.
 *
 * The browser never receives raw AI HTML or CSS. Every output is normalised here
 * into plain text, allow-listed colours and fixed-shape JSON before it reaches
 * the dashboard or a public page.
 */

const { AiThemeError, completeJson } = require('./ai-themes');

const clean = (value, max = 500) =>
  String(value === undefined || value === null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

const cleanMultiline = (value, max = 2000) =>
  String(value === undefined || value === null ? '' : value)
    .replace(/\r\n?/g, '\n')
    .trim()
    .slice(0, max);

const words = (value, max = 80) => clean(value, max);
const list = (value, maxItems = 8, maxLength = 160) =>
  (Array.isArray(value) ? value : [])
    .map((item) => clean(item, maxLength))
    .filter(Boolean)
    .slice(0, maxItems);

const HEX_RE = /^#?[0-9a-f]{6}$/i;
const safeHex = (value, fallback = '#e9407b') => {
  const raw = clean(value, 16);
  return HEX_RE.test(raw) ? `#${raw.replace('#', '').toLowerCase()}` : fallback;
};

const NOTE_RE = /^[A-G](?:#|b)?[0-4]$/i;
const NOTE_FALLBACK = ['C5', 'E5', 'G5', 'E5', 'D5', 'F5', 'A5', 'G5'];

const BACKGROUND_PATTERNS = ['aurora', 'confetti', 'bubbles', 'waves', 'stars', 'stripes', 'clouds'];
const ASPECT_RATIOS = ['9:16', '1:1', '4:5', '16:9'];
const OUTPUT_FORMATS = ['whatsapp', 'instagram', 'facebook', 'story'];

/**
 * The public catalogue. `fields` drive the dashboard form, so adding an element
 * does not require a new bespoke HTML form.
 */
const AI_ELEMENTS = [
  {
    id: 'invitation',
    name: 'Invitation Pack',
    icon: '💌',
    tagline: 'WhatsApp, Instagram and Facebook posts',
    description:
      'Turn the party details into a ready-to-share invitation pack: a WhatsApp message, an Instagram caption, a Facebook post and a visual brief.',
    outputLabel: 'Invitation pack',
    dailyLimit: 12,
    fields: [
      {
        name: 'platform',
        label: 'Primary channel',
        type: 'select',
        options: OUTPUT_FORMATS,
        defaultValue: 'whatsapp',
      },
      { name: 'tone', label: 'Tone', type: 'select', options: ['warm', 'playful', 'elegant', 'funny'], defaultValue: 'warm' },
      { name: 'language', label: 'Language or mix', type: 'text', maxlength: 40, placeholder: 'English / Hindi / Hinglish' },
    ],
  },
  {
    id: 'cutout',
    name: 'Cutout Studio',
    icon: '✂️',
    tagline: 'Smart background removal and art direction',
    description:
      'Remove a photo background in the browser and get AI pose, backdrop and export ideas for a clean party cutout.',
    outputLabel: 'Cutout brief',
    dailyLimit: 8,
    fields: [
      { name: 'subject', label: 'Who or what is in the photo?', type: 'text', maxlength: 80, placeholder: 'Birthday child, family pet, cake table…' },
      { name: 'style', label: 'Cutout style', type: 'select', options: ['clean studio', 'sticker', 'scrapbook', '3D pop-out'], defaultValue: 'sticker' },
    ],
  },
  {
    id: 'introVideo',
    name: 'Intro Video',
    icon: '🎬',
    tagline: 'Scene-by-scene teaser and voiceover script',
    description:
      'Generate a short intro-video storyboard with shots, on-screen text, voiceover lines, music mood and a vertical caption.',
    outputLabel: 'Intro-video storyboard',
    dailyLimit: 6,
    fields: [
      { name: 'duration', label: 'Length', type: 'select', options: ['15 seconds', '30 seconds', '45 seconds'], defaultValue: '30 seconds' },
      { name: 'format', label: 'Format', type: 'select', options: ASPECT_RATIOS, defaultValue: '9:16' },
      { name: 'mood', label: 'Mood', type: 'select', options: ['magical', 'energetic', 'emotional', 'funny'], defaultValue: 'magical' },
    ],
  },
  {
    id: 'menu',
    name: 'Menu Planner',
    icon: '🍰',
    tagline: 'A kid-friendly menu that fits the party',
    description:
      'Build a balanced birthday menu around the age group, guest count, dietary needs, budget and party time.',
    outputLabel: 'Party menu',
    dailyLimit: 12,
    fields: [
      { name: 'guestCount', label: 'Guests', type: 'number', min: 1, max: 1000, defaultValue: 30 },
      { name: 'diet', label: 'Dietary needs', type: 'select', options: ['mixed', 'vegetarian', 'vegan', 'egg-free', 'nut-free'], defaultValue: 'vegetarian' },
      { name: 'budget', label: 'Food budget (₹)', type: 'number', min: 0, max: 1000000, defaultValue: 10000 },
      { name: 'partyTime', label: 'Party time', type: 'select', options: ['morning', 'lunch', 'evening', 'night'], defaultValue: 'evening' },
    ],
  },
  {
    id: 'special',
    name: 'Special Touch',
    icon: '🎁',
    tagline: 'One unforgettable moment for the party',
    description:
      'Pick one signature surprise, activity or keepsake that fits the child, venue and budget — with a practical run-sheet.',
    outputLabel: 'Signature party idea',
    dailyLimit: 10,
    fields: [
      { name: 'budget', label: 'Budget (₹)', type: 'number', min: 0, max: 1000000, defaultValue: 3000 },
      { name: 'space', label: 'Space', type: 'select', options: ['home', 'lawn', 'banquet', 'restaurant'], defaultValue: 'home' },
      { name: 'energy', label: 'Energy', type: 'select', options: ['calm', 'crafty', 'active', 'surprise'], defaultValue: 'surprise' },
    ],
  },
  {
    id: 'theme',
    name: 'AI Themes',
    icon: '🎨',
    tagline: 'A full invitation look from one prompt',
    description:
      'The original AI theme studio. Describe the world you want and our team reviews the generated colours, fonts and decorations before it goes live.',
    outputLabel: 'Custom theme',
    dailyLimit: 5,
    fields: [],
  },
  {
    id: 'background',
    name: 'AI Background',
    icon: '🌈',
    tagline: 'A safe, ready-to-use page backdrop',
    description:
      'Generate a colour palette and animated-feeling backdrop for the invitation, then copy the CSS or use the preview as art direction.',
    outputLabel: 'Background pack',
    dailyLimit: 12,
    fields: [
      { name: 'pattern', label: 'Pattern', type: 'select', options: BACKGROUND_PATTERNS, defaultValue: 'confetti' },
      { name: 'mood', label: 'Mood', type: 'select', options: ['dreamy', 'energetic', 'elegant', 'playful'], defaultValue: 'playful' },
      { name: 'lightness', label: 'Light or dark', type: 'select', options: ['light', 'dark', 'either'], defaultValue: 'light' },
    ],
  },
  {
    id: 'song',
    name: 'Website Song',
    icon: '🎵',
    tagline: 'Lyrics, a melody sketch and a sing-along line',
    description:
      'Create a short birthday song for the website: lyrics, a simple playable melody and a one-line sing-along hook.',
    outputLabel: 'Birthday song',
    dailyLimit: 8,
    fields: [
      { name: 'genre', label: 'Style', type: 'select', options: ['pop', 'lullaby', 'party anthem', 'acoustic', 'rap'], defaultValue: 'pop' },
      { name: 'vibe', label: 'Vibe', type: 'select', options: ['joyful', 'sweet', 'funny', 'grand'], defaultValue: 'joyful' },
      { name: 'language', label: 'Language', type: 'text', maxlength: 40, placeholder: 'English / Hindi / Hinglish' },
    ],
  },
  {
    id: 'status',
    name: 'WhatsApp Status',
    icon: '💬',
    tagline: 'A short status and story caption',
    description:
      'Write a WhatsApp status and Instagram-story caption that fits the character limit, with hashtags and a visual idea.',
    outputLabel: 'Status pack',
    dailyLimit: 15,
    fields: [
      { name: 'tone', label: 'Tone', type: 'select', options: ['excited', 'sweet', 'funny', 'proud'], defaultValue: 'excited' },
      { name: 'includeCountdown', label: 'Include a countdown', type: 'select', options: ['yes', 'no'], defaultValue: 'yes' },
    ],
  },
];

const AI_ELEMENT_IDS = AI_ELEMENTS.map((row) => row.id);
const AI_ELEMENT_BY_ID = Object.fromEntries(AI_ELEMENTS.map((row) => [row.id, row]));

/**
 * What each plan sells by default. Super Admin can override every flag in the
 * plan editor; these defaults are only used for plans that do not have an
 * `aiElements` object yet (all existing sites on their first deploy).
 */
const PLAN_DEFAULT_ELEMENTS = {
  starter: ['invitation', 'menu', 'status'],
  classic: ['invitation', 'menu', 'special', 'background', 'song', 'status'],
  premium: ['invitation', 'cutout', 'menu', 'special', 'theme', 'background', 'song', 'status'],
  grand: AI_ELEMENT_IDS.slice(),
};

const ELEMENT_ALIASES = {
  invite: 'invitation',
  whatsapp: 'status',
  status: 'status',
  'whatsapp-status': 'status',
  intro: 'introVideo',
  intro_video: 'introVideo',
  'intro-video': 'introVideo',
  video: 'introVideo',
  menuplan: 'menu',
  food: 'menu',
  background: 'background',
  bg: 'background',
  song: 'song',
  website_song: 'song',
  'website-song': 'song',
  specialfeature: 'special',
  'special-feature': 'special',
  cutout: 'cutout',
  theme: 'theme',
};

function canonicalElementId(value) {
  const raw = clean(value, 60).toLowerCase().replace(/\s+/g, '');
  const direct = AI_ELEMENT_IDS.find((id) => id.toLowerCase() === raw);
  return ELEMENT_ALIASES[raw] || direct || '';
}

function defaultElementIds(plan = {}) {
  const id = clean(plan.id, 60).toLowerCase();
  if (PLAN_DEFAULT_ELEMENTS[id]) return PLAN_DEFAULT_ELEMENTS[id].slice();
  if (plan.aiTheme) return ['invitation', 'theme', 'background', 'status'];
  if (plan.premiumThemes) return ['invitation', 'menu', 'theme', 'background', 'status'];
  return ['invitation', 'status'];
}

/**
 * Normalise a plan's AI element flags. Accepts an object or an array of ids so
 * a hand-edited config/platform document cannot break the dashboard.
 */
function normalizeAiElements(raw, plan = {}) {
  const flags = {};
  AI_ELEMENT_IDS.forEach((id) => {
    flags[id] = false;
  });

  let source = raw;
  if (typeof source === 'string') source = source.split(/[,\n]/).map((item) => item.trim());
  if (Array.isArray(source)) {
    source.forEach((id) => {
      const canonical = canonicalElementId(id);
      if (canonical) flags[canonical] = true;
    });
    // An explicit array is authoritative. A plan with an empty array is allowed
    // to mean "no AI elements" rather than falling back to defaults.
    if (plan.aiTheme === true) flags.theme = true;
    return flags;
  }

  if (source && typeof source === 'object') {
    Object.entries(source).forEach(([key, value]) => {
      const canonical = canonicalElementId(key);
      if (!canonical) return;
      flags[canonical] = value === undefined || value === null ? false : Boolean(value);
    });
    // Backwards compatibility: aiTheme used to be the only switch. If a plan
    // document carries both, `theme` wins; otherwise keep the old flag honest.
    if (source.theme === undefined && plan.aiTheme !== undefined) flags.theme = Boolean(plan.aiTheme);
    return flags;
  }

  defaultElementIds(plan).forEach((id) => {
    flags[id] = true;
  });
  return flags;
}

function aiElementIncluded(plan, elementId) {
  const id = canonicalElementId(elementId);
  if (!id) return false;
  const flags =
    plan && plan.aiElements && typeof plan.aiElements === 'object'
      ? normalizeAiElements(plan.aiElements, plan)
      : normalizeAiElements(undefined, plan || {});
  return flags[id] === true;
}

function planElementNames(plan) {
  const flags = normalizeAiElements(plan && plan.aiElements, plan || {});
  return AI_ELEMENTS.filter((row) => flags[row.id]).map((row) => row.name);
}

/* ----------------------------- output validation --------------------------- */

function normalizeInvitation(raw, context) {
  const colors = raw.colors && typeof raw.colors === 'object' ? raw.colors : {};
  return {
    headline: words(raw.headline, 120) || `${context.childName || 'Our little star'} is turning ${context.turningAge || 'one more'}`,
    whatsapp: cleanMultiline(raw.whatsapp, 1200),
    instagram: cleanMultiline(raw.instagram, 1200),
    facebook: cleanMultiline(raw.facebook, 1400),
    hashtags: list(raw.hashtags, 10, 40)
      .map((tag) => `#${tag.replace(/^#+/, '').replace(/[^a-z0-9_]/gi, '')}`)
      .filter((tag) => tag.length > 1),
    designNotes: cleanMultiline(raw.designNotes, 900),
    imagePrompt: words(raw.imagePrompt, 240),
    colors: {
      primary: safeHex(colors.primary),
      secondary: safeHex(colors.secondary, '#7a5af8'),
    },
  };
}

function normalizeCutout(raw, context) {
  return {
    subject: words(raw.subject, 120) || context.childName || 'Birthday star',
    artDirection: cleanMultiline(raw.artDirection, 900),
    poses: list(raw.poses, 6, 140),
    backgrounds: list(raw.backgrounds, 6, 140),
    exportSizes: list(raw.exportSizes, 6, 60),
    tips: list(raw.tips, 8, 180),
  };
}

function normalizeIntroVideo(raw, context) {
  const scenes = (Array.isArray(raw.scenes) ? raw.scenes : [])
    .map((scene) => ({
      time: clean(scene && scene.time, 24),
      title: words(scene && scene.title, 80),
      visual: cleanMultiline(scene && scene.visual, 500),
      voiceover: cleanMultiline(scene && scene.voiceover, 500),
    }))
    .filter((scene) => scene.visual || scene.voiceover)
    .slice(0, 10);
  return {
    title: words(raw.title, 100) || `${context.childName || 'Birthday'} — the intro`,
    logline: cleanMultiline(raw.logline, 500),
    musicMood: words(raw.musicMood, 120),
    aspectRatio: ASPECT_RATIOS.includes(clean(raw.aspectRatio, 10)) ? clean(raw.aspectRatio, 10) : '9:16',
    scenes,
    caption: cleanMultiline(raw.caption, 600),
  };
}

function normalizeMenu(raw, context) {
  return {
    menuName: words(raw.menuName, 100) || `${context.childName || 'Birthday'} menu`,
    theme: words(raw.theme, 120),
    snacks: list(raw.snacks, 10, 160),
    mains: list(raw.mains, 10, 160),
    desserts: list(raw.desserts, 8, 160),
    drinks: list(raw.drinks, 8, 160),
    notes: list(raw.notes, 8, 220),
    budgetTip: cleanMultiline(raw.budgetTip, 500),
  };
}

function normalizeSpecial(raw, context) {
  return {
    title: words(raw.title, 100) || `A special touch for ${context.childName || 'the birthday star'}`,
    idea: cleanMultiline(raw.idea, 1600),
    howItWorks: list(raw.howItWorks, 10, 220),
    timing: words(raw.timing, 120),
    budget: clean(raw.budget, 80),
    wowFactor: cleanMultiline(raw.wowFactor, 500),
  };
}

function normalizeBackground(raw) {
  const colors = raw.colors && typeof raw.colors === 'object' ? raw.colors : {};
  const palette = {
    primary: safeHex(colors.primary, '#ff6b9d'),
    secondary: safeHex(colors.secondary, '#7a5af8'),
    background: safeHex(colors.background, '#fff7fb'),
    text: safeHex(colors.text, '#2a1a30'),
  };
  const pattern = BACKGROUND_PATTERNS.includes(clean(raw.pattern, 30)) ? clean(raw.pattern, 30) : 'confetti';
  const overlay = Math.max(0, Math.min(0.7, Number(raw.overlay) || 0.22));
  return {
    name: words(raw.name, 100) || 'Custom birthday backdrop',
    description: cleanMultiline(raw.description, 500),
    colors: palette,
    pattern,
    overlay,
    css: backgroundCss(palette, pattern, overlay),
  };
}

function normalizeSong(raw) {
  const lyrics = (Array.isArray(raw.lyrics) ? raw.lyrics : [])
    .map((verse) => ({
      section: words(verse && verse.section, 40) || 'Verse',
      lines: list(verse && verse.lines, 8, 180),
    }))
    .filter((verse) => verse.lines.length)
    .slice(0, 6);
  const melody = (Array.isArray(raw.melody) ? raw.melody : [])
    .map((note) => clean(note, 8))
    .filter((note) => NOTE_RE.test(note))
    .slice(0, 24);
  return {
    title: words(raw.title, 100) || 'Happy Birthday, Little Star',
    style: words(raw.style, 80) || 'pop',
    tempo: Math.max(55, Math.min(180, Number(raw.tempo) || 100)),
    lyrics,
    melody: melody.length ? melody : NOTE_FALLBACK.slice(),
    singAlong: cleanMultiline(raw.singAlong, 240),
  };
}

function normalizeStatus(raw) {
  return {
    status: cleanMultiline(raw.status, 280),
    caption: cleanMultiline(raw.caption, 500),
    emoji: clean(raw.emoji, 12),
    hashtags: list(raw.hashtags, 10, 40)
      .map((tag) => `#${tag.replace(/^#+/, '').replace(/[^a-z0-9_]/gi, '')}`)
      .filter((tag) => tag.length > 1),
    imageIdea: cleanMultiline(raw.imageIdea, 500),
    bestTime: words(raw.bestTime, 80),
  };
}

function normalizeElementOutput(elementId, raw, context = {}) {
  const id = canonicalElementId(elementId);
  const doc = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  if (!id) return { ok: false, content: null, errors: ['Unknown AI element.'] };
  if (!Object.keys(doc).length) return { ok: false, content: null, errors: ['The AI must return a JSON object.'] };

  let content;
  if (id === 'invitation') content = normalizeInvitation(doc, context);
  else if (id === 'cutout') content = normalizeCutout(doc, context);
  else if (id === 'introVideo') content = normalizeIntroVideo(doc, context);
  else if (id === 'menu') content = normalizeMenu(doc, context);
  else if (id === 'special') content = normalizeSpecial(doc, context);
  else if (id === 'background') content = normalizeBackground(doc);
  else if (id === 'song') content = normalizeSong(doc);
  else if (id === 'status') content = normalizeStatus(doc);
  else content = { note: cleanMultiline(doc.note, 500) || 'Use the AI theme studio for this element.' };

  const errors = [];
  if (id === 'invitation' && !content.whatsapp && !content.instagram && !content.facebook) {
    errors.push('At least one invitation caption is required.');
  }
  if (id === 'introVideo' && !content.scenes.length) errors.push('At least one video scene is required.');
  if (id === 'menu' && !content.mains.length && !content.snacks.length) errors.push('The menu needs at least one dish.');
  if (id === 'special' && !content.idea) errors.push('A signature idea is required.');
  if (id === 'background' && !content.css) errors.push('A background style is required.');
  if (id === 'song' && !content.lyrics.length) errors.push('The song needs lyrics.');
  if (id === 'status' && !content.status) errors.push('A WhatsApp status is required.');

  return { ok: errors.length === 0, content: errors.length ? null : content, errors };
}

function backgroundCss(colors, pattern, overlay) {
  const primary = safeHex(colors.primary, '#ff6b9d');
  const secondary = safeHex(colors.secondary, '#7a5af8');
  const background = safeHex(colors.background, '#fff7fb');
  const alpha = Math.max(0, Math.min(0.7, Number(overlay) || 0.22));
  const tint = (hex, value) => `${hex}${Math.round(value * 255).toString(16).padStart(2, '0')}`;
  const patterns = {
    aurora: `radial-gradient(circle at 18% 12%, ${tint(primary, alpha + 0.12)} 0 22%, transparent 42%), radial-gradient(circle at 84% 26%, ${tint(secondary, alpha + 0.08)} 0 24%, transparent 48%), linear-gradient(135deg, ${background}, ${background})`,
    confetti: `radial-gradient(circle at 12% 18%, ${tint(primary, alpha + 0.2)} 0 3px, transparent 4px), radial-gradient(circle at 74% 12%, ${tint(secondary, alpha + 0.15)} 0 2px, transparent 3px), radial-gradient(circle at 42% 78%, ${tint(primary, alpha + 0.1)} 0 2.5px, transparent 3.5px), linear-gradient(135deg, ${background}, ${background})`,
    bubbles: `radial-gradient(circle at 16% 22%, ${tint(primary, alpha + 0.05)} 0 18%, transparent 20%), radial-gradient(circle at 82% 68%, ${tint(secondary, alpha)} 0 14%, transparent 16%), linear-gradient(135deg, ${background}, ${background})`,
    waves: `repeating-radial-gradient(ellipse at 50% 120%, transparent 0 34px, ${tint(primary, alpha)} 36px 39px), linear-gradient(135deg, ${background}, ${background})`,
    stars: `radial-gradient(circle at 14% 18%, ${tint(primary, alpha + 0.28)} 0 2px, transparent 3px), radial-gradient(circle at 84% 24%, ${tint(secondary, alpha + 0.22)} 0 1.5px, transparent 2.5px), radial-gradient(circle at 46% 88%, ${tint(primary, alpha + 0.18)} 0 2px, transparent 3px), linear-gradient(135deg, ${background}, ${background})`,
    stripes: `repeating-linear-gradient(45deg, ${tint(primary, alpha * 0.8)} 0 12px, transparent 12px 26px), linear-gradient(135deg, ${background}, ${background})`,
    clouds: `radial-gradient(ellipse at 20% 20%, ${tint(primary, alpha)} 0 18%, transparent 19%), radial-gradient(ellipse at 78% 34%, ${tint(secondary, alpha * 0.8)} 0 22%, transparent 23%), linear-gradient(135deg, ${background}, ${background})`,
  };
  const body = patterns[pattern] || patterns.confetti;
  return `background: ${body}; background-blend-mode: normal;`;
}

/* --------------------------------- prompts --------------------------------- */

const SYSTEM_PROMPT = [
  'You are the AI Elements planner for a birthday website platform.',
  'Return ONE valid JSON object only. Do not use markdown, HTML, code fences or commentary.',
  'Never invent URLs, prices that were not supplied, personal data or promises the platform cannot keep.',
  'Keep copy warm, specific and practical. Respect the supplied language, age group and dietary needs.',
  'If a field is unknown, use an empty string or an empty array instead of guessing.',
].join('\n');

const SCHEMAS = {
  invitation: `{
  "headline": "short invitation headline",
  "whatsapp": "complete WhatsApp message with line breaks",
  "instagram": "Instagram caption",
  "facebook": "Facebook post",
  "hashtags": ["without #"],
  "designNotes": "visual direction for the invitation card",
  "imagePrompt": "short scene description, no URLs",
  "colors": { "primary": "#RRGGBB", "secondary": "#RRGGBB" }
}`,
  cutout: `{
  "subject": "who the cutout features",
  "artDirection": "how the cutout should look and feel",
  "poses": ["pose or expression ideas"],
  "backgrounds": ["backdrop ideas"],
  "exportSizes": ["e.g. 1080x1080 WhatsApp DP"],
  "tips": ["practical cutout or photo tips"]
}`,
  introVideo: `{
  "title": "video title",
  "logline": "one-sentence story",
  "musicMood": "music direction",
  "aspectRatio": "9:16",
  "scenes": [
    { "time": "0-3s", "title": "shot title", "visual": "what the viewer sees", "voiceover": "exact words to say" }
  ],
  "caption": "post caption for the video"
}`,
  menu: `{
  "menuName": "menu title",
  "theme": "food theme",
  "snacks": ["items"],
  "mains": ["items"],
  "desserts": ["items"],
  "drinks": ["items"],
  "notes": ["practical serving or allergy notes"],
  "budgetTip": "one concrete budget tip"
}`,
  special: `{
  "title": "name of the special touch",
  "idea": "what happens and why it fits",
  "howItWorks": ["step by step"],
  "timing": "when to run it",
  "budget": "estimated cost or range",
  "wowFactor": "the moment guests will remember"
}`,
  background: `{
  "name": "background name",
  "description": "short visual description",
  "colors": { "primary": "#RRGGBB", "secondary": "#RRGGBB", "background": "#RRGGBB", "text": "#RRGGBB" },
  "pattern": "aurora | confetti | bubbles | waves | stars | stripes | clouds",
  "overlay": 0.22
}`,
  song: `{
  "title": "song title",
  "style": "music style",
  "tempo": 100,
  "lyrics": [
    { "section": "Verse 1", "lines": ["line one", "line two"] }
  ],
  "melody": ["C5", "E5", "G5", "E5", "D5", "F5", "A5", "G5"],
  "singAlong": "the one line everyone can shout together"
}`,
  status: `{
  "status": "WhatsApp status under 280 characters",
  "caption": "Instagram-story caption",
  "emoji": "a few emoji",
  "hashtags": ["without #"],
  "imageIdea": "what photo or graphic to pair it with",
  "bestTime": "when to post"
}`,
};

function contextLines(context = {}) {
  const details = context.details && typeof context.details === 'object' ? context.details : {};
  const rows = [
    ['Child', details.childName || context.childName],
    ['Turning age', details.turningAge || context.turningAge],
    ['Party date', details.partyDate || context.partyDate],
    ['Venue', details.venueName || context.venueName],
    ['Address', details.venueAddress || context.venueAddress],
    ['Parent note', details.eventDescription || context.eventDescription],
  ];
  return rows
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([label, value]) => `${label}: ${clean(value, 500)}`)
    .join('\n');
}

function optionsLines(options = {}) {
  return Object.entries(options && typeof options === 'object' ? options : {})
    .map(([key, value]) => [key, clean(value, 160)])
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n');
}

function buildUserPrompt(elementId, { prompt = '', details = {}, options = {} } = {}) {
  const element = AI_ELEMENT_BY_ID[elementId];
  return [
    `Create the "${element ? element.name : elementId}" element for this birthday.`,
    contextLines({ details }),
    optionsLines(options),
    prompt ? `Parent request: ${cleanMultiline(prompt, 1200)}` : '',
    'Return exactly this shape:',
    SCHEMAS[elementId] || '{"note":"..."}',
    'Keep the total JSON response focused and under roughly 1200 words.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/* --------------------------------- mocks ----------------------------------- */

function mockContext(details = {}) {
  return {
    childName: clean(details.childName, 60) || 'Aarav',
    turningAge: Number(details.turningAge) || 7,
    partyDate: clean(details.partyDate, 80),
    venueName: clean(details.venueName, 120) || 'the party venue',
  };
}

function mockOutput(elementId, details = {}, options = {}, prompt = '') {
  const ctx = mockContext(details);
  const name = ctx.childName;
  const age = ctx.turningAge;
  const vibe = clean(prompt, 120) || clean(options.mood || options.theme || options.style, 80) || 'colourful';
  if (elementId === 'invitation') {
    return {
      headline: `${name} is turning ${age}!`,
      whatsapp: `🎉 You're invited!\n\n${name} is turning ${age} and we would love you there.\n\n📍 ${ctx.venueName}\n🗓️ ${ctx.partyDate || 'Party date coming soon'}\n\nCome for cake, games and a lot of giggles. Please RSVP so we can plan the fun. 💛`,
      instagram: `Cake, confetti and one very excited ${age}-year-old. 🎂✨\n\n${name} is turning ${age} and this party needs you in the photos. Tap the invite for the details.\n\n#BirthdayParty #Turning${age}`,
      facebook: `Please join us to celebrate ${name}'s ${age}th birthday at ${ctx.venueName}. There will be cake, games and plenty of photo moments. RSVP using the invitation link so we can save you a slice.`,
      hashtags: [`${name.replace(/\s+/g, '')}Turns${age}`, 'BirthdayParty', 'PartyTime'],
      designNotes: `Use a ${vibe} invitation with one clear hero photo, the age as the biggest number and the venue/date in a simple footer.`,
      imagePrompt: `${vibe} birthday invitation with balloons and confetti around ${name}`,
      colors: { primary: '#ff6b9d', secondary: '#7a5af8' },
    };
  }
  if (elementId === 'cutout') {
    return {
      subject: clean(options.subject, 80) || name,
      artDirection: `Make the cutout feel like a ${clean(options.style, 60) || 'sticker'} from a ${vibe} birthday world. Keep the edge clean and leave breathing room around the head and hands.`,
      poses: ['One joyful jump with arms up', 'Holding a slice of cake toward the camera', 'A calm portrait with a party hat'],
      backgrounds: ['A paper-confetti backdrop', 'A transparent sticker with a thick white outline', 'A soft balloon arch with warm light'],
      exportSizes: ['1080 x 1080 WhatsApp DP', '1080 x 1920 story', '2000px transparent PNG for print'],
      tips: ['Use a photo with a plain, contrasting background', 'Avoid loose hair against a busy background', 'Check the cutout at 100% zoom before exporting'],
    };
  }
  if (elementId === 'introVideo') {
    return {
      title: `${name}'s Big Day`,
      logline: `A ${clean(options.duration, 30) || '30 second'} burst of colour that turns the invitation into a tiny movie.`,
      musicMood: `${clean(options.mood, 40) || 'magical'} pop with a bright build`,
      aspectRatio: ASPECT_RATIOS.includes(options.format) ? options.format : '9:16',
      scenes: [
        { time: '0-3s', title: 'The invitation arrives', visual: 'Close-up of a confetti envelope opening; the child’s name pops out in bold type.', voiceover: 'Something very special is about to happen…' },
        { time: '3-8s', title: 'Meet the star', visual: `A favourite photo of ${name} surrounded by floating balloons and a soft glow.`, voiceover: `${name} is turning ${age}!` },
        { time: '8-14s', title: 'The party world', visual: 'Venue, date and a quick flash of cake, games and friends.', voiceover: `Join us at ${ctx.venueName} for cake, games and a whole lot of giggles.` },
        { time: '14-20s', title: 'The invitation', visual: 'The full invitation card slides in with RSVP details.', voiceover: 'Tap the invitation and save your spot.' },
      ],
      caption: `A little movie for a very big day. 🎬🎂 ${name} is turning ${age} — details in the invitation.`,
    };
  }

  if (elementId === 'menu') {
    return {
      menuName: `${name}'s ${age}th Birthday Menu`,
      theme: 'Little-bites party table',
      snacks: ['Mini vegetable cutlets', 'Cheese and corn cups', 'Fruit skewers'],
      mains: ['Paneer tikka sliders', 'Mini margherita pizzas', 'Rainbow pasta'],
      desserts: ['Birthday cake', 'Chocolate truffle bites', 'Ice-cream cups'],
      drinks: ['Fresh lime soda', 'Mango milkshake', 'Water station'],
      notes: ['Keep one nut-free table clearly labelled', 'Serve mains in small portions so children can graze', 'Plan two extra portions per adult'],
      budgetTip: 'Put the cake and one signature snack at the centre of the table; simple fillers keep the spread generous without stretching the budget.',
    };
  }
  if (elementId === 'special') {
    return {
      title: 'The Birthday Time Capsule',
      idea: `Give every guest a small card to write one wish or memory for ${name}. Seal the cards in a decorated box and open it on the next birthday. It is calm enough for a home party, costs very little and gives every guest a real part in the day.`,
      howItWorks: ['Set up a small wish-writing station with cards and pens', 'Ask guests to add their card during cake time', 'Seal the box together and write the opening date on top', 'Keep it with the birthday keepsakes'],
      timing: 'After cake, before presents',
      budget: '₹300–₹800 for cards, pens and a reusable box',
      wowFactor: `${name} gets a box of memories from every person in the room — and a new tradition for next year.`,
    };
  }
  if (elementId === 'background') {
    return {
      name: `${vibe} birthday backdrop`,
      description: `A ${clean(options.mood, 40) || 'playful'} backdrop with soft light, confetti and enough contrast for white invitation cards.`,
      colors: { primary: '#ff6b9d', secondary: '#7a5af8', background: '#fff7fb', text: '#2a1a30' },
      pattern: BACKGROUND_PATTERNS.includes(options.pattern) ? options.pattern : 'confetti',
      overlay: 0.2,
    };
  }
  if (elementId === 'song') {
    return {
      title: `${name}'s Birthday Song`,
      style: clean(options.genre, 60) || 'pop',
      tempo: 104,
      lyrics: [
        { section: 'Verse 1', lines: ['Today the candles are shining bright', `${name} is the star of the night`, 'Balloons are dancing, the cake is tall', 'This is the best birthday of them all'] },
        { section: 'Chorus', lines: ['Happy birthday, happy birthday', 'Make a wish and clap along', 'Happy birthday, happy birthday', `${name}, this day is your song`] },
      ],
      melody: ['C5', 'E5', 'G5', 'E5', 'D5', 'F5', 'A5', 'G5', 'C5', 'E5', 'G5', 'C6'],
      singAlong: `Happy birthday, ${name} — make a wish and clap along!`,
    };
  }
  if (elementId === 'status') {
    return {
      status: `🎂 ${name} turns ${age} today! Cake, balloons and a very excited birthday star. ${options.includeCountdown === 'yes' ? `Countdown to the party: ${ctx.partyDate || 'coming soon'}!` : 'Wish us a happy one!'}`,
      caption: `The sweetest day of the year. ✨ ${name} is turning ${age} and we are ready for cake.`,
      emoji: '🎂🎈✨',
      hashtags: [`${name.replace(/\s+/g, '')}Turns${age}`, 'BirthdayVibes', 'CakeTime'],
      imageIdea: `A close-up of ${name} laughing beside the cake, with the age shown as a big number sticker.`,
      bestTime: 'Morning of the party, then again after cake',
    };
  }
  return { note: 'Use the AI theme studio for this element.' };
}

/* -------------------------------- generation -------------------------------- */

function extractJson(text) {
  let value = String(text === undefined || text === null ? '' : text).trim();
  value = value.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = value.indexOf('{');
  const end = value.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The AI response did not contain a JSON object.');
  return JSON.parse(value.slice(start, end + 1));
}

async function generateElement({
  elementId,
  prompt = '',
  details = {},
  options = {},
  settings,
  provider = '',
  env = process.env,
} = {}) {
  const id = canonicalElementId(elementId);
  const element = AI_ELEMENT_BY_ID[id];
  if (!id || !element) throw new AiThemeError('Unknown AI element.', 404);
  if (id === 'theme') throw new AiThemeError('Use the AI theme studio to generate a theme.', 400);

  const text = cleanMultiline(prompt, 1200);
  const requestedOptions = options && typeof options === 'object' ? options : {};
  const system = `${SYSTEM_PROMPT}\n\nELEMENT: ${element.name}\n${SCHEMAS[id] || ''}`;
  const user = buildUserPrompt(id, { prompt: text, details, options: requestedOptions });
  const maxTokens = id === 'introVideo' || id === 'song' ? 1900 : 1400;

  let previousErrors = [];
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const completion = await completeJson({
        settings,
        provider,
        system,
        user:
          attempt === 2 && previousErrors.length
            ? `${user}\n\nIMPORTANT: The previous answer was rejected: ${previousErrors.join(' ')} Fix every problem and return valid JSON.`
            : user,
        maxTokens,
        temperature: 0.72,
        env,
      });
      if (completion.mock) {
        const result = normalizeElementOutput(id, mockOutput(id, details, requestedOptions, text), mockContext(details));
        if (!result.ok) throw new AiThemeError('The built-in AI Element demo output is invalid.', 500);
        return { content: result.content, provider: completion.provider, model: completion.model, mock: true, attempts: 0 };
      }
      const parsed = extractJson(completion.text);
      const result = normalizeElementOutput(id, parsed, mockContext(details));
      if (!result.ok) {
        previousErrors = result.errors;
        lastError = new AiThemeError(`The AI element did not pass validation: ${result.errors.join(' ')}`, 422, {
          errors: result.errors,
          retryable: true,
        });
        continue;
      }
      return {
        content: result.content,
        provider: completion.provider,
        model: completion.model,
        mock: false,
        attempts: attempt,
      };
    } catch (err) {
      lastError =
        err instanceof AiThemeError
          ? err
          : new AiThemeError(`The AI provider returned unusable JSON (${err.message}).`, 422, { retryable: true });
      previousErrors = [lastError.message];
      if (lastError.details && lastError.details.fatal) break;
    }
  }
  throw lastError || new AiThemeError('The AI provider did not return an AI element.', 502);
}

function publicElement(element, flags = {}, latest = null) {
  return {
    id: element.id,
    name: element.name,
    icon: element.icon,
    tagline: element.tagline,
    description: element.description,
    outputLabel: element.outputLabel,
    dailyLimit: element.dailyLimit,
    fields: element.fields,
    included: flags[element.id] === true,
    latest: latest
      ? {
          id: latest.id,
          createdAt: latest.createdAt || null,
          title: clean(latest.title, 120),
        }
      : null,
  };
}

module.exports = {
  AI_ELEMENTS,
  AI_ELEMENT_IDS,
  AI_ELEMENT_BY_ID,
  PLAN_DEFAULT_ELEMENTS,
  BACKGROUND_PATTERNS,
  ASPECT_RATIOS,
  OUTPUT_FORMATS,
  canonicalElementId,
  defaultElementIds,
  normalizeAiElements,
  aiElementIncluded,
  planElementNames,
  normalizeElementOutput,
  backgroundCss,
  safeHex,
  buildUserPrompt,
  mockOutput,
  generateElement,
  publicElement,
};







