'use strict';

/**
 * The Party HQ panel catalogue shared by the platform default, plan-level
 * permissions and per-site overrides.
 *
 * Resolution order, lowest priority first:
 *   1. the platform default in config/adminPanels
 *   2. the tenant's plan in config/platform.plans[].adminPanels
 *   3. the site override in config/adminPanels.overrides[slug]
 */

const ADMIN_PANEL_SECTIONS = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Guest, RSVP and gift totals.',
    defaultEnabled: true,
    items: [
      { id: 'stats', label: 'Stat cards' },
      { id: 'food', label: 'Food plan card' },
      { id: 'actions', label: 'Quick actions card' },
    ],
  },
  {
    id: 'guests',
    label: 'Guests',
    description: 'Guest list, phone numbers and spreadsheet imports.',
    defaultEnabled: true,
    items: [
      { id: 'add', label: 'Add one guest' },
      { id: 'import', label: 'Upload a spreadsheet' },
      { id: 'list', label: 'Guest list & export' },
      { id: 'share', label: 'Shared invites' },
    ],
  },
  {
    id: 'rsvps',
    label: 'RSVPs',
    description: 'Answers, the food plan and the RSVP questions.',
    defaultEnabled: true,
    items: [
      { id: 'stats', label: 'Answer totals' },
      { id: 'form', label: 'RSVP form & menu' },
      { id: 'answers', label: 'Answers table' },
    ],
  },
  {
    id: 'gifts',
    label: 'Gifts',
    description: 'Gift registry and guest claims.',
    defaultEnabled: true,
    items: [
      { id: 'form', label: 'Add / edit a gift' },
      { id: 'list', label: 'Registry table' },
    ],
  },
  {
    id: 'content',
    label: 'Invitation',
    description: 'Wording, section switches and the child profiles.',
    defaultEnabled: true,
    items: [
      { id: 'branding', label: 'Branding & hero' },
      { id: 'party', label: 'Party & venue' },
      { id: 'children', label: 'Birthday children' },
      { id: 'video', label: 'Hero video & notes' },
      { id: 'headings', label: 'Section headings' },
      { id: 'toggles', label: 'Visible sections' },
      { id: 'extra', label: 'Extra sections' },
    ],
  },
  {
    id: 'media',
    label: 'Photos',
    description: 'Drive folders and uploaded photos and clips.',
    defaultEnabled: true,
    items: [
      { id: 'form', label: 'Add media' },
      { id: 'list', label: 'Media table' },
    ],
  },
  {
    id: 'ambience',
    label: 'Background',
    description: 'Background slides, music and the intro clip.',
    defaultEnabled: true,
    items: [
      { id: 'slides', label: 'Background slides' },
      { id: 'music', label: 'Background music' },
      { id: 'clips', label: 'Video carousel' },
      { id: 'photos', label: 'Photo gallery' },
    ],
  },
  {
    id: 'fonts',
    label: 'Fonts & colours',
    description: 'Typography and the colour palette.',
    defaultEnabled: true,
    items: [
      { id: 'type', label: 'Type controls' },
      { id: 'colours', label: 'Colour palette' },
      { id: 'preview', label: 'Live preview' },
    ],
  },
  {
    id: 'otp',
    label: 'SMS budget',
    description: 'Guest sign-in codes, the budget and top-up requests.',
    defaultEnabled: true,
    items: [
      { id: 'stats', label: 'Credit totals' },
      { id: 'budget', label: 'Budget & limits' },
      { id: 'requests', label: 'Top-up requests' },
      { id: 'log', label: 'Codes sent log' },
    ],
  },
  {
    id: 'settings',
    label: 'Settings',
    description: 'Admin password, guest link and the activity log.',
    defaultEnabled: true,
    items: [
      { id: 'password', label: 'Admin password' },
      { id: 'connection', label: 'Storage & guest link' },
      { id: 'platform', label: 'Platform settings note' },
      { id: 'activity', label: 'Activity log' },
    ],
  },
];

const ADMIN_PANEL_IDS = ADMIN_PANEL_SECTIONS.map((section) => section.id);
const ADMIN_PANEL_ITEMS = ADMIN_PANEL_SECTIONS.flatMap((section) =>
  section.items.map((item) => ({ ...item, panel: section.id, key: `${section.id}.${item.id}` }))
);
const ADMIN_PANEL_ITEM_IDS = ADMIN_PANEL_ITEMS.map((item) => item.key);
const SECTION_BY_ID = Object.fromEntries(ADMIN_PANEL_SECTIONS.map((section) => [section.id, section]));
const ITEM_BY_KEY = Object.fromEntries(ADMIN_PANEL_ITEMS.map((item) => [item.key, item]));

const cleanSlug = (value) =>
  String(value === undefined || value === null ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

/** A complete stored document, no matter how old or hand-edited it is. */
function normalizeDoc(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const stored = doc.sections && typeof doc.sections === 'object' ? doc.sections : {};
  const sections = {};

  for (const def of ADMIN_PANEL_SECTIONS) {
    const row = stored[def.id] && typeof stored[def.id] === 'object' ? stored[def.id] : {};
    const storedItems = row.items && typeof row.items === 'object' ? row.items : {};
    const items = {};
    for (const item of def.items) {
      items[item.id] = storedItems[item.id] === undefined ? true : Boolean(storedItems[item.id]);
    }
    sections[def.id] = {
      enabled: row.enabled === undefined ? def.defaultEnabled : Boolean(row.enabled),
      items,
    };
  }

  const overrides = {};
  const rawOverrides = doc.overrides && typeof doc.overrides === 'object' ? doc.overrides : {};
  for (const [slug, values] of Object.entries(rawOverrides)) {
    const id = cleanSlug(slug);
    if (!id || !values || typeof values !== 'object') continue;
    const row = {};
    for (const panelId of ADMIN_PANEL_IDS) {
      if (typeof values[panelId] === 'boolean') row[panelId] = values[panelId];
    }
    const storedItems = values.items && typeof values.items === 'object' ? values.items : {};
    const items = {};
    for (const key of ADMIN_PANEL_ITEM_IDS) {
      if (typeof storedItems[key] === 'boolean') items[key] = storedItems[key];
    }
    if (Object.keys(items).length) row.items = items;
    if (Object.keys(row).length) overrides[id] = row;
  }

  return {
    sections,
    overrides,
    updatedAt: doc.updatedAt || null,
    updatedBy: doc.updatedBy || '',
  };
}

/**
 * Explicit plan overrides. Only booleans that differ from the platform default
 * need to be stored; the editor can still send 'inherit' to remove a value.
 */
function normalizePlanAccess(raw) {
  const doc = raw && typeof raw === 'object' ? raw : {};
  const sections = {};
  const items = {};

  const sectionSource = doc.sections && typeof doc.sections === 'object' ? doc.sections : doc;
  for (const def of ADMIN_PANEL_SECTIONS) {
    const value =
      sectionSource[def.id] && typeof sectionSource[def.id] === 'object'
        ? sectionSource[def.id].enabled
        : sectionSource[def.id];
    if (typeof value === 'boolean') sections[def.id] = value;
  }

  const itemSource = doc.items && typeof doc.items === 'object' ? doc.items : {};
  for (const [key, value] of Object.entries(itemSource)) {
    if (typeof value !== 'boolean') continue;
    if (ITEM_BY_KEY[key]) items[key] = value;
  }

  // Also accept the panel-tree shape the plan editor may submit:
  // { guests: { items: { share: false } } }.
  for (const def of ADMIN_PANEL_SECTIONS) {
    const row = sectionSource[def.id];
    if (!row || typeof row !== 'object' || !row.items || typeof row.items !== 'object') continue;
    for (const item of def.items) {
      if (typeof row.items[item.id] === 'boolean') items[`${def.id}.${item.id}`] = row.items[item.id];
    }
  }

  return { sections, items };
}

/** The plan editor shows the platform default beside every plan switch. */
function catalogue(defaultDoc) {
  const doc = normalizeDoc(defaultDoc);
  return ADMIN_PANEL_SECTIONS.map((def) => ({
    id: def.id,
    label: def.label,
    description: def.description,
    defaultEnabled: doc.sections[def.id].enabled,
    items: def.items.map((item) => ({
      id: item.id,
      key: `${def.id}.${item.id}`,
      label: item.label,
      defaultEnabled: doc.sections[def.id].items[item.id],
    })),
  }));
}

/**
 * One site's effective access. The site override wins over the plan, which wins
 * over the platform default. Sections and elements are independent switches.
 */
function resolveAccess(doc, slug, planAccess) {
  const base = normalizeDoc(doc);
  const plan = normalizePlanAccess(planAccess);
  const id = cleanSlug(slug);
  const override = (id && base.overrides[id]) || {};
  const overrideItems = override.items && typeof override.items === 'object' ? override.items : {};
  const panels = {};
  const items = {};

  for (const def of ADMIN_PANEL_SECTIONS) {
    const platformValue = base.sections[def.id].enabled;
    const planValue = plan.sections[def.id];
    panels[def.id] =
      override[def.id] !== undefined
        ? override[def.id]
        : planValue !== undefined
          ? planValue
          : platformValue;

    for (const item of def.items) {
      const key = `${def.id}.${item.id}`;
      const platformItem = base.sections[def.id].items[item.id];
      const planItem = plan.items[key];
      items[key] =
        overrideItems[key] !== undefined
          ? overrideItems[key]
          : planItem !== undefined
            ? planItem
            : platformItem;
    }
  }
  return { panels, items };
}

/** Compact summary for the Super Admin plan table and audit entries. */
function summarisePlanAccess(raw) {
  const plan = normalizePlanAccess(raw);
  return {
    sections: { ...plan.sections },
    items: { ...plan.items },
    sectionCount: Object.keys(plan.sections).length,
    itemCount: Object.keys(plan.items).length,
  };
}

module.exports = {
  ADMIN_PANEL_SECTIONS,
  ADMIN_PANEL_IDS,
  ADMIN_PANEL_ITEMS,
  ADMIN_PANEL_ITEM_IDS,
  SECTION_BY_ID,
  ITEM_BY_KEY,
  cleanSlug,
  normalizeDoc,
  normalizePlanAccess,
  catalogue,
  resolveAccess,
  summarisePlanAccess,
};

