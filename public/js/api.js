// Single fetch wrapper used by both pages. Adds the guest Bearer token or the
// admin key, normalises errors and can run fully offline in demo mode.

import {
  API_BASE,
  TENANT_SLUG,
  TOKEN_KEY,
  GUEST_KEY,
  SHARE_TOKEN_KEY,
  SHARE_KEY,
  ADMIN_KEY,
  DEFAULT_CONFIG,
  DEMO_GUEST,
  DEMO_GIFTS,
  DEMO_MEDIA,
  kidsForInvite,
} from './config.js';

export class ApiError extends Error {
  constructor(status, message, details) {
    super(message || 'Something went wrong.');
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

/* ------------------------------- local storage ----------------------------- */

function read(key, storage) {
  try {
    return storage.getItem(key) || '';
  } catch {
    return '';
  }
}

function write(key, value, storage) {
  try {
    storage.setItem(key, value);
  } catch {
    /* private mode / storage disabled - session just won't persist */
  }
}

function remove(key, storage) {
  try {
    storage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/**
 * The invitee token lives in localStorage (a remembered device) or, when the
 * Super Admin turns remembering off for this site, in sessionStorage so closing
 * the tab signs the guest out even inside the day window. `getToken` checks both;
 * the shorter-lived copy wins because a stale remembered token must not outlive
 * a tab-scoped sign-in on the same browser.
 */
export const getToken = () => read(TOKEN_KEY, sessionStorage) || read(TOKEN_KEY, localStorage);

export function setToken(token, options = {}) {
  if (options.remember === false) {
    write(TOKEN_KEY, token, sessionStorage);
    remove(TOKEN_KEY, localStorage);
  } else {
    write(TOKEN_KEY, token, localStorage);
    remove(TOKEN_KEY, sessionStorage);
  }
}

export const clearToken = () => {
  remove(TOKEN_KEY, localStorage);
  remove(TOKEN_KEY, sessionStorage);
};

export function getStoredGuest() {
  const raw = read(GUEST_KEY, localStorage);
  if (!raw) return null;
  try {
    const guest = JSON.parse(raw);
    return guest && guest.phone ? guest : null;
  } catch {
    return null;
  }
}

export const storeGuest = (guest) => write(GUEST_KEY, JSON.stringify(guest), localStorage);
export const clearGuest = () => remove(GUEST_KEY, localStorage);

/* ------------------------------ shared invites ----------------------------- */

export const getShareToken = () => read(SHARE_TOKEN_KEY, localStorage);
export const setShareToken = (token) => write(SHARE_TOKEN_KEY, token, localStorage);
export const clearShareToken = () => remove(SHARE_TOKEN_KEY, localStorage);

export function getStoredShare() {
  const raw = read(SHARE_KEY, localStorage);
  if (!raw) return null;
  try {
    const share = JSON.parse(raw);
    return share && share.token ? share : null;
  } catch {
    return null;
  }
}

export const storeShare = (share) => write(SHARE_KEY, JSON.stringify(share), localStorage);
export const clearShare = () => remove(SHARE_KEY, localStorage);

/*
 * Before sites were tenant-scoped, Party HQ stored its password session under
 * the single `admin_key` name. A host who was already signed in when tenancy
 * shipped should not be sent back to the password form merely because the new
 * page now uses `admin_key:<slug>`. The server still checks the token's tenant
 * claim on every request, so a legacy token from another site is rejected.
 */
const LEGACY_ADMIN_KEY = 'admin_key';

export const getAdminKey = () =>
  read(ADMIN_KEY, sessionStorage) || (ADMIN_KEY !== LEGACY_ADMIN_KEY ? read(LEGACY_ADMIN_KEY, sessionStorage) : '');
export const setAdminKey = (key) => write(ADMIN_KEY, key, sessionStorage);
export const clearAdminKey = () => {
  remove(ADMIN_KEY, sessionStorage);
  remove(LEGACY_ADMIN_KEY, sessionStorage);
};

/* --------------------------------- demo mode -------------------------------- */

let demoMode = false;

const demoState = {
  config: JSON.parse(JSON.stringify(DEFAULT_CONFIG)),
  media: DEMO_MEDIA.map((item) => ({ ...item })),
  gifts: DEMO_GIFTS.map((gift) => ({ ...gift, forKids: gift.forKids.slice() })),
  claims: {},
  rsvp: null,
  guest: { ...DEMO_GUEST },
  share: null,
};

export function setDemoMode(value) {
  demoMode = Boolean(value);
  return demoMode;
}

export const isDemoMode = () => demoMode;

function demoGiftView(gift) {
  const totalWanted = Math.max(1, Number(gift.totalWanted) || 1);
  const claimed = Math.min(totalWanted, Number(gift.claimed) || 0);
  return {
    ...gift,
    totalWanted,
    claimed,
    remaining: Math.max(0, totalWanted - claimed),
    shared: gift.forKids.length === 3,
    myQty: Number(demoState.claims[gift.id]) || 0,
  };
}

/** The demo-mode shape of GET /api/share (no server, so nothing is persisted). */
function demoSharePayload() {
  const share = demoState.share;
  return {
    settings: { enabled: true, maxReshares: 2, ttlDays: 14 },
    share: share || null,
    links: share ? [{ ...share, token: 'demo', name: demoState.guest.name, status: 'active' }] : [],
    active: share ? 1 : 0,
    totalViews: share ? Number(share.views) || 0 : 0,
    hops: 0,
  };
}

async function demoRequest(path, { method = 'GET', body } = {}) {
  await new Promise((resolve) => setTimeout(resolve, 180)); // pretend latency
  const route = `${method} ${path}`;

  switch (route) {
    case 'POST /api/check-guest':
      return { ok: true, ...demoState.guest };

    case 'POST /api/send-otp':
      return {
        ok: true,
        delivered: 'dev',
        devHint: 'Demo mode - any 6 digit code works.',
        expiresIn: 600,
        resendIn: 60,
        sendId: `demo-${Date.now()}`,
        budget: { remaining: 99, maxSends: 100, used: 1 },
      };

    case 'POST /api/otp/start':
      return { ok: true, sendId: `demo-${Date.now()}`, expiresIn: 900, budget: { remaining: 99 } };

    case 'POST /api/otp/cancel':
      return { ok: true, fallback: { enabled: true, after: 1, failed: body && body.failed ? 1 : 0, ready: Boolean(body && body.failed) } };

    case 'POST /api/otp/fallback':
      return {
        ok: true,
        code: '424242',
        expiresIn: 600,
        fallback: { enabled: true, after: 1, failed: 1, ready: true, issued: true },
      };

    case 'POST /api/otp/request':
      return { ok: true, duplicate: false, message: 'We let the hosts know. (Demo mode - nothing was saved.)' };

    case 'POST /api/verify-otp':
      return {
        ok: true,
        token: `demo-${Date.now()}`,
        ...demoState.guest,
        kids: kidsForInvite(demoState.guest.invitedBy),
      };

    case 'POST /api/firebase-session':
      return {
        ok: true,
        token: `demo-${Date.now()}`,
        ...demoState.guest,
        kids: kidsForInvite(demoState.guest.invitedBy),
      };

    case 'GET /api/config':
      return {
        ok: true,
        config: demoState.config,
        media: demoState.media,
        demo: { enabled: true },
        sms: { mode: 'fast2sms', provider: 'fast2sms', firebase: null },
      };

    case 'GET /api/rsvp/me':
      return { ok: true, rsvp: demoState.rsvp, guest: demoState.guest, readOnly: false, share: null };

    case 'POST /api/share': {
      demoState.share = {
        ...demoState.share,
        url: `${window.location.origin}${window.location.pathname}?share=demo0`,
        views: Number(demoState.share && demoState.share.views) || 0,
        createdAt: new Date().toISOString(),
      };
      return { ok: true, ...demoSharePayload() };
    }

    case 'GET /api/share':
      return { ok: true, ...demoSharePayload() };

    case 'DELETE /api/share/mine':
      demoState.share = null;
      return { ok: true, revoked: 1 };

    case 'POST /api/share/open':
      return {
        ok: true,
        token: `demo-share-${Date.now()}`,
        expiresIn: 14 * 24 * 60 * 60,
        readOnly: true,
        guest: { ...demoState.guest, kids: kidsForInvite(demoState.guest.invitedBy) },
        share: { token: body.token, depth: 0, maxReshares: 2, canReshare: true, views: 1, expiresAt: null },
      };

    case 'POST /api/share/reshare': {
      const depth = (Number(demoState.share && demoState.share.depth) || 0) + 1;
      return {
        ok: true,
        shared: { ...(demoState.share || {}), depth, url: `${window.location.origin}/?share=demo${depth}` },
        settings: { enabled: true, maxReshares: demoState.share ? demoState.share.maxReshares : 2, ttlDays: 14 },
      };
    }

    case 'POST /api/rsvp':
      demoState.rsvp = {
        guests: 1,
        veg: 1,
        nonVeg: 0,
        nonVegPreference: 'none',
        menuChoices: [],
        note: '',
        ...body,
        ...demoState.guest,
        updatedAt: new Date().toISOString(),
      };
      return { ok: true, rsvp: demoState.rsvp };

    case 'GET /api/gifts':
      return {
        ok: true,
        readOnly: false,
        gifts: demoState.gifts
          .filter((gift) => gift.forKids.length === 3 || gift.forKids.includes(demoState.guest.invitedBy))
          .map(demoGiftView),
      };

    case 'POST /api/gifts/claim': {
      const gift = demoState.gifts.find((item) => item.id === body.giftId);
      if (!gift) throw new ApiError(404, 'That gift is not on the list.');
      const view = demoGiftView(gift);
      const qty = Math.max(1, Math.min(10, Number(body.qty) || 1));
      if (view.remaining <= 0) throw new ApiError(409, 'Every unit of this gift has already been claimed.');
      if (qty > view.remaining) throw new ApiError(409, `Only ${view.remaining} left to claim.`);
      gift.claimed = view.claimed + qty;
      demoState.claims[gift.id] = view.myQty + qty;
      return { ok: true, gift: demoGiftView(gift) };
    }

    case 'POST /api/gifts/unclaim': {
      const gift = demoState.gifts.find((item) => item.id === body.giftId);
      if (!gift) throw new ApiError(404, 'That gift is not on the list.');
      const mine = Number(demoState.claims[gift.id]) || 0;
      gift.claimed = Math.max(0, (Number(gift.claimed) || 0) - mine);
      delete demoState.claims[gift.id];
      return { ok: true, gift: demoGiftView(gift) };
    }

    default:
      throw new ApiError(503, 'Demo mode only mocks the invitation. Start the server (npm start) for admin features.');
  }
}

/* -------------------------------- transport -------------------------------- */

async function request(path, { method = 'GET', body, admin = false, guest = true, timeout = 15000 } = {}) {
  if (demoMode) return demoRequest(path, { method, body });

  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  // Every API call is scoped to the site whose page made it. Without this a
  // guest signed into one birthday could read another one's data.
  if (TENANT_SLUG) headers['x-tenant'] = TENANT_SLUG;

  if (admin) {
    const key = getAdminKey();
    if (key) headers['x-admin-key'] = key;
  } else if (guest) {
    // A shared-invite session and a real sign-in never coexist: whichever exists is
    // the identity for the read routes (/api/rsvp/me, /api/gifts).
    const token = getToken() || getShareToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new ApiError(408, 'The server took too long to answer. Please try again.');
    }
    throw new ApiError(0, 'Cannot reach the server. Is it running? Start it with "npm start".');
  } finally {
    clearTimeout(timer);
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    throw new ApiError(
      response.status,
      (payload && payload.error) || `Request failed (HTTP ${response.status}).`,
      payload && payload.details
    );
  }

  return payload || {};
}

/* ---------------------------------- api ----------------------------------- */

export const api = {
  // public + guest
  checkGuest: (phone) => request('/api/check-guest', { method: 'POST', body: { phone }, guest: false }),
  sendOtp: (phone) => request('/api/send-otp', { method: 'POST', body: { phone }, guest: false }),
  verifyOtp: (phone, code) => request('/api/verify-otp', { method: 'POST', body: { phone, code }, guest: false }),
  firebaseSession: (idToken, sendId) =>
    request('/api/firebase-session', { method: 'POST', body: { idToken, sendId }, guest: false }),
  getConfig: () => request('/api/config', { guest: false }),
  startOtp: (phone) => request('/api/otp/start', { method: 'POST', body: { phone }, guest: false }),
  cancelOtp: (phone, sendId, failed, reason) =>
    request('/api/otp/cancel', {
      method: 'POST',
      body: { phone, sendId, failed: Boolean(failed), reason: reason || '' },
      guest: false,
    }),
  screenCode: (phone) => request('/api/otp/fallback', { method: 'POST', body: { phone }, guest: false }),
  requestOtp: (phone, message) =>
    request('/api/otp/request', { method: 'POST', body: { phone, message }, guest: false }),
  getRsvp: () => request('/api/rsvp/me'),
  saveRsvp: (payload) => request('/api/rsvp', { method: 'POST', body: payload }),
  getGifts: () => request('/api/gifts'),
  claimGift: (giftId, qty) => request('/api/gifts/claim', { method: 'POST', body: { giftId, qty } }),
  unclaimGift: (giftId) => request('/api/gifts/unclaim', { method: 'POST', body: { giftId } }),

  // shared invites: a guest mints a link, a relative opens / passes it on
  getShare: () => request('/api/share'),
  createShare: () => request('/api/share', { method: 'POST', body: {} }),
  revokeShare: () => request('/api/share/mine', { method: 'DELETE' }),
  openShare: (token) => request('/api/share/open', { method: 'POST', body: { token }, guest: false }),
  reshare: () => request('/api/share/reshare', { method: 'POST', body: {} }),

  // admin dashboard
  admin: {
    login: (password) => request('/api/admin/login', { method: 'POST', body: { password }, admin: false }),
    logout: () => request('/api/admin/logout', { method: 'POST', body: {}, admin: false, guest: false }),
    getConfig: () => request('/api/admin/config', { admin: true }),
    saveConfig: (config) => request('/api/admin/config', { method: 'POST', body: config, admin: true }),
    getGuests: () => request('/api/admin/guests', { admin: true }),
    addGuest: (guest) => request('/api/admin/guests', { method: 'POST', body: guest, admin: true }),
    importGuests: (rows) => request('/api/admin/guests/import', { method: 'POST', body: { rows }, admin: true, timeout: 60000 }),
    removeGuest: (phone) => request(`/api/admin/guests/${encodeURIComponent(phone)}`, { method: 'DELETE', admin: true }),
    getMarketplace: (params) => {
      const query =
        params && typeof params === 'object'
          ? new URLSearchParams(
              Object.entries(params).filter(([, value]) => value !== undefined && value !== null && value !== '')
            ).toString()
          : '';
      return request(`/api/dashboard/marketplace${query ? `?${query}` : ''}`, { admin: true });
    },
    addMarketplaceGift: (gift) =>
      request('/api/dashboard/marketplace/gifts', { method: 'POST', body: gift, admin: true }),
    getRsvps: () => request('/api/admin/rsvps', { admin: true }),
    getShares: () => request('/api/admin/shares', { admin: true }),
    saveShareSettings: (settings) => request('/api/admin/shares/settings', { method: 'POST', body: settings, admin: true }),
    revokeShare: (token) => request(`/api/admin/shares/${encodeURIComponent(token)}`, { method: 'DELETE', admin: true }),
    revokeAllShares: () => request('/api/admin/shares/revoke-all', { method: 'POST', body: {}, admin: true }),
    getGifts: () => request('/api/admin/gifts', { admin: true }),
    saveGift: (gift) => request('/api/admin/gifts', { method: 'POST', body: gift, admin: true }),
    deleteGift: (id) => request(`/api/admin/gifts/${encodeURIComponent(id)}`, { method: 'DELETE', admin: true }),
    getMedia: () => request('/api/admin/media', { admin: true }),
    saveMedia: (item) => request('/api/admin/media', { method: 'POST', body: item, admin: true }),
    deleteMedia: (id) => request(`/api/admin/media/${encodeURIComponent(id)}`, { method: 'DELETE', admin: true }),
    checkFolder: (folder) =>
      request('/api/admin/drive/folder', { method: 'POST', body: folder, admin: true, timeout: 20000 }),
    changePassword: (newPassword) => request('/api/admin/password', { method: 'POST', body: { newPassword }, admin: true }),
    getSettings: () => request('/api/admin/settings', { admin: true }),
    saveSettings: (settings) => request('/api/admin/settings', { method: 'POST', body: settings, admin: true }),
    testFirebase: () => request('/api/admin/firebase-test', { method: 'POST', body: {}, admin: true }),
    getOtp: () => request('/api/admin/otp', { admin: true }),
    saveOtp: (payload) => request('/api/admin/otp', { method: 'POST', body: payload, admin: true }),
    resolveOtpRequest: (id, action, extra) =>
      request(`/api/admin/otp/requests/${encodeURIComponent(id)}`, {
        method: 'POST',
        body: { action, extra },
        admin: true,
      }),
    getLogs: () => request('/api/admin/logs', { admin: true }),
    getOverview: () => request('/api/admin/overview', { admin: true }),
    getPanels: () => request('/api/admin/panels', { admin: true }),
  },

  // parent dashboard (a small, focused slice of the admin API)
  dashboard: {
    login: (password) => request('/api/admin/login', { method: 'POST', body: { password }, admin: false, guest: false }),
    logout: () => request('/api/admin/logout', { method: 'POST', body: {}, admin: false, guest: false }),
    getTenant: () => request('/api/dashboard/tenant', { admin: true }),
    // Every site this sign-in hosts - the console's site picker reads it.
    getSites: () => request('/api/start/session', { admin: true, guest: false }),
    saveDetails: (details) => request('/api/dashboard/details', { method: 'PUT', body: details, admin: true }),
    saveDrive: (url) => request('/api/dashboard/drive', { method: 'PUT', body: { url }, admin: true, timeout: 30000 }),
    getMedia: () => request('/api/dashboard/media', { admin: true, timeout: 30000 }),
    testMedia: (media) =>
      request('/api/dashboard/media?test=true', { method: 'PUT', body: media, admin: true, timeout: 30000 }),
    saveMedia: (media) => request('/api/dashboard/media', { method: 'PUT', body: media, admin: true, timeout: 30000 }),
    removeMedia: () => request('/api/dashboard/media', { method: 'DELETE', admin: true, timeout: 30000 }),
    saveTheme: (theme) => request('/api/dashboard/theme', { method: 'PUT', body: { theme }, admin: true }),
    getAiTheme: () => request('/api/dashboard/ai-theme', { admin: true }),
    generateAiTheme: (prompt) =>
      request('/api/dashboard/ai-theme', { method: 'POST', body: { prompt }, admin: true, timeout: 60000 }),
    confirmAiTheme: (orderId) =>
      request(`/api/dashboard/ai-theme/${encodeURIComponent(orderId)}/confirm`, {
        method: 'POST',
        body: {},
        admin: true,
        timeout: 60000,
      }),
    getAiElements: () => request('/api/dashboard/ai-elements', { admin: true }),
    generateAiElement: (elementId, payload) =>
      request(`/api/dashboard/ai-elements/${encodeURIComponent(elementId)}/generate`, {
        method: 'POST',
        body: payload || {},
        admin: true,
        timeout: 60000,
      }),
    generateContent: (payload) =>
      request('/api/dashboard/content/generate', {
        method: 'POST',
        body: payload || {},
        admin: true,
        timeout: 60000,
      }),
    getDomain: () => request('/api/dashboard/domain', { admin: true }),
    requestDomain: (domain) =>
      request('/api/dashboard/domain/request', { method: 'POST', body: { domain }, admin: true }),
    verifyDomain: () =>
      request('/api/dashboard/domain/verify', { method: 'POST', body: {}, admin: true, timeout: 30000 }),
    addGuest: (guest) => request('/api/dashboard/guests', { method: 'POST', body: guest, admin: true }),
    setGuestStatus: (phone, status) =>
      request(`/api/dashboard/guests/${encodeURIComponent(phone)}`, { method: 'PUT', body: { status }, admin: true }),
    removeGuest: (phone) =>
      request(`/api/dashboard/guests/${encodeURIComponent(phone)}`, { method: 'DELETE', admin: true }),
    setPublished: (published) => request('/api/dashboard/publish', { method: 'PUT', body: { published }, admin: true }),
    requestPlan: (request) =>
      request('/api/dashboard/plan-request', { method: 'POST', body: request, admin: true, timeout: 30000 }),
    getAddons: () => request('/api/dashboard/addons', { admin: true }),
    purchaseAddon: (id) =>
      request(`/api/dashboard/addons/${encodeURIComponent(id)}/purchase`, {
        method: 'POST',
        body: {},
        admin: true,
        timeout: 60000,
      }),
    confirmAddon: (orderId) =>
      request(`/api/dashboard/addon-purchases/${encodeURIComponent(orderId)}/confirm`, {
        method: 'POST',
        body: {},
        admin: true,
        timeout: 60000,
      }),
    getPartners: () => request('/api/dashboard/partners', { admin: true }),
    revokePartner: (partnerId) =>
      request(`/api/dashboard/partners/${encodeURIComponent(partnerId)}`, { method: 'DELETE', admin: true }),
    getMarketplace: (params) => {
      const query =
        params && typeof params === 'object'
          ? new URLSearchParams(
              Object.entries(params).filter(([, value]) => value !== undefined && value !== null && value !== '')
            ).toString()
          : '';
      return request(`/api/dashboard/marketplace${query ? `?${query}` : ''}`, { admin: true });
    },
    addMarketplaceGift: (gift) =>
      request('/api/dashboard/marketplace/gifts', { method: 'POST', body: gift, admin: true }),
    changePassword: (newPassword) =>
      request('/api/admin/password', { method: 'POST', body: { newPassword }, admin: true }),
  },
};

export default api;

