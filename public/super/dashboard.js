// Little Munchkins Super Admin control centre.
//
// One hash-routed SPA shell. Each section renders into #section-root and talks
// to /api/super/*; the session cookie is httpOnly, so this file never handles a
// token. Data that is expensive to aggregate is cached for 60 seconds.

const SECTIONS = [
  { id: 'overview', label: 'Overview', icon: '◈', group: 'Operate', subtitle: 'Platform performance at a glance' },
  { id: 'tenants', label: 'Tenants', icon: '🏠', group: 'Operate', subtitle: 'Every birthday site, plan and expiry' },
  { id: 'users', label: 'Users', icon: '👥', group: 'Operate', subtitle: 'Admins, vendors and partners in one directory' },
  { id: 'groups', label: 'Groups', icon: '🧩', group: 'Operate', subtitle: 'Bundle users into teams for support and reporting' },
  { id: 'domains', label: 'Domains', icon: '🌐', group: 'Operate', subtitle: 'Custom hostnames, DNS verification and activation' },
  { id: 'subscriptions', label: 'Subscriptions', icon: '💳', group: 'Operate', subtitle: 'Orders, webhooks and refunds' },
  { id: 'marketplace', label: 'Marketplace orders', icon: '🛍', group: 'Commerce', subtitle: 'Gift-shop orders and vendor fulfilment' },
  { id: 'product-storage', label: 'Product media', icon: '🖼', group: 'Commerce', subtitle: 'Choose where vendor product photos are stored' },
  { id: 'shipping', label: 'Shipping', icon: '🚚', group: 'Commerce', subtitle: 'Carrier routing, rates and delivery rules' },
  { id: 'vendors', label: 'Vendors', icon: '🏪', group: 'Commerce', subtitle: 'Applications, active vendors and product moderation' },
  { id: 'partners', label: 'Partners', icon: '🤝', group: 'Commerce', subtitle: 'Referral programme, approvals and commissions' },
  { id: 'vendor-commission', label: 'Vendor commission', icon: '🧾', group: 'Commerce', subtitle: 'Percentage, flat fee, MOQ or subscription terms per vendor' },
  { id: 'payouts', label: 'Payouts', icon: '🏦', group: 'Commerce', subtitle: 'Settle vendor and partner balances' },
  { id: 'finance', label: 'Financial ledger', icon: '📈', group: 'Commerce', subtitle: 'Revenue, refunds and commission movement' },
  { id: 'ledger', label: 'Ledger entries', icon: '🧾', group: 'Commerce', subtitle: 'Every money movement with filters and CSV export' },
  { id: 'coupons', label: 'Coupons', icon: '🎟', group: 'Commerce', subtitle: 'Discount codes and redemption limits' },
  { id: 'themes', label: 'Themes', icon: '🎨', group: 'Experience', subtitle: 'Catalog, tiers and publication state' },
  { id: 'plans', label: 'Plans & pricing', icon: '🏷', group: 'Experience', subtitle: 'Commercial ladder and commission settings' },
  { id: 'content', label: 'Content', icon: '✎', group: 'Experience', subtitle: 'Landing, policy pages, holding pages and header/footer placement' },
  { id: 'announcements', label: 'Banners & notices', icon: '📣', group: 'Experience', subtitle: 'Global or site-specific banners, pop-ups, notifications and header tickers' },
  { id: 'ai-themes', label: 'AI elements', icon: '✨', group: 'Experience', subtitle: 'Theme review queue and AI provider settings' },
  { id: 'security', label: 'Security & limits', icon: '🛡', group: 'Platform', subtitle: 'Rate limits, violations and OTP health' },
  { id: 'gateways', label: 'Payment gateways', icon: '💠', group: 'Platform', subtitle: 'Provider priority, test mode and keys' },
  { id: 'providers', label: 'Email & SMS', icon: '✉', group: 'Platform', subtitle: 'Delivery providers, keys and usage' },
  { id: 'features', label: 'Feature flags', icon: '🚩', group: 'Platform', subtitle: 'Global switches and tenant overrides' },
  { id: 'admin-panels', label: 'Admin panels', icon: '🎛', group: 'Platform', subtitle: 'Choose which Party HQ sections and elements each site can see' },
  { id: 'site-settings', label: 'Sign-in & demo', icon: '🔐', group: 'Platform', subtitle: 'Demo mode, SMS provider and Firebase web config per site' },
  { id: 'sessions', label: 'Sessions & cookies', icon: '⏱', group: 'Platform', subtitle: 'How long an invitee stays signed in - platform, site or partner' },
  { id: 'audit', label: 'Audit log', icon: '📜', group: 'Platform', subtitle: 'Append-only record of every mutation' },
  { id: 'support', label: 'Support inbox', icon: '💬', group: 'Platform', subtitle: 'Contact-form conversations' },
  { id: 'maintenance', label: 'Site mode', icon: '🚦', group: 'Platform', subtitle: 'Switch Live, Maintenance or Coming soon and design the holding pages' },
  { id: 'health', label: 'System health', icon: '🫀', group: 'Platform', subtitle: 'Firestore, server, backups and errors' },
];

const NAV_GROUPS = ['Operate', 'Commerce', 'Experience', 'Platform'];

const state = {
  admin: null,
  section: 'overview',
  cache: new Map(),
  charts: new Map(),
  loading: false,
};

const root = document.getElementById('section-root');
const nav = document.getElementById('sidebar-nav');
const pageTitle = document.getElementById('page-title');
const pageSubtitle = document.getElementById('page-subtitle');
const sidebar = document.getElementById('sidebar');
const overlay = document.getElementById('sidebar-overlay');
const hamburger = document.getElementById('hamburger');

/* ------------------------------- helpers --------------------------------- */

export function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const inr = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});

function money(value) {
  const amount = Number(value);
  return inr.format(Number.isFinite(amount) ? amount : 0);
}

function number(value) {
  return new Intl.NumberFormat('en-IN').format(Number(value) || 0);
}

function pct(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${Math.round(n * 1000) / 10}%`;
}

function dateLabel(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 10);
  return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function dateTimeLabel(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function timeAgo(value) {
  if (!value) return '—';
  const then = new Date(value).getTime();
  if (!Number.isFinite(then)) return '—';
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return dateLabel(value);
}

function syncCoffeeLink(support) {
  const link = document.getElementById('coffee-link');
  if (!link) return;
  const active = Boolean(support && support.enabled && support.showInSuperAdmin && support.url);
  link.hidden = !active;
  if (!active) return;
  link.href = support.url;
  link.title = support.note || 'Support Little Munchkins';
  const emoji = document.getElementById('coffee-emoji');
  const label = document.getElementById('coffee-label');
  if (emoji) emoji.textContent = support.emoji || '☕';
  if (label) label.textContent = support.label || 'Buy me a coffee';
}

async function loadCoffeeLink() {
  try {
    const data = await api('/api/super/maintenance');
    syncCoffeeLink(data.maintenance?.support);
  } catch (error) {
    if (error?.status !== 401) console.warn('Could not load the coffee link', error);
  }
}

function statusBadge(status) {
  const value = String(status || 'unknown').toLowerCase();
  const tone =
    /(active|approved|paid|published|delivered|resolved|success|settled)/.test(value)
      ? 'green'
      : /(pending|submitted|review|processing|requested|under_review|new|hold|trial)/.test(value)
        ? 'gold'
        : /(reject|suspend|failed|expired|refund|cancel|declined|disabled)/.test(value)
          ? 'red'
          : /(draft|hidden|archived)/.test(value)
            ? 'dark'
            : 'blue';
  return `<span class="badge ${tone}">${escapeHtml(value.replace(/_/g, ' '))}</span>`;
}

function emptyState(title, message, icon = '🗂') {
  return `<div class="empty-state"><div class="icon" aria-hidden="true">${icon}</div><h4>${escapeHtml(
    title
  )}</h4><p>${escapeHtml(message || '')}</p></div>`;
}

// Quiet placeholder shown while a section's data is in flight. It is swapped
// for the renderer's markup as soon as the API responds.
function loadingCard(label = 'Loading…') {
  return `<div class="card card-pad" role="status" aria-live="polite">
    <p class="small muted" style="margin:0">${escapeHtml(label)}</p>
  </div>`;
}

/* --------------------------------- api ----------------------------------- */

class ApiError extends Error {
  constructor(status, message, details) {
    super(message || 'Request failed');
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  if (response.status === 401) {
    window.location.replace('/super/login.html?expired=1');
    throw new ApiError(401, 'Your session expired. Please sign in again.');
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status, payload.error, payload.details);
  return payload;
}

/** Raw file upload for the theme backdrop; mirrors the JSON api() error shape. */
async function apiUpload(path, file) {
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  if (response.status === 401) {
    window.location.replace('/super/login.html?expired=1');
    throw new ApiError(401, 'Your session expired. Please sign in again.');
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status, payload.error, payload.details);
  return payload;
}

async function cached(key, loader, ttlMs = 60_000) {
  const hit = state.cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const value = await loader();
  state.cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

function invalidate(prefix = '') {
  for (const key of state.cache.keys()) if (!prefix || key.startsWith(prefix)) state.cache.delete(key);
}

/* ------------------------------- feedback -------------------------------- */

function toast(message, kind = 'info', timeout = 3600) {
  const stack = document.getElementById('toast-stack');
  if (!stack) return;
  const node = document.createElement('div');
  node.className = `toast ${kind}`;
  const text = document.createElement('span');
  text.textContent = message;
  const close = document.createElement('button');
  close.className = 'close';
  close.type = 'button';
  close.setAttribute('aria-label', 'Dismiss');
  close.textContent = '×';
  const remove = () => node.remove();
  close.addEventListener('click', remove);
  node.append(text, close);
  stack.appendChild(node);
  if (timeout) setTimeout(remove, timeout);
}

function reportError(error) {
  console.error(error);
  toast(error?.message || 'Something went wrong.', 'error', 5200);
}

/* ------------------------------- overlays -------------------------------- */

let activeOverlay = null;

function closeOverlay() {
  if (!activeOverlay) return;
  activeOverlay.remove();
  activeOverlay = null;
  document.removeEventListener('keydown', overlayKeydown);
}

function overlayKeydown(event) {
  if (event.key === 'Escape') closeOverlay();
}

function mountOverlay(html, { wide = false } = {}) {
  closeOverlay();
  const wrap = document.createElement('div');
  wrap.className = 'overlay';
  wrap.innerHTML = `<div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true">${html}</div>`;
  wrap.addEventListener('mousedown', (event) => {
    if (event.target === wrap) closeOverlay();
  });
  document.body.appendChild(wrap);
  activeOverlay = wrap;
  document.addEventListener('keydown', overlayKeydown);
  wrap.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', closeOverlay));
  return wrap;
}

function openModal({ title, subtitle = '', body = '', footer = '', wide = false }) {
  return mountOverlay(
    `<div class="modal-head">
      <div><h3>${escapeHtml(title)}</h3>${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ''}</div>
      <button class="modal-close" type="button" data-close aria-label="Close">×</button>
    </div>
    <div class="modal-body">${body}</div>
    ${footer ? `<div class="modal-foot">${footer}</div>` : ''}`,
    { wide }
  );
}

function openDrawer({ title, subtitle = '', body = '', footer = '' }) {
  closeOverlay();
  const overlayNode = document.createElement('div');
  overlayNode.className = 'drawer-overlay';
  overlayNode.addEventListener('click', closeOverlay);
  const drawer = document.createElement('aside');
  drawer.className = 'drawer';
  drawer.setAttribute('role', 'dialog');
  drawer.setAttribute('aria-modal', 'true');
  drawer.innerHTML = `
    <div class="drawer-head">
      <div><h3>${escapeHtml(title)}</h3>${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ''}</div>
      <button class="modal-close" type="button" data-close aria-label="Close">×</button>
    </div>
    <div class="drawer-body">${body}</div>
    ${footer ? `<div class="drawer-foot">${footer}</div>` : ''}`;
  document.body.append(overlayNode, drawer);
  activeOverlay = { remove: () => { overlayNode.remove(); drawer.remove(); } };
  document.addEventListener('keydown', overlayKeydown);
  drawer.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', closeOverlay));
  return drawer;
}

function askConfirm({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const wrap = openModal({
      title,
      body: `<p class="muted" style="font-size:.86rem">${escapeHtml(message)}</p>`,
      footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
        <button class="btn ${danger ? 'btn-danger' : ''}" type="button" id="confirm-action">${escapeHtml(
          confirmLabel
        )}</button>`,
    });
    let settled = false;
    wrap.querySelector('#confirm-action').addEventListener('click', () => {
      settled = true;
      closeOverlay();
      resolve(true);
    });
    const observer = new MutationObserver(() => {
      if (!document.body.contains(wrap) && !settled) {
        observer.disconnect();
        resolve(false);
      }
    });
    observer.observe(document.body, { childList: true });
  });
}

/* ------------------------------- charts ---------------------------------- */

function destroyChart(id) {
  const chart = state.charts.get(id);
  if (chart) {
    chart.destroy();
    state.charts.delete(id);
  }
}

function makeChart(id, config) {
  const canvas = document.getElementById(id);
  if (!canvas || typeof window.Chart === 'undefined') return null;
  destroyChart(id);
  const chart = new window.Chart(canvas, {
    responsive: true,
    maintainAspectRatio: false,
    ...config,
  });
  state.charts.set(id, chart);
  return chart;
}

/* --------------------------------- nav ----------------------------------- */

function renderNav() {
  if (!nav) return;
  nav.innerHTML = NAV_GROUPS.map((group) => {
    const items = SECTIONS.filter((section) => section.group === group);
    return `<div class="nav-group">
      <div class="nav-group-title">${group}</div>
      ${items
        .map(
          (section) => `<a class="nav-link" href="#${section.id}" data-section="${section.id}">
            <span class="nav-icon" aria-hidden="true">${section.icon}</span>
            <span class="nav-label">${escapeHtml(section.label)}</span>
          </a>`
        )
        .join('')}
    </div>`;
  }).join('');
}

function setActiveNav(sectionId) {
  nav?.querySelectorAll('.nav-link').forEach((link) => {
    const active = link.dataset.section === sectionId;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

function closeSidebar() {
  sidebar?.classList.remove('open');
  overlay?.classList.remove('show');
  hamburger?.setAttribute('aria-expanded', 'false');
}

function openSidebar() {
  sidebar?.classList.add('open');
  overlay?.classList.add('show');
  hamburger?.setAttribute('aria-expanded', 'true');
}

/* -------------------------------- router --------------------------------- */

function parseHash() {
  const raw = String(window.location.hash || '#overview').replace(/^#/, '');
  const [id, query = ''] = raw.split('?');
  const section = SECTIONS.find((item) => item.id === id) || SECTIONS[0];
  return { section, params: new URLSearchParams(query) };
}

function setSectionMeta(section) {
  if (pageTitle) pageTitle.textContent = section.label;
  if (pageSubtitle) pageSubtitle.textContent = section.subtitle || '';
  document.title = `${section.label} · Little Munchkins control centre`;
}

const renderers = {};

/* ----------------------------- shared UI bits ---------------------------- */

function pageHeader(sectionId, actions = '') {
  const section = SECTIONS.find((item) => item.id === sectionId) || SECTIONS[0];
  return `<div class="page-head">
    <div><h2>${escapeHtml(section.label)}</h2><p>${escapeHtml(section.subtitle || '')}</p></div>
    ${actions ? `<div class="page-head-actions">${actions}</div>` : ''}
  </div>`;
}

function refreshCurrent() {
  const { section, params } = parseHash();
  return renderSection(section, params);
}

function pagerHtml(pagination) {
  if (!pagination || pagination.pages <= 1) return '';
  const page = pagination.page;
  const buttons = [];
  for (let index = Math.max(1, page - 2); index <= Math.min(pagination.pages, page + 2); index += 1) {
    buttons.push(
      `<button class="page-btn${index === page ? ' active' : ''}" type="button" data-page="${index}">${index}</button>`
    );
  }
  return `<div class="pagination">
    <span class="small muted">${number(pagination.total)} rows · page ${page} of ${pagination.pages}</span>
    <div class="pages">
      <button class="page-btn" type="button" data-page="${page - 1}" ${pagination.hasPrev ? '' : 'disabled'}>‹</button>
      ${buttons.join('')}
      <button class="page-btn" type="button" data-page="${page + 1}" ${pagination.hasNext ? '' : 'disabled'}>›</button>
    </div>
  </div>`;
}

function bindPager(container, pagination, apply) {
  container.querySelectorAll('[data-page]').forEach((button) => {
    button.addEventListener('click', () => {
      const page = Number(button.dataset.page);
      if (!Number.isFinite(page) || page < 1 || page > pagination.pages) return;
      apply(page);
    });
  });
}

function setQueryParam(key, value) {
  const { section, params } = parseHash();
  if (value === undefined || value === null || value === '') params.delete(key);
  else params.set(key, String(value));
  if (key !== 'page') params.delete('page');
  const query = params.toString();
  window.location.hash = `#${section.id}${query ? `?${query}` : ''}`;
}

async function chartReady() {
  if (typeof window.Chart !== 'undefined') return true;
  return new Promise((resolve) => {
    let waited = 0;
    const timer = setInterval(() => {
      waited += 100;
      if (typeof window.Chart !== 'undefined' || waited >= 2800) {
        clearInterval(timer);
        resolve(typeof window.Chart !== 'undefined');
      }
    }, 100);
  });
}

function chartFallback(id, message = 'Chart library unavailable offline.') {
  const canvas = document.getElementById(id);
  if (canvas?.parentElement) canvas.parentElement.innerHTML = `<div class="chart-empty">${escapeHtml(message)}</div>`;
}

async function extendTenantQuick(slug, days = 30) {
  try {
    const result = await api(`/api/super/tenants/${encodeURIComponent(slug)}/extend`, {
      method: 'PUT',
      body: JSON.stringify({ days }),
    });
    toast(result.message || 'Tenant extended.', 'success');
    invalidate('dashboard');
    await refreshCurrent();
  } catch (error) {
    reportError(error);
  }
}

/* -------------------------------- overview ------------------------------- */

async function renderOverview() {
  const [statsPayload, chartsPayload, alertsPayload, activityPayload] = await Promise.all([
    cached('dashboard:stats', () => api('/api/super/dashboard/stats')),
    cached('dashboard:charts', () => api('/api/super/dashboard/charts')),
    cached('dashboard:alerts', () => api('/api/super/dashboard/alerts')),
    cached('dashboard:activity', () => api('/api/super/dashboard/activity')),
  ]);
  const stats = statsPayload.stats;
  const charts = chartsPayload.charts;
  const alerts = alertsPayload.alerts;
  const activity = activityPayload.activity || [];
  const t = stats.tenants;

  root.innerHTML = `${pageHeader(
    'overview',
    `<button class="btn btn-ghost btn-sm" type="button" id="overview-refresh">↻ Refresh</button>`
  )}
  <div class="grid grid-5">
    <div class="card kpi">
      <div class="kpi-label">Total tenants</div>
      <div class="kpi-value">${number(t.total)}</div>
      <div class="kpi-sub">${number(t.active)} active · ${number(t.expired)} expired · ${number(t.suspended || 0)} suspended</div>
      <span class="kpi-icon">🏠</span>
    </div>
    <div class="card kpi blue">
      <div class="kpi-label">Revenue this month</div>
      <div class="kpi-value">${money(stats.revenueThisMonth)}</div>
      <div class="kpi-sub">${money(stats.revenueTotal)} lifetime</div>
      <span class="kpi-icon">₹</span>
    </div>
    <div class="card kpi teal">
      <div class="kpi-label">Active sites</div>
      <div class="kpi-value">${number(stats.activeSites)}</div>
      <div class="kpi-sub">Published and inside their plan window</div>
      <span class="kpi-icon">🌐</span>
    </div>
    <div class="card kpi violet">
      <div class="kpi-label">Total guests</div>
      <div class="kpi-value">${number(stats.totalGuests)}</div>
      <div class="kpi-sub">Across every tenant guest list</div>
      <span class="kpi-icon">👥</span>
    </div>
    <div class="card kpi gold">
      <div class="kpi-label">Pending actions</div>
      <div class="kpi-value">${number(stats.pendingActions)}</div>
      <div class="kpi-sub">${number(stats.pending.applications)} apps · ${number(stats.pending.products)} products · ${number(stats.pending.payouts)} payouts</div>
      <span class="kpi-icon">⚡</span>
    </div>
  </div>

  <div class="grid grid-3 mt-16">
    <div class="card span-2">
      <div class="card-head"><div><h3>Revenue · last 30 days</h3><p>Paid subscriptions by day</p></div></div>
      <div class="card-body"><div class="chart-box"><canvas id="chart-revenue"></canvas></div></div>
    </div>
    <div class="card">
      <div class="card-head"><div><h3>Revenue mix</h3><p>Where the money comes from</p></div></div>
      <div class="card-body"><div class="chart-box"><canvas id="chart-breakdown"></canvas></div></div>
    </div>
  </div>

  <div class="grid grid-2 mt-16">
    <div class="card">
      <div class="card-head"><div><h3>New tenants · last 30 days</h3><p>Sites created per day</p></div></div>
      <div class="card-body"><div class="chart-box short"><canvas id="chart-tenants"></canvas></div></div>
    </div>
    <div class="card">
      <div class="card-head">
        <div><h3>Alerts</h3><p>Requires attention now</p></div>
        <div class="card-head-actions"><span class="badge ${alerts.expiring.length ? 'gold' : 'green'}">${number(
          alerts.expiring.length
        )} expiring</span></div>
      </div>
      <div class="card-body tight" id="overview-alerts"></div>
    </div>
  </div>

  <div class="grid grid-2 mt-16">
    <div class="card">
      <div class="card-head"><div><h3>Recent activity</h3><p>Last 20 audited events</p></div><div class="card-head-actions"><a class="btn btn-ghost btn-xs" href="#audit">Open audit log</a></div></div>
      <div class="card-body tight" id="overview-activity"></div>
    </div>
    <div class="card">
      <div class="card-head"><div><h3>Operational watchlist</h3><p>Webhook failures and rate-limit blocks</p></div></div>
      <div class="card-body tight" id="overview-watchlist"></div>
    </div>
  </div>`;

  const alertsBox = document.getElementById('overview-alerts');
  if (alertsBox) {
    alertsBox.innerHTML = `${
      alerts.expiring.length
        ? `<div class="list">${alerts.expiring
            .slice(0, 5)
            .map(
              (row) => `<div class="list-row">
                <span class="avatar">⏳</span>
                <div class="body"><strong>${escapeHtml(row.childName || row.slug)}</strong><span>${escapeHtml(
                  row.slug
                )} · ${row.daysLeft === 0 ? 'expires today' : `${row.daysLeft}d left`}</span></div>
                <button class="btn btn-xs btn-soft" type="button" data-alert-extend="${escapeHtml(
                  row.slug
                )}">+30d</button>
              </div>`
            )
            .join('')}</div>`
        : emptyState('Nothing expiring', 'No tenant expires in the next 7 days.', '✅')
    }
    <div class="grid grid-2 mt-12 gap-8">
      <a class="alert" href="#vendors">${number(alerts.pending.vendorApplications)} vendor apps</a>
      <a class="alert" href="#partners">${number(alerts.pending.partnerApplications)} partner apps</a>
      <a class="alert" href="#vendors">${number(alerts.pending.products)} products to moderate</a>
      <a class="alert" href="#payouts">${number(
        alerts.pending.vendorPayouts + alerts.pending.partnerPayouts
      )} payouts waiting</a>
    </div>`;
  }

  const activityBox = document.getElementById('overview-activity');
  if (activityBox) {
    activityBox.innerHTML = activity.length
      ? `<div class="list">${activity
          .slice(0, 12)
          .map(
            (row) => `<div class="list-row">
              <span class="avatar">${escapeHtml(String(row.actor || 'S').slice(0, 2).toUpperCase())}</span>
              <div class="body"><strong>${escapeHtml(row.action)}</strong><span>${escapeHtml(
                row.targetType
              )} ${escapeHtml(row.targetId || '')}</span></div>
              <span class="when">${timeAgo(row.at)}</span>
            </div>`
          )
          .join('')}</div>`
      : emptyState('No activity yet', 'Audited actions will appear here as soon as you make a change.', '📜');
  }

  const watchBox = document.getElementById('overview-watchlist');
  if (watchBox) {
    watchBox.innerHTML = `${
      alerts.failedWebhooks.length
        ? `<div class="list">${alerts.failedWebhooks
            .slice(0, 5)
            .map(
              (row) => `<div class="list-row"><span class="avatar">⚠</span><div class="body"><strong>${escapeHtml(
                row.orderId
              )}</strong><span>${escapeHtml(row.tenant)} · ${escapeHtml(row.status)}</span></div><span class="when">${timeAgo(
                row.at
              )}</span></div>`
            )
            .join('')}</div>`
        : emptyState('Webhooks healthy', 'No failed webhook in the last 24 hours.', '💚')
    }
    <div class="mt-12 small muted">${number(alerts.violations.length)} rate-limit event(s) in the last 24h.</div>`;
  }

  document.getElementById('overview-refresh')?.addEventListener('click', () => {
    invalidate('dashboard');
    refreshCurrent();
  });
  root.querySelectorAll('[data-alert-extend]').forEach((button) => {
    button.addEventListener('click', () => extendTenantQuick(button.dataset.alertExtend, 30));
  });

  const ready = await chartReady();
  if (!ready) {
    chartFallback('chart-revenue');
    chartFallback('chart-breakdown');
    chartFallback('chart-tenants');
    return;
  }
  makeChart('chart-revenue', {
    type: 'line',
    data: {
      labels: charts.revenue.labels,
      datasets: [
        {
          label: 'Revenue',
          data: charts.revenue.values,
          borderColor: '#e9407b',
          backgroundColor: 'rgba(233,64,123,0.12)',
          fill: true,
          tension: 0.35,
          pointRadius: 2,
          pointHoverRadius: 5,
        },
      ],
    },
    options: {
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => money(ctx.parsed.y) } } },
      scales: {
        y: { beginAtZero: true, ticks: { callback: (value) => `₹${value}` }, grid: { color: '#f4eaf1' } },
        x: { grid: { display: false }, ticks: { maxTicksLimit: 8 } },
      },
    },
  });
  makeChart('chart-tenants', {
    type: 'bar',
    data: {
      labels: charts.tenants.labels,
      datasets: [{ label: 'New tenants', data: charts.tenants.values, backgroundColor: '#7a5af8', borderRadius: 5 }],
    },
    options: {
      plugins: { legend: { display: false } },
      scales: {
        y: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: '#f4eaf1' } },
        x: { grid: { display: false }, ticks: { maxTicksLimit: 8 } },
      },
    },
  });
  makeChart('chart-breakdown', {
    type: 'doughnut',
    data: {
      labels: charts.breakdown.map((row) => row.label),
      datasets: [
        {
          data: charts.breakdown.map((row) => row.value),
          backgroundColor: charts.breakdown.map((row) => row.colour),
          borderWidth: 0,
        },
      ],
    },
    options: {
      cutout: '62%',
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } },
        tooltip: { callbacks: { label: (ctx) => `${ctx.label}: ${money(ctx.parsed)}` } },
      },
    },
  });
}

Object.assign(renderers, { overview: renderOverview });

/* --------------------------------- tenants -------------------------------- */

function tenantStatusTone(status) {
  return status === 'active' ? 'green' : status === 'expired' ? 'red' : status === 'suspended' ? 'gold' : 'dark';
}

async function renderTenants(params) {
  const query = new URLSearchParams();
  ['q', 'status', 'plan', 'sort', 'page'].forEach((key) => {
    const value = params.get(key);
    if (value) query.set(key, value);
  });
  query.set('limit', '25');
  const data = await api(`/api/super/tenants?${query.toString()}`);
  const tenants = data.tenants || [];
  const plans = data.plans || [];
  const current = Object.fromEntries(query.entries());

  root.innerHTML = `${pageHeader(
    'tenants',
    `<a class="btn btn-ghost btn-sm" href="/api/super/tenants/export.csv?${query.toString()}" download>Export CSV</a>
     <button class="btn btn-soft btn-sm" type="button" id="bulk-extend-btn" disabled>Extend selected</button>`
  )}
  <div class="grid grid-4 mb-16">
    <div class="card kpi"><div class="kpi-label">All tenants</div><div class="kpi-value">${number(
      data.counts.total
    )}</div><div class="kpi-sub">Matches current filters: ${number(data.pagination.total)}</div><span class="kpi-icon">🏠</span></div>
    <div class="card kpi teal"><div class="kpi-label">Active</div><div class="kpi-value">${number(
      data.counts.active
    )}</div><div class="kpi-sub">Paid and inside the plan window</div><span class="kpi-icon">✅</span></div>
    <div class="card kpi gold"><div class="kpi-label">Expired</div><div class="kpi-value">${number(
      data.counts.expired
    )}</div><div class="kpi-sub">Ready for a renewal nudge</div><span class="kpi-icon">⏳</span></div>
    <div class="card kpi blue"><div class="kpi-label">Suspended</div><div class="kpi-value">${number(
      data.counts.suspended
    )}</div><div class="kpi-sub">Public traffic receives 503</div><span class="kpi-icon">⏸</span></div>
  </div>

  <div class="card">
    <form id="tenant-filters" class="table-toolbar">
      <div class="search-box grow"><input class="input" type="search" name="q" value="${escapeHtml(
        current.q || ''
      )}" placeholder="Search slug, parent, phone or child" /></div>
      <select class="select" name="status" style="width:auto">
        <option value="">All statuses</option>
        ${['active', 'expired', 'suspended', 'deleted']
          .map((status) => `<option value="${status}" ${current.status === status ? 'selected' : ''}>${status}</option>`)
          .join('')}
      </select>
      <select class="select" name="plan" style="width:auto">
        <option value="">All plans</option>
        ${plans
          .map((plan) => `<option value="${escapeHtml(plan.id)}" ${current.plan === plan.id ? 'selected' : ''}>${escapeHtml(plan.name)}</option>`)
          .join('')}
      </select>
      <select class="select" name="sort" style="width:auto">
        ${[
          ['newest', 'Newest first'],
          ['oldest', 'Oldest first'],
          ['expiry', 'Expiry soonest'],
          ['revenue', 'Highest revenue'],
        ]
          .map(([value, label]) => `<option value="${value}" ${current.sort === value ? 'selected' : ''}>${label}</option>`)
          .join('')}
      </select>
      <button class="btn btn-sm" type="submit">Apply</button>
      ${Object.keys(current).length ? `<a class="btn btn-ghost btn-sm" href="#tenants">Clear</a>` : ''}
    </form>
    <div class="table-wrap">
      <table class="table">
        <thead><tr>
          <th style="width:28px"><input type="checkbox" id="tenant-select-all" aria-label="Select all" /></th>
          <th>Tenant</th><th>Parent</th><th>Plan</th><th>Status</th><th>Guests</th><th>Expiry</th><th>Revenue</th><th class="right">Actions</th>
        </tr></thead>
        <tbody>
          ${
            tenants.length
              ? tenants
                  .map(
                    (row) => `<tr>
                      <td><input type="checkbox" class="tenant-select" value="${escapeHtml(row.slug)}" aria-label="Select ${escapeHtml(
                        row.slug
                      )}" /></td>
                      <td><div class="primary-cell">${escapeHtml(row.slug)}</div><div class="sub-cell">${escapeHtml(
                        row.childName
                      )}${row.published ? '' : ' · unpublished'}</div></td>
                      <td>${escapeHtml(row.parentName)}<div class="sub-cell">${escapeHtml(row.parentPhone || '')}</div></td>
                      <td><span class="badge violet">${escapeHtml(row.planName)}</span></td>
                      <td><span class="badge ${tenantStatusTone(row.status)}">${escapeHtml(row.status)}</span></td>
                      <td class="num">${number(row.guestsUsed)}${row.guestLimit ? ` / ${number(row.guestLimit)}` : ''}</td>
                      <td>${dateLabel(row.expiryDate)}<div class="sub-cell">${
                        row.daysLeft === null
                          ? 'No expiry'
                          : row.daysLeft < 0
                            ? `${Math.abs(row.daysLeft)}d over`
                            : `${row.daysLeft}d left`
                      }</div></td>
                      <td class="num">${money(row.revenue)}</td>
                      <td><div class="actions">
                        <button class="btn btn-xs btn-ghost" type="button" data-tenant-action="view" data-id="${escapeHtml(
                          row.slug
                        )}">View</button>
                        <button class="btn btn-xs btn-soft" type="button" data-tenant-action="extend" data-id="${escapeHtml(
                          row.slug
                        )}">Extend</button>
                        <button class="btn btn-xs btn-ghost" type="button" data-tenant-action="more" data-id="${escapeHtml(
                          row.slug
                        )}">More</button>
                      </div></td>
                    </tr>`
                  )
                  .join('')
              : `<tr class="empty-row"><td colspan="9">No tenant matches these filters.</td></tr>`
          }
        </tbody>
      </table>
    </div>
    ${pagerHtml(data.pagination)}
  </div>`;

  const filters = document.getElementById('tenant-filters');
  filters?.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = new FormData(filters);
    for (const [key, value] of form.entries()) setQueryParam(key, value);
  });
  filters?.querySelectorAll('select').forEach((select) => {
    select.addEventListener('change', () => {
      const form = new FormData(filters);
      for (const [key, value] of form.entries()) setQueryParam(key, value);
    });
  });
  bindPager(root, data.pagination, (page) => setQueryParam('page', page));

  const selection = new Set();
  const bulkButton = document.getElementById('bulk-extend-btn');
  const syncSelection = () => {
    if (!bulkButton) return;
    bulkButton.disabled = selection.size === 0;
    bulkButton.textContent = selection.size ? `Extend ${selection.size} selected` : 'Extend selected';
  };
  root.querySelectorAll('.tenant-select').forEach((box) => {
    box.addEventListener('change', () => {
      if (box.checked) selection.add(box.value);
      else selection.delete(box.value);
      syncSelection();
    });
  });
  document.getElementById('tenant-select-all')?.addEventListener('change', (event) => {
    root.querySelectorAll('.tenant-select').forEach((box) => {
      box.checked = event.target.checked;
      if (box.checked) selection.add(box.value);
      else selection.delete(box.value);
    });
    syncSelection();
  });
  bulkButton?.addEventListener('click', () => openBulkExtend([...selection]));

  root.querySelectorAll('[data-tenant-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const slug = button.dataset.id;
      if (button.dataset.tenantAction === 'view') openTenantDrawer(slug);
      if (button.dataset.tenantAction === 'extend') openExtendTenant(slug);
      if (button.dataset.tenantAction === 'more') openTenantActions(slug);
    });
  });
}

function openBulkExtend(ids) {
  if (!ids.length) return;
  const wrap = openModal({
    title: `Extend ${ids.length} tenant${ids.length === 1 ? '' : 's'}`,
    subtitle: 'Adds days from the current expiry (or today when already expired).',
    body: `<div class="field"><label for="bulk-days">Days to add</label>
      <select class="select" id="bulk-days"><option value="7">+7 days</option><option value="30" selected>+30 days</option><option value="90">+90 days</option></select></div>`,
    footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn" id="bulk-confirm">Apply extension</button>`,
  });
  wrap.querySelector('#bulk-confirm')?.addEventListener('click', async () => {
    const days = Number(wrap.querySelector('#bulk-days').value) || 30;
    try {
      const result = await api('/api/super/tenants/bulk/extend', {
        method: 'POST',
        body: JSON.stringify({ ids, days }),
      });
      closeOverlay();
      toast(result.message, 'success');
      invalidate('dashboard');
      refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });
}

function openExtendTenant(slug) {
  const wrap = openModal({
    title: `Extend ${slug}`,
    subtitle: 'The expiry moves forward from the later of today or the current expiry.',
    body: `<div class="field"><label for="extend-days">Days to add</label>
      <select class="select" id="extend-days"><option value="7">+7 days</option><option value="30" selected>+30 days</option><option value="90">+90 days</option><option value="365">+365 days</option></select></div>`,
    footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn" id="extend-confirm">Extend tenant</button>`,
  });
  wrap.querySelector('#extend-confirm')?.addEventListener('click', async () => {
    const days = Number(wrap.querySelector('#extend-days').value) || 30;
    closeOverlay();
    await extendTenantQuick(slug, days);
  });
}

async function openPlanTenant(slug) {
  try {
    const detail = await api(`/api/super/tenants/${encodeURIComponent(slug)}`);
    const current = detail.tenant?.planId;
    const options = (detail.planOptions || [])
      .map(
        (plan) =>
          `<option value="${escapeHtml(plan.id)}" ${plan.id === current ? 'selected' : ''}>${escapeHtml(
            plan.name
          )} · ${money(plan.price)}</option>`
      )
      .join('');
    const wrap = openModal({
      title: `Change plan · ${slug}`,
      subtitle: 'Commercial values come from the platform catalogue.',
      body: `<div class="field"><label for="plan-id">New plan</label><select class="select" id="plan-id">${options}</select></div>
        <label class="check mt-12"><input type="checkbox" id="plan-extend" /> Reset expiry from today using the plan duration</label>`,
      footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn" id="plan-confirm">Save plan</button>`,
    });
    wrap.querySelector('#plan-confirm')?.addEventListener('click', async () => {
      try {
        const result = await api(`/api/super/tenants/${encodeURIComponent(slug)}/plan`, {
          method: 'PUT',
          body: JSON.stringify({
            planId: wrap.querySelector('#plan-id').value,
            extendExpiry: wrap.querySelector('#plan-extend').checked,
          }),
        });
        closeOverlay();
        toast(result.message, 'success');
        invalidate('dashboard');
        refreshCurrent();
      } catch (error) {
        reportError(error);
      }
    });
  } catch (error) {
    reportError(error);
  }
}

async function impersonateTenant(slug) {
  try {
    const result = await api(`/api/super/tenants/${encodeURIComponent(slug)}/impersonate`, {
      method: 'POST',
      body: '{}',
    });
    openModal({
      title: 'One-time dashboard link',
      subtitle: 'Works once, expires in 15 minutes, and is recorded in the audit log.',
      body: `<p class="small muted mb-12">Open this link in a new tab. You will land in the parent dashboard for <strong>${escapeHtml(
        slug
      )}</strong>.</p><div class="code-box">${escapeHtml(result.url)}</div>`,
      footer: `<button class="btn btn-ghost" data-close>Close</button><a class="btn" href="${escapeHtml(
        result.url
      )}" target="_blank" rel="noopener">Open dashboard ↗</a>`,
    });
  } catch (error) {
    reportError(error);
  }
}

async function toggleTenantSuspend(slug, suspend) {
  const ok = await askConfirm({
    title: suspend ? `Suspend ${slug}?` : `Unsuspend ${slug}?`,
    message: suspend
      ? 'Visitors to this site will receive a 503 page immediately. Data is untouched.'
      : 'The public site becomes available again as soon as its expiry allows.',
    confirmLabel: suspend ? 'Suspend site' : 'Unsuspend site',
    danger: suspend,
  });
  if (!ok) return;
  try {
    const result = await api(
      `/api/super/tenants/${encodeURIComponent(slug)}/${suspend ? 'suspend' : 'unsuspend'}`,
      { method: 'PUT', body: '{}' }
    );
    toast(result.message, 'success');
    invalidate('dashboard');
    refreshCurrent();
  } catch (error) {
    reportError(error);
  }
}

async function deleteTenant(slug) {
  const ok = await askConfirm({
    title: `Soft-delete ${slug}?`,
    message: 'The tenant is hidden and the public site is blocked. Data is retained for recovery.',
    confirmLabel: 'Soft-delete tenant',
    danger: true,
  });
  if (!ok) return;
  try {
    const result = await api(`/api/super/tenants/${encodeURIComponent(slug)}`, { method: 'DELETE' });
    toast(result.message, 'success');
    invalidate('dashboard');
    refreshCurrent();
  } catch (error) {
    reportError(error);
  }
}

function openTenantActions(slug) {
  const wrap = openModal({
    title: `Actions · ${slug}`,
    subtitle: 'Every action is audited with the before and after state.',
    body: `<div class="grid grid-2">
      <button class="btn btn-ghost" type="button" data-action="plan">Change plan</button>
      <button class="btn btn-ghost" type="button" data-action="impersonate">Impersonate</button>
      <button class="btn btn-ghost" type="button" data-action="suspend">Suspend</button>
      <button class="btn btn-ghost" type="button" data-action="unsuspend">Unsuspend</button>
      <button class="btn btn-danger" type="button" data-action="delete">Soft-delete</button>
      <a class="btn btn-ghost" href="#audit?targetId=${encodeURIComponent(slug)}">View audit log</a>
    </div>`,
  });
  wrap.querySelectorAll('[data-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const action = button.dataset.action;
      closeOverlay();
      if (action === 'plan') openPlanTenant(slug);
      if (action === 'impersonate') impersonateTenant(slug);
      if (action === 'suspend') toggleTenantSuspend(slug, true);
      if (action === 'unsuspend') toggleTenantSuspend(slug, false);
      if (action === 'delete') deleteTenant(slug);
    });
  });
}

async function openTenantDrawer(slug) {
  try {
    const data = await api(`/api/super/tenants/${encodeURIComponent(slug)}`);
    const tenant = data.tenant;
    const counts = data.counts;
    const guestPct = tenant.guestLimit ? Math.min(100, (counts.guests / tenant.guestLimit) * 100) : 0;
    const tabs = [
      ['overview', 'Overview'],
      ['subscription', 'Subscription'],
      ['guests', 'Guests'],
      ['media', 'Media'],
      ['activity', 'Activity'],
      ['financial', 'Financial'],
    ];
    const body = `<div class="tabs" role="tablist">${tabs
      .map(
        ([id, label], index) =>
          `<button class="tab${index === 0 ? ' active' : ''}" type="button" data-tab="${id}" role="tab">${label}</button>`
      )
      .join('')}</div>
      <section data-panel="overview">
        <dl class="kv">
          <dt>Slug</dt><dd class="mono">${escapeHtml(tenant.slug)}</dd>
          <dt>Status</dt><dd>${statusBadge(tenant.status)} ${tenant.published ? '<span class="badge green">published</span>' : '<span class="badge">unpublished</span>'}</dd>
          <dt>Parent</dt><dd>${escapeHtml(tenant.parentName)} · ${escapeHtml(tenant.parentPhone || '—')}</dd>
          <dt>Child</dt><dd>${escapeHtml(tenant.childName)}</dd>
          <dt>Plan</dt><dd><span class="badge violet">${escapeHtml(tenant.planName)}</span> ${money(tenant.planPrice)}</dd>
          <dt>Expiry</dt><dd>${dateTimeLabel(tenant.expiryDate)} ${tenant.daysLeft !== null ? `<span class="muted">(${tenant.daysLeft}d left)</span>` : ''}</dd>
          <dt>Created</dt><dd>${dateTimeLabel(tenant.createdAt)}</dd>
          <dt>Theme</dt><dd>${escapeHtml(tenant.theme || '—')}</dd>
        </dl>
        <div class="mt-16">
          <div class="flex justify-between small"><strong>Guest allowance</strong><span>${number(counts.guests)} / ${tenant.guestLimit ? number(tenant.guestLimit) : '∞'}</span></div>
          <div class="progress mt-8"><span style="width:${guestPct}%"></span></div>
        </div>
      </section>
      <section data-panel="subscription" hidden>
        <div class="table-wrap"><table class="table compact"><thead><tr><th>Order</th><th>Plan</th><th>Amount</th><th>Status</th><th>Paid</th></tr></thead><tbody>
          ${
            (data.payments || []).length
              ? data.payments
                  .map(
                    (row) => `<tr><td class="mono">${escapeHtml(row.orderId)}</td><td>${escapeHtml(
                      row.planName
                    )}</td><td class="num">${money(row.amount)}</td><td>${statusBadge(
                      row.status
                    )}</td><td>${dateLabel(row.paidAt || row.createdAt)}</td></tr>`
                  )
                  .join('')
              : '<tr class="empty-row"><td colspan="5">No subscription order recorded.</td></tr>'
          }
        </tbody></table></div>
      </section>
      <section data-panel="guests" hidden>
        <div class="grid grid-2">
          <div class="card card-pad"><div class="kpi-label">Guests</div><div class="kpi-value">${number(
            counts.guests
          )}</div><div class="kpi-sub">On the invitation list</div></div>
          <div class="card card-pad"><div class="kpi-label">RSVPs</div><div class="kpi-value">${number(
            counts.rsvps
          )}</div><div class="kpi-sub">Replies received</div></div>
        </div>
      </section>
      <section data-panel="media" hidden>
        <div class="grid grid-2">
          <div class="card card-pad"><div class="kpi-label">Media rows</div><div class="kpi-value">${number(
            counts.media
          )}</div><div class="kpi-sub">Photos, clips and music</div></div>
          <div class="card card-pad"><div class="kpi-label">Gift rows</div><div class="kpi-value">${number(
            counts.gifts
          )}</div><div class="kpi-sub">Gift registry entries</div></div>
        </div>
      </section>
      <section data-panel="activity" hidden>
        ${
          (data.activity || []).length
            ? `<div class="list">${data.activity
                .map(
                  (row) => `<div class="list-row"><span class="avatar">${escapeHtml(
                    String(row.actor || 'S').slice(0, 2).toUpperCase()
                  )}</span><div class="body"><strong>${escapeHtml(row.action)}</strong><span>${escapeHtml(
                    row.actor || ''
                  )}</span></div><span class="when">${timeAgo(row.at)}</span></div>`
                )
                .join('')}</div>`
            : emptyState('No audit rows', 'Changes to this tenant will appear here.', '📜')
        }
      </section>
      <section data-panel="financial" hidden>
        <dl class="kv">
          <dt>Payments</dt><dd>${number(counts.payments)}</dd>
          <dt>Lifetime revenue</dt><dd>${money(
            (data.payments || []).reduce((sum, row) => sum + Number(row.amount || 0), 0)
          )}</dd>
          <dt>Plan price</dt><dd>${money(tenant.planPrice)}</dd>
        </dl>
      </section>`;
    const drawer = openDrawer({
      title: `${tenant.childName || tenant.slug}`,
      subtitle: `${tenant.slug} · ${tenant.parentName}`,
      body,
      footer: `<button class="btn btn-ghost btn-sm" type="button" data-drawer-action="extend">Extend</button>
        <button class="btn btn-ghost btn-sm" type="button" data-drawer-action="plan">Change plan</button>
        <button class="btn btn-ghost btn-sm" type="button" data-drawer-action="impersonate">Impersonate</button>
        <button class="btn btn-soft btn-sm" type="button" data-drawer-action="more">More actions</button>`,
    });
    drawer.querySelectorAll('[data-tab]').forEach((button) => {
      button.addEventListener('click', () => {
        drawer.querySelectorAll('[data-tab]').forEach((tab) => tab.classList.toggle('active', tab === button));
        drawer.querySelectorAll('[data-panel]').forEach((panel) => {
          panel.hidden = panel.dataset.panel !== button.dataset.tab;
        });
      });
    });
    drawer.querySelectorAll('[data-drawer-action]').forEach((button) => {
      button.addEventListener('click', () => {
        const action = button.dataset.drawerAction;
        closeOverlay();
        if (action === 'extend') openExtendTenant(slug);
        if (action === 'plan') openPlanTenant(slug);
        if (action === 'impersonate') impersonateTenant(slug);
        if (action === 'more') openTenantActions(slug);
      });
    });
  } catch (error) {
    reportError(error);
  }
}

Object.assign(renderers, { tenants: renderTenants });
/* --------------------------------- domains -------------------------------- */

async function renderDomains(params) {
  const status = params?.get('status') || 'all';
  const data = await api(`/api/super/domains?status=${encodeURIComponent(status)}`);
  const rows = data.domains || [];
  const counts = data.counts || { all: 0, pending: 0, verified: 0, failed: 0, active: 0 };
  const tabs = ['all', 'pending', 'verified', 'failed', 'active']
    .map(
      (tab) =>
        `<a class="tab ${status === tab ? 'active' : ''}" href="#domains${tab === 'all' ? '' : `?status=${tab}`}">${
          tab === 'all' ? 'All' : tab
        }${counts[tab] !== undefined ? ` <span class="count">${number(counts[tab])}</span>` : ''}</a>`
    )
    .join('');

  const target = data.target || rows[0]?.target || 'littlemunchkins.in';
  root.innerHTML = `${pageHeader(
    'domains',
    '<button class="btn btn-primary btn-sm" type="button" id="domain-add">Connect a domain</button>'
  )}
    <div class="grid grid-4 mb-16">
      <div class="card kpi"><div class="kpi-label">Custom domains</div><div class="kpi-value">${number(
        counts.all
      )}</div><div class="kpi-sub">Requests across every tenant</div><span class="kpi-icon">🌐</span></div>
      <div class="card kpi teal"><div class="kpi-label">Active</div><div class="kpi-value">${number(
        counts.active
      )}</div><div class="kpi-sub">Serving a tenant</div><span class="kpi-icon">✅</span></div>
      <div class="card kpi violet"><div class="kpi-label">DNS verified</div><div class="kpi-value">${number(
        counts.verified
      )}</div><div class="kpi-sub">Waiting for activation</div><span class="kpi-icon">🔎</span></div>
      <div class="card kpi gold"><div class="kpi-label">Waiting</div><div class="kpi-value">${number(
        counts.pending
      )}</div><div class="kpi-sub">Pending DNS checks</div><span class="kpi-icon">⏳</span></div>
    </div>
    <div class="card card-pad mb-16">
      <div class="flex flex-wrap" style="gap:12px;align-items:flex-start;justify-content:space-between">
        <div style="max-width:820px">
          <strong>Connect any hosted event to its own domain</strong>
          <p class="small muted" style="margin:6px 0 0;line-height:1.65">
            Add a <code>CNAME</code> from the domain to <code>${escapeHtml(target)}</code>, and attach the hostname in the hosting provider (Firebase Hosting, Cloud Run or the reverse proxy) so TLS is issued. Then press <em>Check DNS</em> and <em>Mark active</em>. A bare domain also answers on its <code>www</code> address. For apex domains or proxied DNS that cannot expose a CNAME, use <em>Activate anyway</em> only after the host and certificate are live.
          </p>
        </div>
        <button class="btn btn-ghost btn-xs" type="button" data-copy-dns="${escapeHtml(target)}">Copy CNAME target</button>
      </div>
    </div>
    <div class="toolbar mb-16"><div class="flex flex-wrap" style="gap:6px">${tabs}</div>
      <a class="btn btn-ghost btn-sm" href="#tenants">Manage tenants</a></div>
    <div class="card">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>Domain</th><th>Tenant</th><th>Plan</th><th>Status</th><th>DNS / SSL</th><th>Requested</th><th class="right">Actions</th></tr></thead>
          <tbody>
            ${
              rows.length
                ? rows
                    .map(
                      (row) => `<tr>
                        <td><strong>${escapeHtml(row.domain)}</strong><div class="sub-cell">${
                          row.url
                            ? `<a href="${escapeHtml(row.url)}" target="_blank" rel="noopener">${escapeHtml(row.url)}</a>`
                            : `CNAME → ${escapeHtml(row.target || target)}`
                        }</div>${
                          row.notes ? `<div class="sub-cell">${escapeHtml(row.notes)}</div>` : ''
                        }</td>
                        <td>${escapeHtml(row.childName || row.slug)}<div class="sub-cell">${escapeHtml(
                          row.slug
                        )}${row.parentName ? ` · ${escapeHtml(row.parentName)}` : ''}${
                          row.parentEmail ? ` · ${escapeHtml(row.parentEmail)}` : ''
                        }</div></td>
                        <td><span class="badge violet">${escapeHtml(row.planName || row.planId || '—')}</span></td>
                        <td>${statusBadge(row.status || 'pending')}${
                          row.activationMode === 'forced'
                            ? '<div class="sub-cell"><span class="badge gold">manual activation</span></div>'
                            : ''
                        }</td>
                        <td><span class="small">SSL: ${escapeHtml(row.ssl?.status || 'none')}${
                          row.ssl?.provider ? ` · ${escapeHtml(row.ssl.provider)}` : ''
                        }</span>
                          <div class="sub-cell">${
                            row.lastCheckedAt ? `checked ${timeAgo(row.lastCheckedAt)}` : 'not checked yet'
                          }</div>
                          ${
                            (row.records || []).length
                              ? `<div class="sub-cell mono">${escapeHtml(
                                  (row.records || []).slice(0, 2).join(', ')
                                )}</div>`
                              : ''
                          }
                          ${row.lastError ? `<div class="sub-cell" style="color:#c53030">${escapeHtml(row.lastError)}</div>` : ''}</td>
                        <td>${dateLabel(row.requestedAt)}${
                          row.requestedBy
                            ? `<div class="sub-cell">${escapeHtml(row.requestedBy)}</div>`
                            : ''
                        }</td>
                        <td><div class="actions">
                          <button class="btn btn-xs btn-ghost" type="button" data-domain-action="verify" data-domain-slug="${escapeHtml(
                            row.slug
                          )}">Check DNS</button>
                          <button class="btn btn-xs btn-soft" type="button" data-domain-action="activate" data-domain-slug="${escapeHtml(
                            row.slug
                          )}" data-domain-status="${escapeHtml(row.status || 'pending')}" ${
                            row.status === 'active' ? 'disabled' : ''
                          }>${
                            row.status === 'active'
                              ? 'Live'
                              : row.status === 'verified'
                                ? 'Mark active'
                                : 'Activate anyway'
                          }</button>
                          <button class="btn btn-xs btn-danger" type="button" data-domain-action="revoke" data-domain-slug="${escapeHtml(
                            row.slug
                          )}">Revoke</button>
                        </div></td>
                      </tr>`
                    )
                    .join('')
                : '<tr class="empty-row"><td colspan="7">No custom domains here yet. Use <strong>Connect a domain</strong> to put any hosted event on its own hostname.</td></tr>'
            }
          </tbody>
        </table>
      </div>
    </div>`;

  root.querySelector('#domain-add')?.addEventListener('click', () => openDomainModal());
  root.querySelector('[data-copy-dns]')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    try {
      await navigator.clipboard.writeText(String(button.dataset.copyDns || ''));
      toast('CNAME target copied.', 'success');
    } catch {
      toast('Could not copy the target. Select it manually instead.', 'error');
    }
  });
  root.querySelectorAll('[data-domain-action]').forEach((button) => {
    button.addEventListener('click', () =>
      runAction(button, () =>
        domainAction(
          button.dataset.domainSlug,
          button.dataset.domainAction,
          button.dataset.domainStatus
        )
      )
    );
  });
}

async function domainAction(slug, action, status) {
  if (!slug || !action) return;
  let body = {};
  if (action === 'revoke') {
    const ok = await askConfirm({
      title: `Revoke ${slug}'s domain?`,
      message:
        'The hostname stops serving the invitation immediately. The parent can request it again later, and the hostname is free for another event only after this step.',
      confirmLabel: 'Revoke domain',
      danger: true,
    });
    if (!ok) return;
    body = { reason: 'Revoked from the Super Admin control centre' };
  }
  if (action === 'activate' && status !== 'verified') {
    const ok = await askConfirm({
      title: 'Activate without a DNS check?',
      message:
        'Only continue when the hostname is already attached to the platform (Firebase Hosting, Cloud Run domain mapping, or the Caddy/nginx proxy) and its TLS certificate is live. Apex domains and proxied DNS often cannot show a CNAME, so this is the manual production override. The event will start answering on this host as soon as DNS points here.',
      confirmLabel: 'Activate anyway',
      danger: true,
    });
    if (!ok) return;
    body = {
      force: true,
      reason: 'Super Admin confirmed the host and TLS certificate manually',
    };
  }
  const result = await api(
    `/api/super/domains/${encodeURIComponent(slug)}/${encodeURIComponent(action)}`,
    { method: 'POST', body: JSON.stringify(body) }
  );
  const kind = action === 'verify' && result.verified === false ? 'info' : 'success';
  toast(result.message || 'Domain updated.', kind, 5200);
  invalidate();
  await refreshCurrent();
}

async function openDomainModal() {
  let data;
  try {
    data = await api('/api/super/domains/options');
  } catch (error) {
    reportError(error);
    return;
  }
  const tenants = data.tenants || [];
  const target = data.target || 'littlemunchkins.in';
  const options = tenants
    .map((tenant) => {
      const name = tenant.childName || tenant.parentName || tenant.slug;
      const state = tenant.tenantStatus && tenant.tenantStatus !== 'active' ? ` · ${tenant.tenantStatus}` : '';
      const existing = tenant.domain ? ` · ${tenant.domain} (${tenant.status})` : '';
      return `<option value="${escapeHtml(tenant.slug)}" ${
        tenant.status === 'active' ? 'disabled' : ''
      }>${escapeHtml(`${name} — /${tenant.slug}${state}${existing}`)}</option>`;
    })
    .join('');
  const wrap = openModal({
    title: 'Connect a custom domain',
    subtitle:
      'Pick any hosted event and give it its own hostname. The event keeps working on /slug while DNS and the certificate are prepared.',
    body: `<div class="field mb-12"><label for="domain-tenant">Hosted event</label>
        <select class="select" id="domain-tenant"><option value="">Choose an event…</option>${options}</select></div>
      <div class="field mb-12"><label for="domain-host">Custom domain</label>
        <input class="input" id="domain-host" placeholder="test-birthday-5-birthday.com" autocomplete="off" spellcheck="false" />
        <p class="small muted" style="margin:6px 0 0">Enter a bare hostname only. Paths, ports, IPs and platform addresses are rejected. The <code>www</code> form is served automatically once the bare domain is active.</p></div>
      <div class="field mb-12"><label for="domain-note">Internal note (optional)</label>
        <input class="input" id="domain-note" maxlength="300" placeholder="e.g. Customer asked for this on the launch call" /></div>
      <div class="card card-pad" style="background:#fff9fc">
        <strong class="small">DNS record to add</strong>
        <div class="flex flex-wrap" style="gap:8px;align-items:center;justify-content:space-between">
          <div class="mono small mt-8">CNAME &nbsp; <span id="domain-dns-host">&lt;domain&gt;</span> → ${escapeHtml(
            target
          )}</div>
          <button class="btn btn-ghost btn-xs" type="button" id="domain-copy-dns">Copy target</button>
        </div>
        <p class="small muted" style="margin:8px 0 0;line-height:1.6">Use the domain itself as the host. For an apex domain, use the A/ALIAS target your hosting provider gives you. Also attach the hostname in Firebase Hosting, Cloud Run or the reverse proxy so the TLS certificate is issued before activation.</p>
      </div>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button><button class="btn btn-primary" type="button" id="domain-connect">Connect domain</button>`,
  });
  const select = wrap.querySelector('#domain-tenant');
  const hostInput = wrap.querySelector('#domain-host');
  const noteInput = wrap.querySelector('#domain-note');
  const connectButton = wrap.querySelector('#domain-connect');
  const copyButton = wrap.querySelector('#domain-copy-dns');
  const dnsHost = wrap.querySelector('#domain-dns-host');
  if (!tenants.length) {
    connectButton.disabled = true;
    toast('There are no hosted events to connect yet.', 'error');
    return;
  }
  hostInput.addEventListener('input', () => {
    dnsHost.textContent = String(hostInput.value || '').trim() || '<domain>';
  });
  copyButton.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(target);
      toast('CNAME target copied.', 'success');
    } catch {
      toast('Could not copy the target. Select it manually instead.', 'error');
    }
  });
  const submit = async () => {
    const slug = String(select.value || '').trim();
    const domain = String(hostInput.value || '').trim();
    if (!slug) {
      toast('Choose the hosted event first.', 'error');
      return;
    }
    if (!domain) {
      toast('Enter the domain to connect.', 'error');
      hostInput.focus();
      return;
    }
    connectButton.disabled = true;
    try {
      const result = await api('/api/super/domains', {
        method: 'POST',
        body: JSON.stringify({ slug, domain, notes: noteInput.value }),
      });
      closeOverlay();
      toast(result.message || 'Domain connected.', 'success', 6500);
      invalidate();
      await refreshCurrent();
    } catch (error) {
      reportError(error);
      connectButton.disabled = false;
    }
  };
  connectButton.addEventListener('click', submit);
  hostInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  });
  hostInput.focus();
}

Object.assign(renderers, { domains: renderDomains });

/* ------------------------------ subscriptions ----------------------------- */

function defaultRange(days = 30) {
  const to = new Date();
  const from = new Date(Date.now() - days * 86400000);
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

async function renderSubscriptions(params) {
  const query = new URLSearchParams();
  const fallback = defaultRange(30);
  query.set('from', params.get('from') || fallback.from);
  query.set('to', params.get('to') || fallback.to);
  ['status', 'gateway', 'q', 'page'].forEach((key) => {
    const value = params.get(key);
    if (value) query.set(key, value);
  });
  const data = await api(`/api/super/subscriptions?${query.toString()}`);
  const rows = data.subscriptions || [];
  const current = Object.fromEntries(query.entries());

  root.innerHTML = `${pageHeader(
    'subscriptions',
    `<button class="btn btn-ghost btn-sm" type="button" id="subs-refresh">↻ Refresh</button>`
  )}
  <div class="grid grid-4 mb-16">
    <div class="card kpi blue"><div class="kpi-label">Subscriptions sold</div><div class="kpi-value">${number(
      data.summary.totalSold
    )}</div><div class="kpi-sub">${number(data.summary.orders)} orders in range</div><span class="kpi-icon">🧾</span></div>
    <div class="card kpi teal"><div class="kpi-label">Revenue</div><div class="kpi-value">${money(
      data.summary.totalRevenue
    )}</div><div class="kpi-sub">Paid orders</div><span class="kpi-icon">₹</span></div>
    <div class="card kpi gold"><div class="kpi-label">Refunded</div><div class="kpi-value">${money(
      data.summary.totalRefunded
    )}</div><div class="kpi-sub">Commission reversed on refund</div><span class="kpi-icon">↩</span></div>
    <div class="card kpi violet"><div class="kpi-label">Conversion</div><div class="kpi-value">${pct(
      data.summary.conversionRate / 100
    )}</div><div class="kpi-sub">Paid ÷ orders in range</div><span class="kpi-icon">📈</span></div>
  </div>

  <div class="card">
    <form id="subscription-filters" class="table-toolbar">
      <div class="search-box grow"><input class="input" name="q" type="search" value="${escapeHtml(
        current.q || ''
      )}" placeholder="Order id, tenant, parent or plan" /></div>
      <input class="input" type="date" name="from" value="${escapeHtml(current.from)}" style="width:auto" aria-label="From" />
      <input class="input" type="date" name="to" value="${escapeHtml(current.to)}" style="width:auto" aria-label="To" />
      <select class="select" name="status" style="width:auto">
        <option value="">All statuses</option>
        ${['created', 'provisioning', 'paid', 'failed', 'refunded']
          .map((status) => `<option value="${status}" ${current.status === status ? 'selected' : ''}>${status}</option>`)
          .join('')}
      </select>
      <select class="select" name="gateway" style="width:auto">
        <option value="">All gateways</option>
        ${(data.gateways || ['cashfree'])
          .map((gateway) => `<option value="${escapeHtml(gateway)}" ${current.gateway === gateway ? 'selected' : ''}>${escapeHtml(gateway)}</option>`)
          .join('')}
      </select>
      <button class="btn btn-sm" type="submit">Apply</button>
    </form>
    <div class="table-wrap">
      <table class="table">
        <thead><tr><th>Order</th><th>Tenant</th><th>Parent</th><th>Plan</th><th>Amount</th><th>Status</th><th>Gateway</th><th>Date</th><th class="right">Actions</th></tr></thead>
        <tbody>
          ${
            rows.length
              ? rows
                  .map(
                    (row) => `<tr>
                      <td class="mono">${escapeHtml(row.orderId)}</td>
                      <td>${escapeHtml(row.tenantSlug)}</td>
                      <td>${escapeHtml(row.parentName)}<div class="sub-cell">${escapeHtml(row.parentEmail || '')}</div></td>
                      <td><span class="badge violet">${escapeHtml(row.planName)}</span></td>
                      <td class="num">${money(row.amount)}</td>
                      <td>${statusBadge(row.status)}${row.mock ? ' <span class="badge">mock</span>' : ''}</td>
                      <td>${escapeHtml(row.gateway)}</td>
                      <td>${dateLabel(row.paidAt || row.createdAt)}</td>
                      <td><div class="actions">
                        <button class="btn btn-xs btn-ghost" type="button" data-sub-action="view" data-id="${escapeHtml(
                          row.orderId
                        )}">View</button>
                        <button class="btn btn-xs btn-ghost" type="button" data-sub-action="retry" data-id="${escapeHtml(
                          row.orderId
                        )}">Retry</button>
                        <button class="btn btn-xs btn-soft" type="button" data-sub-action="refund" data-id="${escapeHtml(
                          row.orderId
                        )}" ${
                          row.status === 'refunded' || !['paid', 'provisioning'].includes(row.status)
                            ? 'disabled'
                            : ''
                        }>Refund</button>
                      </div></td>
                    </tr>`
                  )
                  .join('')
              : '<tr class="empty-row"><td colspan="9">No subscription order in this range.</td></tr>'
          }
        </tbody>
      </table>
    </div>
    ${pagerHtml(data.pagination)}
  </div>`;

  const filters = document.getElementById('subscription-filters');
  filters?.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = new FormData(filters);
    for (const [key, value] of form.entries()) setQueryParam(key, value);
  });
  bindPager(root, data.pagination, (page) => setQueryParam('page', page));
  document.getElementById('subs-refresh')?.addEventListener('click', () => refreshCurrent());
  root.querySelectorAll('[data-sub-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const orderId = button.dataset.id;
      if (button.dataset.subAction === 'view') openSubscriptionDetail(orderId);
      if (button.dataset.subAction === 'refund') openRefundSubscription(orderId);
      if (button.dataset.subAction === 'retry') retrySubscriptionWebhook(orderId);
    });
  });
}

async function openSubscriptionDetail(orderId) {
  try {
    const data = await api(`/api/super/subscriptions/${encodeURIComponent(orderId)}`);
    openModal({
      title: `Order ${orderId}`,
      subtitle: 'Full gateway record, including the stored payment document.',
      wide: true,
      body: `<dl class="kv mb-16">
        <dt>Tenant</dt><dd>${escapeHtml(data.subscription.tenantSlug)}</dd>
        <dt>Parent</dt><dd>${escapeHtml(data.subscription.parentName)} · ${escapeHtml(
          data.subscription.parentEmail || ''
        )}</dd>
        <dt>Amount</dt><dd>${money(data.subscription.amount)} ${escapeHtml(data.subscription.currency)}</dd>
        <dt>Status</dt><dd>${statusBadge(data.subscription.status)} ${
          data.subscription.mock ? '<span class="badge">mock gateway</span>' : ''
        }</dd>
        <dt>Webhook</dt><dd>${escapeHtml(data.subscription.lastWebhookStatus || 'not seen')} · ${dateTimeLabel(
          data.subscription.lastWebhookAt
        )}</dd>
        <dt>Referral</dt><dd>${escapeHtml(data.subscription.referralCode || '—')}</dd>
      </dl>
      <p class="field-label mb-8">Stored payment document</p>
      <div class="code-box">${escapeHtml(JSON.stringify(data.payment, null, 2))}</div>`,
      footer: `<button class="btn btn-ghost" data-close>Close</button>`,
    });
  } catch (error) {
    reportError(error);
  }
}

function openRefundSubscription(orderId) {
  const wrap = openModal({
    title: `Refund ${orderId}`,
    subtitle: 'Calls the gateway first, then marks the order refunded and reverses any partner commission.',
    body: `<div class="field"><label for="refund-amount">Amount (₹)</label><input class="input" id="refund-amount" type="number" min="1" placeholder="Full order amount" /></div>
      <div class="field mt-12"><label for="refund-reason">Reason</label><input class="input" id="refund-reason" placeholder="Customer request, duplicate payment…" /></div>
      <div class="alert mt-16">This cannot be undone from the control centre. The gateway may take a few days to settle.</div>`,
    footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-danger" id="refund-confirm">Send refund</button>`,
  });
  wrap.querySelector('#refund-confirm')?.addEventListener('click', async () => {
    const amount = wrap.querySelector('#refund-amount').value;
    const reason = wrap.querySelector('#refund-reason').value;
    try {
      const result = await api(`/api/super/subscriptions/${encodeURIComponent(orderId)}/refund`, {
        method: 'POST',
        body: JSON.stringify({ ...(amount ? { amount: Number(amount) } : {}), reason }),
      });
      closeOverlay();
      toast(result.message, 'success');
      invalidate('dashboard');
      refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });
}

async function retrySubscriptionWebhook(orderId) {
  try {
    const result = await api(`/api/super/subscriptions/${encodeURIComponent(orderId)}/retry-webhook`, {
      method: 'POST',
      body: '{}',
    });
    toast(
      result.result?.duplicate
        ? 'Webhook retried: order was already provisioned.'
        : `Webhook retried: ${result.result?.status || 'checked'}.`,
      'success'
    );
    refreshCurrent();
  } catch (error) {
    reportError(error);
  }
}

Object.assign(renderers, { subscriptions: renderSubscriptions });

/* --------------------------------- vendors -------------------------------- */

async function renderVendors(params) {
  const tab = ['applications', 'vendors', 'products'].includes(params.get('tab'))
    ? params.get('tab')
    : 'applications';
  const productStatus = params.get('status') || 'all';
  const productVendor = params.get('vendorId') || '';
  const productQuery = params.get('q') || '';
  const productParams = new URLSearchParams({ status: productStatus });
  if (productVendor) productParams.set('vendorId', productVendor);
  if (productQuery) productParams.set('q', productQuery);
  const [applicationsPayload, vendorsPayload, productsPayload] = await Promise.all([
    api('/api/super/vendors/applications'),
    api('/api/super/vendors'),
    api(`/api/super/vendors/products?${productParams.toString()}`),
  ]);
  const applications = applicationsPayload.applications || [];
  const vendors = vendorsPayload.vendors || [];
  const products = productsPayload.products || [];
  const categories = productsPayload.categories || [];
  const pendingApps = applications.filter((row) =>
    ['submitted', 'under_review', 'more_info_required'].includes(row.status)
  );

  const tabs = `<div class="tabs">
    <button class="tab ${tab === 'applications' ? 'active' : ''}" type="button" data-vendor-tab="applications">Applications <span class="count">${
      pendingApps.length
    }</span></button>
    <button class="tab ${tab === 'vendors' ? 'active' : ''}" type="button" data-vendor-tab="vendors">Active vendors <span class="count">${
      vendors.length
    }</span></button>
    <button class="tab ${tab === 'products' ? 'active' : ''}" type="button" data-vendor-tab="products">Catalogue &amp; moderation <span class="count">${
      productsPayload.counts?.pending_moderation || 0
    }</span></button>
  </div>`;

  let content = '';
  if (tab === 'applications') {
    content = `<div class="card"><div class="card-head"><div><h3>Applications awaiting review</h3><p>Bank details stay masked until they are explicitly revealed (and audited).</p></div></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Business</th><th>Contact</th><th>Category</th><th>Submitted</th><th>Status</th><th class="right">Actions</th></tr></thead><tbody>
      ${
        applications.length
          ? applications
              .map(
                (row) => `<tr>
                  <td><div class="primary-cell">${escapeHtml(row.businessName)}</div><div class="sub-cell">${escapeHtml(
                    row.email
                  )}</div></td>
                  <td>${escapeHtml(row.contactName)}<div class="sub-cell">${escapeHtml(row.phone || '')}</div></td>
                  <td>${escapeHtml(row.categoryLabel || row.category)}</td>
                  <td>${dateLabel(row.submittedAt)}</td>
                  <td>${statusBadge(row.status)}</td>
                  <td><div class="actions">
                    <button class="btn btn-xs btn-ghost" type="button" data-vendor-app="${escapeHtml(
                      row.id
                    )}">Review</button>
                    <button class="btn btn-xs btn-soft" type="button" data-vendor-approve="${escapeHtml(
                      row.id
                    )}" ${
                      ['approved', 'rejected'].includes(row.status) ? 'disabled' : ''
                    }>Approve</button>
                  </div></td>
                </tr>`
              )
              .join('')
          : '<tr class="empty-row"><td colspan="6">No vendor applications yet.</td></tr>'
      }
      </tbody></table></div></div>`;
  }
  if (tab === 'vendors') {
    content = `<div class="card"><div class="card-head"><div><h3>Active vendors</h3><p>Live catalogue, order count and commission earned.</p></div></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Business</th><th>Category</th><th>Products</th><th>Orders</th><th>Gross sales</th><th>Status</th><th class="right">Actions</th></tr></thead><tbody>
      ${
        vendors.length
          ? vendors
              .map(
                (row) => `<tr>
                  <td><div class="primary-cell">${escapeHtml(row.businessName)}</div><div class="sub-cell">${escapeHtml(
                    row.email
                  )}</div></td>
                  <td>${escapeHtml(row.categoryLabel || row.category)}</td>
                  <td class="num">${number(row.stats?.publishedProducts || 0)} live / ${number(
                    row.stats?.products || 0
                  )}</td>
                  <td class="num">${number(row.stats?.orders || 0)}</td>
                  <td class="num">${money(row.stats?.grossSales || 0)}</td>
                  <td>${statusBadge(row.status)}</td>
                  <td><div class="actions">
                    <button class="btn btn-xs btn-ghost" type="button" data-vendor-view="${escapeHtml(
                      row.id
                    )}">View</button>
                    <button class="btn btn-xs ${
                      row.status === 'active' ? 'btn-danger' : 'btn-soft'
                    }" type="button" data-vendor-status="${escapeHtml(row.id)}" data-status="${
                      row.status === 'active' ? 'suspended' : 'active'
                    }">${row.status === 'active' ? 'Suspend' : 'Reactivate'}</button>
                  </div></td>
                </tr>`
              )
              .join('')
          : '<tr class="empty-row"><td colspan="7">No approved vendors yet.</td></tr>'
      }
      </tbody></table></div></div>`;
  }
  if (tab === 'products') {
    const counts = productsPayload.counts || {};
    content = `<div class="card">
      <div class="card-head"><div><h3>Catalogue &amp; master control</h3><p>See every product across every vendor. Edit price, stock, copy, status or vendor assignment without waiting for the vendor.</p></div>
        <div class="actions"><a class="btn btn-ghost btn-sm" href="/gift-shop" target="_blank" rel="noopener">Open gift shop ↗</a></div></div>
      <form id="catalogue-filters" class="table-toolbar">
        <div class="search-box grow"><input class="input" name="q" type="search" value="${escapeHtml(
          productQuery
        )}" placeholder="Product, SKU or tag" /></div>
        <select class="select" name="vendorId" style="width:auto">
          <option value="">All vendors</option>
          ${vendors
            .map(
              (vendor) =>
                `<option value="${escapeHtml(vendor.id)}" ${
                  productVendor === vendor.id ? 'selected' : ''
                }>${escapeHtml(vendor.businessName)}</option>`
            )
            .join('')}
        </select>
        <select class="select" name="status" style="width:auto">
          ${['all', 'draft', 'pending_moderation', 'published', 'suspended', 'rejected', 'archived']
            .map(
              (status) =>
                `<option value="${status}" ${productStatus === status ? 'selected' : ''}>${
                  status === 'all' ? 'All statuses' : status.replace(/_/g, ' ')
                }</option>`
            )
            .join('')}
        </select>
        <button class="btn btn-sm" type="submit">Apply</button>
        <span class="badge">${number(products.length)} shown</span>
        <span class="badge green">${number(counts.published || 0)} live</span>
        <span class="badge ${counts.low_stock ? 'gold' : ''}">${number(counts.low_stock || 0)} low stock</span>
        <span class="badge ${counts.out_of_stock ? 'red' : ''}">${number(counts.out_of_stock || 0)} out of stock</span>
      </form>
      <div class="table-wrap"><table class="table"><thead><tr><th>Product</th><th>Vendor</th><th>SKU</th><th class="right">Price</th><th class="right">Stock</th><th class="right">Sold</th><th>Status</th><th class="right">Actions</th></tr></thead><tbody>
      ${
        products.length
          ? products
              .map(
                (row) => `<tr>
                  <td><div class="flex items-center gap-8">${
                    row.images && row.images[0]
                      ? `<img src="${escapeHtml(row.images[0])}" alt="" style="width:38px;height:38px;object-fit:cover;border-radius:8px" />`
                      : '<span class="badge">🎁</span>'
                  }<div><div class="primary-cell">${escapeHtml(row.name)}</div><div class="sub-cell">${escapeHtml(
                    row.categoryLabel || row.category
                  )}${row.tags && row.tags.length ? ` · ${escapeHtml(row.tags.slice(0, 3).join(', '))}` : ''}</div></div></div></td>
                  <td>${escapeHtml(row.vendorName || '—')}</td>
                  <td class="mono small">${escapeHtml(row.sku || '—')}</td>
                  <td class="num">${money(row.effectivePrice || row.price)}${
                    row.salePrice ? `<div class="sub-cell">${money(row.price)}</div>` : ''
                  }</td>
                  <td class="num">${number(row.stock || 0)}${
                    row.lowStock ? '<div class="sub-cell">low</div>' : ''
                  }</td>
                  <td class="num">${number(row.soldCount || 0)}</td>
                  <td>${statusBadge(row.status)}</td>
                  <td><div class="actions">
                    <button class="btn btn-xs btn-ghost" type="button" data-product-manage="${escapeHtml(
                      row.id
                    )}">Manage</button>
                    <button class="btn btn-xs btn-soft" type="button" data-product-action="approve" data-id="${escapeHtml(
                      row.id
                    )}" ${row.status === 'published' ? 'disabled' : ''}>Approve</button>
                    <button class="btn btn-xs btn-ghost" type="button" data-product-action="reject" data-id="${escapeHtml(
                      row.id
                    )}">Reject</button>
                    <button class="btn btn-xs btn-ghost" type="button" data-product-action="edits" data-id="${escapeHtml(
                      row.id
                    )}">Request edits</button>
                  </div></td>
                </tr>`
              )
              .join('')
          : '<tr class="empty-row"><td colspan="8">No products match these filters.</td></tr>'
      }
      </tbody></table></div>
    </div>`;
  }

  root.innerHTML = `${pageHeader('vendors')}${tabs}<div id="vendor-tab-content">${content}</div>`;
  root.querySelectorAll('[data-vendor-tab]').forEach((button) => {
    button.addEventListener('click', () => setQueryParam('tab', button.dataset.vendorTab));
  });
  const catalogueFilters = root.querySelector('#catalogue-filters');
  catalogueFilters?.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = new FormData(catalogueFilters);
    for (const [key, value] of form.entries()) setQueryParam(key, value);
  });
  root.querySelectorAll('[data-vendor-app]').forEach((button) => {
    button.addEventListener('click', () => openVendorApplication(button.dataset.vendorApp, applications));
  });
  root.querySelectorAll('[data-vendor-approve]').forEach((button) => {
    button.addEventListener('click', () => approveVendor(button.dataset.vendorApprove));
  });
  root.querySelectorAll('[data-vendor-view]').forEach((button) => {
    button.addEventListener('click', () => openVendorDetail(button.dataset.vendorView, vendors));
  });
  root.querySelectorAll('[data-vendor-status]').forEach((button) => {
    button.addEventListener('click', () => setVendorStatus(button.dataset.vendorStatus, button.dataset.status));
  });
  root.querySelectorAll('[data-product-action]').forEach((button) => {
    button.addEventListener('click', () => moderateProduct(button.dataset.id, button.dataset.productAction));
  });
  root.querySelectorAll('[data-product-manage]').forEach((button) => {
    button.addEventListener('click', () =>
      openSuperProductEditor(button.dataset.productManage, products, vendors, categories)
    );
  });
}

function openVendorApplication(id, applications) {
  const row = (applications || []).find((item) => item.id === id);
  if (!row) return;
  const drawer = openDrawer({
    title: row.businessName,
    subtitle: `${row.contactName} · ${row.email}`,
    body: `<div class="alert blue mb-16">Revealing bank details is recorded in the audit log with your admin identity.</div>
      <dl class="kv">
        <dt>Status</dt><dd>${statusBadge(row.status)}</dd>
        <dt>Category</dt><dd>${escapeHtml(row.categoryLabel || row.category)}</dd>
        <dt>Phone</dt><dd>${escapeHtml(row.phone || '—')}</dd>
        <dt>Address</dt><dd>${escapeHtml(row.address || '—')}</dd>
        <dt>GSTIN</dt><dd>${escapeHtml(row.gstNumber || '—')}</dd>
        <dt>PAN</dt><dd>${escapeHtml(row.panNumber || '—')}</dd>
        <dt>Submitted</dt><dd>${dateTimeLabel(row.submittedAt)}</dd>
        <dt>Review notes</dt><dd>${escapeHtml(row.reviewNotes || '—')}</dd>
      </dl>
      <div class="card card-pad mt-16">
        <div class="flex justify-between items-center gap-8">
          <div><p class="field-label">Payout account</p><p class="small muted" id="vendor-bank-summary">•••• ${escapeHtml(
            row.bank?.accountLast4 || '—'
          )} · ${escapeHtml(row.bank?.ifsc || '—')} · ${escapeHtml(row.bank?.accountName || '—')}</p></div>
          <button class="btn btn-sm btn-ghost" type="button" id="reveal-vendor-bank">Reveal</button>
        </div>
        <div class="mono small mt-8" id="vendor-bank-full"></div>
      </div>`,
    footer: `<button class="btn btn-ghost btn-sm" type="button" data-vendor-review="reject">Reject</button>
      <button class="btn btn-ghost btn-sm" type="button" data-vendor-review="info">Request info</button>
      <button class="btn btn-primary btn-sm" type="button" data-vendor-review="approve">Approve</button>`,
  });
  drawer.querySelector('#reveal-vendor-bank')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = 'Revealing…';
    try {
      const result = await api(`/api/super/vendor-applications/${encodeURIComponent(id)}/reveal-bank`, {
        method: 'POST',
        body: '{}',
      });
      const full = drawer.querySelector('#vendor-bank-full');
      if (full) full.textContent = `${result.bank.accountName} · ${result.bank.accountNumber} · ${result.bank.ifsc}`;
      button.textContent = 'Revealed';
      toast('Bank details revealed and audited.', 'success');
    } catch (error) {
      button.disabled = false;
      button.textContent = 'Reveal';
      reportError(error);
    }
  });
  drawer.querySelectorAll('[data-vendor-review]').forEach((button) => {
    button.addEventListener('click', () => {
      const action = button.dataset.vendorReview;
      closeOverlay();
      if (action === 'approve') approveVendor(id);
      if (action === 'reject') rejectVendor(id);
      if (action === 'info') requestVendorInfo(id);
    });
  });
}

function approveVendor(id) {
  const wrap = openModal({
    title: 'Approve vendor',
    subtitle: 'Creates the vendor account, sends the welcome email and unlocks product submission.',
    body: `<div class="field"><label for="vendor-password">Temporary password (optional)</label>
        <input class="input" id="vendor-password" type="text" minlength="8" placeholder="Leave blank to generate automatically" />
        <span class="hint">At least 8 characters. The generated password is shown once after approval.</span></div>
      <div class="field mt-12"><label for="vendor-notes">Internal notes (optional)</label><input class="input" id="vendor-notes" /></div>`,
    footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" id="vendor-approve-confirm">Approve vendor</button>`,
  });
  wrap.querySelector('#vendor-approve-confirm')?.addEventListener('click', async () => {
    try {
      const result = await api(`/api/super/vendors/applications/${encodeURIComponent(id)}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          password: wrap.querySelector('#vendor-password').value,
          notes: wrap.querySelector('#vendor-notes').value,
        }),
      });
      closeOverlay();
      if (result.temporaryPassword) {
        openModal({
          title: 'Vendor approved',
          subtitle: `Email status: ${result.emailStatus || 'unknown'}`,
          body: `<p class="small muted mb-12">Share this temporary password securely. It is shown only once.</p>
            <div class="code-box">${escapeHtml(result.temporaryPassword)}</div>`,
          footer: `<button class="btn" data-close>Done</button>`,
        });
      } else {
        toast(result.message || 'Vendor approved.', 'success');
      }
      refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });
}

function rejectVendor(id) {
  const wrap = openModal({
    title: 'Reject vendor application',
    body: `<div class="field"><label for="vendor-reason">Reason</label><textarea class="textarea" id="vendor-reason" placeholder="Tell the vendor what needs to change."></textarea></div>`,
    footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-danger" id="vendor-reject-confirm">Reject application</button>`,
  });
  wrap.querySelector('#vendor-reject-confirm')?.addEventListener('click', async () => {
    try {
      const result = await api(`/api/super/vendors/applications/${encodeURIComponent(id)}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: wrap.querySelector('#vendor-reason').value }),
      });
      closeOverlay();
      toast(result.message, 'success');
      refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });
}

function requestVendorInfo(id) {
  const wrap = openModal({
    title: 'Request more information',
    body: `<div class="field"><label for="vendor-info">What do you need from the vendor?</label><textarea class="textarea" id="vendor-info"></textarea></div>`,
    footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn" id="vendor-info-confirm">Send request</button>`,
  });
  wrap.querySelector('#vendor-info-confirm')?.addEventListener('click', async () => {
    try {
      const result = await api(`/api/super/vendors/applications/${encodeURIComponent(id)}/request-info`, {
        method: 'POST',
        body: JSON.stringify({ notes: wrap.querySelector('#vendor-info').value }),
      });
      closeOverlay();
      toast(result.message, 'success');
      refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });
}

function openVendorDetail(id, vendors) {
  const row = (vendors || []).find((item) => item.id === id);
  if (!row) return;
  const drawer = openDrawer({
    title: row.businessName,
    subtitle: `${row.contactName} · ${row.email}`,
    body: `<dl class="kv">
      <dt>Status</dt><dd>${statusBadge(row.status)}</dd>
      <dt>Category</dt><dd>${escapeHtml(row.categoryLabel || row.category)}</dd>
      <dt>Phone</dt><dd>${escapeHtml(row.phone || '—')}</dd>
      <dt>Address</dt><dd>${escapeHtml(row.address || '—')}</dd>
      <dt>GSTIN</dt><dd>${escapeHtml(row.gstNumber || '—')}</dd>
      <dt>PAN</dt><dd>${escapeHtml(row.panNumber || '—')}</dd>
      <dt>Commission</dt><dd>${pct(row.commissionRate || 0)}</dd>
      <dt>Approved</dt><dd>${dateTimeLabel(row.approvedAt)}</dd>
      <dt>Payout account</dt><dd>•••• ${escapeHtml(row.bank?.accountLast4 || '—')} · ${escapeHtml(
        row.bank?.ifsc || '—'
      )}</dd>
    </dl>
    <div class="grid grid-3 mt-16">
      <div class="card card-pad"><div class="kpi-label">Products</div><div class="kpi-value">${number(
        row.stats?.products || 0
      )}</div><div class="kpi-sub">${number(row.stats?.publishedProducts || 0)} live</div></div>
      <div class="card card-pad"><div class="kpi-label">Orders</div><div class="kpi-value">${number(
        row.stats?.orders || 0
      )}</div><div class="kpi-sub">${number(row.stats?.deliveredOrders || 0)} delivered</div></div>
      <div class="card card-pad"><div class="kpi-label">Gross sales</div><div class="kpi-value">${money(
        row.stats?.grossSales || 0
      )}</div><div class="kpi-sub">Settled vendor payout</div></div>
    </div>`,
    footer: `<button class="btn btn-ghost btn-sm" type="button" id="vendor-detail-catalogue">View catalogue</button>
      <button class="btn btn-ghost btn-sm" type="button" id="vendor-detail-reveal">Reveal bank</button>
      <button class="btn ${row.status === 'active' ? 'btn-danger' : 'btn-soft'} btn-sm" type="button" id="vendor-detail-status">${
        row.status === 'active' ? 'Suspend vendor' : 'Reactivate vendor'
      }</button>`,
  });
  drawer.querySelector('#vendor-detail-catalogue')?.addEventListener('click', () => {
    closeOverlay();
    const { section, params } = parseHash();
    params.set('tab', 'products');
    params.set('vendorId', id);
    params.delete('page');
    window.location.hash = `#${section.id}?${params.toString()}`;
  });
  drawer.querySelector('#vendor-detail-reveal')?.addEventListener('click', async (event) => {
    try {
      const result = await api(`/api/super/vendors/${encodeURIComponent(id)}/reveal-bank`, {
        method: 'POST',
        body: '{}',
      });
      event.currentTarget.outerHTML = `<div class="mono small">${escapeHtml(
        result.bank.accountName
      )} · ${escapeHtml(result.bank.accountNumber)} · ${escapeHtml(result.bank.ifsc)}</div>`;
    } catch (error) {
      reportError(error);
    }
  });
  drawer.querySelector('#vendor-detail-status')?.addEventListener('click', () => {
    closeOverlay();
    setVendorStatus(id, row.status === 'active' ? 'suspended' : 'active');
  });
}

async function setVendorStatus(id, status) {
  const ok = await askConfirm({
    title: status === 'suspended' ? 'Suspend this vendor?' : 'Reactivate this vendor?',
    message:
      status === 'suspended'
        ? 'Their products leave the public shop and their dashboard is blocked.'
        : 'Their existing products become available again.',
    confirmLabel: status === 'suspended' ? 'Suspend vendor' : 'Reactivate vendor',
    danger: status === 'suspended',
  });
  if (!ok) return;
  try {
    const result = await api(`/api/super/vendors/${encodeURIComponent(id)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    });
    toast(result.message, 'success');
    refreshCurrent();
  } catch (error) {
    reportError(error);
  }
}

function moderateProduct(id, action) {
  if (action === 'approve') {
    api(`/api/super/vendors/products/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: '{}',
    })
      .then((result) => {
        toast(result.message, 'success');
        refreshCurrent();
      })
      .catch(reportError);
    return;
  }
  const isReject = action === 'reject';
  const wrap = openModal({
    title: isReject ? 'Reject product' : 'Request edits',
    body: `<div class="field"><label for="product-reason">${
      isReject ? 'Rejection reason' : 'Edits needed'
    }</label><textarea class="textarea" id="product-reason"></textarea></div>`,
    footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn ${
      isReject ? 'btn-danger' : ''
    }" id="product-confirm">${isReject ? 'Reject product' : 'Send request'}</button>`,
  });
  wrap.querySelector('#product-confirm')?.addEventListener('click', async () => {
    try {
      const result = await api(
        `/api/super/vendors/products/${encodeURIComponent(id)}/${isReject ? 'reject' : 'request-edits'}`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: wrap.querySelector('#product-reason').value }),
        }
      );
      closeOverlay();
      toast(result.message, 'success');
      refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });
}

async function openSuperProductEditor(id, products, vendors, categories) {
  let product = (products || []).find((row) => row.id === id);
  try {
    if (!product) {
      const data = await api(`/api/super/vendors/products/${encodeURIComponent(id)}`);
      product = data.product;
    }
  } catch (error) {
    reportError(error);
    return;
  }
  if (!product) return;
  const images = Array.isArray(product.images) ? product.images : [];
  const dimensions = product.dimensions || {};
  const field = (label, inputId, value, attrs = '') =>
    `<div class="field"><label for="${inputId}">${escapeHtml(label)}</label>
      <input class="input" id="${inputId}" ${attrs} value="${escapeHtml(value)}" /></div>`;
  const area = (label, inputId, value, attrs = '') =>
    `<div class="field"><label for="${inputId}">${escapeHtml(label)}</label>
      <textarea class="textarea" id="${inputId}" ${attrs}>${escapeHtml(value)}</textarea></div>`;
  const categoryOptions = (categories || [])
    .map(
      (category) =>
        `<option value="${escapeHtml(category.id)}" ${
          product.category === category.id ? 'selected' : ''
        }>${escapeHtml(category.label)}</option>`
    )
    .join('');
  const vendorOptions = (vendors || [])
    .map(
      (vendor) =>
        `<option value="${escapeHtml(vendor.id)}" ${
          product.vendorId === vendor.id ? 'selected' : ''
        }>${escapeHtml(vendor.businessName)}</option>`
    )
    .join('');
  const statusOptions = ['draft', 'pending_moderation', 'published', 'suspended', 'rejected', 'archived']
    .map(
      (status) =>
        `<option value="${status}" ${product.status === status ? 'selected' : ''}>${status.replace(/_/g, ' ')}</option>`
    )
    .join('');
  const body = `<div class="flex items-center gap-12 mb-16">
      ${
        images[0]
          ? `<img src="${escapeHtml(images[0])}" alt="" style="width:68px;height:68px;object-fit:cover;border-radius:12px" />`
          : '<span class="badge">🎁</span>'
      }
      <div><div class="primary-cell">${money(product.effectivePrice || product.price)}</div>
        <div class="sub-cell">${number(product.stock || 0)} in stock · ${number(
          product.soldCount || 0
        )} sold</div>${statusBadge(product.status)}</div>
    </div>
    <div class="grid grid-2" style="gap:12px">
      ${field('Name', 'super-product-name', product.name, 'maxlength="160"')}
      ${field('SKU', 'super-product-sku', product.sku || '', 'maxlength="60"')}
    </div>
    <div class="field mt-12"><label for="super-product-category">Category</label>
      <select class="select" id="super-product-category">${categoryOptions}</select></div>
    <div class="field mt-12"><label for="super-product-vendor">Vendor</label>
      <select class="select" id="super-product-vendor">${vendorOptions}</select></div>
    ${area('Description', 'super-product-description', product.description || '', 'rows="4" maxlength="4000"')}
    <div class="grid grid-3" style="gap:12px">
      ${field('Price (₹)', 'super-product-price', Number(product.price) || 0, 'type="number" min="1" step="0.01"')}
      ${field(
        'Sale price (₹)',
        'super-product-sale',
        product.salePrice === null || product.salePrice === undefined ? '' : Number(product.salePrice),
        'type="number" min="1" step="0.01"'
      )}
      ${field('Stock', 'super-product-stock', number(product.stock || 0), 'type="number" min="0" step="1"')}
    </div>
    <div class="grid grid-3" style="gap:12px;margin-top:12px">
      ${field(
        'Low-stock alert',
        'super-product-low-stock',
        number(product.lowStockThreshold || 5),
        'type="number" min="0" step="1"'
      )}
      ${field('Weight (g)', 'super-product-weight', number(product.weightGrams || 500), 'type="number" min="1" step="1"')}
      ${field('HSN / SAC', 'super-product-hsn', product.hsnCode || '', 'maxlength="12"')}
    </div>
    <div class="grid grid-3" style="gap:12px;margin-top:12px">
      ${field('Length (cm)', 'super-product-length', Number(dimensions.length) || 0, 'type="number" min="0.01" step="0.01"')}
      ${field('Width (cm)', 'super-product-width', Number(dimensions.width) || 0, 'type="number" min="0.01" step="0.01"')}
      ${field('Height (cm)', 'super-product-height', Number(dimensions.height) || 0, 'type="number" min="0.01" step="0.01"')}
    </div>
    <div class="grid grid-2" style="gap:12px;margin-top:12px">
      ${field('Estimated delivery', 'super-product-eta', product.estimatedDeliveryDays || '', 'maxlength="40"')}
      ${field('Delivery zones', 'super-product-zones', (product.deliveryZones || []).join(', '))}
    </div>
    <div class="grid grid-2" style="gap:12px;margin-top:12px">
      <div class="field"><label for="super-product-all-india">Sell across India</label>
        <select class="select" id="super-product-all-india">
          <option value="true" ${product.sellAllIndia !== false ? 'selected' : ''}>Yes - every state and PIN</option>
          <option value="false" ${product.sellAllIndia === false ? 'selected' : ''}>No - limited regions</option>
        </select>
      </div>
      ${field(
        'States / regions (comma separated)',
        'super-product-states',
        (product.sellStates || []).join(', '),
        'maxlength="500" placeholder="Karnataka, Maharashtra"'
      )}
    </div>
    <div class="grid grid-2" style="gap:12px;margin-top:12px">
      ${field(
        'PIN codes or prefixes (comma separated)',
        'super-product-pins',
        (product.sellPincodes || []).join(', '),
        'maxlength="500" placeholder="560038, 560*"'
      )}
      <div class="field"><label for="super-product-rg-enabled">Return-gift pricing</label>
        <select class="select" id="super-product-rg-enabled">
          <option value="false" ${!product.returnGift || !product.returnGift.enabled ? 'selected' : ''}>Not offered</option>
          <option value="true" ${product.returnGift && product.returnGift.enabled ? 'selected' : ''}>Offered</option>
        </select>
      </div>
    </div>
    <div class="grid grid-3" style="gap:12px;margin-top:12px">
      ${field(
        'Return-gift unit price (₹)',
        'super-product-rg-unit',
        product.returnGift && product.returnGift.unitPrice != null ? product.returnGift.unitPrice : '',
        'type="number" min="1" step="0.01"'
      )}
      ${field(
        'Minimum pieces',
        'super-product-rg-min',
        product.returnGift && product.returnGift.minQty ? product.returnGift.minQty : 1,
        'type="number" min="1" step="1"'
      )}
      ${field(
        'Bundle size',
        'super-product-rg-bundle-qty',
        product.returnGift && product.returnGift.bundleQty ? product.returnGift.bundleQty : '',
        'type="number" min="2" step="1"'
      )}
    </div>
    <div class="grid grid-2" style="gap:12px;margin-top:12px">
      ${field(
        'Bundle price (₹)',
        'super-product-rg-bundle-price',
        product.returnGift && product.returnGift.bundlePrice != null ? product.returnGift.bundlePrice : '',
        'type="number" min="1" step="0.01"'
      )}
      ${field(
        'Return-gift note',
        'super-product-rg-note',
        (product.returnGift && product.returnGift.note) || '',
        'maxlength="240"'
      )}
    </div>
    ${field('Return policy', 'super-product-return', product.returnPolicy || '', 'maxlength="500"')}
    ${field('Tags (comma separated)', 'super-product-tags', (product.tags || []).join(', '), 'maxlength="400"')}
    ${area('Image URLs (one per line)', 'super-product-images', images.join('\n'), 'rows="3"')}
    <div class="grid grid-2" style="gap:12px">
      <div class="field"><label for="super-product-status">Status</label>
        <select class="select" id="super-product-status">${statusOptions}</select></div>
      ${field('Rejection reason (if rejecting)', 'super-product-reason', product.rejectionReason || '', 'maxlength="500"')}
    </div>
    <div class="alert blue mt-16">Master edits are audited with your Super Admin identity. The vendor sees the updated listing immediately.</div>`;
  const wrap = openDrawer({
    title: product.name,
    subtitle: `${product.vendorName || 'Vendor'} · ${product.sku || 'No SKU'} · master edit`,
    body,
    footer: `<button class="btn btn-ghost btn-sm" type="button" data-close>Cancel</button>
      <button class="btn btn-soft btn-sm" type="button" id="super-product-archive">Archive</button>
      <button class="btn btn-primary btn-sm" type="button" id="super-product-save">Save product</button>`,
  });
  const read = (selector) => wrap.querySelector(selector)?.value || '';
  const numberValue = (selector) => {
    const value = Number(read(selector));
    return Number.isFinite(value) ? value : 0;
  };
  wrap.querySelector('#super-product-save')?.addEventListener('click', (event) =>
    runAction(event.currentTarget, async () => {
      const body = {
        name: read('#super-product-name'),
        description: read('#super-product-description'),
        category: read('#super-product-category'),
        vendorId: read('#super-product-vendor'),
        sku: read('#super-product-sku'),
        price: numberValue('#super-product-price'),
        salePrice: read('#super-product-sale'),
        stock: numberValue('#super-product-stock'),
        lowStockThreshold: numberValue('#super-product-low-stock'),
        weightGrams: numberValue('#super-product-weight'),
        hsnCode: read('#super-product-hsn'),
        dimensions: {
          length: numberValue('#super-product-length'),
          width: numberValue('#super-product-width'),
          height: numberValue('#super-product-height'),
        },
        estimatedDeliveryDays: read('#super-product-eta'),
        deliveryZones: read('#super-product-zones')
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean),
        sellAllIndia: read('#super-product-all-india') === 'true',
        sellStates: read('#super-product-states')
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean),
        sellPincodes: read('#super-product-pins')
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean),
        returnGift: {
          enabled: read('#super-product-rg-enabled') === 'true',
          unitPrice: read('#super-product-rg-unit'),
          minQty: numberValue('#super-product-rg-min') || 1,
          bundleQty: numberValue('#super-product-rg-bundle-qty'),
          bundlePrice: read('#super-product-rg-bundle-price'),
          note: read('#super-product-rg-note'),
        },
        returnPolicy: read('#super-product-return'),
        tags: read('#super-product-tags')
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean),
        images: read('#super-product-images')
          .split(/\r?\n/)
          .map((value) => value.trim())
          .filter(Boolean),
        status: read('#super-product-status'),
        rejectionReason: read('#super-product-reason'),
      };
      const result = await api(`/api/super/vendors/products/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      closeOverlay();
      toast(result.message || 'Product updated.', 'success');
      await refreshCurrent();
    })
  );
  wrap.querySelector('#super-product-archive')?.addEventListener('click', () =>
    runAction(wrap.querySelector('#super-product-archive'), async () => {
      const result = await api(`/api/super/vendors/products/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify({ status: 'archived' }),
      });
      closeOverlay();
      toast(result.message || 'Product archived.', 'success');
      await refreshCurrent();
    })
  );
}

Object.assign(renderers, { vendors: renderVendors });

/* --------------------------------- partners ------------------------------- */

async function renderPartners(params) {
  const tab = ['applications', 'partners', 'config'].includes(params.get('tab'))
    ? params.get('tab')
    : 'applications';
  const requests = [
    api('/api/super/partner-applications'),
    api('/api/super/partners'),
    api('/api/super/partners/summary'),
  ];
  if (tab === 'config') requests.push(api('/api/super/commission/partner'));
  const [applicationsPayload, partnersPayload, summaryPayload, configPayload] = await Promise.all(requests);
  const applications = applicationsPayload.applications || [];
  const partners = partnersPayload.partners || [];
  const metrics = Object.fromEntries((summaryPayload.partners || []).map((row) => [row.partnerId, row]));
  const pendingApps = applications.filter((row) =>
    ['submitted', 'under_review', 'more_info_required'].includes(row.status)
  );

  const tabs = `<div class="tabs">
    <button class="tab ${tab === 'applications' ? 'active' : ''}" type="button" data-partner-tab="applications">Applications <span class="count">${
      pendingApps.length
    }</span></button>
    <button class="tab ${tab === 'partners' ? 'active' : ''}" type="button" data-partner-tab="partners">Active partners <span class="count">${
      partners.length
    }</span></button>
    <button class="tab ${tab === 'config' ? 'active' : ''}" type="button" data-partner-tab="config">Commission config</button>
  </div>`;

  let content = '';
  if (tab === 'applications') {
    content = `<div class="card"><div class="card-head"><div><h3>Partner applications</h3><p>Approving generates a unique referral code and sends the welcome email.</p></div></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Business</th><th>Contact</th><th>Type</th><th>Submitted</th><th>Status</th><th class="right">Actions</th></tr></thead><tbody>
      ${
        applications.length
          ? applications
              .map(
                (row) => `<tr>
                  <td><div class="primary-cell">${escapeHtml(row.businessName)}</div><div class="sub-cell">${escapeHtml(
                    row.email
                  )}</div></td>
                  <td>${escapeHtml(row.contactName)}<div class="sub-cell">${escapeHtml(row.phone || '')}</div></td>
                  <td>${escapeHtml(row.businessTypeLabel || row.businessType)}</td>
                  <td>${dateLabel(row.submittedAt)}</td>
                  <td>${statusBadge(row.status)}</td>
                  <td><div class="actions">
                    <button class="btn btn-xs btn-ghost" type="button" data-partner-app="${escapeHtml(
                      row.id
                    )}">Review</button>
                    <button class="btn btn-xs btn-soft" type="button" data-partner-approve="${escapeHtml(
                      row.id
                    )}" ${
                      ['approved', 'rejected'].includes(row.status) ? 'disabled' : ''
                    }>Approve</button>
                  </div></td>
                </tr>`
              )
              .join('')
          : '<tr class="empty-row"><td colspan="6">No partner applications yet.</td></tr>'
      }
      </tbody></table></div></div>`;
  }
  if (tab === 'partners') {
    content = `<div class="card"><div class="card-head"><div><h3>Active partners</h3><p>Referral performance and commission owed.</p></div>
      <div class="actions"><button class="btn btn-primary btn-sm" type="button" id="partner-add">+ Add partner</button></div></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Partner</th><th>Referral code</th><th>Signups</th><th>Conversions</th><th>Commission owed</th><th>Status</th><th class="right">Actions</th></tr></thead><tbody>
      ${
        partners.length
          ? partners
              .map((row) => {
                const stats = metrics[row.id] || {};
                return `<tr>
                  <td><div class="primary-cell">${escapeHtml(row.businessName)}</div><div class="sub-cell">${escapeHtml(
                    row.email
                  )}</div></td>
                  <td><span class="badge violet mono">${escapeHtml(row.referralCode)}</span></td>
                  <td class="num">${number(stats.signups || 0)}</td>
                  <td class="num">${number(stats.conversions || 0)}</td>
                  <td class="num">${money(stats.commissionOwed || 0)}</td>
                  <td>${statusBadge(row.status)}</td>
                  <td><div class="actions">
                    <button class="btn btn-xs btn-ghost" type="button" data-partner-referrals="${escapeHtml(
                      row.id
                    )}">View referrals</button>
                    <button class="btn btn-xs ${
                      row.status === 'approved' ? 'btn-danger' : 'btn-soft'
                    }" type="button" data-partner-status="${escapeHtml(row.id)}" data-status="${
                      row.status === 'approved' ? 'suspended' : 'approved'
                    }">${row.status === 'approved' ? 'Suspend' : 'Reactivate'}</button>
                  </div></td>
                </tr>`;
              })
              .join('')
          : '<tr class="empty-row"><td colspan="7">No approved partners yet.</td></tr>'
      }
      </tbody></table></div></div>`;
  }
  if (tab === 'config' && configPayload) {
    const config = configPayload.commission;
    const commissionTypes = [
      ['percentage', 'Percentage of subscription'],
      ['fixed_per_referral', 'Fixed per referral'],
      ['fixed_per_conversion', 'Fixed per conversion'],
    ];
    const typeOptions = (selected) =>
      commissionTypes
        .map(
          ([value, label]) =>
            `<option value="${value}" ${value === selected ? 'selected' : ''}>${escapeHtml(label)}</option>`
        )
        .join('');
    const overrideRows = partners.length
      ? partners
          .map(
            (row) => `<tr data-partner-commission-row="${escapeHtml(row.id)}">
              <td><input type="checkbox" class="partner-commission-pick" value="${escapeHtml(row.id)}" aria-label="Select ${escapeHtml(
                row.businessName
              )}" /></td>
              <td><div class="primary-cell">${escapeHtml(row.businessName)}</div><div class="sub-cell">${escapeHtml(
                row.referralCode || row.email
              )}</div></td>
              <td><input class="input input-sm" data-commission-group value="${escapeHtml(
                row.commissionGroup || ''
              )}" placeholder="No group" maxlength="60" aria-label="Group for ${escapeHtml(row.businessName)}" /></td>
              <td><select class="select" data-commission-type aria-label="Commission type for ${escapeHtml(
                row.businessName
              )}">${typeOptions(row.commissionType)}</select></td>
              <td><input class="input input-sm" data-commission-value type="number" min="0" step="0.01" value="${escapeHtml(
                row.commissionValue
              )}" aria-label="Commission value for ${escapeHtml(row.businessName)}" /></td>
              <td><button class="btn btn-xs btn-soft" type="button" data-save-partner-commission="${escapeHtml(
                row.id
              )}">Save</button></td>
            </tr>`
          )
          .join('')
      : '<tr class="empty-row"><td colspan="6">No approved partners yet.</td></tr>';
    content = `<form class="card card-pad" id="partner-commission-form">
      <div class="page-head" style="margin-bottom:14px"><div><h3>Default partner commission</h3><p>Used when a partner has no individual override. Saved to <span class="mono">config/platform.commission.partner</span>.</p></div></div>
      <div class="inline-3">
        <div class="field"><label for="pc-percentage">Percentage (0–1)</label><input class="input" id="pc-percentage" name="percentage" type="number" min="0" max="0.99" step="0.01" value="${escapeHtml(
          config.percentage
        )}" /></div>
        <div class="field"><label for="pc-hold">Hold days</label><input class="input" id="pc-hold" name="holdDays" type="number" min="0" max="180" value="${escapeHtml(
          config.holdDays
        )}" /></div>
        <div class="field"><label for="pc-attr">Attribution days</label><input class="input" id="pc-attr" name="attributionDays" type="number" min="1" max="180" value="${escapeHtml(
          config.attributionDays
        )}" /></div>
        <div class="field"><label for="pc-fixed-ref">Fixed per referral (₹)</label><input class="input" id="pc-fixed-ref" name="fixedPerReferral" type="number" min="0" value="${escapeHtml(
          config.fixedPerReferral
        )}" /></div>
        <div class="field"><label for="pc-fixed-conv">Fixed per conversion (₹)</label><input class="input" id="pc-fixed-conv" name="fixedPerConversion" type="number" min="0" value="${escapeHtml(
          config.fixedPerConversion
        )}" /></div>
        <div class="field"><label for="pc-min">Minimum payout (₹)</label><input class="input" id="pc-min" name="payoutMinAmount" type="number" min="0" value="${escapeHtml(
          config.payoutMinAmount
        )}" /></div>
      </div>
      <div class="alert mt-16">Percentages are fractions: 0.10 means 10%. Fixed amounts apply only to partners configured for that commission type.</div>
      <div class="form-actions"><button class="btn" type="submit">Save default terms</button></div>
    </form>

    <div class="card mt-16">
      <div class="card-head"><div><h3>Partner-level commission</h3><p>Set a rate for one partner or pick several and apply the same terms to the group.</p></div>
        <button class="btn btn-soft btn-sm" type="button" id="partner-commission-select-all">Select all</button></div>
      <form id="partner-bulk-commission" class="table-toolbar">
        <div class="field"><label for="bulk-partner-group">Group label</label><input class="input input-sm" id="bulk-partner-group" placeholder="e.g. Bengaluru agents" maxlength="60" /></div>
        <div class="field"><label for="bulk-partner-type">Commission type</label><select class="select" id="bulk-partner-type">${typeOptions(
          'percentage'
        )}</select></div>
        <div class="field"><label for="bulk-partner-value">Value</label><input class="input input-sm" id="bulk-partner-value" type="number" min="0" step="0.01" placeholder="0.10 = 10%" /></div>
        <button class="btn btn-primary btn-sm" type="submit">Apply to selected</button>
      </form>
      <div class="table-wrap"><table class="table"><thead><tr><th></th><th>Partner</th><th>Group</th><th>Type</th><th>Value</th><th class="right">Save</th></tr></thead>
        <tbody>${overrideRows}</tbody></table></div>
    </div>`;
  }

  root.innerHTML = `${pageHeader('partners')}${tabs}<div>${content}</div>`;
  root.querySelectorAll('[data-partner-tab]').forEach((button) => {
    button.addEventListener('click', () => setQueryParam('tab', button.dataset.partnerTab));
  });
  root.querySelectorAll('[data-partner-app]').forEach((button) => {
    button.addEventListener('click', () => openPartnerApplication(button.dataset.partnerApp, applications));
  });
  root.querySelectorAll('[data-partner-approve]').forEach((button) => {
    button.addEventListener('click', () => approvePartner(button.dataset.partnerApprove));
  });
  root.querySelectorAll('[data-partner-referrals]').forEach((button) => {
    button.addEventListener('click', () => openPartnerReferrals(button.dataset.partnerReferrals));
  });
  root.querySelectorAll('[data-partner-status]').forEach((button) => {
    button.addEventListener('click', () => setPartnerStatus(button.dataset.partnerStatus, button.dataset.status));
  });
  document.getElementById('partner-add')?.addEventListener('click', addPartner);
  document.getElementById('partner-commission-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const result = await api('/api/super/commission/partner', {
        method: 'PUT',
        body: JSON.stringify(Object.fromEntries(form.entries())),
      });
      toast(result.message, 'success');
    } catch (error) {
      reportError(error);
    }
  });

  root.querySelectorAll('[data-save-partner-commission]').forEach((button) => {
    button.addEventListener('click', async () => {
      const id = button.dataset.savePartnerCommission;
      const row = [...root.querySelectorAll('[data-partner-commission-row]')].find(
        (candidate) => candidate.dataset.partnerCommissionRow === id
      );
      if (!row) return;
      button.disabled = true;
      try {
        const result = await api(`/api/super/partners/${encodeURIComponent(id)}/commission`, {
          method: 'PUT',
          body: JSON.stringify({
            commissionGroup: row.querySelector('[data-commission-group]').value,
            commissionType: row.querySelector('[data-commission-type]').value,
            commissionValue: row.querySelector('[data-commission-value]').value,
          }),
        });
        toast(result.message || 'Partner commission updated.', 'success');
        await refreshCurrent();
      } catch (error) {
        reportError(error);
      } finally {
        button.disabled = false;
      }
    });
  });

  document.getElementById('partner-commission-select-all')?.addEventListener('click', (event) => {
    const boxes = [...root.querySelectorAll('.partner-commission-pick')];
    const allOn = boxes.length > 0 && boxes.every((box) => box.checked);
    boxes.forEach((box) => {
      box.checked = !allOn;
    });
    event.currentTarget.textContent = allOn ? 'Select all' : 'Clear all';
  });

  document.getElementById('partner-bulk-commission')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const partnerIds = [...root.querySelectorAll('.partner-commission-pick:checked')].map((box) => box.value);
    if (!partnerIds.length) {
      toast('Select at least one partner.', 'error');
      return;
    }
    const value = document.getElementById('bulk-partner-value').value;
    if (value === '') {
      toast('Enter the commission value.', 'error');
      return;
    }
    try {
      const result = await api('/api/super/partners/commission/bulk', {
        method: 'POST',
        body: JSON.stringify({
          partnerIds,
          commissionGroup: document.getElementById('bulk-partner-group').value,
          commissionType: document.getElementById('bulk-partner-type').value,
          commissionValue: value,
        }),
      });
      toast(result.message, 'success');
      await refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });
}

function openPartnerApplication(id, applications) {
  const row = (applications || []).find((item) => item.id === id);
  if (!row) return;
  const drawer = openDrawer({
    title: row.businessName,
    subtitle: `${row.contactName} · ${row.email}`,
    body: `<dl class="kv">
      <dt>Status</dt><dd>${statusBadge(row.status)}</dd>
      <dt>Type</dt><dd>${escapeHtml(row.businessTypeLabel || row.businessType)}</dd>
      <dt>Phone</dt><dd>${escapeHtml(row.phone || '—')}</dd>
      <dt>City</dt><dd>${escapeHtml(row.city || '—')}</dd>
      <dt>Address</dt><dd>${escapeHtml(row.address || '—')}</dd>
      <dt>Website</dt><dd>${escapeHtml(row.website || '—')}</dd>
      <dt>PAN</dt><dd>${escapeHtml(row.panNumber || '—')}</dd>
      <dt>GSTIN</dt><dd>${escapeHtml(row.gstNumber || '—')}</dd>
      <dt>Terms accepted</dt><dd>${row.agreeToTerms ? 'Yes' : 'No'}</dd>
      <dt>Submitted</dt><dd>${dateTimeLabel(row.submittedAt)}</dd>
      <dt>Review notes</dt><dd>${escapeHtml(row.reviewNotes || '—')}</dd>
    </dl>`,
    footer: `<button class="btn btn-ghost btn-sm" type="button" data-partner-review="reject">Reject</button>
      <button class="btn btn-ghost btn-sm" type="button" data-partner-review="info">Request info</button>
      <button class="btn btn-primary btn-sm" type="button" data-partner-review="approve">Approve</button>`,
  });
  drawer.querySelectorAll('[data-partner-review]').forEach((button) => {
    button.addEventListener('click', () => {
      const action = button.dataset.partnerReview;
      closeOverlay();
      if (action === 'approve') approvePartner(id);
      if (action === 'reject') rejectPartner(id);
      if (action === 'info') requestPartnerInfo(id);
    });
  });
}

/* ------------------------ Task 14C: add a partner -------------------------- */

const PARTNER_CODE_RE = /^[A-Z0-9-]{6,12}$/;
const RESERVED_PARTNER_CODES = new Set([
  'ADMIN',
  'ADMINS',
  'TEST',
  'TESTING',
  'SUPPORT',
  'SUPER',
  'SUPERADMIN',
  'PARTNER',
  'PARTNERS',
  'VENDOR',
  'VENDORS',
  'STAFF',
  'OFFICIAL',
  'LITTLEMUNCHKINS',
  'LITTLEMUNCHKIN',
  'LITTLE-MUNCHKINS',
  'REFERRAL',
  'REFERRALS',
  'COUPON',
  'COUPONS',
  'FREE',
  'NULL',
  'UNDEFINED',
]);

/** Mirrors the server rules so the admin sees a problem before saving. */
function partnerCodeProblem(value) {
  const code = String(value || '').trim().toUpperCase();
  if (!code) return 'Enter a referral code or generate one.';
  if (RESERVED_PARTNER_CODES.has(code)) return `“${code}” is reserved. Pick another code.`;
  if (code.length < 6 || code.length > 12) return 'A referral code must be 6-12 characters.';
  if (!PARTNER_CODE_RE.test(code)) return 'A referral code can only use letters, numbers and hyphens.';
  return '';
}

function addPartner() {
  const wrap = openModal({
    title: 'Add partner',
    subtitle: 'Creates an approved partner account with a referral code you choose or generate.',
    body: `<div class="inline-fields">
        <div class="field"><label for="np-business">Business name</label><input class="input" id="np-business" maxlength="120" /></div>
        <div class="field"><label for="np-contact">Contact name</label><input class="input" id="np-contact" maxlength="120" /></div>
      </div>
      <div class="inline-fields mt-12">
        <div class="field"><label for="np-email">Email</label><input class="input" id="np-email" type="email" maxlength="200" /></div>
        <div class="field"><label for="np-phone">Phone</label><input class="input" id="np-phone" type="tel" maxlength="15" placeholder="+919876543210" /></div>
      </div>
      <div class="inline-fields mt-12">
        <div class="field"><label for="np-type">Business type</label>
          <select class="select" id="np-type">
            <option value="party_organizer">Party organiser</option>
            <option value="restaurant">Restaurant</option>
            <option value="venue">Venue</option>
            <option value="referral_agent" selected>Referral agent</option>
            <option value="other">Other</option>
          </select></div>
        <div class="field"><label for="np-city">City</label><input class="input" id="np-city" maxlength="80" /></div>
      </div>
      <div class="field mt-12">
        <label for="np-code">Referral code</label>
        <div style="display:flex;gap:8px">
          <input class="input mono" id="np-code" maxlength="12" placeholder="PRIYA10" autocomplete="off" />
          <button class="btn btn-soft" type="button" id="np-generate">🎲 Generate</button>
        </div>
        <p class="small muted" id="np-code-hint">6-12 characters: A-Z, 0-9 and hyphens. Reserved words are refused.</p>
      </div>
      <div class="inline-fields mt-12">
        <div class="field"><label for="np-commission-type">Commission type</label>
          <select class="select" id="np-commission-type">
            <option value="percentage">Percentage of subscription</option>
            <option value="fixed_per_referral">Fixed per referral</option>
            <option value="fixed_per_conversion">Fixed per conversion</option>
          </select></div>
        <div class="field"><label for="np-commission-value">Value</label>
          <input class="input" id="np-commission-value" type="number" min="0" step="0.01" placeholder="Uses platform default" /></div>
      </div>
      <div class="field mt-12"><label for="np-password">Temporary password (optional)</label>
        <input class="input" id="np-password" type="text" minlength="8" placeholder="Leave blank to generate automatically" /></div>`,
    footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" id="np-submit">Create partner</button>`,
  });
  wireAddPartnerForm(wrap);
}

function wireAddPartnerForm(wrap) {
  const codeInput = wrap.querySelector('#np-code');
  const hint = wrap.querySelector('#np-code-hint');

  wrap.querySelector('#np-generate')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const result = await api('/api/super/partners/referral-code');
      codeInput.value = result.code || '';
      codeInput.dataset.available = 'true';
      hint.textContent = result.message || `${result.code} is available.`;
    } catch (error) {
      reportError(error);
    } finally {
      button.disabled = false;
    }
  });

  codeInput?.addEventListener('input', async () => {
    codeInput.value = codeInput.value.trim().toUpperCase();
    const problem = partnerCodeProblem(codeInput.value);
    if (problem) {
      hint.textContent = problem;
      return;
    }
    try {
      const result = await api(`/api/super/partners/referral-code?code=${encodeURIComponent(codeInput.value)}`);
      hint.textContent = result.message || '';
    } catch (error) {
      hint.textContent = error.message;
    }
  });

  wrap.querySelector('#np-submit')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const referralCode = codeInput.value.trim().toUpperCase();
    if (referralCode) {
      const problem = partnerCodeProblem(referralCode);
      if (problem) {
        hint.textContent = problem;
        return;
      }
    }
    const payload = {
      businessName: wrap.querySelector('#np-business').value.trim(),
      contactName: wrap.querySelector('#np-contact').value.trim(),
      email: wrap.querySelector('#np-email').value.trim(),
      phone: wrap.querySelector('#np-phone').value.trim(),
      businessType: wrap.querySelector('#np-type').value,
      city: wrap.querySelector('#np-city').value.trim(),
      referralCode: referralCode || undefined,
      commissionType: wrap.querySelector('#np-commission-type').value,
      commissionValue: wrap.querySelector('#np-commission-value').value || undefined,
      password: wrap.querySelector('#np-password').value,
    };
    button.disabled = true;
    button.dataset.label = button.textContent;
    button.textContent = 'Creating…';
    try {
      const result = await api('/api/super/partners', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      closeOverlay();
      openModal({
        title: 'Partner created',
        subtitle: `Referral code: ${result.partner?.referralCode || '—'} · ${result.partner?.businessName || ''}`,
        body: `${
          result.temporaryPassword
            ? `<p class="small muted mb-12">Share this password securely. It is shown only once.</p><div class="code-box">${escapeHtml(
                result.temporaryPassword
              )}</div>`
            : '<p class="small muted">The partner already has a password.</p>'
        }<p class="small muted mt-12">Sign-in page: <span class="mono">/partner/login</span> · referral link: <span class="mono">/?ref=${escapeHtml(
          result.partner?.referralCode || ''
        )}</span></p>`,
        footer: `<button class="btn" data-close>Done</button>`,
      });
      refreshCurrent();
    } catch (error) {
      button.disabled = false;
      button.textContent = button.dataset.label || 'Create partner';
      reportError(error);
    }
  });
}

function approvePartner(id) {
  const wrap = openModal({
    title: 'Approve partner',
    subtitle: 'Generate a referral code, or type the one the partner asked for.',
    body: `<div class="field"><label for="partner-referral-code">Referral code</label>
        <div style="display:flex;gap:8px">
          <input class="input mono" id="partner-referral-code" maxlength="12" placeholder="Leave blank to generate automatically" autocomplete="off" />
          <button class="btn btn-soft" type="button" id="partner-generate-code">🎲 Generate</button>
        </div>
        <p class="small muted" id="partner-code-hint">6-12 characters: A-Z, 0-9 and hyphens.</p>
      </div>
      <div class="inline-fields mt-12">
        <div class="field"><label for="partner-commission-type">Commission type</label>
          <select class="select" id="partner-commission-type">
            <option value="percentage">Percentage of subscription</option>
            <option value="fixed_per_referral">Fixed per referral</option>
            <option value="fixed_per_conversion">Fixed per conversion</option>
          </select></div>
        <div class="field"><label for="partner-commission-value">Value</label>
          <input class="input" id="partner-commission-value" type="number" min="0" step="0.01" placeholder="Uses platform default" /></div>
      </div>
      <div class="field mt-12"><label for="partner-password">Temporary password (optional)</label>
        <input class="input" id="partner-password" type="text" minlength="8" placeholder="Leave blank to generate automatically" /></div>
      <div class="field mt-12"><label for="partner-notes">Internal notes (optional)</label><input class="input" id="partner-notes" /></div>`,
    footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" id="partner-approve-confirm">Approve partner</button>`,
  });
  wrap.querySelector('#partner-generate-code')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const result = await api('/api/super/partners/referral-code');
      wrap.querySelector('#partner-referral-code').value = result.code || '';
      wrap.querySelector('#partner-code-hint').textContent = result.message || '';
    } catch (error) {
      reportError(error);
    } finally {
      button.disabled = false;
    }
  });
  wrap.querySelector('#partner-referral-code')?.addEventListener('input', (event) => {
    event.currentTarget.value = event.currentTarget.value.toUpperCase();
    const problem = partnerCodeProblem(event.currentTarget.value);
    wrap.querySelector('#partner-code-hint').textContent = problem || 'Looks good.';
  });
  wrap.querySelector('#partner-approve-confirm')?.addEventListener('click', async () => {
    const referralCode = wrap.querySelector('#partner-referral-code').value.trim().toUpperCase();
    const codeProblem = referralCode ? partnerCodeProblem(referralCode) : '';
    if (codeProblem) {
      wrap.querySelector('#partner-code-hint').textContent = codeProblem;
      return;
    }
    try {
      const result = await api(`/api/super/partner-applications/${encodeURIComponent(id)}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          commissionType: wrap.querySelector('#partner-commission-type').value,
          commissionValue: wrap.querySelector('#partner-commission-value').value || undefined,
          referralCode: referralCode || undefined,
          password: wrap.querySelector('#partner-password').value,
          notes: wrap.querySelector('#partner-notes').value,
        }),
      });
      closeOverlay();
      openModal({
        title: 'Partner approved',
        subtitle: `Referral code: ${result.partner?.referralCode || '—'} · email ${result.emailStatus || 'unknown'}`,
        body: `${
          result.temporaryPassword
            ? `<p class="small muted mb-12">Share this password securely. It is shown only once.</p><div class="code-box">${escapeHtml(
                result.temporaryPassword
              )}</div>`
            : '<p class="small muted">The partner already has a password.</p>'
        }`,
        footer: `<button class="btn" data-close>Done</button>`,
      });
      refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });
}
async function renderSection(section, params) {
  state.section = section.id;
  setActiveNav(section.id);
  setSectionMeta(section);
  closeSidebar();
  if (root) {
    root.innerHTML = `<div class="page-head"><div><h2>${escapeHtml(section.label)}</h2><p>${escapeHtml(
      section.subtitle || ''
    )}</p></div></div>${loadingCard(`Loading ${section.label.toLowerCase()}…`)}`;
  }
  try {
    const renderer = renderers[section.id];
    if (!renderer) {
      root.innerHTML = `<div class="page-head"><div><h2>${escapeHtml(section.label)}</h2><p>${escapeHtml(
        section.subtitle || ''
      )}</p></div></div>${emptyState(
        'Section unavailable',
        'This section is not part of the current build. Pick another item from the menu.',
        section.icon
      )}`;
      return;
    }
    await renderer(params);
  } catch (error) {
    if (error?.status === 401) return;
    reportError(error);
    if (root) {
      root.innerHTML = `<div class="page-head"><h2>${escapeHtml(section.label)}</h2></div>
        <div class="alert red">${escapeHtml(error?.message || 'Could not load this section.')}
        <button class="btn btn-sm btn-ghost" type="button" id="retry-section" style="margin-left:auto">Retry</button></div>`;
      root.querySelector('#retry-section')?.addEventListener('click', () => renderSection(section, params));
    }
  }
}

function route() {
  const { section, params } = parseHash();
  renderSection(section, params);
}

/* -------------------------------- boot ----------------------------------- */

function rejectPartner(id) {
  const wrap = openModal({
    title: 'Reject partner application',
    body: `<div class="field"><label for="partner-reason">Reason</label><textarea class="textarea" id="partner-reason"></textarea></div>`,
    footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-danger" id="partner-reject-confirm">Reject application</button>`,
  });
  wrap.querySelector('#partner-reject-confirm')?.addEventListener('click', async () => {
    try {
      const result = await api(`/api/super/partner-applications/${encodeURIComponent(id)}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: wrap.querySelector('#partner-reason').value }),
      });
      closeOverlay();
      toast(result.message, 'success');
      refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });
}

function requestPartnerInfo(id) {
  const wrap = openModal({
    title: 'Request more information',
    body: `<div class="field"><label for="partner-info">What do you need from the partner?</label><textarea class="textarea" id="partner-info"></textarea></div>`,
    footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn" id="partner-info-confirm">Send request</button>`,
  });
  wrap.querySelector('#partner-info-confirm')?.addEventListener('click', async () => {
    try {
      const result = await api(`/api/super/partner-applications/${encodeURIComponent(id)}/request-info`, {
        method: 'POST',
        body: JSON.stringify({ notes: wrap.querySelector('#partner-info').value }),
      });
      closeOverlay();
      toast(result.message, 'success');
      refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });
}

async function openPartnerReferrals(id) {
  try {
    const data = await api(`/api/super/partners/${encodeURIComponent(id)}/referrals`);
    openDrawer({
      title: data.partner.businessName,
      subtitle: `${data.partner.referralCode} · ${data.partner.contactName}`,
      body: `<div class="grid grid-3 mb-16">
        <div class="card card-pad"><div class="kpi-label">Signups</div><div class="kpi-value">${number(
          data.summary.signups
        )}</div></div>
        <div class="card card-pad"><div class="kpi-label">Conversions</div><div class="kpi-value">${number(
          data.summary.conversions
        )}</div></div>
        <div class="card card-pad"><div class="kpi-label">Owed</div><div class="kpi-value">${money(
          data.summary.owed
        )}</div></div>
      </div>
      <p class="field-label mb-8">Referrals</p>
      <div class="table-wrap"><table class="table compact"><thead><tr><th>Referred</th><th>Status</th><th>Tenant</th><th>Commission</th><th>Date</th></tr></thead><tbody>
        ${
          data.referrals.length
            ? data.referrals
                .map(
                  (row) => `<tr><td>${escapeHtml(row.referredName || row.referredPhone || '—')}</td><td>${statusBadge(
                    row.status
                  )}</td><td>${escapeHtml(row.tenantSlug || '—')}</td><td class="num">${
                    row.commissionAmount ? money(row.commissionAmount) : '—'
                  }</td><td>${dateLabel(row.createdAt)}</td></tr>`
                )
                .join('')
            : '<tr class="empty-row"><td colspan="5">No referrals yet.</td></tr>'
        }
      </tbody></table></div>
      <p class="field-label mb-8 mt-16">Commission ledger</p>
      <div class="table-wrap"><table class="table compact"><thead><tr><th>Order</th><th>Amount</th><th>Status</th><th>Hold until</th></tr></thead><tbody>
        ${
          data.commissions.length
            ? data.commissions
                .map(
                  (row) => `<tr><td class="mono">${escapeHtml(row.orderId)}</td><td class="num">${money(
                    row.commissionAmount
                  )}</td><td>${statusBadge(row.status)}</td><td>${dateLabel(row.holdUntil)}</td></tr>`
                )
                .join('')
            : '<tr class="empty-row"><td colspan="4">No commissions yet.</td></tr>'
        }
      </tbody></table></div>`,
      footer: `<button class="btn btn-ghost btn-sm" data-close>Close</button>`,
    });
  } catch (error) {
    reportError(error);
  }
}

async function setPartnerStatus(id, status) {
  const ok = await askConfirm({
    title: status === 'suspended' ? 'Suspend this partner?' : 'Reactivate this partner?',
    message:
      status === 'suspended'
        ? 'Their referral links stop attributing and their dashboard is blocked.'
        : 'Their referral links and dashboard become active again.',
    confirmLabel: status === 'suspended' ? 'Suspend partner' : 'Reactivate partner',
    danger: status === 'suspended',
  });
  if (!ok) return;
  try {
    const result = await api(`/api/super/partners/${encodeURIComponent(id)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    });
    toast(result.message, 'success');
    refreshCurrent();
  } catch (error) {
    reportError(error);
  }
}

Object.assign(renderers, { partners: renderPartners });

/* -------------------------------- security ------------------------------- */

function humanKey(key) {
  return String(key)
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, (letter) => letter.toUpperCase())
    .trim();
}

async function renderSecurity() {
  const [configPayload, monitorPayload, violationsPayload, otpPayload] = await Promise.all([
    api('/api/super/security/config'),
    api('/api/super/security/rate-limit-monitor'),
    api('/api/super/security/violations'),
    api('/api/super/security/otp-health'),
  ]);
  const security = configPayload.security || {};
  const securityOverrides = configPayload.overrides || {};
  const securityTenants = configPayload.tenants || [];
  const securityKeys = Object.keys(security);
  const overrideRows = Object.entries(securityOverrides)
    .map(
      ([slug, row]) => `<div class="flex flex-wrap" style="gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid var(--line)">
        <span class="mono small">${escapeHtml(slug)}</span>
        <span class="small muted">${securityKeys.map((key) => `${escapeHtml(humanKey(key))}: ${number(row[key])}`).join(' · ')}</span>
        <button class="btn btn-sm btn-ghost" type="button" data-security-clear="${escapeHtml(slug)}" style="margin-left:auto">Remove</button>
      </div>`
    )
    .join('');
  const securityOverrideForm = `<div class="card card-pad stack-8 mt-16">
    <div class="flex flex-wrap" style="justify-content:space-between;gap:8px;align-items:flex-start">
      <div><h3 style="margin:0">Per-site overrides</h3>
        <p class="small muted" style="margin:4px 0 0">Leave a field blank to inherit the global value. These limits are enforced on the next request.</p></div>
      <span class="badge ${Object.keys(securityOverrides).length ? 'violet' : 'dark'}">${
        Object.keys(securityOverrides).length
      } active</span>
    </div>
    <div class="field"><label for="security-site">Site</label>
      <select class="select" id="security-site">
        <option value="">Choose a site…</option>
        ${securityTenants
          .map(
            (tenant) =>
              `<option value="${escapeHtml(tenant.slug)}">${escapeHtml(tenant.name)} (${escapeHtml(tenant.slug)})</option>`
          )
          .join('')}
      </select></div>
    <div class="inline-fields">
      ${securityKeys
        .map(
          (key) => `<div class="field"><label for="security-override-${escapeHtml(key)}">${escapeHtml(
            humanKey(key)
          )}</label><input class="input" id="security-override-${escapeHtml(key)}" data-security-key="${escapeHtml(
            key
          )}" type="number" min="1" max="100000" placeholder="Inherit (${number(security[key])})" /></div>`
        )
        .join('')}
    </div>
    <div class="actions">
      <button class="btn btn-primary btn-sm" type="button" id="security-override-save">Save site override</button>
      <button class="btn btn-sm btn-ghost" type="button" id="security-override-clear">Use global limits</button>
    </div>
    ${overrideRows || '<p class="small muted" style="margin:0">Every site follows the global limits.</p>'}
  </div>`;
  const monitor = monitorPayload;
  const otp = otpPayload.otp || {};
  const budgetPct = otp.maxSends ? Math.min(100, (otp.used / otp.maxSends) * 100) : 0;

  root.innerHTML = `${pageHeader('security')}
  <div class="grid grid-3 mb-16">
    <div class="card kpi blue"><div class="kpi-label">Requests handled</div><div class="kpi-value">${number(
      monitor.snapshot?.totalRequests || 0
    )}</div><div class="kpi-sub">Since this process started</div><span class="kpi-icon">📡</span></div>
    <div class="card kpi teal"><div class="kpi-label">P95 response</div><div class="kpi-value">${number(
      monitor.snapshot?.p95Ms || 0
    )} ms</div><div class="kpi-sub">Last 2,000 API responses</div><span class="kpi-icon">⚡</span></div>
    <div class="card kpi gold"><div class="kpi-label">OTP budget</div><div class="kpi-value">${number(
      otp.remaining
    )}</div><div class="kpi-sub">${number(otp.used)} of ${number(otp.maxSends)} used</div><span class="kpi-icon">✉</span></div>
  </div>

  <div class="split">
    <form class="card card-pad" id="security-limits-form">
      <div class="page-head" style="margin-bottom:12px"><div><h3>Global rate limits</h3><p>These defaults are read from <span class="mono">config/platform.security</span> on the next request. Any site can override them below.</p></div></div>
      <div class="inline-fields">
        ${Object.entries(security)
          .map(
            ([key, value]) => `<div class="field"><label for="sec-${escapeHtml(key)}">${escapeHtml(
              humanKey(key)
            )}</label><input class="input" id="sec-${escapeHtml(key)}" name="${escapeHtml(
              key
            )}" type="number" min="1" max="100000" value="${escapeHtml(value)}" /></div>`
          )
          .join('')}
      </div>
      <div class="alert mt-16">Saving invalidates the in-memory platform cache immediately. No restart required.</div>
      <div class="form-actions"><button class="btn" type="submit">Save limits</button></div>
    </form>

    <div class="card">
      <div class="card-head"><div><h3>OTP health</h3><p>Budget and the most recent sends.</p></div><div class="card-head-actions"><span class="badge ${
        otp.enabled ? 'green' : 'red'
      }">${otp.enabled ? 'enabled' : 'disabled'}</span></div></div>
      <div class="card-body">
        <div class="flex justify-between small"><strong>Credits used</strong><span>${number(otp.used)} / ${number(
          otp.maxSends
        )}</span></div>
        <div class="progress mt-8"><span style="width:${budgetPct}%"></span></div>
        <dl class="kv mt-16">
          <dt>Used today</dt><dd>${number(otp.usedToday)}${otp.dailyMax ? ` / ${number(otp.dailyMax)}` : ''}</dd>
          <dt>Per phone / day</dt><dd>${number(otp.perPhoneDaily)}</dd>
          <dt>Per IP / hour</dt><dd>${number(otp.perIpHourly)}</dd>
          <dt>Cooldown</dt><dd>${number(otp.cooldownSeconds)}s</dd>
          <dt>Login mode</dt><dd>${escapeHtml(otp.login)}</dd>
          <dt>Pending requests</dt><dd>${number(otpPayload.pendingRequests)}</dd>
        </dl>
        <div class="flex gap-8 mt-16">
          <button class="btn btn-sm btn-soft" type="button" id="reset-otp-today">Reset today</button>
          <button class="btn btn-sm btn-ghost" type="button" id="reset-otp-all">Reset all</button>
        </div>
      </div>
    </div>
  </div>

  ${securityOverrideForm}

  <div class="grid grid-2 mt-16">
    <div class="card">
      <div class="card-head"><div><h3>Requests per hour</h3><p>API traffic across all tenants, last 24 hours.</p></div></div>
      <div class="card-body"><div class="chart-box short"><canvas id="chart-requests"></canvas></div></div>
    </div>
    <div class="card">
      <div class="card-head"><div><h3>Top IPs · last hour</h3><p>Highest request volume first.</p></div></div>
      <div class="card-body tight">
        ${
          monitor.topIps.length
            ? `<div class="list">${monitor.topIps
                .map(
                  (row) => `<div class="list-row"><span class="avatar">IP</span><div class="body"><strong class="mono">${escapeHtml(
                    row.ip
                  )}</strong><span>${escapeHtml(row.lastPath || '')}</span></div><span class="badge blue">${number(
                    row.count
                  )}</span></div>`
                )
                .join('')}</div>`
            : emptyState('No traffic yet', 'The monitor fills as API requests arrive.', '📡')
        }
      </div>
    </div>
  </div>

  <div class="grid grid-2 mt-16">
    <div class="card">
      <div class="card-head"><div><h3>Recent OTP sends</h3><p>Last 20 entries from the SMS log.</p></div></div>
      <div class="table-wrap"><table class="table compact"><thead><tr><th>Phone</th><th>Mode</th><th>Counted</th><th>When</th></tr></thead><tbody>
        ${
          otpPayload.sends.length
            ? otpPayload.sends
                .map(
                  (row) => `<tr><td class="mono">${escapeHtml(row.phone)}</td><td>${escapeHtml(
                    row.mode
                  )}</td><td>${
                    row.counted ? '<span class="badge green">yes</span>' : '<span class="badge">no</span>'
                  }</td><td>${timeAgo(row.at)}</td></tr>`
                )
                .join('')
            : '<tr class="empty-row"><td colspan="4">No OTP has been sent yet.</td></tr>'
        }
      </tbody></table></div>
    </div>
    <div class="card">
      <div class="card-head"><div><h3>Recent violations</h3><p>Blocked requests, last 100 in memory.</p></div>
        <div class="card-head-actions"><div class="search-box"><input class="input" id="violation-filter" placeholder="Filter endpoint" /></div></div></div>
      <div class="table-wrap"><table class="table compact" id="violation-table"><thead><tr><th>IP</th><th>Endpoint</th><th>Reason</th><th>When</th></tr></thead><tbody>
        ${
          violationsPayload.violations.length
            ? violationsPayload.violations
                .map(
                  (row) => `<tr data-endpoint="${escapeHtml(row.endpoint)}"><td class="mono">${escapeHtml(
                    row.ip
                  )}</td><td class="mono">${escapeHtml(row.endpoint)}</td><td>${escapeHtml(
                    row.reason
                  )}</td><td>${timeAgo(row.at)}</td></tr>`
                )
                .join('')
            : '<tr class="empty-row"><td colspan="4">No violations recorded.</td></tr>'
        }
      </tbody></table></div>
    </div>
  </div>`;

  const securitySite = document.getElementById('security-site');
  const prefillSecurityOverride = () => {
    const slug = securitySite?.value || '';
    const row = securityOverrides[slug] || {};
    root.querySelectorAll('[data-security-key]').forEach((input) => {
      input.value = row[input.dataset.securityKey] === undefined ? '' : String(row[input.dataset.securityKey]);
    });
  };
  securitySite?.addEventListener('change', prefillSecurityOverride);

  document.getElementById('security-override-save')?.addEventListener('click', (event) => {
    const slug = securitySite?.value || '';
    if (!slug) {
      reportError(new Error('Choose a site first.'));
      return;
    }
    const securityValues = {};
    root.querySelectorAll('[data-security-key]').forEach((input) => {
      const raw = String(input.value || '').trim();
      securityValues[input.dataset.securityKey] = raw === '' ? null : Number(raw);
    });
    runAction(event.currentTarget, async () => {
      const result = await api(`/api/super/security/overrides/${encodeURIComponent(slug)}`, {
        method: 'PUT',
        body: JSON.stringify({ security: securityValues }),
      });
      toast(result.message || 'Site limits saved.', 'success');
      await refreshCurrent();
    });
  });

  document.getElementById('security-override-clear')?.addEventListener('click', async (event) => {
    const slug = securitySite?.value || '';
    if (!slug) {
      reportError(new Error('Choose a site first.'));
      return;
    }
    const confirmed = await askConfirm({
      title: 'Use the global limits for this site?',
      message: `The override for ${slug} will be removed.`,
      confirmLabel: 'Remove override',
    });
    if (!confirmed) return;
    runAction(event.currentTarget, async () => {
      const result = await api(`/api/super/security/overrides/${encodeURIComponent(slug)}`, { method: 'DELETE' });
      toast(result.message || 'Global limits restored.', 'success');
      await refreshCurrent();
    });
  });

  root.querySelectorAll('[data-security-clear]').forEach((button) => {
    button.addEventListener('click', async () => {
      const slug = button.dataset.securityClear;
      const confirmed = await askConfirm({
        title: `Remove ${slug}'s security override?`,
        message: 'The site will use the global limits again.',
        confirmLabel: 'Remove override',
      });
      if (!confirmed) return;
      runAction(button, async () => {
        const result = await api(`/api/super/security/overrides/${encodeURIComponent(slug)}`, {
          method: 'DELETE',
        });
        toast(result.message || 'Global limits restored.', 'success');
        await refreshCurrent();
      });
    });
  });

  document.getElementById('security-limits-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const next = {};
    for (const [key, value] of form.entries()) next[key] = Number(value);
    try {
      const result = await api('/api/super/security/config', {
        method: 'PUT',
        body: JSON.stringify({ security: next }),
      });
      toast(result.message, 'success');
      refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });
  document.getElementById('reset-otp-today')?.addEventListener('click', () => resetOtp('today'));
  document.getElementById('reset-otp-all')?.addEventListener('click', () => resetOtp('all'));
  document.getElementById('violation-filter')?.addEventListener('input', (event) => {
    const query = event.target.value.toLowerCase();
    root.querySelectorAll('#violation-table tbody tr[data-endpoint]').forEach((row) => {
      row.hidden = query && !row.dataset.endpoint.toLowerCase().includes(query);
    });
  });
  const ready = await chartReady();
  if (!ready) chartFallback('chart-requests');
  else {
    makeChart('chart-requests', {
      type: 'bar',
      data: {
        labels: monitor.hourly.map((row) => row.hour.slice(11, 16)),
        datasets: [{ data: monitor.hourly.map((row) => row.count), backgroundColor: '#7a5af8', borderRadius: 4 }],
      },
      options: {
        plugins: { legend: { display: false } },
        scales: { y: { beginAtZero: true, ticks: { precision: 0 } }, x: { grid: { display: false } } },
      },
    });
  }
}

async function resetOtp(kind) {
  const ok = await askConfirm({
    title: kind === 'all' ? 'Reset the entire OTP budget?' : 'Reset today’s OTP counters?',
    message:
      kind === 'all'
        ? 'The lifetime counter, per-phone and per-IP buckets are cleared. Policy values are kept.'
        : 'Only today’s counters, per-phone and per-IP buckets are cleared.',
    confirmLabel: 'Reset counters',
  });
  if (!ok) return;
  try {
    const result = await api('/api/super/security/otp/reset', {
      method: 'POST',
      body: JSON.stringify({ reset: kind }),
    });
    toast(result.message, 'success');
    refreshCurrent();
  } catch (error) {
    reportError(error);
  }
}

Object.assign(renderers, { security: renderSecurity });

/* --------------------------- phase 3 helpers ----------------------------- */

function fieldValue(form, name) {
  const element = form.elements.namedItem(name);
  return element ? String(element.value === undefined || element.value === null ? '' : element.value).trim() : '';
}

function fieldNumber(form, name, fallback = 0) {
  const value = Number(fieldValue(form, name));
  return Number.isFinite(value) ? value : fallback;
}

function fieldChecked(form, name) {
  const element = form.elements.namedItem(name);
  return Boolean(element && element.checked);
}

function linesOf(value) {
  return String(value || '')
    .split(/\r?\n|,/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function daysAgoIso(days) {
  return new Date(Date.now() - Number(days || 0) * 86400000).toISOString().slice(0, 10);
}

function blankValue(value, fallback = '—') {
  return value === undefined || value === null || value === '' ? fallback : value;
}

async function runAction(button, action) {
  if (!button) return;
  const original = button.textContent;
  button.disabled = true;
  button.innerHTML = '<span class="spinner"></span>';
  try {
    await action();
  } catch (error) {
    reportError(error);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

/* --------------------------------- themes -------------------------------- */

function themePalette(palette = {}) {
  return [
    palette.primary || '#e9407b',
    palette.secondary || '#9a5be4',
    palette.accent || '#ffd166',
    palette.background || '#fff7fb',
  ];
}

function themeCard(theme) {
  const swatches = themePalette(theme.palette)
    .map((color) => `<span style="background:${escapeHtml(color)}" title="${escapeHtml(color)}"></span>`)
    .join('');
  const tags = (theme.tags || [])
    .slice(0, 4)
    .map((tag) => `<span class="theme-tag">${escapeHtml(tag)}</span>`)
    .join('');
  const isDefault = theme.isDefault === true || theme.slug === 'happy-cloud';
  const hidden = theme.status === 'hidden';
  return `<article class="card theme-card">
    <div class="theme-swatch" aria-hidden="true">${swatches}</div>
    <div class="theme-card-body">
      <div class="flex flex-wrap" style="gap:6px;align-items:center">
        <h3>${escapeHtml(theme.name)}</h3>
        ${statusBadge(theme.status)}
        <span class="badge ${theme.tier === 'premium' ? 'violet' : 'dark'}">${escapeHtml(theme.tier)}</span>
        ${isDefault ? '<span class="badge blue">site default</span>' : ''}
        ${theme.backgroundVideoEnabled && theme.backgroundVideo ? '<span class="badge teal">video</span>' : ''}
        ${theme.lockAppearance ? '<span class="badge gold">locked look</span>' : ''}
      </div>
      <p>${escapeHtml(theme.description || `${theme.category} · ${theme.slug}`)}</p>
      <div class="theme-tags">${tags || '<span class="theme-tag">no tags</span>'}</div>
      <div class="theme-card-actions">
        <button class="btn btn-xs btn-ghost" type="button" data-theme-edit="${escapeHtml(theme.slug)}">Configure</button>
        <a class="btn btn-xs btn-link" href="/themes/${escapeHtml(theme.slug)}.css" target="_blank" rel="noopener">CSS ↗</a>
        ${
          isDefault
            ? ''
            : `<button class="btn btn-xs ${hidden ? 'btn-soft' : 'btn-ghost'}" type="button"
                 data-theme-hide="${escapeHtml(theme.slug)}" data-theme-hidden="${hidden ? 'true' : 'false'}">${
                   hidden ? 'Publish' : 'Hide'
                 }</button>
               <button class="btn btn-xs btn-link danger" type="button" data-theme-delete="${escapeHtml(
                 theme.slug
               )}">Delete</button>`
        }
      </div>
    </div>
  </article>`;
}

async function renderThemes(params) {
  const query = new URLSearchParams();
  ['q', 'status', 'tier'].forEach((key) => {
    const value = params.get(key);
    if (value) query.set(key, value);
  });
  const data = await api(`/api/super/themes?${query.toString()}`);
  const themes = data.themes || [];
  const current = Object.fromEntries(query.entries());

  root.innerHTML = `${pageHeader(
    'themes',
    '<button class="btn btn-primary btn-sm" type="button" id="theme-ai-new">✨ Generate global theme</button>'
  )}
    <div class="grid grid-4 mb-16">
      <div class="card kpi"><div class="kpi-label">Themes</div><div class="kpi-value">${number(
        data.total
      )}</div><div class="kpi-sub">Files in public/themes</div><span class="kpi-icon">🎨</span></div>
      <div class="card kpi teal"><div class="kpi-label">Published</div><div class="kpi-value">${number(
        themes.filter((theme) => theme.status === 'published').length
      )}</div><div class="kpi-sub">Selectable by tenants</div><span class="kpi-icon">✅</span></div>
      <div class="card kpi violet"><div class="kpi-label">Premium</div><div class="kpi-value">${number(
        themes.filter((theme) => theme.tier === 'premium').length
      )}</div><div class="kpi-sub">Gated on plan premiumThemes</div><span class="kpi-icon">✨</span></div>
      <div class="card kpi gold"><div class="kpi-label">Hidden</div><div class="kpi-value">${number(
        themes.filter((theme) => theme.status === 'hidden').length
      )}</div><div class="kpi-sub">Removed from new-site pickers</div><span class="kpi-icon">🙈</span></div>
    </div>
    <div class="card">
      <form id="theme-filters" class="table-toolbar">
        <div class="search-box grow"><input class="input" type="search" name="q" value="${escapeHtml(
          current.q || ''
        )}" placeholder="Search name, category or tag" /></div>
        <select class="select" name="status" style="width:auto">
          <option value="">All statuses</option>
          ${['published', 'hidden']
            .map((status) => `<option value="${status}" ${current.status === status ? 'selected' : ''}>${status}</option>`)
            .join('')}
        </select>
        <select class="select" name="tier" style="width:auto">
          <option value="">All tiers</option>
          ${['free', 'premium']
            .map((tier) => `<option value="${tier}" ${current.tier === tier ? 'selected' : ''}>${tier}</option>`)
            .join('')}
        </select>
        <button class="btn btn-sm" type="submit">Apply</button>
        ${Object.keys(current).length ? '<a class="btn btn-ghost btn-sm" href="#themes">Clear</a>' : ''}
      </form>
      <div class="card-body">
        ${
          themes.length
            ? `<div class="theme-grid">${themes.map(themeCard).join('')}</div>`
            : emptyState('No theme matches', 'Clear the filters or add a stylesheet under public/themes.', '🎨')
        }
      </div>
    </div>`;

  const filters = document.getElementById('theme-filters');
  filters?.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = new FormData(filters);
    for (const [key, value] of form.entries()) setQueryParam(key, value);
  });
  root.querySelectorAll('[data-theme-edit]').forEach((button) => {
    button.addEventListener('click', () => openThemeEditor(button.dataset.themeEdit));
  });
  root.querySelectorAll('[data-theme-hide]').forEach((button) => {
    button.addEventListener('click', () => {
      const slug = button.dataset.themeHide;
      const hide = button.dataset.themeHidden !== 'true';
      runAction(button, async () => {
        await api(`/api/super/themes/${encodeURIComponent(slug)}`, {
          method: 'PUT',
          body: JSON.stringify({ status: hide ? 'hidden' : 'published' }),
        });
        toast(
          hide
            ? 'Theme hidden from new sites. Existing sites keep it until they change theme.'
            : 'Theme published. New sites can pick it again.',
          'success'
        );
        invalidate('themes');
        await refreshCurrent();
      });
    });
  });
  root.querySelectorAll('[data-theme-delete]').forEach((button) => {
    button.addEventListener('click', async () => {
      const theme = themes.find((row) => row.slug === button.dataset.themeDelete);
      const ok = await askConfirm({
        title: `Delete ${theme?.name || button.dataset.themeDelete}?`,
        message:
          'The stylesheet and catalogue entry are removed. Every site using this theme is moved to the site-wide default (Happy Cloud). This cannot be undone.',
        confirmLabel: 'Delete theme',
        danger: true,
      });
      if (!ok) return;
      runAction(button, async () => {
        const result = await api(`/api/super/themes/${encodeURIComponent(button.dataset.themeDelete)}`, {
          method: 'DELETE',
        });
        toast(result.message || 'Theme deleted.', 'success');
        invalidate('themes');
        await refreshCurrent();
      });
    });
  });
  root.querySelector('#theme-ai-new')?.addEventListener('click', openGlobalThemeGenerator);
}
function openGlobalThemeGenerator() {
  let generated = null;
  let meta = null;
  const wrap = openModal({
    title: 'Generate a global theme',
    subtitle: 'The AI proposes JSON; the server validates contrast, fonts, decorations, backgrounds and animations before saving it to the catalogue.',
    wide: true,
    body: `<form id="gtheme-form" class="stack-12">
      <div class="field"><label for="gtheme-prompt">Describe the theme</label>
        <textarea class="textarea" id="gtheme-prompt" maxlength="1200" rows="3" placeholder="An underwater mermaid party with teal water, coral bubbles and sparkles…"></textarea>
        <span class="hint">This is a platform theme: tenants on a plan with premium themes can pick it.</span></div>
      <div class="flex flex-wrap" style="gap:8px;align-items:center">
        <button class="btn btn-primary btn-sm" type="button" id="gtheme-generate">✨ Generate preview</button>
        <span class="small muted" id="gtheme-statusline">No key configured? The generator uses the built-in demo theme.</span>
      </div>
      <div id="gtheme-result" hidden>
        <div class="field"><label for="gtheme-preview-frame">Live invitation preview</label>
          <iframe id="gtheme-preview-frame" title="Generated theme preview" sandbox="allow-same-origin"
            style="width:100%;height:420px;border:1px solid var(--line);border-radius:14px;background:#fff"></iframe>
          <span class="hint">This iframe injects the compiled stylesheet into a sample invitation page, so the colours, fonts, background artwork, decorations and animations are exactly what a tenant will see.</span>
        </div>
        <div class="notice mb-16" id="gtheme-preview"></div>
        <div class="field"><label for="gtheme-css">Stylesheet (CSS)</label>
          <textarea class="textarea mono" id="gtheme-css" rows="11" spellcheck="false" readonly></textarea>
          <span class="hint">Compiled on the server from the validated theme JSON. Saving writes this exact stylesheet to <span class="mono">public/themes/&lt;id&gt;.css</span>.</span>
        </div>
        <div class="inline-3">
          <div class="field"><label for="gtheme-name">Name</label><input class="input" id="gtheme-name" maxlength="80" /></div>
          <div class="field"><label for="gtheme-id">Theme id</label><input class="input" id="gtheme-id" maxlength="64" placeholder="ai-underwater-mermaid" /></div>
          <div class="field"><label for="gtheme-category">Category</label><input class="input" id="gtheme-category" maxlength="40" placeholder="Adventure" /></div>
        </div>
        <div class="inline-3">
          <div class="field"><label for="gtheme-tier">Tier</label>
            <select class="select" id="gtheme-tier"><option value="premium" selected>premium</option><option value="free">free</option></select></div>
          <div class="field"><label for="gtheme-status">Publication</label>
            <select class="select" id="gtheme-status"><option value="published" selected>published</option><option value="hidden">hidden</option></select></div>
          <div class="field"><label for="gtheme-tags">Tags</label><input class="input" id="gtheme-tags" placeholder="mermaid, teal, bubbles" /></div>
        </div>
        <div class="field"><label for="gtheme-description">Description</label>
          <input class="input" id="gtheme-description" maxlength="240" /></div>
      </div>
    </form>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn btn-primary" type="button" id="gtheme-save" disabled>Save to catalogue</button>`,
  });
  const find = (selector) => wrap.querySelector(selector);
  const statusLine = find('#gtheme-statusline');

  function renderGeneratedPreview() {
    if (!generated) return;
    const colors = generated.colors || {};
    const fonts = generated.fonts || {};
    const css = String(find('#gtheme-css')?.value || '');
    const swatches = ['primary', 'secondary', 'background', 'text', 'muted']
      .map(
        (key) =>
          `<span class="swatch-chip"><i style="background:${escapeHtml(
            colors[key] || '#ffffff'
          )}"></i>${escapeHtml(colors[key] || '—')}</span>`
      )
      .join(' ');
    const frame = find('#gtheme-preview-frame');
    if (frame) frame.srcdoc = aiPreviewDoc(css, generated.name || 'Your theme');
    find('#gtheme-preview').innerHTML = `
      <div>${swatches}</div>
      <p class="small muted" style="margin:8px 0 0">Fonts: ${escapeHtml(
        fonts.heading || '—'
      )} + ${escapeHtml(fonts.body || '—')} · decorations: ${escapeHtml(
        (generated.decorations || []).join(', ') || 'none'
      )} · ${css.length.toLocaleString()} CSS characters</p>
      <p class="small muted" style="margin:4px 0 0">${escapeHtml(themeVibeHint(generated))}</p>`;
  }


  find('#gtheme-generate')?.addEventListener('click', () => {
    const prompt = String(find('#gtheme-prompt')?.value || '').trim();
    if (prompt.length < 8) {
      toast('Describe the theme in at least 8 characters.', 'error');
      find('#gtheme-prompt')?.focus();
      return;
    }
    runAction(find('#gtheme-generate'), async () => {
      if (statusLine) statusLine.textContent = 'Generating…';
      const data = await api('/api/super/themes/generate', {
        method: 'POST',
        body: JSON.stringify({ prompt }),
      });
      const css = String(data.css || '');
      if (!css.trim()) {
        throw new Error('The server returned a theme but did not compile any CSS.');
      }
      generated = data.generatedTheme;
      meta = { prompt, provider: data.provider, model: data.model, mock: data.mock };
      find('#gtheme-result').hidden = false;
      find('#gtheme-css').value = css;
      find('#gtheme-name').value = generated.name || '';
      find('#gtheme-id').value = data.suggestedId || '';
      find('#gtheme-category').value = 'AI generated';
      find('#gtheme-description').value = generated.description || '';
      find('#gtheme-tags').value = (generated.decorations || []).slice(0, 4).join(', ');
      renderGeneratedPreview();
      find('#gtheme-save').disabled = false;
      if (statusLine) {
        statusLine.textContent = `${data.mock ? 'Demo theme' : `${data.provider} · ${data.model}`} · ${
          data.cssBytes || css.length
        } bytes CSS`;
      }
    });
  });

  find('#gtheme-save')?.addEventListener('click', () => {
    if (!generated) {
      toast('Generate a preview first.', 'error');
      return;
    }
    runAction(find('#gtheme-save'), async () => {
      const form = find('#gtheme-form');
      const body = {
        generatedTheme: generated,
        id: fieldValue(form, 'gtheme-id'),
        name: fieldValue(form, 'gtheme-name'),
        category: fieldValue(form, 'gtheme-category'),
        tier: fieldValue(form, 'gtheme-tier'),
        status: fieldValue(form, 'gtheme-status'),
        description: fieldValue(form, 'gtheme-description'),
        tags: linesOf(fieldValue(form, 'gtheme-tags')),
        prompt: meta?.prompt || '',
        provider: meta?.provider || '',
        model: meta?.model || '',
        mock: Boolean(meta?.mock),
      };
      // Let the edited name and description override the generated ones.
      body.generatedTheme = {
        ...generated,
        name: body.name || generated.name,
        description: body.description || generated.description,
      };
      const result = await api('/api/super/themes/save', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      closeOverlay();
      toast(`Saved ${result.theme?.name || result.slug} to the catalogue.`, 'success');
      invalidate('themes');
      await refreshCurrent();
    });
  });
}


async function openThemeEditor(slug) {
  try {
    const data = await api(`/api/super/themes/${encodeURIComponent(slug)}`);
    const theme = data.theme || {};
    const usage = data.usage || { tenants: 0 };
    const wrap = openModal({
      title: theme.name || slug,
      subtitle: `${theme.category || 'Theme'} · ${usage.tenants} tenant${usage.tenants === 1 ? '' : 's'} using it`,
      wide: true,
      body: `<form id="theme-form" class="stack-12">
        <div class="inline-fields">
          <div class="field"><label for="theme-name">Display name</label>
            <input class="input" id="theme-name" name="name" maxlength="80" value="${escapeHtml(theme.name || '')}" required /></div>
          <div class="field"><label for="theme-tags">Tags</label>
            <input class="input" id="theme-tags" name="tags" value="${escapeHtml((theme.tags || []).join(', '))}" placeholder="stars, pastel, kids" /></div>
        </div>
        <div class="field"><label for="theme-description">Description</label>
          <textarea class="textarea" id="theme-description" name="description" maxlength="240">${escapeHtml(
            theme.description || ''
          )}</textarea></div>
        <div class="inline-fields">
          <div class="field"><label for="theme-status">Publication</label>
            <select class="select" id="theme-status" name="status">
              ${['published', 'hidden']
                .map(
                  (status) =>
                    `<option value="${status}" ${theme.status === status ? 'selected' : ''} ${
                      (theme.isDefault || theme.slug === 'happy-cloud') && status === 'hidden' ? 'disabled' : ''
                    }>${status}</option>`
                )
                .join('')}
            </select><span class="hint">Hidden themes stay on sites already using them but are removed from new-site pickers. The site default cannot be hidden.</span></div>
          <div class="field"><label for="theme-tier">Tier</label>
            <select class="select" id="theme-tier" name="tier">
              ${['free', 'premium']
                .map((tier) => `<option value="${tier}" ${theme.tier === tier ? 'selected' : ''}>${tier}</option>`)
                .join('')}
            </select><span class="hint">Premium needs a plan with premium themes.</span></div>
        </div>
        <div class="field"><label for="theme-video">Theme background video</label>
          <input class="input" id="theme-video" name="backgroundVideo" maxlength="800" value="${escapeHtml(
            theme.backgroundVideo || ''
          )}" placeholder="https://…/party-loop.mp4 or /assets/videos/theme.mp4" />
          <div class="flex flex-wrap" style="gap:8px;align-items:center;margin-top:8px">
            <input type="file" id="theme-video-file" accept="video/mp4,video/webm" />
            <span class="small muted" id="theme-video-status">Upload an mp4/webm up to 25 MB, or paste a direct URL above.</span>
          </div>
          <span class="hint">A direct mp4/webm URL or a local /assets, /uploads or /generated path. Guests see it when they have no background slides of their own.</span></div>
        <div class="inline-3">
          <label class="check"><input type="checkbox" id="theme-video-enabled" name="backgroundVideoEnabled" ${
            theme.backgroundVideoEnabled ? 'checked' : ''
          } /> Use this video as the theme backdrop</label>
          <div class="field"><label for="theme-video-overlay">Video dim (0–0.9)</label>
            <input class="input" id="theme-video-overlay" name="backgroundVideoOverlay" type="number" min="0" max="0.9" step="0.05" value="${Number(
              theme.backgroundVideoOverlay !== undefined ? theme.backgroundVideoOverlay : 0.35
            )}" /></div>
          <div class="field"><label for="theme-video-fit">Video fit</label>
            <select class="select" id="theme-video-fit" name="backgroundVideoFit">
              <option value="cover" ${theme.backgroundVideoFit !== 'contain' ? 'selected' : ''}>Fill the screen</option>
              <option value="contain" ${theme.backgroundVideoFit === 'contain' ? 'selected' : ''}>Show the whole frame</option>
            </select></div>
        </div>
        <div class="notice ${theme.lockAppearance ? 'gold' : 'blue'}">
          <label class="check"><input type="checkbox" id="theme-lock-appearance" name="lockAppearance" ${
            theme.lockAppearance ? 'checked' : ''
          } /> Lock fonts, colours, motion and background for the parent</label>
          <p class="small muted" style="margin:6px 0 0">The page structure and menu stay the same. Owners can still edit every guest, photo and wording field.</p>
        </div>
        <div class="inline-3">
          <div class="field"><label for="theme-accent">Accent colour override</label>
            <input class="input" id="theme-accent" name="appearanceAccent" maxlength="7" value="${escapeHtml(
              (theme.appearance && theme.appearance.accentColor) || ''
            )}" placeholder="#e9407b" /></div>
          <div class="field"><label for="theme-paper">Page background override</label>
            <input class="input" id="theme-paper" name="appearancePaper" maxlength="7" value="${escapeHtml(
              (theme.appearance && theme.appearance.paperColor) || ''
            )}" placeholder="#fff7fb" /></div>
          <div class="field"><label for="theme-motion-policy">Motion policy</label>
            <select class="select" id="theme-motion-policy" name="appearanceMotion">
              ${['full', 'subtle', 'off']
                .map(
                  (motion) =>
                    `<option value="${motion}" ${
                      ((theme.appearance && theme.appearance.motion) || 'full') === motion ? 'selected' : ''
                    }>${motion}</option>`
                )
                .join('')}
            </select></div>
        </div>
        <div class="notice">Palette read from the stylesheet:
          ${themePalette(theme.palette)
            .map((color) => `<span class="swatch-chip"><i style="background:${escapeHtml(color)}"></i>${escapeHtml(color)}</span>`)
            .join(' ')}
        </div>
        <div class="field"><label for="theme-css">Stylesheet (CSS)</label>
          <textarea class="textarea mono" id="theme-css" rows="10" spellcheck="false" readonly>${escapeHtml(
            theme.css || ''
          )}</textarea>
          <span class="hint">${theme.css ? `${theme.css.length.toLocaleString()} characters read from /themes/${escapeHtml(theme.slug)}.css` : 'The stylesheet file is missing or empty.'}</span></div>
        <div class="field"><label for="theme-preview-frame">Live invitation preview</label>
          <iframe id="theme-preview-frame" title="Theme preview" sandbox="allow-same-origin"
            style="width:100%;height:360px;border:1px solid var(--line);border-radius:14px;background:#fff"
            srcdoc="${escapeHtml(aiPreviewDoc(theme.css || '', theme.name || slug))}"></iframe></div>
      </form>`,
      footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
        <button class="btn btn-primary" type="button" id="theme-save">Save theme</button>`,
    });
    const videoFile = wrap.querySelector('#theme-video-file');
    videoFile?.addEventListener('change', () => {
      const file = videoFile.files && videoFile.files[0];
      if (!file) return;
      const status = wrap.querySelector('#theme-video-status');
      const input = wrap.querySelector('#theme-video');
      videoFile.disabled = true;
      if (status) status.textContent = `Uploading ${file.name}…`;
      apiUpload(`/api/super/themes/${encodeURIComponent(theme.slug)}/video`, file)
        .then((result) => {
          if (input) input.value = result.url || '';
          if (status) status.textContent = result.message || 'Video uploaded. Save the theme to apply it.';
          toast('Theme video uploaded.', 'success');
        })
        .catch((error) => {
          if (status) status.textContent = error.message || 'Could not upload that video.';
          reportError(error);
        })
        .finally(() => {
          videoFile.disabled = false;
          videoFile.value = '';
        });
    });
    wrap.querySelector('#theme-save')?.addEventListener('click', () => {
      const form = wrap.querySelector('#theme-form');
      runAction(wrap.querySelector('#theme-save'), async () => {
        const result = await api(`/api/super/themes/${encodeURIComponent(slug)}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: fieldValue(form, 'name'),
            description: fieldValue(form, 'description'),
            status: fieldValue(form, 'status'),
            tier: fieldValue(form, 'tier'),
            tags: linesOf(fieldValue(form, 'tags')),
            backgroundVideo: fieldValue(form, 'backgroundVideo'),
            backgroundVideoEnabled: fieldChecked(form, 'backgroundVideoEnabled'),
            backgroundVideoOverlay: fieldNumber(form, 'backgroundVideoOverlay', 0.35),
            backgroundVideoFit: fieldValue(form, 'backgroundVideoFit') || 'cover',
            lockAppearance: fieldChecked(form, 'lockAppearance'),
            appearance: {
              accentColor: fieldValue(form, 'appearanceAccent'),
              paperColor: fieldValue(form, 'appearancePaper'),
              motion: fieldValue(form, 'appearanceMotion') || 'full',
            },
          }),
        });
        closeOverlay();
        toast(`Saved ${result.theme?.name || slug}.`, 'success');
        invalidate('themes');
        await refreshCurrent();
      });
    });
  } catch (error) {
    reportError(error);
  }
}

/* ---------------------------------- plans -------------------------------- */

function planModal(plan, choices) {
  const existing = Boolean(plan);
  const features = (plan && plan.features) || [];
  const allFeatures = [...new Set([...((choices && choices.features) || []), ...features])];
  const aiElementChoices =
    (choices && Array.isArray(choices.aiElements) && choices.aiElements) ||
    [
      { id: 'invitation', name: 'Invitation Pack' },
      { id: 'image', name: 'AI Image Card' },
      { id: 'video', name: 'AI Party Reel' },
      { id: 'cutout', name: 'Cutout Studio' },
      { id: 'introVideo', name: 'Intro Video' },
      { id: 'menu', name: 'Menu Planner' },
      { id: 'special', name: 'Special Touch' },
      { id: 'theme', name: 'AI Themes' },
      { id: 'background', name: 'AI Background' },
      { id: 'song', name: 'Website Song' },
      { id: 'status', name: 'WhatsApp Status' },
    ];
  const selectedElements = (plan && plan.aiElements) || {};
  const panelChoices = (choices && Array.isArray(choices.adminPanels) && choices.adminPanels) || [];
  const selectedPanels = (plan && plan.adminPanels) || { sections: {}, items: {} };
  const selectedPanelSections = selectedPanels.sections || {};
  const selectedPanelItems = selectedPanels.items || {};
  const panelField = (kind, id, value, label) => {
    const key = `panel_${kind}_${id}`;
    return `<select class="select" data-plan-${kind}-panel="${escapeHtml(id)}" aria-label="${escapeHtml(label)}">
      <option value="inherit" ${value === undefined ? 'selected' : ''}>Inherit default</option>
      <option value="true" ${value === true ? 'selected' : ''}>Allow</option>
      <option value="false" ${value === false ? 'selected' : ''}>Block</option>
    </select>`;
  };
  const panelTree = panelChoices
    .map(
      (row) => `<details class="panel-tree">
        <summary><span class="panel-tree-title"><strong>${escapeHtml(row.label)}</strong>
          <span class="mono muted">${escapeHtml(row.id)}</span>
          <span class="small muted">default ${row.defaultEnabled ? 'on' : 'off'} · ${row.items.length} elements</span></span></summary>
        <div class="stack-8 panel-tree-form">
          <div class="field"><label>Section</label>${panelField(
            'section',
            row.id,
            selectedPanelSections[row.id],
            `${row.label} section`
          )}</div>
          <div class="grid grid-2">
            ${row.items
              .map(
                (item) => `<div class="field"><label>${escapeHtml(item.label)} <span class="small muted">(${escapeHtml(
                  item.key
                )} · default ${item.defaultEnabled ? 'on' : 'off'})</span></label>${panelField(
                  'item',
                  item.key,
                  selectedPanelItems[item.key],
                  item.label
                )}</div>`
              )
              .join('')}
          </div>
        </div>
      </details>`
    )
    .join('');
  const wrap = openModal({
    title: existing ? `Edit ${plan.name}` : 'New plan',
    subtitle: existing ? `Plan id ${plan.id}` : 'Plan ids are permanent and lowercase.',
    wide: true,
    body: `<form id="plan-form" class="stack-12">
      <div class="inline-3">
        <div class="field"><label for="plan-id-input">Plan id</label>
          <input class="input" id="plan-id-input" name="id" maxlength="40" value="${escapeHtml(
            (plan && plan.id) || ''
          )}" ${existing ? 'disabled' : 'required'} placeholder="growth" /></div>
        <div class="field"><label for="plan-name">Name</label>
          <input class="input" id="plan-name" name="name" maxlength="60" value="${escapeHtml(
            (plan && plan.name) || ''
          )}" required /></div>
        <div class="field"><label for="plan-price">Sale price (₹)</label>
          <input class="input" id="plan-price" name="price" type="number" min="0" step="1" value="${Number(
            (plan && plan.price) || 0
          )}" required />
          <span class="hint">What checkout charges. Coupons apply after this price.</span></div>
      </div>
      <div class="inline-3">
        <div class="field"><label for="plan-compare-price">Original price (₹)</label>
          <input class="input" id="plan-compare-price" name="compareAtPrice" type="number" min="0" step="1" value="${Number(
            (plan && plan.compareAtPrice) || 0
          )}" />
          <span class="hint">Shown struck through when higher than the sale price. Use 0 for no offer.</span></div>
        <div class="field"><label for="plan-offer-label">Offer badge</label>
          <input class="input" id="plan-offer-label" name="offerLabel" maxlength="40" value="${escapeHtml(
            (plan && plan.offerLabel) || ''
          )}" placeholder="Friday Sale" />
          <span class="hint">Optional. Blank shows the discount percentage automatically.</span></div>
      </div>
      <div class="inline-3">
        <div class="field"><label for="plan-duration">Duration (days)</label>
          <input class="input" id="plan-duration" name="durationDays" type="number" min="1" max="3650" value="${Number(
            (plan && plan.durationDays) || 30
          )}" required /></div>
        <div class="field"><label for="plan-guests">Guest limit</label>
          <input class="input" id="plan-guests" name="maxGuests" type="number" min="1" max="100000" value="${Number(
            (plan && plan.maxGuests) || 50
          )}" required /></div>
        <div class="field"><label for="plan-photos">Photo quota</label>
          <input class="input" id="plan-photos" name="mediaQuota" type="number" min="1" max="5000" value="${Number(
            (plan && plan.mediaQuota) || 20
          )}" required />
          <span class="hint">Platform-uploaded photos this plan allows.</span></div>
        <div class="field"><label for="plan-currency">Currency</label>
          <input class="input" id="plan-currency" name="currency" maxlength="8" value="${escapeHtml(
            (plan && plan.currency) || 'INR'
          )}" /></div>
      </div>
      <div class="field"><label for="plan-description">Description</label>
        <textarea class="textarea" id="plan-description" name="description" maxlength="240">${escapeHtml(
          (plan && plan.description) || ''
        )}</textarea></div>
      <div class="field"><label for="plan-features">Features (one per line)</label>
        <textarea class="textarea" id="plan-features" name="features" placeholder="RSVP&#10;Photo Gallery">${escapeHtml(
          features.join('\n')
        )}</textarea>
        <span class="hint">Tick the standard features below to add them quickly.</span></div>
      <div class="check-grid">
        ${allFeatures
          .map(
            (feature) => `<label class="check"><input type="checkbox" data-plan-feature="${escapeHtml(feature)}" ${
              features.includes(feature) ? 'checked' : ''
            } /> ${escapeHtml(feature)}</label>`
          )
          .join('')}
      </div>
      <div class="check-grid">
        <label class="check"><input type="checkbox" id="plan-active" name="active" ${
          !plan || plan.active !== false ? 'checked' : ''
        } /> Active for sale</label>
        <label class="check"><input type="checkbox" id="plan-premium" name="premiumThemes" ${
          plan && plan.premiumThemes ? 'checked' : ''
        } /> Premium themes</label>
        <label class="check"><input type="checkbox" id="plan-custom-domain" name="customDomain" ${
          plan && plan.customDomain ? 'checked' : ''
        } /> Custom domain</label>
        <label class="check"><input type="checkbox" id="plan-add-to-calendar" name="addToCalendar" ${
          !plan || plan.addToCalendar !== false ? 'checked' : ''
        } /> Add to calendar buttons on the guest page</label>
        <label class="check"><input type="checkbox" id="plan-multiple-phones" name="multipleGuestPhones" ${
          !plan || plan.multipleGuestPhones !== false ? 'checked' : ''
        } /> Multiple phone numbers per guest</label>
        <label class="check"><input type="checkbox" id="plan-trial" name="trial" ${
          plan && plan.trial ? 'checked' : ''
        } /> Trial plan</label>
      </div>
      <div class="inline-3">
        <div class="field"><label for="plan-ai-tokens">AI tokens per period</label>
          <input class="input" id="plan-ai-tokens" name="aiTokens" type="number" min="0" step="1000" value="${Number(
            (plan && plan.aiTokens) || 0
          )}" />
          <span class="hint">0 means no token cap. Requests and picture credits still apply.</span></div>
        <div class="field"><label for="plan-ai-requests">AI requests per day</label>
          <input class="input" id="plan-ai-requests" name="aiDailyRequests" type="number" min="1" max="100000" value="${Number(
            (plan && plan.aiDailyRequests) || 40
          )}" /></div>
        <div class="field"><label for="plan-ai-images">AI picture credits / month</label>
          <input class="input" id="plan-ai-images" name="aiImageCredits" type="number" min="0" max="100000" value="${Number(
            (plan && plan.aiImageCredits) || 10
          )}" /></div>
      </div>
      <div class="field">
        <label>Party HQ access for this plan</label>
        <p class="hint" style="margin:0 0 8px">These switches use the same sections and elements as Admin panels. Inherit follows the platform default; a site override still wins.</p>
        ${panelTree || '<p class="small muted">No Party HQ sections are configured.</p>'}
      </div>
      <div class="field">
        <label>AI Elements included in this plan</label>
        <div class="check-grid">
          ${aiElementChoices
            .map(
              (element) => `<label class="check"><input type="checkbox" data-ai-element="${escapeHtml(
                element.id
              )}" ${selectedElements[element.id] ? 'checked' : ''} /> ${escapeHtml(element.name)}</label>`
            )
            .join('')}
        </div>
        <span class="hint">A locked element is still visible in the parent dashboard with an upgrade prompt. AI Themes is the legacy <span class="mono">aiTheme</span> flag.</span>
      </div>
    </form>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn btn-primary" type="button" id="plan-save">${existing ? 'Save plan' : 'Create plan'}</button>`,
  });
  wrap.querySelectorAll('[data-plan-feature]').forEach((box) => {
    box.addEventListener('change', () => {
      const area = wrap.querySelector('#plan-features');
      const selected = [...wrap.querySelectorAll('[data-plan-feature]')]
        .filter((input) => input.checked)
        .map((input) => input.dataset.planFeature);
      const manual = linesOf(area.value).filter((line) => !allFeatures.includes(line));
      area.value = [...selected, ...manual].join('\n');
    });
  });
  wrap.querySelector('#plan-save')?.addEventListener('click', () => {
    const form = wrap.querySelector('#plan-form');
    runAction(wrap.querySelector('#plan-save'), async () => {
      const aiElements = {};
      wrap.querySelectorAll('[data-ai-element]').forEach((box) => {
        aiElements[box.dataset.aiElement] = Boolean(box.checked);
      });
      const adminPanels = { sections: {}, items: {} };
      wrap.querySelectorAll('[data-plan-section-panel]').forEach((select) => {
        if (select.value === 'true' || select.value === 'false') {
          adminPanels.sections[select.dataset.planSectionPanel] = select.value === 'true';
        }
      });
      wrap.querySelectorAll('[data-plan-item-panel]').forEach((select) => {
        if (select.value === 'true' || select.value === 'false') {
          adminPanels.items[select.dataset.planItemPanel] = select.value === 'true';
        }
      });
      const body = {
        id: existing ? plan.id : fieldValue(form, 'id'),
        name: fieldValue(form, 'name'),
        price: fieldNumber(form, 'price'),
        compareAtPrice: fieldNumber(form, 'compareAtPrice'),
        offerLabel: fieldValue(form, 'offerLabel'),
        currency: fieldValue(form, 'currency') || 'INR',
        durationDays: fieldNumber(form, 'durationDays', 30),
        maxGuests: fieldNumber(form, 'maxGuests', 50),
        mediaQuota: fieldNumber(form, 'mediaQuota', 20),
        aiTokens: fieldNumber(form, 'aiTokens', 0),
        aiDailyRequests: fieldNumber(form, 'aiDailyRequests', 40),
        aiImageCredits: fieldNumber(form, 'aiImageCredits', 10),
        adminPanels,
        description: fieldValue(form, 'description'),
        features: linesOf(fieldValue(form, 'features')),
        active: fieldChecked(form, 'active'),
        premiumThemes: fieldChecked(form, 'premiumThemes'),
        aiElements,
        aiTheme: Boolean(aiElements.theme),
        customDomain: fieldChecked(form, 'customDomain'),
        addToCalendar: fieldChecked(form, 'addToCalendar'),
        multipleGuestPhones: fieldChecked(form, 'multipleGuestPhones'),
        trial: fieldChecked(form, 'trial'),
      };
      await api(existing ? `/api/super/plans/${encodeURIComponent(plan.id)}` : '/api/super/plans', {
        method: existing ? 'PUT' : 'POST',
        body: JSON.stringify(body),
      });
      closeOverlay();
      toast(existing ? 'Plan updated.' : 'Plan created.', 'success');
      invalidate('plans');
      await refreshCurrent();
    });
  });
}

function openAddonModal(addon, choices) {
  const existing = Boolean(addon);
  const kinds = (choices && choices.addonKinds) || ['days', 'ai_tokens', 'ai_requests', 'ai_images', 'ai_element'];
  const elements = (choices && choices.aiElements) || [];
  const plans = (choices && choices.plans) || [];
  const selected = new Set((addon && addon.elementIds) || []);
  const selectedPlans = new Set((addon && addon.planIds) || []);
  const wrap = openModal({
    title: existing ? `Edit ${addon.name}` : 'New add-on',
    subtitle: 'A top-up sold beside the plan ladder. AI credits are added to the site the moment payment is confirmed.',
    wide: true,
    body: `<form id="addon-form" class="stack-12">
      <div class="inline-3">
        <div class="field"><label for="addon-id">Add-on id</label>
          <input class="input" id="addon-id" name="id" maxlength="40" value="${escapeHtml(
            (addon && addon.id) || ''
          )}" ${existing ? 'disabled' : 'required'} placeholder="extra-ai-tokens" /></div>
        <div class="field"><label for="addon-name">Name</label>
          <input class="input" id="addon-name" name="name" maxlength="80" value="${escapeHtml(
            (addon && addon.name) || ''
          )}" required /></div>
        <div class="field"><label for="addon-price">Price (₹)</label>
          <input class="input" id="addon-price" name="price" type="number" min="0" step="1" value="${Number(
            (addon && addon.price) || 0
          )}" /></div>
      </div>
      <div class="inline-3">
        <div class="field"><label for="addon-kind">Top-up type</label>
          <select class="select" id="addon-kind" name="kind">
            ${kinds
              .map(
                (kind) =>
                  `<option value="${escapeHtml(kind)}" ${(addon && addon.kind) === kind ? 'selected' : ''}>${escapeHtml(
                    kind.replace(/_/g, ' ')
                  )}</option>`
              )
              .join('')}
          </select></div>
        <div class="field"><label for="addon-amount">Amount granted</label>
          <input class="input" id="addon-amount" name="amount" type="number" min="1" value="${Number(
            (addon && addon.amount) || 30
          )}" /><span class="hint">Days, tokens, requests, pictures or element count.</span></div>
        <label class="check" style="align-self:end"><input type="checkbox" id="addon-active" name="active" ${
          !addon || addon.active !== false ? 'checked' : ''
        } /> On sale</label>
      </div>
      <div class="field"><label for="addon-description">Description</label>
        <textarea class="textarea" id="addon-description" name="description" maxlength="240" rows="2">${escapeHtml(
          (addon && addon.description) || ''
        )}</textarea></div>
      <div class="field"><label>AI Elements granted</label>
        <div class="check-grid">${elements
          .map(
            (element) =>
              `<label class="check"><input type="checkbox" data-addon-element="${escapeHtml(element.id)}" ${
                selected.has(element.id) ? 'checked' : ''
              } /> ${escapeHtml(element.name)}</label>`
          )
          .join('') || '<span class="small muted">Create AI Elements first.</span>'}</div>
        <span class="hint">Used when the top-up type is <span class="mono">ai_element</span>.</span></div>
      <div class="field"><label>Available on plans</label>
        <div class="check-grid">${plans
          .map(
            (plan) =>
              `<label class="check"><input type="checkbox" data-addon-plan="${escapeHtml(plan.id)}" ${
                !selectedPlans.size || selectedPlans.has(plan.id) ? 'checked' : ''
              } /> ${escapeHtml(plan.name)}</label>`
          )
          .join('') || '<span class="small muted">No plans yet.</span>'}</div>
        <span class="hint">Leave every plan ticked to sell this top-up everywhere.</span></div>
    </form>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn btn-primary" type="button" id="addon-save">${existing ? 'Save add-on' : 'Create add-on'}</button>`,
  });
  wrap.querySelector('#addon-save')?.addEventListener('click', () => {
    const form = wrap.querySelector('#addon-form');
    runAction(wrap.querySelector('#addon-save'), async () => {
      const elementIds = [...wrap.querySelectorAll('[data-addon-element]')]
        .filter((box) => box.checked)
        .map((box) => box.dataset.addonElement);
      const planIds = [...wrap.querySelectorAll('[data-addon-plan]')]
        .filter((box) => box.checked)
        .map((box) => box.dataset.addonPlan);
      const body = {
        id: existing ? addon.id : fieldValue(form, 'id'),
        name: fieldValue(form, 'name'),
        kind: fieldValue(form, 'kind'),
        amount: fieldNumber(form, 'amount', 1),
        price: fieldNumber(form, 'price', 0),
        description: fieldValue(form, 'description'),
        active: fieldChecked(form, 'active'),
        elementIds,
        planIds: planIds.length === plans.length ? [] : planIds,
      };
      await api(existing ? `/api/super/addons/${encodeURIComponent(addon.id)}` : '/api/super/addons', {
        method: existing ? 'PUT' : 'POST',
        body: JSON.stringify(body),
      });
      closeOverlay();
      toast(existing ? 'Add-on updated.' : 'Add-on created.', 'success');
      await refreshCurrent();
    });
  });
}

async function renderPlans() {
  const data = await api('/api/super/plans');
  const plans = data.plans || [];
  const choices = data.choices || {};
  root.innerHTML = `${pageHeader(
    'plans',
    `<button class="btn btn-ghost btn-sm" type="button" id="commercial-settings">Commission & GST</button>
     <button class="btn btn-primary btn-sm" type="button" id="plan-new">New plan</button>`
  )}
    <div class="grid grid-4 mb-16">
      <div class="card kpi"><div class="kpi-label">Plans</div><div class="kpi-value">${number(
        plans.length
      )}</div><div class="kpi-sub">${number(plans.filter((plan) => plan.active).length)} active for sale</div><span class="kpi-icon">🏷</span></div>
      <div class="card kpi teal"><div class="kpi-label">Tenants</div><div class="kpi-value">${number(
        plans.reduce((sum, plan) => sum + plan.tenantCount, 0)
      )}</div><div class="kpi-sub">Across every plan</div><span class="kpi-icon">🏠</span></div>
      <div class="card kpi violet"><div class="kpi-label">Premium themes</div><div class="kpi-value">${number(
        plans.filter((plan) => plan.premiumThemes).length
      )}</div><div class="kpi-sub">Plans unlocking the premium tier</div><span class="kpi-icon">✨</span></div>
      <div class="card kpi gold"><div class="kpi-label">Trial plans</div><div class="kpi-value">${number(
        plans.filter((plan) => plan.trial).length
      )}</div><div class="kpi-sub">Used for onboarding offers</div><span class="kpi-icon">🎁</span></div>
    </div>
    <div class="card">
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Plan</th><th>Price</th><th>Duration</th><th>Guests</th><th>Photos</th><th>AI budget</th><th>Features</th><th>Tenants</th><th>State</th><th class="right">Actions</th></tr></thead>
        <tbody>${
          plans.length
            ? plans
                .map(
                  (plan) => `<tr>
                    <td><div class="primary-cell">${escapeHtml(plan.name)}</div><div class="sub-cell mono">${escapeHtml(
                      plan.id
                    )}</div></td>
                    <td class="num"><div>${money(plan.price)}</div>${
                      Number(plan.compareAtPrice) > Number(plan.price)
                        ? `<div class="small muted"><s>${money(plan.compareAtPrice)}</s> · ${number(
                            plan.discountPercent
                          )}% off${plan.offerLabel ? ` · ${escapeHtml(plan.offerLabel)}` : ''}</div>`
                        : ''
                    }</td>
                    <td>${number(plan.durationDays)} days</td>
                    <td class="num">${number(plan.maxGuests)}</td>
                    <td class="num">${number(plan.mediaQuota || 0)}</td>
                    <td><div class="small">${plan.aiTokens ? `${number(plan.aiTokens)} tokens` : 'No token cap'}</div><div class="small muted">${number(
                      plan.aiDailyRequests
                    )}/day · ${number(plan.aiImageCredits)} pictures</div></td>
                    <td><div class="sub-cell" style="max-width:260px">${escapeHtml(
                      (plan.features || []).slice(0, 3).join(' · ') || '—'
                    )}</div></td>
                    <td class="num">${number(plan.tenantCount)}</td>
                    <td>${statusBadge(plan.active ? 'active' : 'suspended')}${
                      plan.premiumThemes ? ' <span class="badge violet">premium</span>' : ''
                    }${
                      plan.aiElements
                        ? ` <span class="badge blue">AI ${Object.values(plan.aiElements).filter(Boolean).length}</span>`
                        : ''
                    }${
                      plan.adminPanels &&
                      (Object.keys(plan.adminPanels.sections || {}).length ||
                        Object.keys(plan.adminPanels.items || {}).length)
                        ? ` <span class="badge dark">HQ ${Object.keys(plan.adminPanels.sections || {}).length +
                            Object.keys(plan.adminPanels.items || {}).length} overrides</span>`
                        : ''
                    }${plan.customDomain ? ' <span class="badge teal">domain</span>' : ''}${
                      plan.addToCalendar ? ' <span class="badge gold">calendar</span>' : ''
                    }${plan.trial ? ' <span class="badge gold">trial</span>' : ''
                    }</td>
                    <td><div class="actions">
                      <button class="btn btn-xs btn-ghost" type="button" data-plan-tenants="${escapeHtml(
                        plan.id
                      )}">Tenants</button>
                      <button class="btn btn-xs btn-ghost" type="button" data-plan-edit="${escapeHtml(
                        plan.id
                      )}">Edit</button>
                      <button class="btn btn-xs btn-ghost" type="button" data-plan-copy="${escapeHtml(
                        plan.id
                      )}">Duplicate</button>
                      <button class="btn btn-xs ${plan.active ? 'btn-link danger' : 'btn-soft'}" type="button"
                        data-plan-toggle="${escapeHtml(plan.id)}" data-plan-active="${
                          plan.active ? 'true' : 'false'
                        }">${plan.active ? 'Suspend' : 'Resume'}</button>
                      <button class="btn btn-xs btn-link danger" type="button" data-plan-delete="${escapeHtml(
                        plan.id
                      )}">Delete</button>
                    </div></td>
                  </tr>`
                )
                .join('')
            : '<tr class="empty-row"><td colspan="10">No plans configured.</td></tr>'
        }</tbody>
      </table></div>
    </div>
    <div class="card mt-16">
      <div class="page-head" style="margin:0 0 12px">
        <div><h3 style="margin:0">Top-ups &amp; add-ons</h3><p class="small muted">Sell extra days, AI tokens, AI requests, picture credits or individual AI Elements beside a plan.</p></div>
        <button class="btn btn-sm btn-primary" type="button" id="addon-new">New add-on</button>
      </div>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Add-on</th><th>Type</th><th>Grants</th><th>Price</th><th>Plans</th><th>State</th><th class="right">Actions</th></tr></thead>
        <tbody>${
          (data.addons || []).length
            ? (data.addons || [])
                .map(
                  (addon) => `<tr>
                    <td><strong>${escapeHtml(addon.name)}</strong><div class="small muted">${escapeHtml(addon.description || addon.id)}</div></td>
                    <td><span class="badge dark">${escapeHtml(addon.kind.replace(/_/g, ' '))}</span></td>
                    <td>${number(addon.amount)}${addon.kind === 'ai_element' ? ` · ${escapeHtml((addon.elementIds || []).join(', ') || 'choose elements')}` : ''}</td>
                    <td class="num">${money(addon.price)}</td>
                    <td class="small">${escapeHtml((addon.planIds || []).join(', ') || 'Every plan')}</td>
                    <td>${statusBadge(addon.active ? 'active' : 'disabled')}</td>
                    <td><div class="actions">
                      <button class="btn btn-xs btn-ghost" type="button" data-addon-edit="${escapeHtml(addon.id)}">Edit</button>
                      <button class="btn btn-xs btn-link danger" type="button" data-addon-delete="${escapeHtml(addon.id)}">Delete</button>
                    </div></td>
                  </tr>`
                )
                .join('')
            : '<tr class="empty-row"><td colspan="7">No add-ons yet. Create one for extra days or AI budget.</td></tr>'
        }</tbody>
      </table></div>
    </div>`;

  const addonChoices = { ...choices, plans: plans.map((plan) => ({ id: plan.id, name: plan.name })) };
  document.getElementById('plan-new')?.addEventListener('click', () => planModal(null, choices));
  document.getElementById('addon-new')?.addEventListener('click', () => openAddonModal(null, addonChoices));
  root.querySelectorAll('[data-addon-edit]').forEach((button) => {
    button.addEventListener('click', () =>
      openAddonModal((data.addons || []).find((row) => row.id === button.dataset.addonEdit), addonChoices)
    );
  });
  root.querySelectorAll('[data-addon-delete]').forEach((button) => {
    button.addEventListener('click', async () => {
      const ok = await askConfirm({
        title: `Delete ${button.dataset.addonDelete}?`,
        message: 'Existing purchases keep their credits; the add-on is removed from sale.',
        confirmLabel: 'Delete add-on',
        danger: true,
      });
      if (!ok) return;
      runAction(button, async () => {
        await api(`/api/super/addons/${encodeURIComponent(button.dataset.addonDelete)}`, { method: 'DELETE' });
        toast('Add-on deleted.', 'success');
        await refreshCurrent();
      });
    });
  });
  document.getElementById('commercial-settings')?.addEventListener('click', openCommercialSettings);
  root.querySelectorAll('[data-plan-edit]').forEach((button) => {
    button.addEventListener('click', () =>
      planModal(plans.find((plan) => plan.id === button.dataset.planEdit), choices)
    );
  });
  root.querySelectorAll('[data-plan-copy]').forEach((button) => {
    button.addEventListener('click', () =>
      runAction(button, async () => {
        const result = await api(`/api/super/plans/${encodeURIComponent(button.dataset.planCopy)}/duplicate`, {
          method: 'POST',
          body: '{}',
        });
        toast(`${result.plan.name} created as a draft.`, 'success');
        invalidate('plans');
        await refreshCurrent();
      })
    );
  });
  root.querySelectorAll('[data-plan-toggle]').forEach((button) => {
    button.addEventListener('click', async () => {
      const plan = plans.find((row) => row.id === button.dataset.planToggle);
      const suspend = button.dataset.planActive !== 'false';
      const ok = await askConfirm({
        title: suspend ? `Suspend ${plan?.name || button.dataset.planToggle}?` : `Resume ${plan?.name || button.dataset.planToggle}?`,
        message: suspend
          ? 'New signups and checkout will no longer see or buy this plan. Existing tenants stay on it with the same limits until you change them manually.'
          : 'New signups and checkout can see and buy this plan again. Existing tenants are unchanged.',
        confirmLabel: suspend ? 'Suspend plan' : 'Resume plan',
        danger: suspend,
      });
      if (!ok) return;
      runAction(button, async () => {
        const result = await api(
          `/api/super/plans/${encodeURIComponent(button.dataset.planToggle)}/${
            suspend ? 'suspend' : 'resume'
          }`,
          { method: 'POST', body: '{}' }
        );
        toast(result.message || (suspend ? 'Plan suspended.' : 'Plan resumed.'), 'success');
        invalidate('plans');
        await refreshCurrent();
      });
    });
  });
  root.querySelectorAll('[data-plan-delete]').forEach((button) => {
    button.addEventListener('click', async () => {
      const plan = plans.find((row) => row.id === button.dataset.planDelete);
      const ok = await askConfirm({
        title: `Delete ${plan?.name || button.dataset.planDelete}?`,
        message: 'A plan used by any tenant cannot be deleted. Suspend it instead.',
        confirmLabel: 'Delete plan',
        danger: true,
      });
      if (!ok) return;
      runAction(button, async () => {
        await api(`/api/super/plans/${encodeURIComponent(button.dataset.planDelete)}`, { method: 'DELETE' });
        toast('Plan deleted.', 'success');
        invalidate('plans');
        await refreshCurrent();
      });
    });
  });
  root.querySelectorAll('[data-plan-tenants]').forEach((button) => {
    button.addEventListener('click', () => openPlanTenants(button.dataset.planTenants));
  });
}

async function openPlanTenants(planId) {
  try {
    const data = await api(`/api/super/plans/${encodeURIComponent(planId)}/tenants`);
    openDrawer({
      title: `Tenants on ${planId}`,
      subtitle: `${number(data.total)} tenant${data.total === 1 ? '' : 's'} (showing up to 100)`,
      body: data.tenants.length
        ? `<div class="list">${data.tenants
            .map(
              (tenant) => `<div class="list-row">
                <div class="avatar">${escapeHtml((tenant.name || 'T').slice(0, 1).toUpperCase())}</div>
                <div class="body"><strong>${escapeHtml(tenant.name)}</strong><span>${escapeHtml(
                  tenant.email || tenant.id
                )}</span></div>
                <div class="when">${statusBadge(tenant.status)}<div class="mt-8">${dateLabel(
                  tenant.expiresAt
                )}</div></div>
              </div>`
            )
            .join('')}</div>`
        : emptyState('No tenants yet', 'This plan has not been assigned to anyone.', '🏠'),
    });
  } catch (error) {
    reportError(error);
  }
}

function vendorCommissionSummary(policy) {
  const p = policy && typeof policy === 'object' ? policy : {};
  const mode = p.mode || 'percentage';
  const amount = (value) => money(Number(value) || 0);
  const primary =
    mode === 'percentage'
      ? `${(Number(p.percentage || 0) * 100).toFixed(2)}% of each sale`
      : mode === 'flat_per_order'
        ? `${amount(p.flatPerOrder)} per order`
        : mode === 'flat_per_unit'
          ? `${amount(p.flatPerUnit)} per unit sold`
          : `${amount(p.subscriptionAmount)} every ${number(p.subscriptionIntervalDays || 30)} days`;
  const extras = [];
  if (Number(p.minOrderValue) > 0) extras.push(`min order ${amount(p.minOrderValue)}`);
  if (Number(p.minQty) > 0) extras.push(`MOQ ${number(p.minQty)} units`);
  if (Number(p.holdDays) > 0) extras.push(`${number(p.holdDays)}-day hold`);
  return `${primary}${extras.length ? ` · ${extras.join(' · ')}` : ''}`;
}

function vendorPolicyFields(prefix, policy, modes) {
  const p = policy && typeof policy === 'object' ? policy : {};
  return `<div class="inline-3">
      <div class="field"><label for="${prefix}-mode">Charge type</label>
        <select class="select" id="${prefix}-mode">${(modes || [])
          .map(
            (mode) =>
              `<option value="${escapeHtml(mode.id)}" ${mode.id === (p.mode || 'percentage') ? 'selected' : ''}>${escapeHtml(
                mode.label
              )}</option>`
          )
          .join('')}</select></div>
      <div class="field"><label for="${prefix}-percentage">Percentage (0.10 = 10%)</label>
        <input class="input" id="${prefix}-percentage" type="number" min="0" max="0.99" step="0.01" value="${Number(
          p.percentage || 0
        )}" /></div>
      <div class="field"><label for="${prefix}-flat-order">Flat fee per order (₹)</label>
        <input class="input" id="${prefix}-flat-order" type="number" min="0" step="1" value="${Number(
          p.flatPerOrder || 0
        )}" /></div>
      <div class="field"><label for="${prefix}-flat-unit">Flat fee per unit (₹)</label>
        <input class="input" id="${prefix}-flat-unit" type="number" min="0" step="0.01" value="${Number(
          p.flatPerUnit || 0
        )}" /></div>
    </div>
    <div class="inline-3 mt-12">
      <div class="field"><label for="${prefix}-min-order">Minimum order value (₹)</label>
        <input class="input" id="${prefix}-min-order" type="number" min="0" step="1" value="${Number(
          p.minOrderValue || 0
        )}" /></div>
      <div class="field"><label for="${prefix}-min-qty">Minimum units (MOQ)</label>
        <input class="input" id="${prefix}-min-qty" type="number" min="0" step="1" value="${Number(
          p.minQty || 0
        )}" /></div>
      <div class="field"><label for="${prefix}-hold">Payout hold (days)</label>
        <input class="input" id="${prefix}-hold" type="number" min="0" max="180" step="1" value="${Number(
          p.holdDays || 0
        )}" /></div>
    </div>
    <div class="inline-3 mt-12">
      <div class="field"><label for="${prefix}-subscription">Subscription fee (₹)</label>
        <input class="input" id="${prefix}-subscription" type="number" min="0" step="1" value="${Number(
          p.subscriptionAmount || 0
        )}" /></div>
      <div class="field"><label for="${prefix}-interval">Subscription interval (days)</label>
        <input class="input" id="${prefix}-interval" type="number" min="1" max="365" step="1" value="${Number(
          p.subscriptionIntervalDays || 30
        )}" /></div>
      <div class="field"><label>&nbsp;</label><span class="hint">Subscription mode records a recurring vendor fee and does not deduct per-order commission.</span></div>
    </div>`;
}

function readVendorPolicy(prefix) {
  const value = (suffix) => document.getElementById(`${prefix}-${suffix}`)?.value ?? '';
  return {
    mode: value('mode') || 'percentage',
    percentage: value('percentage'),
    flatPerOrder: value('flat-order'),
    flatPerUnit: value('flat-unit'),
    minOrderValue: value('min-order'),
    minQty: value('min-qty'),
    holdDays: value('hold'),
    subscriptionAmount: value('subscription'),
    subscriptionIntervalDays: value('interval'),
  };
}

function openVendorCommissionPolicy(vendor, modes) {
  const current = vendor.override || vendor.effective || {};
  const wrap = openModal({
    title: `Vendor commission · ${vendor.businessName}`,
    subtitle: 'Leave a field at 0 to remove that condition. Reset makes this vendor follow the platform policy.',
    wide: true,
    body: `<form id="vendor-commission-edit">${vendorPolicyFields('vendor-commission-edit', current, modes)}</form>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn btn-danger" type="button" id="vendor-commission-reset">Use platform policy</button>
      <button class="btn btn-primary" type="button" id="vendor-commission-save">Save vendor terms</button>`,
  });
  const save = async (payload) => {
    try {
      const result = await api(`/api/super/commission/vendor/${encodeURIComponent(vendor.id)}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      toast(result.message, 'success');
      closeOverlay();
      await refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  };
  wrap.querySelector('#vendor-commission-save')?.addEventListener('click', () =>
    save(readVendorPolicy('vendor-commission-edit'))
  );
  wrap.querySelector('#vendor-commission-reset')?.addEventListener('click', () => save({ reset: true }));
}

async function renderVendorCommission() {
  const data = await api('/api/super/commission/vendor');
  const policy = data.commission || {};
  const modes = data.modes || [];
  const vendors = data.vendors || [];
  const rows = vendors.length
    ? vendors
        .map(
          (vendor) => `<tr>
            <td><input type="checkbox" class="vendor-commission-pick" value="${escapeHtml(vendor.id)}" aria-label="Select ${escapeHtml(
              vendor.businessName
            )}" /></td>
            <td><div class="primary-cell">${escapeHtml(vendor.businessName)}</div><div class="sub-cell">${escapeHtml(
              vendor.categoryLabel
            )} · ${escapeHtml(vendor.status)}</div></td>
            <td><span class="badge ${vendor.override ? 'violet' : 'dark'}">${vendor.override ? 'Custom' : 'Platform'}</span></td>
            <td class="small">${escapeHtml(vendorCommissionSummary(vendor.effective || policy))}</td>
            <td class="right"><button class="btn btn-xs btn-soft" type="button" data-vendor-commission="${escapeHtml(
              vendor.id
            )}">Edit</button></td>
          </tr>`
        )
        .join('')
    : '<tr class="empty-row"><td colspan="5">No vendors yet. Approved vendors appear here.</td></tr>';

  root.innerHTML = `${pageHeader('vendor-commission')}
    <form class="card card-pad" id="vendor-commission-form">
      <div class="page-head" style="margin-bottom:14px"><div><h3>Platform vendor commission</h3><p>This applies to every vendor without a custom policy. Choose how Little Munchkins charges vendors.</p></div></div>
      ${vendorPolicyFields('vendor-commission-platform', policy, modes)}
      <div class="form-actions"><button class="btn btn-primary" type="submit">Save platform policy</button></div>
    </form>
    <div class="card mt-16">
      <div class="card-head"><div><h3>Vendor overrides</h3><p>Set a custom deal for one vendor, or select several and apply the same policy.</p></div>
        <button class="btn btn-soft btn-sm" type="button" id="vendor-commission-select-all">Select all</button></div>
      <form id="vendor-commission-bulk" class="card card-pad" style="margin-bottom:12px">
        <div class="card-head" style="margin-bottom:10px"><div><h4 style="margin:0">Apply to selected vendors</h4><p class="small muted">Selected vendors receive exactly these terms.</p></div></div>
        ${vendorPolicyFields('vendor-commission-bulk', policy, modes)}
        <div class="form-actions"><button class="btn btn-soft" type="submit">Apply to selected</button>
          <button class="btn btn-danger" type="button" id="vendor-commission-bulk-reset">Reset selected to platform policy</button></div>
      </form>
      <div class="table-wrap"><table class="table"><thead><tr><th></th><th>Vendor</th><th>Terms</th><th>Effective policy</th><th class="right">Edit</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
    </div>`;

  document.getElementById('vendor-commission-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const result = await api('/api/super/commission/vendor', {
        method: 'PUT',
        body: JSON.stringify(readVendorPolicy('vendor-commission-platform')),
      });
      toast(result.message, 'success');
      await refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });

  const selectedVendorIds = () =>
    [...root.querySelectorAll('.vendor-commission-pick:checked')].map((box) => box.value);

  document.getElementById('vendor-commission-select-all')?.addEventListener('click', (event) => {
    const boxes = [...root.querySelectorAll('.vendor-commission-pick')];
    const allOn = boxes.length > 0 && boxes.every((box) => box.checked);
    boxes.forEach((box) => {
      box.checked = !allOn;
    });
    event.currentTarget.textContent = allOn ? 'Select all' : 'Clear all';
  });

  document.getElementById('vendor-commission-bulk')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const vendorIds = selectedVendorIds();
    if (!vendorIds.length) {
      toast('Select at least one vendor.', 'error');
      return;
    }
    try {
      const result = await api('/api/super/commission/vendor/bulk', {
        method: 'POST',
        body: JSON.stringify({ vendorIds, ...readVendorPolicy('vendor-commission-bulk') }),
      });
      toast(result.message, 'success');
      await refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });

  document.getElementById('vendor-commission-bulk-reset')?.addEventListener('click', async () => {
    const vendorIds = selectedVendorIds();
    if (!vendorIds.length) {
      toast('Select at least one vendor.', 'error');
      return;
    }
    try {
      const result = await api('/api/super/commission/vendor/bulk', {
        method: 'POST',
        body: JSON.stringify({ vendorIds, reset: true }),
      });
      toast(result.message, 'success');
      await refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });

  root.querySelectorAll('[data-vendor-commission]').forEach((button) => {
    button.addEventListener('click', () => {
      const vendor = vendors.find((row) => row.id === button.dataset.vendorCommission);
      if (vendor) openVendorCommissionPolicy(vendor, modes);
    });
  });
}

async function openCommercialSettings() {
  try {
    const data = await api('/api/super/settings/commercial');
    const commission = data.commission || {};
    const vendor = commission.vendor || {};
    const partner = commission.partner || {};
    const tax = data.tax || {};
    const wrap = openModal({
      title: 'Commercial settings',
      subtitle: 'Commission is stored as a fraction; enter it here as a percentage.',
      wide: true,
      body: `<form id="commercial-form" class="stack-12">
        <div class="card card-pad">
          <h3 class="mb-12">Vendor commission</h3>
          <div class="inline-fields">
            <div class="field"><label for="vendor-percentage">Commission (%)</label>
              <input class="input" id="vendor-percentage" name="vendorPercentage" type="number" min="0" max="90" step="0.1" value="${(
                Number(vendor.percentage || 0) * 100
              ).toFixed(2)}" /></div>
            <div class="field"><label for="vendor-hold">Payout hold (days)</label>
              <input class="input" id="vendor-hold" name="vendorHoldDays" type="number" min="0" max="180" value="${Number(
                vendor.holdDays || 0
              )}" /></div>
          </div>
        </div>
        <div class="card card-pad">
          <h3 class="mb-12">Partner commission</h3>
          <div class="inline-3">
            <div class="field"><label for="partner-percentage">Percentage (%)</label>
              <input class="input" id="partner-percentage" name="partnerPercentage" type="number" min="0" max="90" step="0.1" value="${(
                Number(partner.percentage || 0) * 100
              ).toFixed(2)}" /></div>
            <div class="field"><label for="partner-referral">Per referral (₹)</label>
              <input class="input" id="partner-referral" name="partnerFixedPerReferral" type="number" min="0" value="${Number(
                partner.fixedPerReferral || 0
              )}" /></div>
            <div class="field"><label for="partner-conversion">Per conversion (₹)</label>
              <input class="input" id="partner-conversion" name="partnerFixedPerConversion" type="number" min="0" value="${Number(
                partner.fixedPerConversion || 0
              )}" /></div>
          </div>
          <div class="inline-3 mt-12">
            <div class="field"><label for="partner-hold">Hold (days)</label>
              <input class="input" id="partner-hold" name="partnerHoldDays" type="number" min="0" max="180" value="${Number(
                partner.holdDays || 0
              )}" /></div>
            <div class="field"><label for="partner-min">Payout minimum (₹)</label>
              <input class="input" id="partner-min" name="partnerPayoutMinAmount" type="number" min="0" value="${Number(
                partner.payoutMinAmount || 0
              )}" /></div>
            <div class="field"><label for="partner-attribution">Attribution (days)</label>
              <input class="input" id="partner-attribution" name="partnerAttributionDays" type="number" min="1" max="180" value="${Number(
                partner.attributionDays || 30
              )}" /></div>
          </div>
        </div>
        <div class="card card-pad">
          <h3 class="mb-12">GST & currency</h3>
          <div class="inline-3">
            <div class="field"><label for="tax-rate">GST rate (%)</label>
              <input class="input" id="tax-rate" name="gstRate" type="number" min="0" max="50" step="0.01" value="${Number(
                tax.gstRate || 0
              )}" /></div>
            <div class="field"><label for="tax-currency">Currency</label>
              <input class="input" id="tax-currency" name="currency" maxlength="8" value="${escapeHtml(
                tax.currency || 'INR'
              )}" /></div>
            <div class="field"><label for="tax-symbol">Symbol</label>
              <input class="input" id="tax-symbol" name="currencySymbol" maxlength="8" value="${escapeHtml(
                tax.currencySymbol || '₹'
              )}" /></div>
          </div>
          <div class="inline-fields mt-12">
            <div class="field"><label for="tax-number">GSTIN</label>
              <input class="input" id="tax-number" name="gstNumber" maxlength="40" value="${escapeHtml(
                tax.gstNumber || ''
              )}" /></div>
            <label class="check"><input type="checkbox" id="tax-inclusive" name="gstInclusive" ${
              tax.gstInclusive ? 'checked' : ''
            } /> Prices include GST</label>
          </div>
        </div>
      </form>`,
      footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
        <button class="btn btn-primary" type="button" id="commercial-save">Save settings</button>`,
    });
    wrap.querySelector('#commercial-save')?.addEventListener('click', () => {
      const form = wrap.querySelector('#commercial-form');
      runAction(wrap.querySelector('#commercial-save'), async () => {
        await Promise.all([
          api('/api/super/settings/commission', {
            method: 'PUT',
            body: JSON.stringify({
              vendor: {
                percentage: fieldNumber(form, 'vendorPercentage') / 100,
                holdDays: fieldNumber(form, 'vendorHoldDays'),
              },
              partner: {
                percentage: fieldNumber(form, 'partnerPercentage') / 100,
                fixedPerReferral: fieldNumber(form, 'partnerFixedPerReferral'),
                fixedPerConversion: fieldNumber(form, 'partnerFixedPerConversion'),
                holdDays: fieldNumber(form, 'partnerHoldDays'),
                payoutMinAmount: fieldNumber(form, 'partnerPayoutMinAmount'),
                attributionDays: fieldNumber(form, 'partnerAttributionDays', 30),
              },
            }),
          }),
          api('/api/super/settings/tax', {
            method: 'PUT',
            body: JSON.stringify({
              gstRate: fieldNumber(form, 'gstRate'),
              gstInclusive: fieldChecked(form, 'gstInclusive'),
              gstNumber: fieldValue(form, 'gstNumber'),
              currency: fieldValue(form, 'currency') || 'INR',
              currencySymbol: fieldValue(form, 'currencySymbol') || '₹',
            }),
          }),
        ]);
        closeOverlay();
        toast('Commercial settings saved.', 'success');
        invalidate('finance');
        invalidate('plans');
        await refreshCurrent();
      });
    });
  } catch (error) {
    reportError(error);
  }
}

/* ----------------------------- marketplace orders ------------------------ */

function marketplaceRow(order) {
  return `<tr>
    <td><div class="primary-cell mono">${escapeHtml(order.orderNumber)}</div><div class="sub-cell">${escapeHtml(
      order.checkoutId || order.id
    )}</div></td>
    <td><div class="primary-cell">${escapeHtml(order.buyerName || '—')}</div><div class="sub-cell">${escapeHtml(
      order.buyerPhone || order.buyerEmail || ''
    )}</div></td>
    <td>${escapeHtml(order.vendorName || order.vendorId || '—')}</td>
    <td>${escapeHtml(order.deliveryTypeLabel || 'Order placer / invitee')}<div class="sub-cell">${escapeHtml(
      order.shippingProviderName || 'Manual shipping'
    )}</div></td>
    <td class="num">${number(order.itemCount)}</td>
    <td class="num">${money(order.total)}</td>
    <td class="num">${money(order.platformCommission)}<div class="sub-cell">${pct(order.commissionRate)}</div></td>
    <td>${statusBadge(order.status)}</td>
    <td>${dateLabel(order.paidAt || order.createdAt)}</td>
    <td><div class="actions">
      <button class="btn btn-xs btn-ghost" type="button" data-order-view="${escapeHtml(order.id)}">View</button>
      <a class="btn btn-xs btn-ghost" href="/api/super/marketplace-orders/${encodeURIComponent(
        order.id
      )}/invoice" download>PDF</a>
    </div></td>
  </tr>`;
}

async function renderMarketplace(params) {
  const query = new URLSearchParams();
  const fallback = defaultRange(90);
  query.set('from', params.get('from') || fallback.from);
  query.set('to', params.get('to') || fallback.to);
  ['status', 'vendorId', 'q', 'page'].forEach((key) => {
    const value = params.get(key);
    if (value) query.set(key, value);
  });
  const data = await api(`/api/super/marketplace-orders?${query.toString()}`);
  const rows = data.orders || [];
  const summary = data.summary || {};
  const current = Object.fromEntries(query.entries());

  root.innerHTML = `${pageHeader(
    'marketplace',
    `<button class="btn btn-ghost btn-sm" type="button" id="marketplace-refresh">↻ Refresh</button>`
  )}
    <div class="grid grid-4 mb-16">
      <div class="card kpi blue"><div class="kpi-label">Orders</div><div class="kpi-value">${number(
        summary.orders
      )}</div><div class="kpi-sub">${escapeHtml(current.from)} → ${escapeHtml(current.to)}</div><span class="kpi-icon">🛍</span></div>
      <div class="card kpi teal"><div class="kpi-label">Gross merchandise</div><div class="kpi-value">${money(
        summary.gross
      )}</div><div class="kpi-sub">Paid, processing, shipped and delivered</div><span class="kpi-icon">₹</span></div>
      <div class="card kpi violet"><div class="kpi-label">Platform commission</div><div class="kpi-value">${money(
        summary.commission
      )}</div><div class="kpi-sub">Vendor payout ${money(summary.payout)}</div><span class="kpi-icon">🏦</span></div>
      <div class="card kpi gold"><div class="kpi-label">Refunded</div><div class="kpi-value">${money(
        summary.refunded
      )}</div><div class="kpi-sub">Ledger rows marked refunded</div><span class="kpi-icon">↩</span></div>
    </div>
    <div class="card">
      <form id="marketplace-filters" class="table-toolbar">
        <div class="search-box grow"><input class="input" name="q" type="search" value="${escapeHtml(
          current.q || ''
        )}" placeholder="Order number, buyer or phone" /></div>
        <input class="input" type="date" name="from" value="${escapeHtml(current.from)}" style="width:auto" aria-label="From" />
        <input class="input" type="date" name="to" value="${escapeHtml(current.to)}" style="width:auto" aria-label="To" />
        <select class="select" name="vendorId" style="width:auto">
          <option value="">All vendors</option>
          ${(data.vendors || [])
            .map(
              (vendor) =>
                `<option value="${escapeHtml(vendor.id)}" ${
                  current.vendorId === vendor.id ? 'selected' : ''
                }>${escapeHtml(vendor.name)}</option>`
            )
            .join('')}
        </select>
        <select class="select" name="status" style="width:auto">
          <option value="">All statuses</option>
          ${(data.statuses || [])
            .map(
              (status) =>
                `<option value="${escapeHtml(status)}" ${current.status === status ? 'selected' : ''}>${escapeHtml(
                  status.replace(/_/g, ' ')
                )}</option>`
            )
            .join('')}
        </select>
        <button class="btn btn-sm" type="submit">Apply</button>
      </form>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Order</th><th>Buyer</th><th>Vendor</th><th>Delivery</th><th>Items</th><th class="right">Total</th><th class="right">Commission</th><th>Status</th><th>Placed</th><th class="right">Actions</th></tr></thead>
        <tbody>${
          rows.length
            ? rows.map(marketplaceRow).join('')
            : '<tr class="empty-row"><td colspan="10">No marketplace orders in this range.</td></tr>'
        }</tbody>
      </table></div>
      ${pagerHtml(data.pagination)}
    </div>`;

  const filters = document.getElementById('marketplace-filters');
  filters?.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = new FormData(filters);
    for (const [key, value] of form.entries()) setQueryParam(key, value);
  });
  bindPager(root, data.pagination, (page) => setQueryParam('page', page));
  document.getElementById('marketplace-refresh')?.addEventListener('click', () => refreshCurrent());
  root.querySelectorAll('[data-order-view]').forEach((button) => {
    button.addEventListener('click', () => openMarketplaceOrder(button.dataset.orderView));
  });
}

function marketplaceTimeline(events) {
  if (!events || !events.length) return '<p class="small muted">No status events recorded.</p>';
  return `<ul class="timeline">${events
    .map(
      (event) => `<li><strong>${escapeHtml(String(event.status || '').replace(/_/g, ' '))}</strong>
        <span class="small muted"> · ${dateTimeLabel(event.at)}</span>
        ${event.note ? `<div class="small muted">${escapeHtml(event.note)}</div>` : ''}</li>`
    )
    .join('')}</ul>`;
}

async function openMarketplaceOrder(orderId) {
  try {
    const data = await api(`/api/super/marketplace-orders/${encodeURIComponent(orderId)}`);
    const order = data.order || {};
    const address = order.shippingAddress || {};
    const refundable = ['paid', 'processing', 'shipped', 'delivered'].includes(order.status);
    const wrap = openModal({
      title: `Order ${order.orderNumber}`,
      subtitle: `${order.vendorName || order.vendorId || 'Vendor'} · ${order.status}`,
      wide: true,
      body: `<div class="grid grid-2 mb-16" style="gap:14px">
        <div class="card card-pad">
          <h3 class="mb-12">Buyer & delivery</h3>
          <dl class="kv">
            <dt>Buyer</dt><dd>${escapeHtml(order.buyerName || '—')}</dd>
            <dt>Delivery</dt><dd>${escapeHtml(order.deliveryTypeLabel || 'Order placer / invitee')}</dd>
            <dt>Shipping</dt><dd>${escapeHtml(order.shippingProviderName || 'Manual shipping')}${
              order.shippingEta ? ` · ${escapeHtml(order.shippingEta)}` : ''
            }</dd>
            <dt>Contact</dt><dd>${escapeHtml(order.buyerEmail || '—')}<br />${escapeHtml(
              order.buyerPhone || ''
            )}</dd>
            <dt>Ship to</dt><dd>${escapeHtml(
              [address.line1, address.line2, address.city, address.state, address.pincode]
                .filter(Boolean)
                .join(', ') || '—'
            )}</dd>
            <dt>Gift note</dt><dd>${escapeHtml(order.giftNote || '—')}</dd>
            <dt>Tracking</dt><dd>${escapeHtml(order.carrier || '—')} ${escapeHtml(
              order.trackingNumber || ''
            )}</dd>
          </dl>
        </div>
        <div class="card card-pad">
          <h3 class="mb-12">Money</h3>
          <div class="receipt-line"><span>Subtotal</span><strong>${money(
            order.subtotalBeforeDiscount === null || order.subtotalBeforeDiscount === undefined
              ? order.subtotal
              : order.subtotalBeforeDiscount
          )}</strong></div>
          <div class="receipt-line"><span>Shipping</span><strong>${money(order.shippingFee)}</strong></div>
          ${
            order.couponDiscount
              ? `<div class="receipt-line"><span>Coupon ${escapeHtml(
                  order.couponCode || ''
                )}</span><strong>−${money(order.couponDiscount)}</strong></div>`
              : ''
          }
          <div class="receipt-line total"><span>Total</span><strong>${money(order.total)}</strong></div>
          <div class="receipt-line"><span>Platform commission (${pct(order.commissionRate)})</span><strong>${money(
            order.platformCommission
          )}</strong></div>
          <div class="receipt-line"><span>Vendor payout</span><strong>${money(order.vendorPayout)}</strong></div>
          ${
            order.refundAmount !== null && order.refundAmount !== undefined
              ? `<div class="receipt-line"><span>Refunded</span><strong class="ledger-out">−${money(
                  order.refundAmount
                )}</strong></div>`
              : ''
          }
        </div>
      </div>
      <div class="card mb-16">
        <div class="card-head"><div><h3>Items</h3><p>${number(order.itemCount)} unit(s)</p></div></div>
        <div class="table-wrap"><table class="table compact">
          <thead><tr><th>Product</th><th class="right">Qty</th><th class="right">Unit</th><th class="right">Line</th></tr></thead>
          <tbody>${(order.items || [])
            .map(
              (line) => `<tr><td>${escapeHtml(line.name)}</td><td class="num">${number(line.qty)}</td>
                <td class="num">${money(line.unitPrice)}</td><td class="num">${money(line.lineTotal)}</td></tr>`
            )
            .join('')}</tbody>
        </table></div>
      </div>
      <div class="grid grid-2" style="gap:14px">
        <div class="card card-pad"><h3 class="mb-12">Timeline</h3>${marketplaceTimeline(order.events)}</div>
        <div class="card card-pad"><h3 class="mb-12">Marketplace ledger</h3>
          ${
            (data.ledger || []).length
              ? `<div class="stack-8">${data.ledger
                  .map(
                    (row) => `<div class="receipt-line"><span>${escapeHtml(row.type)} · ${escapeHtml(
                      row.status || ''
                    )}</span><strong class="${Number(row.amount) < 0 ? 'ledger-out' : 'ledger-in'}">${money(
                      row.amount
                    )}</strong></div>`
                  )
                  .join('')}</div>`
              : '<p class="small muted">No ledger rows for this order.</p>'
          }
        </div>
      </div>`,
      footer: `<button class="btn btn-ghost" type="button" data-close>Close</button>
        <a class="btn btn-ghost" href="/api/super/marketplace-orders/${encodeURIComponent(
          order.id
        )}/invoice" download>Download invoice</a>
        ${refundable ? `<button class="btn btn-danger" type="button" id="order-refund">Refund</button>` : ''}`,
    });
    wrap.querySelector('#order-refund')?.addEventListener('click', () => {
      closeOverlay();
      openMarketplaceRefund(order);
    });
  } catch (error) {
    reportError(error);
  }
}

function openMarketplaceRefund(order) {
  const wrap = openModal({
    title: `Refund ${order.orderNumber}`,
    subtitle: 'The gateway is called first; ledger sale rows are then marked refunded.',
    body: `<div class="field"><label for="order-refund-amount">Amount (₹)</label>
        <input class="input" id="order-refund-amount" type="number" min="0.01" max="${Number(
          order.total
        )}" step="0.01" value="${Number(order.total)}" /></div>
      <div class="field mt-12"><label for="order-refund-reason">Reason</label>
        <input class="input" id="order-refund-reason" maxlength="300" placeholder="Customer request, damaged item…" /></div>
      <div class="alert mt-16">Refunding keeps the coupon redemption. Gateway settlement can take a few days.</div>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn btn-danger" type="button" id="order-refund-confirm">Send refund</button>`,
  });
  wrap.querySelector('#order-refund-confirm')?.addEventListener('click', () => {
    runAction(wrap.querySelector('#order-refund-confirm'), async () => {
      const amount = Number(wrap.querySelector('#order-refund-amount').value);
      const reason = wrap.querySelector('#order-refund-reason').value.trim();
      const result = await api(`/api/super/marketplace-orders/${encodeURIComponent(order.id)}/refund`, {
        method: 'POST',
        body: JSON.stringify({ amount: Number.isFinite(amount) ? amount : undefined, reason }),
      });
      closeOverlay();
      toast(`Refund sent for ${money(result.order?.refundAmount || amount)}.`, 'success');
      invalidate('finance');
      invalidate('dashboard');
      await refreshCurrent();
    });
  });
}

/* finance */

async function renderFinance(params) {
  const query = new URLSearchParams();
  const fallback = defaultRange(30);
  query.set('from', params.get('from') || fallback.from);
  query.set('to', params.get('to') || fallback.to);
  const data = await api(`/api/super/finance/summary?${query.toString()}`);
  const metrics = data.metrics || {};
  const months = data.months || [];
  const settings = data.settings || {};
  const commission = settings.commission || {};
  const tax = settings.tax || {};

  root.innerHTML = `${pageHeader(
    'finance',
    `<a class="btn btn-ghost btn-sm" href="#ledger?from=${encodeURIComponent(
      data.range.from
    )}&to=${encodeURIComponent(data.range.to)}">Open ledger</a>
     <button class="btn btn-ghost btn-sm" type="button" id="finance-settings">Commission & GST</button>`
  )}
    <div class="grid grid-5 mb-16">
      <div class="card kpi teal"><div class="kpi-label">Net revenue</div><div class="kpi-value">${money(
        metrics.netRevenue
      )}</div><div class="kpi-sub">Subscriptions + commission − partner accrual</div><span class="kpi-icon">₹</span></div>
      <div class="card kpi blue"><div class="kpi-label">Subscription net</div><div class="kpi-value">${money(
        metrics.subscriptionNet
      )}</div><div class="kpi-sub">${money(metrics.subscriptionGross)} gross · ${money(
        metrics.subscriptionRefunds
      )} refunded</div><span class="kpi-icon">💳</span></div>
      <div class="card kpi violet"><div class="kpi-label">Marketplace GMV</div><div class="kpi-value">${money(
        metrics.marketplaceGross
      )}</div><div class="kpi-sub">${money(metrics.marketplaceRefunds)} refunded</div><span class="kpi-icon">🛍</span></div>
      <div class="card kpi gold"><div class="kpi-label">Commission</div><div class="kpi-value">${money(
        metrics.commissionEarned
      )}</div><div class="kpi-sub">Partner ${money(metrics.partnerCommissionEarned)}</div><span class="kpi-icon">🏦</span></div>
      <div class="card kpi"><div class="kpi-label">GST collected</div><div class="kpi-value">${money(
        metrics.gstCollected
      )}</div><div class="kpi-sub">${Number(tax.gstRate || 0)}%${tax.gstInclusive ? ' inclusive' : ' exclusive'}</div><span class="kpi-icon">🧾</span></div>
    </div>
    <div class="grid grid-3 mb-16">
      <div class="card card-pad"><div class="kpi-label">Transactions</div><div class="kpi-value">${number(
        metrics.transactionCount
      )}</div><div class="kpi-sub">${number(metrics.activeTenants)} tenants · ${number(
        metrics.activeVendors
      )} vendors · ${number(metrics.activePartners)} partners</div></div>
      <div class="card card-pad"><div class="kpi-label">Vendor payouts</div><div class="kpi-value">${money(
        metrics.vendorPayoutTotal
      )}</div><div class="kpi-sub">${money(metrics.vendorPending)} pending</div></div>
      <div class="card card-pad"><div class="kpi-label">Partner payouts</div><div class="kpi-value">${money(
        metrics.partnerPayoutTotal
      )}</div><div class="kpi-sub">${money(metrics.partnerPending)} pending accrual</div></div>
    </div>
    <form id="finance-filters" class="table-toolbar card" style="padding:12px;margin-bottom:16px">
      <div class="grow"><span class="field-label">Reporting range</span></div>
      <input class="input" type="date" name="from" value="${escapeHtml(data.range.from)}" style="width:auto" aria-label="From" />
      <input class="input" type="date" name="to" value="${escapeHtml(data.range.to)}" style="width:auto" aria-label="To" />
      <button class="btn btn-sm" type="submit">Apply</button>
      <a class="btn btn-ghost btn-sm" href="/api/super/finance/export?${query.toString()}" download>Export CSV</a>
    </form>
    <div class="card">
      <div class="card-head"><div><h3>Monthly movement</h3></div></div>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Month</th><th class="right">Subscriptions</th><th class="right">Marketplace GMV</th><th class="right">Commission</th><th class="right">Partner accrual</th><th class="right">Refunds</th><th class="right">Net</th></tr></thead>
        <tbody>${
          months.length
            ? months
                .map(
                  (row) => `<tr><td class="mono">${escapeHtml(row.month)}</td>
                    <td class="num">${money(row.subscription)}</td>
                    <td class="num">${money(row.marketplaceGmv)}</td>
                    <td class="num">${money(row.commission)}</td>
                    <td class="num">${money(row.partnerCommission)}</td>
                    <td class="num ledger-out">−${money(row.refunds)}</td>
                    <td class="num"><strong>${money(
                      Number(row.subscription) + Number(row.commission) - Number(row.partnerCommission) - Number(row.refunds)
                    )}</strong></td></tr>`
                )
                .join('')
            : '<tr class="empty-row"><td colspan="7">No movement in this range.</td></tr>'
        }</tbody>
      </table></div>
    </div>
    <div class="notice mt-16">
      Vendor ${escapeHtml(vendorCommissionSummary(commission.vendor))} ·
      hold ${number(commission.vendor?.holdDays)} days ·
      partner ${(Number(commission.partner?.percentage || 0) * 100).toFixed(2)}% +
      ${money(commission.partner?.fixedPerReferral)}/referral · GSTIN ${escapeHtml(tax.gstNumber || 'not set')}
    </div>`;

  document.getElementById('finance-filters')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    for (const [key, value] of form.entries()) setQueryParam(key, value);
  });
  document.getElementById('finance-settings')?.addEventListener('click', openCommercialSettings);
}

/* ledger */

async function renderLedger(params) {
  const query = new URLSearchParams(params);
  const fallback = defaultRange(30);
  if (!query.get('from')) query.set('from', fallback.from);
  if (!query.get('to')) query.set('to', fallback.to);
  if (!query.get('page')) query.set('page', '1');
  const data = await api(`/api/super/finance/ledger?${query.toString()}`);
  const types = data.types || [];
  const totals = data.totals || {};
  const rows = data.entries || [];

  root.innerHTML = `${pageHeader(
    'ledger',
    `<a class="btn btn-ghost btn-sm" href="/api/super/finance/export?${query.toString()}" download>Export CSV</a>`
  )}
    <form id="ledger-filters" class="table-toolbar card" style="padding:12px;margin-bottom:16px">
      <input class="input" type="search" name="q" value="${escapeHtml(
        params.get('q') || ''
      )}" placeholder="Search entry, party, reference" style="max-width:260px" />
      <select class="select" name="type" style="width:auto">
        <option value="">All types</option>
        ${types
          .map(
            (type) =>
              `<option value="${escapeHtml(type)}"${
                params.get('type') === type ? ' selected' : ''
              }>${escapeHtml(String(type).replace(/_/g, ' '))}</option>`
          )
          .join('')}
      </select>
      <select class="select" name="status" style="width:auto">
        ${['', 'paid', 'provisioned', 'pending', 'requested', 'approved', 'delivered', 'refunded', 'reversed']
          .map(
            (status) =>
              `<option value="${escapeHtml(status)}"${
                (params.get('status') || '') === status ? ' selected' : ''
              }>${escapeHtml(status || 'All statuses')}</option>`
          )
          .join('')}
      </select>
      <input class="input" type="date" name="from" value="${escapeHtml(query.get('from'))}" style="width:auto" aria-label="From" />
      <input class="input" type="date" name="to" value="${escapeHtml(query.get('to'))}" style="width:auto" aria-label="To" />
      <button class="btn btn-sm" type="submit">Filter</button>
    </form>
    <div class="grid grid-3 mb-16">
      <div class="card card-pad"><div class="kpi-label">Inflow</div><div class="kpi-value ledger-in">${money(
        totals.inflow
      )}</div></div>
      <div class="card card-pad"><div class="kpi-label">Outflow</div><div class="kpi-value ledger-out">${money(
        totals.outflow
      )}</div></div>
      <div class="card card-pad"><div class="kpi-label">Net</div><div class="kpi-value">${money(totals.net)}</div></div>
    </div>
    <div class="card">
      <div class="card-head"><div><h3>Ledger entries</h3><p>${number(
        data.pagination?.total || rows.length
      )} entries in range</p></div></div>
      <div class="table-wrap"><table class="table compact">
        <thead><tr><th>Date</th><th>Type</th><th>Party</th><th>Description</th><th class="right">Gross</th><th class="right">Fee</th><th class="right">Net</th><th>Status</th></tr></thead>
        <tbody>${
          rows.length
            ? rows
                .map(
                  (row) => `<tr>
                    <td class="small">${dateLabel(row.date)}</td>
                    <td><span class="tag">${escapeHtml(String(row.type || '').replace(/_/g, ' '))}</span></td>
                    <td>${escapeHtml(row.party || '—')}</td>
                    <td class="small">${escapeHtml(row.description || '')}${
                      row.memo ? ' <span class="tag">accrual</span>' : ''
                    }</td>
                    <td class="num">${money(row.gross)}</td>
                    <td class="num">${money(row.fee)}</td>
                    <td class="num ${Number(row.net) < 0 ? 'ledger-out' : 'ledger-in'}">${money(row.net)}</td>
                    <td>${statusBadge(row.status)}</td>
                  </tr>`
                )
                .join('')
            : '<tr class="empty-row"><td colspan="8">No ledger entries match these filters.</td></tr>'
        }</tbody>
      </table></div>
      ${pagerHtml(data.pagination)}
    </div>`;

  document.getElementById('ledger-filters')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    for (const [key, value] of form.entries()) {
      if (value) setQueryParam(key, value);
      else setQueryParam(key, '');
    }
    setQueryParam('page', '1');
  });
  bindPager(root, data.pagination, (page) => setQueryParam('page', page));
}

/* payouts */

function openPayout(kind, row) {
  const label = kind === 'vendor' ? 'Vendor' : 'Partner';
  const max = Number(row.available || 0);
  const wrap = openModal({
    title: `${label} payout · ${row.name}`,
    subtitle:
      kind === 'vendor'
        ? `${money(row.available)} available · ${row.bank ? 'bank on file' : 'no bank details'}`
        : `${money(row.available)} available · ${money(row.onHold)} on hold · min ${money(row.minimum)}`,
    body: `<div class="field"><label for="payout-amount">${
      kind === 'vendor' ? 'Amount (₹)' : 'Amount settled (₹)'
    }</label>
        <input class="input" id="payout-amount" type="number" min="0.01" step="0.01" value="${Number(
          max || 0
        )}" ${kind === 'vendor' ? '' : 'readonly'} />
        ${
          kind === 'vendor'
            ? ''
            : '<span class="hint">Every eligible commission in the hold window is settled in one payout.</span>'
        }</div>
      <div class="field mt-12"><label for="payout-reference">Bank / UPI reference</label>
        <input class="input" id="payout-reference" maxlength="120" placeholder="UTR or UPI ref" /></div>
      <div class="field mt-12"><label for="payout-note">Note</label>
        <input class="input" id="payout-note" maxlength="300" /></div>
      <label class="check mt-12"><input type="checkbox" id="payout-mark-paid" checked /> Mark as paid now</label>
      <div class="alert mt-16">${
        kind === 'vendor'
          ? 'Only delivered orders past the hold window count toward the available balance.'
          : `This settles ${row.commissionIds?.length || 0} commission row(s) in one payout.`
      }</div>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn" type="button" id="payout-submit">Create payout</button>`,
  });
  wrap.querySelector('#payout-submit')?.addEventListener('click', () => {
    runAction(wrap.querySelector('#payout-submit'), async () => {
      const amount = Number(wrap.querySelector('#payout-amount').value);
      const reference = wrap.querySelector('#payout-reference').value.trim();
      const note = wrap.querySelector('#payout-note').value.trim();
      const markPaid = wrap.querySelector('#payout-mark-paid').checked;
      await api('/api/super/payouts/initiate', {
        method: 'POST',
        body: JSON.stringify({ kind, payeeId: row.id, amount, reference, note, markPaid }),
      });
      closeOverlay();
      toast(`${label} payout recorded.`, 'success');
      invalidate('payouts');
      invalidate('finance');
      await refreshCurrent();
    });
  });
}

function openPayoutMarkPaid(row) {
  const wrap = openModal({
    title: `Mark ${row.payeeName} payout paid`,
    subtitle: `${money(row.amount)} · ${row.kind} · requested ${dateLabel(row.requestedAt)}`,
    body: `<div class="field"><label for="mark-paid-reference">Bank / UPI reference</label>
        <input class="input" id="mark-paid-reference" maxlength="120" value="${escapeHtml(
          row.reference || ''
        )}" /></div>
      <div class="field mt-12"><label for="mark-paid-note">Note</label>
        <input class="input" id="mark-paid-note" maxlength="300" value="${escapeHtml(row.note || '')}" /></div>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn" type="button" id="mark-paid-submit">Mark paid</button>`,
  });
  wrap.querySelector('#mark-paid-submit')?.addEventListener('click', () => {
    runAction(wrap.querySelector('#mark-paid-submit'), async () => {
      await api(
        `/api/super/payouts/history/${encodeURIComponent(row.kind)}/${encodeURIComponent(row.id)}/paid`,
        {
          method: 'POST',
          body: JSON.stringify({
            reference: wrap.querySelector('#mark-paid-reference').value.trim(),
            note: wrap.querySelector('#mark-paid-note').value.trim(),
          }),
        }
      );
      closeOverlay();
      toast('Payout marked paid.', 'success');
      invalidate('payouts');
      invalidate('finance');
      await refreshCurrent();
    });
  });
}

function payoutBalancesTable(rows, tab) {
  return `<div class="table-wrap"><table class="table compact">
    <thead><tr><th>${tab === 'partners' ? 'Partner' : 'Vendor'}</th><th>Status</th><th class="right">Available</th>
      <th class="right">${tab === 'partners' ? 'On hold' : 'Reserved'}</th><th class="right">Paid</th>
      <th>Last payout</th><th></th></tr></thead>
    <tbody>${
      rows.length
        ? rows
            .map(
              (row) => `<tr>
                <td><strong>${escapeHtml(row.name || row.id)}</strong><div class="small muted">${escapeHtml(
                  row.email || ''
                )}</div></td>
                <td>${statusBadge(row.status)}</td>
                <td class="num"><strong>${money(row.available)}</strong></td>
                <td class="num">${money(tab === 'partners' ? row.onHold : row.reserved)}</td>
                <td class="num">${money(row.paid)}</td>
                <td class="small">${row.lastPayoutAt ? dateLabel(row.lastPayoutAt) : '—'}</td>
                <td class="right"><button class="btn btn-sm" type="button" data-payout="${row.id}">Payout</button></td>
              </tr>`
            )
            .join('')
        : `<tr class="empty-row"><td colspan="7">No ${tab} found.</td></tr>`
    }</tbody>
  </table></div>`;
}

function payoutHistoryTable(rows) {
  return `<div class="table-wrap"><table class="table compact">
    <thead><tr><th>Requested</th><th>Payee</th><th>Kind</th><th class="right">Amount</th><th>Status</th><th>Reference</th><th></th></tr></thead>
    <tbody>${
      rows.length
        ? rows
            .map(
              (row) => `<tr>
                <td class="small">${dateLabel(row.requestedAt)}</td>
                <td>${escapeHtml(row.payeeName || '—')}</td>
                <td><span class="tag">${escapeHtml(row.kind)}</span></td>
                <td class="num">${money(row.amount)}</td>
                <td>${statusBadge(row.status)}</td>
                <td class="small">${escapeHtml(row.reference || '—')}</td>
                <td class="right">${
                  ['requested', 'approved', 'initiated'].includes(row.status)
                    ? `<button class="btn btn-sm btn-ghost" type="button" data-mark-paid="${escapeHtml(
                        row.id
                      )}">Mark paid</button>`
                    : ''
                }</td>
              </tr>`
            )
            .join('')
        : '<tr class="empty-row"><td colspan="7">No payouts yet.</td></tr>'
    }</tbody>
  </table></div>`;
}

async function renderPayouts(params) {
  const tab = params.get('tab') === 'partners' ? 'partners' : 'vendors';
  const kind = tab === 'partners' ? 'partner' : 'vendor';
  const q = params.get('q') || '';
  const [balances, history] = await Promise.all([
    api(`/api/super/payouts/${tab}?q=${encodeURIComponent(q)}`),
    api(
      `/api/super/payouts/history?kind=${kind}&q=${encodeURIComponent(q)}&limit=20&page=${encodeURIComponent(
        params.get('page') || '1'
      )}`
    ),
  ]);
  const rows = balances[tab] || [];
  const totals = balances.totals || {};
  const historyRows = history.payouts || [];

  root.innerHTML = `${pageHeader(
    'payouts',
    `<button class="btn btn-ghost btn-sm" type="button" id="payouts-settings">Payout rules</button>`
  )}
    <div class="tabs mb-16">
      <a class="tab${tab === 'vendors' ? ' active' : ''}" href="#payouts?tab=vendors">Vendors</a>
      <a class="tab${tab === 'partners' ? ' active' : ''}" href="#payouts?tab=partners">Partners</a>
    </div>
    <form id="payouts-filters" class="table-toolbar card" style="padding:12px;margin-bottom:16px">
      <input class="input" type="search" name="q" value="${escapeHtml(
        q
      )}" placeholder="Search ${tab}" style="max-width:260px" />
      <button class="btn btn-sm" type="submit">Search</button>
    </form>
    <div class="grid grid-3 mb-16">
      <div class="card card-pad"><div class="kpi-label">Available</div><div class="kpi-value">${money(
        totals.available
      )}</div><div class="kpi-sub">Ready to pay now</div></div>
      <div class="card card-pad"><div class="kpi-label">${
        tab === 'partners' ? 'On hold' : 'Reserved'
      }</div><div class="kpi-value">${money(
        tab === 'partners' ? totals.onHold : totals.reserved
      )}</div><div class="kpi-sub">${
        tab === 'partners' ? 'Hold window not elapsed' : 'Requested or approved'
      }</div></div>
      <div class="card card-pad"><div class="kpi-label">Lifetime paid</div><div class="kpi-value">${money(
        totals.paid
      )}</div><div class="kpi-sub">${number(rows.length)} ${tab}</div></div>
    </div>
    <div class="card mb-16">
      <div class="card-head"><div><h3>Balances</h3><p>Available ${
        tab === 'partners' ? 'commission after hold' : 'vendor payout after delivered orders'
      }</p></div></div>
      ${payoutBalancesTable(rows, tab)}
    </div>
    <div class="card">
      <div class="card-head"><div><h3>Payout history</h3><p>Latest ${kind} payouts</p></div></div>
      ${payoutHistoryTable(historyRows)}
      ${pagerHtml(history.pagination)}
    </div>`;

  document.getElementById('payouts-filters')?.addEventListener('submit', (event) => {
    event.preventDefault();
    setQueryParam('q', new FormData(event.currentTarget).get('q') || '');
  });
  document.getElementById('payouts-settings')?.addEventListener('click', openCommercialSettings);
  root.querySelectorAll('[data-payout]').forEach((button) => {
    button.addEventListener('click', () => {
      const row = rows.find((candidate) => candidate.id === button.dataset.payout);
      if (row) openPayout(kind, row);
    });
  });
  root.querySelectorAll('[data-mark-paid]').forEach((button) => {
    button.addEventListener('click', () => {
      const row = historyRows.find((candidate) => candidate.id === button.dataset.markPaid);
      if (row) openPayoutMarkPaid(row);
    });
  });
  bindPager(root, history.pagination, (page) => setQueryParam('page', page));
}

function openCouponEditor(coupon, plans) {
  const row = coupon || {};
  const isEdit = Boolean(row.id);
  const selectedPlans = new Set(row.applicablePlans || []);
  const wrap = openModal({
    title: isEdit ? `Edit ${row.code}` : 'New coupon',
    subtitle: 'Codes are normalised to uppercase letters and digits.',
    wide: true,
    body: `<form id="coupon-form" class="grid grid-2" style="gap:14px">
      <div class="field"><label for="coupon-code">Code</label>
        <input class="input" id="coupon-code" name="code" required minlength="3" maxlength="20"
          value="${escapeHtml(row.code || '')}" placeholder="WELCOME10" style="text-transform:uppercase" /></div>
      <div class="field"><label for="coupon-type">Type</label>
        <select class="select" id="coupon-type" name="type">
          <option value="percentage"${row.type !== 'flat' ? ' selected' : ''}>Percentage</option>
          <option value="flat"${row.type === 'flat' ? ' selected' : ''}>Flat amount</option>
        </select></div>
      <div class="field"><label for="coupon-value">Discount value</label>
        <input class="input" id="coupon-value" name="value" type="number" min="0.01" step="0.01" required
          value="${Number(row.value || '')}" /></div>
      <div class="field"><label for="coupon-cap">Max discount cap (₹)</label>
        <input class="input" id="coupon-cap" name="maxDiscount" type="number" min="0" step="0.01"
          value="${row.maxDiscount === null || row.maxDiscount === undefined ? '' : Number(row.maxDiscount)}"
          placeholder="No cap" /></div>
      <div class="field"><label for="coupon-min">Minimum order (₹)</label>
        <input class="input" id="coupon-min" name="minOrderValue" type="number" min="0" step="0.01"
          value="${Number(row.minOrderValue || 0)}" /></div>
      <div class="field"><label for="coupon-max-uses">Usage limit</label>
        <input class="input" id="coupon-max-uses" name="maxUses" type="number" min="0" step="1"
          value="${row.maxUses === null || row.maxUses === undefined ? '' : Number(row.maxUses)}"
          placeholder="Unlimited" /></div>
      <div class="field"><label for="coupon-from">Valid from</label>
        <input class="input" id="coupon-from" name="validFrom" type="date" value="${escapeHtml(
          row.validFrom || ''
        )}" /></div>
      <div class="field"><label for="coupon-until">Valid until</label>
        <input class="input" id="coupon-until" name="validUntil" type="date" value="${escapeHtml(
          row.validUntil || ''
        )}" /></div>
      <div class="field" style="grid-column:1/-1"><label>Applicable plans</label>
        <div class="check-grid">${(plans || [])
          .map(
            (plan) => `<label class="check"><input type="checkbox" name="applicablePlans" value="${escapeHtml(
              plan.id
            )}"${selectedPlans.has(plan.id) ? ' checked' : ''} /> ${escapeHtml(plan.name)}</label>`
          )
          .join('') || '<span class="small muted">No plans configured.</span>'}</div>
        <p class="small muted">Leave every box empty to apply the coupon to all plans.</p></div>
      <label class="check" style="grid-column:1/-1"><input type="checkbox" id="coupon-disabled"${
        row.configuredStatus === 'disabled' ? ' checked' : ''
      } /> Disable this coupon</label>
    </form>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn" type="button" id="coupon-save">${isEdit ? 'Save changes' : 'Create coupon'}</button>`,
  });
  wrap.querySelector('#coupon-save')?.addEventListener('click', () => {
    const form = wrap.querySelector('#coupon-form');
    if (!form.reportValidity()) return;
    runAction(wrap.querySelector('#coupon-save'), async () => {
      const data = new FormData(form);
      const payload = {
        code: String(data.get('code') || '').toUpperCase(),
        type: data.get('type'),
        value: Number(data.get('value')),
        maxDiscount: data.get('maxDiscount') === '' ? null : Number(data.get('maxDiscount')),
        minOrderValue: Number(data.get('minOrderValue') || 0),
        maxUses: data.get('maxUses') === '' ? null : Number(data.get('maxUses')),
        validFrom: data.get('validFrom') || '',
        validUntil: data.get('validUntil') || '',
        applicablePlans: data.getAll('applicablePlans'),
        status: wrap.querySelector('#coupon-disabled').checked ? 'disabled' : 'active',
      };
      await api(isEdit ? `/api/super/coupons/${encodeURIComponent(row.id)}` : '/api/super/coupons', {
        method: isEdit ? 'PUT' : 'POST',
        body: JSON.stringify(payload),
      });
      closeOverlay();
      toast(isEdit ? 'Coupon updated.' : 'Coupon created.', 'success');
      invalidate('coupons');
      await refreshCurrent();
    });
  });
}

function couponTableRow(row) {
  const usage = `${number(row.usedCount)} / ${row.maxUses === null ? '∞' : number(row.maxUses)}`;
  const validity = `${row.validFrom ? dateLabel(row.validFrom) : 'always'} → ${
    row.validUntil ? dateLabel(row.validUntil) : 'no end'
  }`;
  const id = escapeHtml(row.id);
  return `<tr>
    <td><strong class="mono">${escapeHtml(row.code)}</strong></td>
    <td>${row.type === 'flat' ? money(row.value) : `${number(row.value)}%`}${
      row.maxDiscount !== null ? `<div class="small muted">cap ${money(row.maxDiscount)}</div>` : ''
    }</td>
    <td class="num">${money(row.minOrderValue)}</td>
    <td class="small">${usage}</td>
    <td class="small">${validity}</td>
    <td class="small">${escapeHtml((row.planNames || []).join(', ') || 'All plans')}</td>
    <td>${statusBadge(row.status)}</td>
    <td class="right nowrap">
      <button class="btn btn-sm btn-ghost" type="button" data-coupon-edit="${id}">Edit</button>
      <button class="btn btn-sm btn-ghost" type="button" data-coupon-toggle="${id}" data-status="${
        row.configuredStatus === 'disabled' ? 'active' : 'disabled'
      }">${row.configuredStatus === 'disabled' ? 'Enable' : 'Disable'}</button>
      <button class="btn btn-sm btn-ghost" type="button" data-coupon-delete="${id}">Delete</button>
    </td>
  </tr>`;
}

async function renderCoupons(params) {
  const query = new URLSearchParams();
  for (const key of ['status', 'q', 'page']) {
    if (params.get(key)) query.set(key, params.get(key));
  }
  const data = await api(`/api/super/coupons?${query.toString()}`);
  const rows = data.coupons || [];
  const stats = data.stats || {};
  const plans = data.plans || [];

  root.innerHTML = `${pageHeader(
    'coupons',
    `<button class="btn btn-sm" type="button" id="coupon-new">New coupon</button>`
  )}
    <div class="grid grid-5 mb-16">
      <div class="card card-pad"><div class="kpi-label">Coupons</div><div class="kpi-value">${number(
        stats.total
      )}</div></div>
      <div class="card card-pad"><div class="kpi-label">Active</div><div class="kpi-value ledger-in">${number(
        stats.active
      )}</div></div>
      <div class="card card-pad"><div class="kpi-label">Scheduled</div><div class="kpi-value">${number(
        stats.scheduled
      )}</div></div>
      <div class="card card-pad"><div class="kpi-label">Expired</div><div class="kpi-value">${number(
        stats.expired
      )}</div></div>
      <div class="card card-pad"><div class="kpi-label">Redemptions</div><div class="kpi-value">${number(
        stats.redemptions
      )}</div></div>
    </div>
    <form id="coupon-filters" class="table-toolbar card" style="padding:12px;margin-bottom:16px">
      <input class="input" type="search" name="q" value="${escapeHtml(
        params.get('q') || ''
      )}" placeholder="Search code or plan" style="max-width:260px" />
      <select class="select" name="status" style="width:auto">
        ${['', 'active', 'scheduled', 'expired', 'disabled']
          .map(
            (status) =>
              `<option value="${status}"${
                (params.get('status') || '') === status ? ' selected' : ''
              }>${status || 'All statuses'}</option>`
          )
          .join('')}
      </select>
      <button class="btn btn-sm" type="submit">Filter</button>
    </form>
    <div class="card">
      <div class="table-wrap"><table class="table compact">
        <thead><tr><th>Code</th><th>Discount</th><th class="right">Min order</th><th>Usage</th><th>Validity</th>
          <th>Plans</th><th>Status</th><th class="right">Actions</th></tr></thead>
        <tbody>${
          rows.length
            ? rows.map(couponTableRow).join('')
            : '<tr class="empty-row"><td colspan="8">No coupons yet. Create one to run a launch offer.</td></tr>'
        }</tbody>
      </table></div>
      ${pagerHtml(data.pagination)}
    </div>`;

  document.getElementById('coupon-new')?.addEventListener('click', () => openCouponEditor(null, plans));
  document.getElementById('coupon-filters')?.addEventListener('submit', (event) => {
    event.preventDefault();
    for (const [key, value] of new FormData(event.currentTarget).entries()) setQueryParam(key, value);
    setQueryParam('page', '1');
  });
  root.querySelectorAll('[data-coupon-edit]').forEach((button) => {
    button.addEventListener('click', () => {
      const row = rows.find((candidate) => candidate.id === button.dataset.couponEdit);
      if (row) openCouponEditor(row, plans);
    });
  });
  root.querySelectorAll('[data-coupon-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      runAction(button, async () => {
        const result = await api(`/api/super/coupons/${encodeURIComponent(button.dataset.couponToggle)}/toggle`, {
          method: 'POST',
          body: JSON.stringify({ status: button.dataset.status }),
        });
        toast(result.message || 'Coupon updated.', 'success');
        invalidate('coupons');
        await refreshCurrent();
      });
    });
  });
  root.querySelectorAll('[data-coupon-delete]').forEach((button) => {
    button.addEventListener('click', async () => {
      const confirmed = await askConfirm({
        title: 'Delete coupon?',
        message: 'Coupons with redemptions are disabled instead of deleted.',
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!confirmed) return;
      runAction(button, async () => {
        const result = await api(`/api/super/coupons/${encodeURIComponent(button.dataset.couponDelete)}`, {
          method: 'DELETE',
        });
        toast(result.message || 'Coupon deleted.', 'success');
        invalidate('coupons');
        await refreshCurrent();
      });
    });
  });
  bindPager(root, data.pagination, (page) => setQueryParam('page', page));
}

async function openAuditLog(id) {
  try {
    const data = await api(`/api/super/audit-logs/${encodeURIComponent(id)}`);
    const log = data.log || {};
    const block = (title, value) =>
      value === null || value === undefined
        ? ''
        : `<h4 class="mt-12 mb-8">${title}</h4><pre class="json-block">${escapeHtml(
            JSON.stringify(value, null, 2)
          )}</pre>`;
    openModal({
      title: log.action || 'Audit entry',
      subtitle: `${log.actor || 'unknown'} · ${log.actorRole || 'role?'} · ${dateTimeLabel(log.at)}`,
      wide: true,
      body: `<dl class="kv mb-16">
          <dt>Target</dt><dd>${escapeHtml(log.targetType || '—')} ${escapeHtml(log.targetId || '')}</dd>
          <dt>IP</dt><dd class="mono">${escapeHtml(log.ip || '—')}</dd>
          <dt>Entry</dt><dd class="mono small">${escapeHtml(log.id || id)}</dd>
        </dl>
        ${block('Metadata', log.metadata)}
        ${block('Before', log.before)}
        ${block('After', log.after)}`,
      footer: '<button class="btn btn-ghost" type="button" data-close>Close</button>',
    });
  } catch (error) {
    reportError(error);
  }
}

async function renderAudit(params) {
  const query = new URLSearchParams();
  for (const key of ['action', 'actor', 'targetType', 'targetId', 'q', 'from', 'to', 'page']) {
    if (params.get(key)) query.set(key, params.get(key));
  }
  const data = await api(`/api/super/audit-logs?${query.toString()}`);
  const rows = data.logs || [];
  const stats = data.stats || {};

  root.innerHTML = `${pageHeader(
    'audit',
    `<a class="btn btn-ghost btn-sm" href="/api/super/audit-logs/export?${query.toString()}" download>Export CSV</a>`
  )}
    <div class="grid grid-3 mb-16">
      <div class="card card-pad"><div class="kpi-label">Entries in range</div><div class="kpi-value">${number(
        stats.total
      )}</div><div class="kpi-sub">Newest first</div></div>
      <div class="card card-pad"><div class="kpi-label">Top actions</div>
        <div class="stack-8 small">${(stats.topActions || [])
          .map(
            (row) =>
              `<div class="receipt-line"><span class="mono">${escapeHtml(row.action)}</span><strong>${number(
                row.count
              )}</strong></div>`
          )
          .join('') || '<span class="muted">No actions yet.</span>'}</div></div>
      <div class="card card-pad"><div class="kpi-label">Top actors</div>
        <div class="stack-8 small">${(stats.topActors || [])
          .map(
            (row) =>
              `<div class="receipt-line"><span>${escapeHtml(row.actor || 'system')}</span><strong>${number(
                row.count
              )}</strong></div>`
          )
          .join('') || '<span class="muted">No actors yet.</span>'}</div></div>
    </div>
    <form id="audit-filters" class="table-toolbar card" style="padding:12px;margin-bottom:16px">
      <input class="input" type="search" name="q" value="${escapeHtml(
        params.get('q') || ''
      )}" placeholder="Search action, actor, metadata" style="max-width:240px" />
      <input class="input" type="text" name="action" value="${escapeHtml(
        params.get('action') || ''
      )}" placeholder="Action prefix" style="max-width:160px" />
      <input class="input" type="text" name="actor" value="${escapeHtml(
        params.get('actor') || ''
      )}" placeholder="Actor email" style="max-width:180px" />
      <input class="input" type="text" name="targetType" value="${escapeHtml(
        params.get('targetType') || ''
      )}" placeholder="Target type" style="max-width:140px" />
      <input class="input" type="date" name="from" value="${escapeHtml(params.get('from') || '')}" style="width:auto" aria-label="From" />
      <input class="input" type="date" name="to" value="${escapeHtml(params.get('to') || '')}" style="width:auto" aria-label="To" />
      <button class="btn btn-sm" type="submit">Filter</button>
    </form>
    <div class="card">
      <div class="table-wrap"><table class="table compact">
        <thead><tr><th>When</th><th>Action</th><th>Actor</th><th>Target</th><th>IP</th><th class="right"></th></tr></thead>
        <tbody>${
          rows.length
            ? rows
                .map(
                  (row) => `<tr>
                    <td class="small">${dateTimeLabel(row.at)}</td>
                    <td><span class="tag">${escapeHtml(row.action || '')}</span></td>
                    <td class="small">${escapeHtml(row.actor || 'system')}<div class="muted">${escapeHtml(
                      row.actorRole || ''
                    )}</div></td>
                    <td class="small">${escapeHtml(row.targetType || '—')}<div class="muted mono">${escapeHtml(
                      row.targetId || ''
                    )}</div></td>
                    <td class="small mono">${escapeHtml(row.ip || '—')}</td>
                    <td class="right"><button class="btn btn-sm btn-ghost" type="button" data-audit="${
                      row.id
                    }">Inspect</button></td>
                  </tr>`
                )
                .join('')
            : '<tr class="empty-row"><td colspan="6">No audit entries match these filters.</td></tr>'
        }</tbody>
      </table></div>
      ${pagerHtml(data.pagination)}
    </div>`;

  document.getElementById('audit-filters')?.addEventListener('submit', (event) => {
    event.preventDefault();
    for (const [key, value] of new FormData(event.currentTarget).entries()) setQueryParam(key, value);
    setQueryParam('page', '1');
  });
  root.querySelectorAll('[data-audit]').forEach((button) => {
    button.addEventListener('click', () => openAuditLog(button.dataset.audit));
  });
  bindPager(root, data.pagination, (page) => setQueryParam('page', page));
}

/* ------------------------------ phase 4: gateways ------------------------ */

function phase4TestLine(test) {
  if (!test) return '<span class="small muted">Never tested</span>';
  return `<span class="badge ${test.success ? 'green' : 'red'}">${test.success ? 'Passed' : 'Failed'}</span>
    <span class="small muted"> ${escapeHtml(test.message || '')} · ${timeAgo(test.at)}</span>`;
}

function gatewayCard(gateway) {
  return `<article class="card card-pad stack-8">
    <div class="flex flex-wrap" style="gap:6px;align-items:center">
      <h3 style="margin:0">${escapeHtml(gateway.name)}</h3>
      ${gateway.active ? '<span class="badge green">Active</span>' : ''}
      ${gateway.enabled ? '<span class="badge blue">Enabled</span>' : '<span class="badge dark">Disabled</span>'}
      <span class="badge ${gateway.configured ? 'green' : 'gold'}">${gateway.configured ? 'Configured' : 'Keys missing'}</span>
      <span class="badge ${gateway.environment === 'live' ? 'pink' : 'dark'}">${escapeHtml(gateway.environment)}</span>
    </div>
    <p class="small muted" style="margin:0">${escapeHtml(gateway.description)}</p>
    <div class="small muted">Priority ${gateway.priority}${gateway.missing.length ? ` · Missing: ${escapeHtml(gateway.missing.join(', '))}` : ''}</div>
    <div>${phase4TestLine(gateway.lastTest)}</div>
    <div class="flex flex-wrap" style="gap:6px">
      <button class="btn btn-sm btn-ghost" type="button" data-gateway-edit="${escapeHtml(gateway.id)}">Configure</button>
      <button class="btn btn-sm" type="button" data-gateway-test="${escapeHtml(gateway.id)}">Test connection</button>
      <a class="btn btn-sm btn-link" href="${escapeHtml(gateway.docs)}" target="_blank" rel="noopener">Docs ↗</a>
    </div>
  </article>`;
}

function openGatewayEditor(gateway) {
  const fields = (gateway.fields || [])
    .map(
      (field) => `<div class="field"><label for="gw-${escapeHtml(field.key)}">${escapeHtml(field.label)}</label>
        <input class="input" id="gw-${escapeHtml(field.key)}" name="${escapeHtml(field.key)}" type="password" autocomplete="new-password"
          placeholder="${gateway.credentialState[field.key] ? 'Saved — leave blank to keep' : 'Not set'}" />
        <span class="hint">${gateway.required.includes(field.key) ? 'Required' : 'Optional'} · stored server-side</span></div>`
    )
    .join('');
  const wrap = openModal({
    title: `Configure ${gateway.name}`,
    subtitle: gateway.description,
    wide: true,
    body: `<form id="gateway-form" class="stack-12">
      <div class="inline-3">
        <div class="field"><label for="gw-enabled">Availability</label>
          <label class="check"><input type="checkbox" id="gw-enabled" name="enabled" ${gateway.enabled ? 'checked' : ''} /> Enabled for routing</label>
        </div>
        <div class="field"><label for="gw-priority">Priority</label>
          <input class="input" id="gw-priority" name="priority" type="number" min="1" max="99" value="${gateway.priority}" /></div>
        <div class="field"><label for="gw-environment">Environment</label>
          <select class="select" id="gw-environment" name="environment">
            <option value="test" ${gateway.environment === 'test' ? 'selected' : ''}>Test / sandbox</option>
            <option value="live" ${gateway.environment === 'live' ? 'selected' : ''}>Live</option>
          </select></div>
      </div>
      ${fields}
      <div class="alert blue">Secrets are never returned to the browser. Leave a saved field blank to keep its current value.</div>
    </form>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn btn-primary" type="button" id="gateway-save">Save gateway</button>`,
  });
  wrap.querySelector('#gateway-save')?.addEventListener('click', () => {
    const form = wrap.querySelector('#gateway-form');
    runAction(wrap.querySelector('#gateway-save'), async () => {
      const credentials = {};
      for (const field of gateway.fields || []) {
        const value = fieldValue(form, field.key);
        if (value) credentials[field.key] = value;
      }
      await api(`/api/super/gateways/${encodeURIComponent(gateway.id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          enabled: fieldChecked(form, 'enabled'),
          priority: fieldNumber(form, 'priority', gateway.priority),
          environment: fieldValue(form, 'environment'),
          credentials,
        }),
      });
      closeOverlay();
      toast(`${gateway.name} saved.`, 'success');
      await refreshCurrent();
    });
  });
}

async function renderGateways() {
  const data = await api('/api/super/gateways');
  const gateways = data.gateways || [];
  const active = gateways.find((gateway) => gateway.id === data.activeGatewayId);
  const enabled = gateways.filter((gateway) => gateway.enabled);
  const configured = gateways.filter((gateway) => gateway.configured);

  root.innerHTML = `${pageHeader('gateways')}
    <div class="grid grid-4 mb-16">
      <div class="card kpi"><div class="kpi-label">Routing through</div><div class="kpi-value" style="font-size:1.15rem">${escapeHtml(active ? active.name : 'No gateway')}</div><div class="kpi-sub">${data.routing.mode === 'manual' ? `Manual until ${dateTimeLabel(data.routing.expiresAt)}` : 'Automatic priority'}</div><span class="kpi-icon">💠</span></div>
      <div class="card kpi teal"><div class="kpi-label">Enabled</div><div class="kpi-value">${number(enabled.length)}</div><div class="kpi-sub">of ${number(gateways.length)} gateways</div><span class="kpi-icon">✅</span></div>
      <div class="card kpi gold"><div class="kpi-label">Configured</div><div class="kpi-value">${number(configured.length)}</div><div class="kpi-sub">Required keys present</div><span class="kpi-icon">🔑</span></div>
      <div class="card kpi violet"><div class="kpi-label">Mode</div><div class="kpi-value" style="font-size:1.15rem">${escapeHtml(data.routing.mode)}</div><div class="kpi-sub">Updated ${timeAgo(data.updatedAt)}</div><span class="kpi-icon">🔁</span></div>
    </div>
    <div class="card mb-16">
      <div class="card-body">
        <form id="gateway-routing" class="stack-12">
          <div class="inline-3">
            <div class="field"><label for="routing-mode">Routing mode</label>
              <select class="select" id="routing-mode" name="mode">
                <option value="auto" ${data.routing.mode === 'auto' ? 'selected' : ''}>Auto — first enabled by priority</option>
                <option value="manual" ${data.routing.mode === 'manual' ? 'selected' : ''}>Manual — force a gateway</option>
              </select></div>
            <div class="field"><label for="routing-gateway">Force gateway</label>
              <select class="select" id="routing-gateway" name="gatewayId">
                <option value="">—</option>
                ${enabled.map((gateway) => `<option value="${escapeHtml(gateway.id)}" ${data.routing.gatewayId === gateway.id ? 'selected' : ''}>${escapeHtml(gateway.name)}</option>`).join('')}
              </select></div>
            <div class="field"><label for="routing-hours">Manual window (hours)</label>
              <input class="input" id="routing-hours" name="hours" type="number" min="1" max="72" value="${data.routing.hours || 24}" /></div>
          </div>
          <div class="field"><label for="routing-reason">Reason (audited)</label>
            <input class="input" id="routing-reason" name="reason" maxlength="240" value="${escapeHtml(data.routing.reason || '')}" placeholder="e.g. Cashfree incident, temporary Razorpay failover" /></div>
          <div class="flex" style="justify-content:flex-end"><button class="btn btn-primary btn-sm" type="submit">Save routing</button></div>
        </form>
      </div>
    </div>
    <div class="grid grid-2">${gateways.map(gatewayCard).join('')}</div>`;

  document.getElementById('gateway-routing')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await api('/api/super/gateways/routing', {
        method: 'PUT',
        body: JSON.stringify({
          mode: fieldValue(form, 'mode'),
          gatewayId: fieldValue(form, 'gatewayId'),
          hours: fieldNumber(form, 'hours', 24),
          reason: fieldValue(form, 'reason'),
        }),
      });
      toast('Payment routing updated.', 'success');
      await refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });
  root.querySelectorAll('[data-gateway-edit]').forEach((button) => {
    const gateway = gateways.find((row) => row.id === button.dataset.gatewayEdit);
    button.addEventListener('click', () => gateway && openGatewayEditor(gateway));
  });
  root.querySelectorAll('[data-gateway-test]').forEach((button) => {
    button.addEventListener('click', () =>
      runAction(button, async () => {
        const result = await api(`/api/super/gateways/${encodeURIComponent(button.dataset.gatewayTest)}/test`, {
          method: 'POST',
          body: '{}',
        });
        toast(result.result.message, result.result.success ? 'success' : 'error', 5200);
        await refreshCurrent();
      })
    );
  });
}


/* ------------------------------ phase 4: shipping ------------------------ */

async function renderShipping() {
  const data = await api('/api/super/shipping');
  const settings = data.settings || {};
  const providers = data.providers || [];
  const active = providers.find((provider) => provider.id === data.activeProviderId);
  const origin = settings.origin || {};
  const zones = Array.isArray(settings.zones) ? settings.zones : [];
  const input = (label, name, value, attrs = '') =>
    `<label class="field"><span>${escapeHtml(label)}</span><input class="input" name="${name}" ${attrs} value="${escapeHtml(
      value
    )}" /></label>`;
  const modeLabel =
    { flat: 'Flat rate table', free: 'Free shipping', live: 'Carrier live rates' }[settings.mode] ||
    settings.mode;
  const kpis = `<div class="grid grid-4 mb-16">
    <div class="card kpi blue"><div class="kpi-label">Rate source</div><div class="kpi-value" style="font-size:1.15rem">${escapeHtml(
      modeLabel
    )}</div><div class="kpi-sub">${settings.enabled ? 'Collecting shipping at checkout' : 'Shipping is turned off'}</div><span class="kpi-icon">🚚</span></div>
    <div class="card kpi teal"><div class="kpi-label">Active provider</div><div class="kpi-value" style="font-size:1.15rem">${escapeHtml(
      active ? active.name : 'Manual flat rate'
    )}</div><div class="kpi-sub">${active && active.configured ? 'Credentials saved' : 'No carrier credentials yet'}</div><span class="kpi-icon">🏷</span></div>
    <div class="card kpi violet"><div class="kpi-label">Default fee</div><div class="kpi-value">${money(
      settings.defaultFee
    )}</div><div class="kpi-sub">Free above ${money(settings.freeAbove || 0)}</div><span class="kpi-icon">₹</span></div>
    <div class="card kpi gold"><div class="kpi-label">Pickup</div><div class="kpi-value" style="font-size:1.05rem">${escapeHtml(
      origin.city || 'Not set'
    )}</div><div class="kpi-sub">${escapeHtml(origin.pincode || 'Add a pickup PIN')}</div><span class="kpi-icon">📦</span></div>
  </div>`;
  const zonesHtml = zones
    .map(
      (zone) => `<div data-zone-row style="display:grid;grid-template-columns:1.1fr 1fr 1fr .7fr .8fr 1fr auto;gap:8px;align-items:end">
        <label class="field"><span>Name</span><input class="input" data-zone="name" value="${escapeHtml(zone.name || '')}" /></label>
        <label class="field"><span>Countries</span><input class="input" data-zone="countries" value="${escapeHtml(
          (zone.countries || []).join(', ')
        )}" placeholder="IN, AE" /></label>
        <label class="field"><span>PIN prefixes</span><input class="input" data-zone="pincodes" value="${escapeHtml(
          (zone.pincodes || []).join(', ')
        )}" placeholder="56, 40" /></label>
        <label class="field"><span>Fee ₹</span><input class="input" data-zone="fee" type="number" min="0" step="0.01" value="${Number(
          zone.fee || 0
        )}" /></label>
        <label class="field"><span>Free above ₹</span><input class="input" data-zone="freeAbove" type="number" min="0" step="0.01" value="${Number(
          zone.freeAbove || 0
        )}" /></label>
        <label class="field"><span>ETA</span><input class="input" data-zone="eta" value="${escapeHtml(
          zone.eta || ''
        )}" placeholder="3-5 days" /></label>
        <button class="btn btn-xs btn-ghost" type="button" data-remove-zone>Remove</button>
      </div>`
    )
    .join('');
  const settingsForm = `<div class="card mb-16">
    <div class="card-head"><div><h3>Master shipping settings</h3><p>These values power the manual rate table and the fallback when a live carrier quote fails.</p></div></div>
    <form id="shipping-global-form" class="stack-12">
      <div class="grid grid-3">
        <label class="field"><span>Shipping at checkout</span><select class="select" name="enabled">
          <option value="true" ${settings.enabled ? 'selected' : ''}>On</option>
          <option value="false" ${settings.enabled ? '' : 'selected'}>Off</option></select></label>
        <label class="field"><span>Rate source</span><select class="select" name="mode">${(data.modes || [])
          .map(
            (mode) =>
              `<option value="${mode}" ${settings.mode === mode ? 'selected' : ''}>${
                { flat: 'Flat rate table', free: 'Free shipping', live: 'Carrier live rates' }[mode] || mode
              }</option>`
          )
          .join('')}</select></label>
        <label class="field"><span>Active provider</span><select class="select" name="activeProviderId">${providers
          .filter((provider) => provider.enabled)
          .map(
            (provider) =>
              `<option value="${escapeHtml(provider.id)}" ${
                data.activeProviderId === provider.id ? 'selected' : ''
              }>${escapeHtml(provider.name)}</option>`
          )
          .join('')}</select></label>
      </div>
      <div class="grid grid-4">
        ${input('Default fee (₹)', 'defaultFee', Number(settings.defaultFee || 0), 'type="number" min="0" step="0.01"')}
        ${input('Free above (₹)', 'freeAbove', Number(settings.freeAbove || 0), 'type="number" min="0" step="0.01"')}
        ${input('Handling fee (₹)', 'handlingFee', Number(settings.handlingFee || 0), 'type="number" min="0" step="0.01"')}
        ${input('Currency', 'currency', settings.currency || 'INR', 'maxlength="3"')}
      </div>
      <div class="grid grid-4">
        ${input('Pickup contact', 'originName', origin.name || '')}
        ${input('Pickup address', 'originLine1', origin.line1 || '')}
        ${input('City', 'originCity', origin.city || '')}
        ${input('State', 'originState', origin.state || '')}
      </div>
      <div class="grid grid-4">
        ${input('PIN code', 'originPincode', origin.pincode || '', 'maxlength="6"')}
        ${input('Country', 'originCountry', origin.country || 'IN', 'maxlength="2"')}
        ${input('Phone', 'originPhone', origin.phone || '')}
        ${input('Email', 'originEmail', origin.email || '', 'type="email"')}
      </div>
      <div>
        <div class="flex justify-between items-center gap-8 mb-8">
          <div><strong>Rate zones</strong><p class="small muted">First matching country / PIN prefix wins. Empty values use the default fee.</p></div>
          <button class="btn btn-ghost btn-sm" type="button" id="shipping-add-zone">+ Add zone</button>
        </div>
        <div id="shipping-zones" class="stack-8">${zonesHtml}</div>
      </div>
      <div class="flex justify-end"><button class="btn btn-primary" type="submit" id="shipping-save">Save shipping settings</button></div>
    </form>
  </div>`;
  const providerCards = `<div class="card mb-16">
    <div class="card-head"><div><h3>Carrier providers</h3><p>Enable the accounts you have, set priority, then switch the rate source to live. Live quote failures fall back to the rate table.</p></div></div>
    <div class="grid grid-2">${providers
      .map(
        (provider) => `<div class="card card-pad">
          <div class="flex justify-between items-start gap-8">
            <div><h3 style="margin:0">${escapeHtml(provider.name)}</h3>
              <p class="small muted" style="margin:6px 0">${escapeHtml(provider.description)}</p></div>
            <div class="actions">${provider.active ? '<span class="badge green">active</span>' : ''}
              <span class="badge ${provider.configured ? 'green' : 'red'}">${provider.configured ? 'configured' : 'needs keys'}</span>
              <span class="badge ${provider.enabled ? 'green' : ''}">${provider.enabled ? 'enabled' : 'off'}</span></div>
          </div>
          <dl class="kv mt-12">
            <dt>Priority</dt><dd>${number(provider.priority)}</dd>
            <dt>Credentials</dt><dd>${(provider.fields || [])
              .map(
                (field) =>
                  `<span class="badge ${provider.credentialState?.[field.key] ? 'green' : 'red'}">${escapeHtml(
                    field.label
                  )}</span>`
              )
              .join(' ') || 'Not required'}</dd>
            <dt>Last test</dt><dd>${
              provider.lastTest
                ? `${provider.lastTest.success ? '✅' : '❌'} ${escapeHtml(provider.lastTest.message || '')}<div class="sub-cell">${dateTimeLabel(
                    provider.lastTest.at
                  )}</div>`
                : 'Never tested'
            }</dd>
          </dl>
          <div class="actions mt-12">
            <button class="btn btn-sm btn-soft" type="button" data-shipping-edit="${escapeHtml(
              provider.id
            )}">Edit</button>
            <button class="btn btn-sm btn-ghost" type="button" data-shipping-test="${escapeHtml(
              provider.id
            )}">Test</button>
            <button class="btn btn-sm btn-ghost" type="button" data-shipping-toggle="${escapeHtml(
              provider.id
            )}" data-enabled="${provider.enabled ? 'false' : 'true'}">${
              provider.enabled ? 'Disable' : 'Enable'
            }</button>
          </div>
        </div>`
      )
      .join('')}</div>
  </div>`;
  const quoteTester = `<div class="card">
    <div class="card-head"><div><h3>Quote tester</h3><p>Runs the exact calculation checkout uses, including live carrier fallback.</p></div></div>
    <form id="shipping-quote-test" class="table-toolbar">
      <input class="input" name="subtotal" type="number" min="0" value="1000" placeholder="Subtotal" style="width:auto" />
      <input class="input" name="pincode" maxlength="6" value="${escapeHtml(origin.pincode || '560001')}" placeholder="Delivery PIN" style="width:auto" />
      <input class="input" name="weightGrams" type="number" min="1" value="500" placeholder="Weight (g)" style="width:auto" />
      <select class="select" name="deliveryType" style="width:auto"><option value="invitee">Invitee / order placer</option><option value="host">Host premises</option></select>
      <button class="btn btn-sm" type="submit">Run quote</button>
    </form>
    <div class="small" id="shipping-quote-result" style="margin-top:12px"></div>
  </div>`;
  root.innerHTML = `${pageHeader(
    'shipping',
    `<button class="btn btn-ghost btn-sm" type="button" id="shipping-refresh">↻ Refresh</button>`
  )}${kpis}${settingsForm}${providerCards}${quoteTester}`;
  const zoneRowHtml = (zone = {}) => `<div data-zone-row style="display:grid;grid-template-columns:1.1fr 1fr 1fr .7fr .8fr 1fr auto;gap:8px;align-items:end">
    <label class="field"><span>Name</span><input class="input" data-zone="name" value="${escapeHtml(zone.name || '')}" /></label>
    <label class="field"><span>Countries</span><input class="input" data-zone="countries" value="${escapeHtml(
      (zone.countries || []).join(', ')
    )}" placeholder="IN, AE" /></label>
    <label class="field"><span>PIN prefixes</span><input class="input" data-zone="pincodes" value="${escapeHtml(
      (zone.pincodes || []).join(', ')
    )}" placeholder="56, 40" /></label>
    <label class="field"><span>Fee ₹</span><input class="input" data-zone="fee" type="number" min="0" step="0.01" value="0" /></label>
    <label class="field"><span>Free above ₹</span><input class="input" data-zone="freeAbove" type="number" min="0" step="0.01" value="0" /></label>
    <label class="field"><span>ETA</span><input class="input" data-zone="eta" placeholder="3-5 days" /></label>
    <button class="btn btn-xs btn-ghost" type="button" data-remove-zone>Remove</button>
  </div>`;
  root.querySelector('#shipping-refresh')?.addEventListener('click', refreshCurrent);
  root.querySelector('#shipping-add-zone')?.addEventListener('click', () => {
    root.querySelector('#shipping-zones')?.insertAdjacentHTML('beforeend', zoneRowHtml());
  });
  root.querySelector('#shipping-zones')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-remove-zone]');
    if (button) button.closest('[data-zone-row]')?.remove();
  });
  root.querySelector('#shipping-global-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    runAction(root.querySelector('#shipping-save'), async () => {
      const values = new FormData(form);
      const zones = [...root.querySelectorAll('#shipping-zones [data-zone-row]')].map((row) => {
        const zoneValue = (key) => row.querySelector(`[data-zone="${key}"]`)?.value || '';
        return {
          name: zoneValue('name'),
          countries: zoneValue('countries')
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean),
          pincodes: zoneValue('pincodes')
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean),
          fee: Number(zoneValue('fee')) || 0,
          freeAbove: Number(zoneValue('freeAbove')) || 0,
          eta: zoneValue('eta'),
        };
      });
      const body = {
        enabled: values.get('enabled') === 'true',
        mode: values.get('mode'),
        activeProviderId: values.get('activeProviderId'),
        defaultFee: Number(values.get('defaultFee')) || 0,
        freeAbove: Number(values.get('freeAbove')) || 0,
        handlingFee: Number(values.get('handlingFee')) || 0,
        currency: values.get('currency'),
        origin: {
          name: values.get('originName'),
          line1: values.get('originLine1'),
          city: values.get('originCity'),
          state: values.get('originState'),
          pincode: values.get('originPincode'),
          country: values.get('originCountry'),
          phone: values.get('originPhone'),
          email: values.get('originEmail'),
        },
        zones,
      };
      await api('/api/super/shipping', { method: 'PUT', body: JSON.stringify(body) });
      toast('Shipping settings saved.', 'success');
      await refreshCurrent();
    });
  });
  root.querySelectorAll('[data-shipping-edit]').forEach((button) => {
    button.addEventListener('click', () => {
      const provider = providers.find((row) => row.id === button.dataset.shippingEdit);
      if (provider) openShippingProviderEditor(provider, refreshCurrent);
    });
  });
  root.querySelectorAll('[data-shipping-test]').forEach((button) => {
    button.addEventListener('click', () =>
      runAction(button, async () => {
        const result = await api(
          `/api/super/shipping/providers/${encodeURIComponent(button.dataset.shippingTest)}/test`,
          { method: 'POST', body: '{}' }
        );
        toast(result.result?.message || 'Provider tested.', result.result?.success ? 'success' : 'error');
        await refreshCurrent();
      })
    );
  });
  root.querySelectorAll('[data-shipping-toggle]').forEach((button) => {
    button.addEventListener('click', () =>
      runAction(button, async () => {
        await api(`/api/super/shipping/providers/${encodeURIComponent(button.dataset.shippingToggle)}`, {
          method: 'PUT',
          body: JSON.stringify({ enabled: button.dataset.enabled === 'true' }),
        });
        toast('Provider updated.', 'success');
        await refreshCurrent();
      })
    );
  });
  root.querySelector('#shipping-quote-test')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    runAction(form.querySelector('button[type="submit"]'), async () => {
      const values = new FormData(form);
      const result = await api('/api/super/shipping/quote-test', {
        method: 'POST',
        body: JSON.stringify({
          subtotal: Number(values.get('subtotal')) || 0,
          pincode: values.get('pincode'),
          weightGrams: Number(values.get('weightGrams')) || 500,
          deliveryType: values.get('deliveryType'),
        }),
      });
      const quote = result.quote || {};
      root.querySelector('#shipping-quote-result').innerHTML = `<div class="alert ${
        quote.source === 'live' ? 'green' : quote.source === 'fallback' ? 'gold' : 'blue'
      }">
        <strong>${money(quote.fee)} shipping</strong> via ${escapeHtml(quote.providerName || 'manual')}
        · source: ${escapeHtml(quote.source || 'flat')}
        ${quote.eta ? ` · ETA ${escapeHtml(quote.eta)}` : ''}
        ${quote.reason ? `<div class="small" style="margin-top:6px">${escapeHtml(quote.reason)}</div>` : ''}
      </div>`;
    });
  });
}

function openShippingProviderEditor(provider, onSaved) {
  const credentialFields = (provider.fields || [])
    .map(
      (field) =>
        `<label class="field"><span>${escapeHtml(field.label)}</span>
          <input class="input" data-credential="${escapeHtml(field.key)}" ${
          field.secret ? 'type="password" autocomplete="new-password"' : ''
        } value="${escapeHtml(provider.credentials?.[field.key] || '')}" placeholder="${
          provider.credentialState?.[field.key] ? 'Saved — leave blank to keep' : 'Not saved'
        }" /></label>`
    )
    .join('');
  const settingFields = (provider.settings || [])
    .map(
      (field) =>
        `<label class="field"><span>${escapeHtml(field.label)}</span>
          <input class="input" data-setting="${escapeHtml(field.key)}" value="${escapeHtml(
          provider.settingsState?.[field.key] || ''
        )}" /></label>`
    )
    .join('');
  const wrap = openModal({
    title: provider.name,
    subtitle: 'Carrier credentials and account settings',
    body: `<div class="field"><label for="shipping-provider-enabled">Provider enabled</label>
        <select class="select" id="shipping-provider-enabled"><option value="true" ${
          provider.enabled ? 'selected' : ''
        }>Enabled</option><option value="false" ${provider.enabled ? '' : 'selected'}>Disabled</option></select></div>
      <div class="field mt-12"><label for="shipping-provider-priority">Priority (1 runs first)</label>
        <input class="input" id="shipping-provider-priority" type="number" min="1" max="99" value="${number(
          provider.priority
        )}" /></div>
      ${credentialFields}
      ${settingFields}
      <div class="alert blue mt-16">Secrets are masked after saving. Leave a credential field blank to keep the current value.</div>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn btn-primary" type="button" id="shipping-provider-save">Save provider</button>`,
  });
  wrap.querySelector('#shipping-provider-save')?.addEventListener('click', (event) =>
    runAction(event.currentTarget, async () => {
      const credentials = {};
      wrap.querySelectorAll('[data-credential]').forEach((input) => {
        credentials[input.dataset.credential] = input.value;
      });
      const settings = {};
      wrap.querySelectorAll('[data-setting]').forEach((input) => {
        settings[input.dataset.setting] = input.value;
      });
      await api(`/api/super/shipping/providers/${encodeURIComponent(provider.id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          enabled: wrap.querySelector('#shipping-provider-enabled').value === 'true',
          priority: Number(wrap.querySelector('#shipping-provider-priority').value) || provider.priority,
          credentials,
          settings,
        }),
      });
      closeOverlay();
      toast(`${provider.name} saved.`, 'success');
      if (onSaved) await onSaved();
    })
  );
}


/* --------------------------- product media storage ------------------------ */

async function renderProductStorage() {
  const data = await api('/api/super/product-storage');
  const storage = data.storage || {};
  const provider = storage.provider || 'local';
  const providerInfo = (storage.providers || []).find((row) => row.id === provider) || {};
  const providerCards = (storage.providers || [])
    .map(
      (row) => `<article class="card card-pad stack-8" data-storage-option="${escapeHtml(row.id)}">
        <div class="flex flex-wrap" style="gap:6px;align-items:center">
          <h3 style="margin:0">${escapeHtml(row.label)}</h3>
          ${row.id === provider ? '<span class="badge green">In use</span>' : ''}
          <span class="badge ${row.configured ? 'green' : 'gold'}">${row.configured ? 'Ready' : 'Needs details'}</span>
        </div>
        <p class="small muted" style="margin:0">${escapeHtml(row.description)}</p>
      </article>`
    )
    .join('');
  root.innerHTML =
    pageHeader(
      'product-storage',
      `<span class="badge ${storage.enabled ? 'green' : 'red'}">${storage.enabled ? 'Uploads enabled' : 'Uploads paused'}</span>`
    ) +
    `<div class="alert ${storage.enabled ? 'blue' : 'gold'}">
      <strong>${escapeHtml(providerInfo.label || 'Local disk')}</strong> is used for every new vendor photo.
      Existing photos keep working wherever they were originally stored.
      ${storage.updatedAt ? `<span class="small"> Last changed ${escapeHtml(dateTimeLabel(storage.updatedAt))}${storage.updatedBy ? ` by ${escapeHtml(storage.updatedBy)}` : ''}.</span>` : ''}
    </div>
    <div class="grid grid-2 gap-8">${providerCards}</div>
    <form id="storage-form" class="card card-pad stack-12 mt-16">
      <div class="card-head"><div><h3>Destination &amp; credentials</h3><p>Choose one destination. Credentials are encrypted and never shown again after saving.</p></div></div>
      <div class="grid grid-2">
        <div class="field"><label for="storage-provider">Photo destination</label>
          <select class="select" id="storage-provider">
            ${(storage.providers || [])
              .map(
                (row) =>
                  `<option value="${escapeHtml(row.id)}" ${row.id === provider ? 'selected' : ''}>${escapeHtml(
                    row.label
                  )}</option>`
              )
              .join('')}
          </select>
        </div>
        <div class="field"><label for="storage-enabled">Vendor uploads</label>
          <select class="select" id="storage-enabled">
            <option value="true" ${storage.enabled ? 'selected' : ''}>Enabled</option>
            <option value="false" ${!storage.enabled ? 'selected' : ''}>Paused</option>
          </select>
        </div>
      </div>
      <div class="storage-panel" data-storage-panel="local" ${provider !== 'local' ? 'hidden' : ''}>
        <div class="field"><label for="storage-local-dir">Local directory</label>
          <input class="input" id="storage-local-dir" value="${escapeHtml(storage.local?.directory || '')}" />
          <p class="small muted">Use an absolute path or a path relative to the app root. The server must be able to write here.</p>
        </div>
      </div>
      <div class="storage-panel" data-storage-panel="gdrive" ${provider !== 'gdrive' ? 'hidden' : ''}>
        <div class="grid grid-2">
          <div class="field"><label for="storage-gdrive-folder">Drive folder link or id</label>
            <input class="input" id="storage-gdrive-folder" value="${escapeHtml(storage.gdrive?.folderId || '')}" placeholder="https://drive.google.com/drive/folders/…" />
          </div>
          <div class="field"><label for="storage-gdrive-subject">Impersonate user (optional)</label>
            <input class="input" id="storage-gdrive-subject" value="${escapeHtml(storage.gdrive?.subject || '')}" placeholder="photos@your-workspace.com" />
          </div>
        </div>
        <div class="field mt-12"><label for="storage-gdrive-key">Service-account JSON key</label>
          <textarea class="textarea" id="storage-gdrive-key" rows="4" placeholder="${storage.gdrive?.hasServiceAccount ? `Saved ${escapeHtml(storage.gdrive.serviceAccountMasked || '••••')} - leave blank to keep` : 'Paste the full service-account JSON'}"></textarea>
          <p class="small muted">Share the folder with the service-account email as Editor. Files are made link-readable so the storefront can display them.</p>
        </div>
      </div>
      <div class="storage-panel" data-storage-panel="ftp" ${provider !== 'ftp' ? 'hidden' : ''}>
        <div class="grid grid-3">
          <div class="field"><label for="storage-ftp-host">FTP host</label><input class="input" id="storage-ftp-host" value="${escapeHtml(storage.ftp?.host || '')}" /></div>
          <div class="field"><label for="storage-ftp-port">Port</label><input class="input" id="storage-ftp-port" type="number" min="1" max="65535" value="${Number(storage.ftp?.port) || 21}" /></div>
          <div class="field"><label for="storage-ftp-secure">TLS</label><select class="select" id="storage-ftp-secure"><option value="false" ${!storage.ftp?.secure ? 'selected' : ''}>Plain FTP</option><option value="true" ${storage.ftp?.secure ? 'selected' : ''}>FTPS (recommended)</option></select></div>
        </div>
        <div class="grid grid-2 mt-12">
          <div class="field"><label for="storage-ftp-user">Username</label><input class="input" id="storage-ftp-user" value="${escapeHtml(storage.ftp?.user || '')}" /></div>
          <div class="field"><label for="storage-ftp-password">Password</label><input class="input" id="storage-ftp-password" type="password" autocomplete="new-password" placeholder="${storage.ftp?.hasPassword ? 'Saved - leave blank to keep' : 'Password'}" /></div>
        </div>
        <div class="grid grid-2 mt-12">
          <div class="field"><label for="storage-ftp-dir">Remote directory</label><input class="input" id="storage-ftp-dir" value="${escapeHtml(storage.ftp?.remoteDir || '')}" placeholder="marketplace/products" /></div>
          <div class="field"><label for="storage-ftp-public">Public HTTPS base URL</label><input class="input" id="storage-ftp-public" value="${escapeHtml(storage.ftp?.publicBaseUrl || '')}" placeholder="https://cdn.example.com" /></div>
        </div>
      </div>
      <div class="storage-panel" data-storage-panel="remote" ${provider !== 'remote' ? 'hidden' : ''}>
        <div class="field"><label for="storage-remote-url">Upload endpoint (HTTPS)</label><input class="input" id="storage-remote-url" value="${escapeHtml(storage.remote?.uploadUrl || '')}" placeholder="https://media.example.com/upload" /></div>
        <div class="grid grid-2 mt-12">
          <div class="field"><label for="storage-remote-public">Public HTTPS base URL</label><input class="input" id="storage-remote-public" value="${escapeHtml(storage.remote?.publicBaseUrl || '')}" placeholder="https://cdn.example.com/products" /></div>
          <div class="field"><label for="storage-remote-method">Method</label><select class="select" id="storage-remote-method"><option value="PUT" ${storage.remote?.method !== 'POST' ? 'selected' : ''}>PUT</option><option value="POST" ${storage.remote?.method === 'POST' ? 'selected' : ''}>POST</option></select></div>
        </div>
        <div class="grid grid-2 mt-12">
          <div class="field"><label for="storage-remote-header">Auth header</label><input class="input" id="storage-remote-header" value="${escapeHtml(storage.remote?.authHeader || 'Authorization')}" /></div>
          <div class="field"><label for="storage-remote-token">Auth token</label><input class="input" id="storage-remote-token" type="password" autocomplete="new-password" placeholder="${storage.remote?.hasToken ? 'Saved - leave blank to keep' : 'Optional bearer token'}" /></div>
        </div>
        <p class="small muted mt-12">The endpoint receives the raw image with a <code>x-filename</code> header. Return <code>{"url":"https://…"}</code> or set a public base URL, and include <code>{filename}</code> in the endpoint if your service needs it.</p>
      </div>
      <div class="flex flex-wrap gap-8">
        <button class="btn btn-primary" type="submit" id="storage-save">Save destination</button>
        <button class="btn btn-soft" type="button" id="storage-test">Test connection</button>
        <span class="small muted" id="storage-test-result" role="status"></span>
      </div>
    </form>`;

  const form = root.querySelector('#storage-form');
  const providerSelect = root.querySelector('#storage-provider');
  const syncPanels = () => {
    root.querySelectorAll('[data-storage-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.storagePanel !== providerSelect.value;
    });
  };
  providerSelect?.addEventListener('change', syncPanels);
  syncPanels();

  const collect = () => ({
    provider: providerSelect?.value || 'local',
    enabled: root.querySelector('#storage-enabled')?.value === 'true',
    local: { directory: root.querySelector('#storage-local-dir')?.value || '' },
    gdrive: {
      folderId: root.querySelector('#storage-gdrive-folder')?.value || '',
      subject: root.querySelector('#storage-gdrive-subject')?.value || '',
      serviceAccountJson: root.querySelector('#storage-gdrive-key')?.value || '',
    },
    ftp: {
      host: root.querySelector('#storage-ftp-host')?.value || '',
      port: root.querySelector('#storage-ftp-port')?.value || 21,
      secure: root.querySelector('#storage-ftp-secure')?.value === 'true',
      user: root.querySelector('#storage-ftp-user')?.value || '',
      password: root.querySelector('#storage-ftp-password')?.value || '',
      remoteDir: root.querySelector('#storage-ftp-dir')?.value || '',
      publicBaseUrl: root.querySelector('#storage-ftp-public')?.value || '',
    },
    remote: {
      uploadUrl: root.querySelector('#storage-remote-url')?.value || '',
      publicBaseUrl: root.querySelector('#storage-remote-public')?.value || '',
      method: root.querySelector('#storage-remote-method')?.value || 'PUT',
      authHeader: root.querySelector('#storage-remote-header')?.value || 'Authorization',
      authToken: root.querySelector('#storage-remote-token')?.value || '',
    },
  });

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    runAction(root.querySelector('#storage-save'), async () => {
      const result = await api('/api/super/product-storage', {
        method: 'PUT',
        body: JSON.stringify(collect()),
      });
      toast(result.message || 'Product photo destination saved.', 'success');
      await refreshCurrent();
    });
  });

  root.querySelector('#storage-test')?.addEventListener('click', (event) => {
    runAction(event.currentTarget, async () => {
      const result = await api('/api/super/product-storage/test', {
        method: 'POST',
        body: JSON.stringify({ storage: collect() }),
      });
      const test = result.result || {};
      root.querySelector('#storage-test-result').innerHTML = `<span class="badge ${
        test.success ? 'green' : 'red'
      }">${escapeHtml(test.message || (test.success ? 'Connection OK' : 'Connection failed'))}</span>`;
      toast(test.success ? 'Connection test passed.' : 'Connection test failed.', test.success ? 'success' : 'error');
    });
  });
}

/* ------------------------------ phase 4: providers ----------------------- */

function providerCard(provider) {
  return `<article class="card card-pad stack-8">
    <div class="flex flex-wrap" style="gap:6px;align-items:center">
      <h3 style="margin:0">${escapeHtml(provider.name)}</h3>
      ${provider.active ? '<span class="badge green">Active</span>' : ''}
      ${provider.enabled ? '<span class="badge blue">Enabled</span>' : '<span class="badge dark">Disabled</span>'}
      <span class="badge violet">${provider.transport === 'smtp' ? 'SMTP' : provider.transport === 'http' ? 'API' : 'Server'}</span>
      <span class="badge ${provider.configured ? 'green' : 'gold'}">${provider.environmentConfigured && !Object.values(provider.credentials || {}).some(Boolean) ? 'Env key' : provider.configured ? 'Configured' : 'Keys missing'}</span>
    </div>
    <p class="small muted" style="margin:0">${escapeHtml(provider.description)}</p>
    <div>${phase4TestLine(provider.lastTest)}</div>
    <div class="flex flex-wrap" style="gap:6px">
      <button class="btn btn-sm btn-ghost" type="button" data-provider-edit="${escapeHtml(provider.id)}">Configure</button>
      ${provider.active ? '' : `<button class="btn btn-sm" type="button" data-provider-active="${escapeHtml(provider.id)}" data-channel="${escapeHtml(provider.channel)}">Make active</button>`}
      <button class="btn btn-sm" type="button" data-provider-test="${escapeHtml(provider.id)}">Test</button>
    </div>
  </article>`;
}

function openProviderEditor(provider) {
  const secretFields = (provider.fields || [])
    .map(
      (field) => `<div class="field"><label for="pr-${escapeHtml(field.key)}">${escapeHtml(field.label)}</label>
        <input class="input" id="pr-${escapeHtml(field.key)}" name="cred-${escapeHtml(field.key)}" type="password" autocomplete="new-password"
          placeholder="${provider.credentialState[field.key] ? 'Saved — leave blank to keep' : 'Not set'}" />
        <span class="hint">Stored server-side, never returned.</span></div>`
    )
    .join('');
  const configFields = (provider.configFields || [])
    .map(
      (field) => `<div class="field"><label for="pr-cfg-${escapeHtml(field.key)}">${escapeHtml(field.label)}</label>
        <input class="input" id="pr-cfg-${escapeHtml(field.key)}" name="cfg-${escapeHtml(field.key)}" value="${escapeHtml(provider.config[field.key] || '')}" placeholder="${escapeHtml(field.placeholder || '')}" />
        ${field.hint ? `<span class="hint">${escapeHtml(field.hint)}</span>` : ''}</div>`
    )
    .join('');
  const wrap = openModal({
    title: `Configure ${provider.name}`,
    subtitle: provider.description,
    body: `<form id="provider-form" class="stack-12">
      <label class="check"><input type="checkbox" name="enabled" ${provider.enabled ? 'checked' : ''} /> Enabled</label>
      ${secretFields}
      ${configFields}
      <div class="alert blue">Make a provider active only after saving its keys. The active provider handles every ${escapeHtml(provider.channel)} message.</div>
    </form>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn btn-primary" type="button" id="provider-save">Save provider</button>`,
  });
  wrap.querySelector('#provider-save')?.addEventListener('click', () => {
    const form = wrap.querySelector('#provider-form');
    runAction(wrap.querySelector('#provider-save'), async () => {
      const credentials = {};
      for (const field of provider.fields || []) {
        const value = fieldValue(form, `cred-${field.key}`);
        if (value) credentials[field.key] = value;
      }
      const config = {};
      for (const field of provider.configFields || []) config[field.key] = fieldValue(form, `cfg-${field.key}`);
      await api(`/api/super/providers/${encodeURIComponent(provider.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ enabled: fieldChecked(form, 'enabled'), credentials, config }),
      });
      closeOverlay();
      toast(`${provider.name} saved.`, 'success');
      await refreshCurrent();
    });
  });
}

async function renderProviders() {
  const [data, siteSettings] = await Promise.all([
    api('/api/super/providers'),
    api('/api/super/site-settings').catch(() => null),
  ]);
  const providers = data.providers || [];
  const email = providers.filter((provider) => provider.channel === 'email');
  const sms = providers.filter((provider) => provider.channel === 'sms');
  const activeEmail = email.find((provider) => provider.active);
  const activeSms = sms.find((provider) => provider.active);
  const firebaseMeta = (siteSettings && siteSettings.meta && siteSettings.meta.firebase) || {};
  const firebaseWeb =
    (siteSettings && siteSettings.defaults && siteSettings.defaults.firebase && siteSettings.defaults.firebase.webConfig) ||
    {};

  root.innerHTML = `${pageHeader('providers')}
    <div class="grid grid-4 mb-16">
      <div class="card kpi"><div class="kpi-label">Email</div><div class="kpi-value" style="font-size:1.15rem">${escapeHtml(activeEmail ? activeEmail.name : 'None')}</div><div class="kpi-sub">${activeEmail?.configured ? 'Configured' : 'Needs keys'}</div><span class="kpi-icon">✉</span></div>
      <div class="card kpi teal"><div class="kpi-label">SMS / OTP</div><div class="kpi-value" style="font-size:1.15rem">${escapeHtml(activeSms ? activeSms.name : 'None')}</div><div class="kpi-sub">${activeSms?.configured ? 'Configured' : 'Needs keys'}</div><span class="kpi-icon">📱</span></div>
      <div class="card kpi gold"><div class="kpi-label">Configured</div><div class="kpi-value">${number(providers.filter((provider) => provider.configured).length)}</div><div class="kpi-sub">of ${number(providers.length)} providers</div><span class="kpi-icon">🔑</span></div>
      <div class="card kpi violet"><div class="kpi-label">Updated</div><div class="kpi-value" style="font-size:1.15rem">${escapeHtml(timeAgo(data.updatedAt))}</div><div class="kpi-sub">${escapeHtml(data.updatedBy || '—')}</div><span class="kpi-icon">🕒</span></div>
    </div>
    <div class="alert blue mb-16">Email can run through an API provider (Resend, Brevo, SendGrid, Mailgun, Postmark) or SMTP (Zoho, Microsoft 365, Google Workspace, Amazon SES or any custom relay). Configure one, save, then use <strong>Make active</strong>. If no provider is active, the server falls back to the Resend environment variables.</div>
    <p class="field-label mb-8">Email providers</p>
    <div class="grid grid-2 mb-16">${email.map(providerCard).join('')}</div>
    <p class="field-label mb-8">SMS providers</p>
    <div class="grid grid-2 mb-16">${sms.map(providerCard).join('')}</div>
    <div class="card card-pad stack-8">
      <div class="flex flex-wrap" style="justify-content:space-between;gap:8px;align-items:flex-start">
        <div><h3 style="margin:0">🔥 Firebase phone sign-in details</h3>
          <p class="small muted" style="margin:4px 0 0">Firebase is an SMS / OTP provider, not an email provider. Its web config is shared by every site that follows the global default; a site can still override it from <a href="#site-settings">Sign-in &amp; demo</a>.</p></div>
        <span class="badge ${firebaseMeta.configured ? 'green' : 'gold'}">${
          firebaseMeta.configured ? `Service account: ${escapeHtml(firebaseMeta.projectId || 'ready')}` : 'Service account missing'
        }</span>
      </div>
      <div class="flex flex-wrap small muted" style="gap:16px">
        <span>Project: <strong>${escapeHtml(firebaseWeb.projectId || 'not set')}</strong></span>
        <span>Auth domain: <strong>${escapeHtml(firebaseWeb.authDomain || 'not set')}</strong></span>
        <span>App ID: <strong>${escapeHtml(firebaseWeb.appId ? 'saved' : 'not set')}</strong></span>
      </div>
      <div class="flex flex-wrap" style="gap:8px">
        <a class="btn btn-sm btn-primary" href="#site-settings">Configure Firebase web config</a>
        <button class="btn btn-sm btn-soft" type="button" id="providers-firebase-test">Test service account</button>
        <span class="small muted" id="providers-firebase-result" role="status"></span>
      </div>
      <div class="alert blue">The private service account stays in the <span class="mono">FIREBASE_SERVICE_ACCOUNT</span> environment variable. The dashboard can test it, but cannot install it.</div>
    </div>`;

  root.querySelectorAll('[data-provider-edit]').forEach((button) => {
    const provider = providers.find((row) => row.id === button.dataset.providerEdit);
    button.addEventListener('click', () => provider && openProviderEditor(provider));
  });
  root.querySelectorAll('[data-provider-active]').forEach((button) => {
    button.addEventListener('click', async () => {
      try {
        await api('/api/super/providers/active', {
          method: 'PUT',
          body: JSON.stringify({ id: button.dataset.providerActive, channel: button.dataset.channel }),
        });
        toast('Active provider switched.', 'success');
        await refreshCurrent();
      } catch (error) {
        reportError(error);
      }
    });
  });
  root.querySelectorAll('[data-provider-test]').forEach((button) => {
    button.addEventListener('click', () =>
      runAction(button, async () => {
        const result = await api(`/api/super/providers/${encodeURIComponent(button.dataset.providerTest)}/test`, {
          method: 'POST',
          body: '{}',
        });
        toast(result.result.message, result.result.success ? 'success' : 'error', 5200);
        await refreshCurrent();
      })
    );
  });
  document.getElementById('providers-firebase-test')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const result = document.getElementById('providers-firebase-result');
    if (button) button.disabled = true;
    try {
      const data = await api('/api/super/firebase-test', { method: 'POST', body: JSON.stringify({}) });
      if (result) result.textContent = `✅ ${data.projectId} · ${data.clientEmail}`;
      toast(`Firebase connected (${data.projectId}).`, 'success');
    } catch (error) {
      if (result) result.textContent = `⚠️ ${error.message || 'Firebase is not reachable.'}`;
      reportError(error);
    } finally {
      if (button) button.disabled = false;
    }
  });
}


/* ------------------------------- phase 4: content ------------------------ */

const CONTENT_PAGE_META = {
  landing: { label: 'Landing page', icon: '🏡' },
  contact: { label: 'Contact page', icon: '✉' },
  privacy: { label: 'Privacy policy', icon: '🔒' },
  terms: { label: 'Terms of service', icon: '📄' },
  'vendor-policy': { label: 'Vendor policy', icon: '🏷' },
  'shipping-policy': { label: 'Shipping policy', icon: '📦' },
};
const CONTENT_PUBLIC_HREFS = { privacy: '/privacy', terms: '/terms', contact: '/contact' };
const CONTENT_PLACEMENTS = [
  { value: 'none', label: 'Hidden' },
  { value: 'footer', label: 'Footer' },
  { value: 'header', label: 'Header' },
  { value: 'both', label: 'Header + footer' },
];
const CONTENT_BUILT_INS = new Set(Object.keys(CONTENT_PAGE_META));

const HOLDING_META = {
  maintenance: { label: 'Maintenance page', icon: '🚧', tone: 'gold' },
  upcoming: { label: 'Coming soon page', icon: '🚀', tone: 'violet' },
};

function holdingMeta(kind) {
  return HOLDING_META[kind] || HOLDING_META.maintenance;
}

function holdingPreviewUrl(kind, draft = true) {
  return `/api/super/maintenance/preview?kind=${encodeURIComponent(kind)}&draft=${draft ? '1' : '0'}`;
}

function holdingDraft(presence, kind) {
  return (presence && presence.drafts && presence.drafts[kind]) || null;
}

function holdingVersion(presence, kind) {
  return holdingDraft(presence, kind) || (presence && presence.pages && presence.pages[kind]) || {};
}

function localDateTimeValue(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function holdingField(
  name,
  label,
  value,
  { multiline = false, max = '', type = 'text', required = false } = {}
) {
  const id = `holding-${name}`;
  return `<div class="field"><label for="${id}">${escapeHtml(label)}</label>
    ${
      multiline
        ? `<textarea class="textarea" id="${id}" name="${escapeHtml(name)}" rows="4" maxlength="${
            max || 1200
          }"${required ? ' required' : ''}>${escapeHtml(value || '')}</textarea>`
        : `<input class="input" id="${id}" name="${escapeHtml(name)}" type="${escapeHtml(type)}" value="${escapeHtml(
            value || ''
          )}"${max ? ` maxlength="${max}"` : ''}${required ? ' required' : ''} />`
    }
  </div>`;
}

function holdingEditorBody(kind, page, presence) {
  const meta = holdingMeta(kind);
  const active = presence.mode === kind;
  const draft = holdingDraft(presence, kind);
  return `<form id="holding-form" class="stack-12">
    <div class="alert ${active ? 'green' : 'blue'}">
      <strong>${escapeHtml(meta.icon)} ${escapeHtml(meta.label)}</strong>
      <span>${active ? 'This template is live for visitors right now.' : 'Saved drafts do not affect the public site until you publish and switch this mode on.'}</span>
    </div>
    ${draft ? '<div class="alert gold"><strong>An unpublished draft is loaded.</strong><span>Publish it when you are happy, or keep editing.</span></div>' : ''}
    <div class="inline-fields">
      ${holdingField('eyebrow', 'Eyebrow', page.eyebrow, { max: 100 })}
      ${holdingField('badge', 'Corner badge', page.badge, { max: 60 })}
      ${holdingField('progressLabel', 'Progress label', page.progressLabel, { max: 80 })}
    </div>
    ${holdingField('title', 'Big headline', page.title, { max: 140, required: true })}
    ${holdingField('highlight', 'Highlighted words', page.highlight, { max: 80 })}
    <p class="hint">The highlighted words get the animated shimmer. They must appear inside the headline to take effect.</p>
    ${holdingField('message', 'Visitor message', page.message, { multiline: true, max: 1200 })}
    <div class="inline-fields">
      ${holdingField('primaryCtaLabel', 'Primary button label', page.primaryCtaLabel, { max: 60 })}
      ${holdingField('primaryCtaHref', 'Primary button link', page.primaryCtaHref, { max: 500 })}
      ${holdingField('secondaryCtaLabel', 'Secondary button label', page.secondaryCtaLabel, { max: 60 })}
      ${holdingField('secondaryCtaHref', 'Secondary button link', page.secondaryCtaHref, { max: 500 })}
    </div>
    <div class="inline-fields">
      ${holdingField('countdownLabel', 'Countdown label', page.countdownLabel, { max: 60 })}
      ${holdingField('countdownAt', 'Countdown target', localDateTimeValue(page.countdownAt), { type: 'datetime-local' })}
      ${holdingField('accent', 'Accent colour', page.accent || '#ff5c93', { type: 'color' })}
    </div>
    ${holdingField('footerNote', 'Footer note', page.footerNote, { multiline: true, max: 240 })}
    <div class="flex flex-wrap" style="gap:12px 22px">
      <label class="check"><input type="checkbox" name="showCountdown" ${
        page.showCountdown ? 'checked' : ''
      } /> Show the live countdown</label>
      <label class="check"><input type="checkbox" name="showConfetti" ${
        page.showConfetti ? 'checked' : ''
      } /> Confetti burst</label>
      <label class="check"><input type="checkbox" name="showBalloons" ${
        page.showBalloons ? 'checked' : ''
      } /> Floating balloons</label>
      <label class="check"><input type="checkbox" name="showSparkles" ${
        page.showSparkles ? 'checked' : ''
      } /> Twinkling sparkles</label>
    </div>
    <p class="hint">Every field is escaped on render. Button links may use https://, http://, a leading slash, mailto: or tel:.</p>
  </form>`;
}

function collectHoldingPage(form) {
  const page = {};
  for (const input of form.querySelectorAll('input[name], textarea[name], select[name]')) {
    page[input.name] = input.type === 'checkbox' ? input.checked : input.value;
  }
  return page;
}

function openHoldingPageEditor(kind, presence, { page = null } = {}) {
  const meta = holdingMeta(kind);
  const saved = page || holdingVersion(presence, kind);
  const hasDraft = Boolean(holdingDraft(presence, kind));
  const wrap = openModal({
    title: `Design the ${meta.label.toLowerCase()}`,
    subtitle: 'Save a draft, preview it privately, then publish and switch the site mode on when ready.',
    wide: true,
    body: holdingEditorBody(kind, saved, presence),
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn btn-ghost" type="button" id="holding-save">Save draft</button>
      <button class="btn btn-soft" type="button" id="holding-preview">Preview draft ↗</button>
      <button class="btn btn-soft" type="button" id="holding-publish">Publish</button>
      <button class="btn btn-primary" type="button" id="holding-publish-on">Publish &amp; switch on</button>`,
  });
  const form = wrap.querySelector('#holding-form');

  async function saveDraft() {
    if (!form || !form.reportValidity()) {
      throw new Error('Check the highlighted fields before saving this holding page.');
    }
    const result = await api(`/api/super/maintenance/draft/${encodeURIComponent(kind)}`, {
      method: 'PUT',
      body: JSON.stringify({ page: collectHoldingPage(form) }),
    });
    syncCoffeeLink(result.maintenance?.support);
    return result;
  }

  wrap.querySelector('#holding-save')?.addEventListener('click', (event) => {
    runAction(event.currentTarget, async () => {
      await saveDraft();
      toast(`${meta.label} saved as a draft.`, 'success');
      await refreshCurrent();
    });
  });

  wrap.querySelector('#holding-preview')?.addEventListener('click', (event) => {
    const previewWindow = window.open('about:blank', '_blank');
    if (previewWindow) previewWindow.opener = null;
    runAction(event.currentTarget, async () => {
      try {
        await saveDraft();
        const url = `${holdingPreviewUrl(kind, true)}&t=${Date.now()}`;
        if (previewWindow && !previewWindow.closed) {
          previewWindow.location.replace(url);
        } else {
          window.open(url, '_blank', 'noopener');
        }
        toast('Draft saved. The private preview is ready.', 'success');
        await refreshCurrent();
      } catch (error) {
        if (previewWindow && !previewWindow.closed) previewWindow.close();
        throw error;
      }
    });
  });

  async function publish(activate) {
    await saveDraft();
    const result = await api(`/api/super/maintenance/publish/${encodeURIComponent(kind)}`, {
      method: 'POST',
      body: JSON.stringify({ activate }),
    });
    syncCoffeeLink(result.maintenance?.support);
    closeOverlay();
    toast(
      activate
        ? `${meta.label} published. Site mode is now ${result.maintenance?.modeLabel || kind}.`
        : `${meta.label} published for the next time this mode is switched on.`,
      'success'
    );
    await refreshCurrent();
  }

  wrap.querySelector('#holding-publish')?.addEventListener('click', (event) => {
    runAction(event.currentTarget, async () => publish(false));
  });

  wrap.querySelector('#holding-publish-on')?.addEventListener('click', async (event) => {
    const confirmed = await askConfirm({
      title: `Publish and switch on the ${meta.label.toLowerCase()}?`,
      message:
        'The draft replaces the published holding page and every public page switches to this mode immediately.',
      confirmLabel: 'Publish & switch on',
      danger: kind === 'maintenance',
    });
    if (!confirmed) return;
    runAction(event.currentTarget, async () => publish(true));
  });

  if (!hasDraft && form) {
    const note = wrap.querySelector('.modal-body .alert.gold');
    if (note) note.remove();
  }
}

function holdingPageCard(kind, presence, { allowReset = false } = {}) {
  const meta = holdingMeta(kind);
  const page = holdingVersion(presence, kind);
  const draft = holdingDraft(presence, kind);
  const active = presence.mode === kind;
  return `<article class="card card-pad stack-8">
    <div class="flex" style="justify-content:space-between;align-items:center;gap:8px">
      <h3 style="margin:0">${meta.icon} ${escapeHtml(meta.label)}</h3>
      ${active ? '<span class="badge green">Active now</span>' : '<span class="badge dark">Standby</span>'}
    </div>
    <div class="flex flex-wrap gap-8">
      <span class="badge blue">Published</span>
      ${draft ? '<span class="badge gold">Draft waiting</span>' : '<span class="badge dark">No draft</span>'}
    </div>
    <p class="small" style="margin:0"><strong>${escapeHtml(page.title || 'Untitled')}</strong></p>
    <p class="small muted" style="margin:0">${escapeHtml((page.message || '').slice(0, 150))}</p>
    <div class="small muted">${
      draft
        ? `Draft saved ${timeAgo(presence.draftUpdatedAt)}`
        : presence.publishedAt
          ? `Published ${timeAgo(presence.publishedAt)}`
          : 'Shipped template'
    } · ${escapeHtml(page.accent || '')}</div>
    <div class="flex flex-wrap" style="gap:6px">
      <button class="btn btn-sm btn-primary" type="button" data-holding-edit="${escapeHtml(kind)}">Design page</button>
      ${draft ? `<a class="btn btn-sm btn-soft" href="${holdingPreviewUrl(kind, true)}" target="_blank" rel="noopener">Preview draft ↗</a>` : ''}
      <a class="btn btn-sm btn-link" href="${holdingPreviewUrl(kind, false)}" target="_blank" rel="noopener">Preview published ↗</a>
      ${
        allowReset
          ? `<button class="btn btn-sm btn-ghost" type="button" data-holding-reset="${escapeHtml(kind)}">Reset</button>`
          : ''
      }
    </div>
  </article>`;
}

function bindHoldingPageActions(presence, { allowReset = false } = {}) {
  root.querySelectorAll('[data-holding-edit]').forEach((button) => {
    button.addEventListener('click', () => {
      const kind = button.dataset.holdingEdit;
      if (kind) openHoldingPageEditor(kind, presence);
    });
  });
  if (!allowReset) return;
  root.querySelectorAll('[data-holding-reset]').forEach((button) => {
    button.addEventListener('click', async () => {
      const kind = button.dataset.holdingReset;
      const meta = holdingMeta(kind);
      const confirmed = await askConfirm({
        title: `Reset the ${meta.label.toLowerCase()}?`,
        message: 'The shipped copy and visuals replace both the published page and any draft. The site mode is not changed.',
        confirmLabel: 'Reset page',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await api(`/api/super/maintenance/reset/${encodeURIComponent(kind)}`, {
          method: 'POST',
          body: '{}',
        });
        toast(`${meta.label} reset.`, 'success');
        await refreshCurrent();
      } catch (error) {
        reportError(error);
      }
    });
  });
}

function contentMetaFor(page, value) {
  return CONTENT_PAGE_META[page] || {
    label: (value && (value.label || value.navLabel || value.heading)) || page || 'New page',
    icon: '📄',
  };
}

function contentPublicHref(page, value) {
  if (page === 'landing') return '/';
  return CONTENT_PUBLIC_HREFS[page] || `/p/${(value && value.slug) || page}`;
}

function contentMetaFields(page, data, { isNew = false } = {}) {
  const model = data || {};
  const fixed = !isNew && CONTENT_BUILT_INS.has(page);
  const placement = model.placement || (page === 'landing' ? 'none' : 'footer');
  const status = model.status || 'published';
  const slugField = isNew
    ? contentField('slug', 'URL slug', model.slug || '', { max: 80, placeholder: 'refund-policy' })
    : fixed
      ? `<div class="field"><label>Public URL</label><input class="input" value="${escapeHtml(contentPublicHref(page, model))}" readonly /></div>`
      : contentField('slug', 'URL slug', model.slug || page, { max: 80, placeholder: 'refund-policy' });
  const placementOptions = page === 'landing'
    ? '<option value="none" selected>Not in navigation</option>'
    : CONTENT_PLACEMENTS.map(
        (row) => `<option value="${row.value}" ${placement === row.value ? 'selected' : ''}>${row.label}</option>`
      ).join('');
  return `<div class="inline-fields">
      ${contentField('label', 'Navigation label', model.label || model.navLabel || '', { max: 80 })}
      ${slugField}
      <div class="field"><label for="content-placement">Where it appears</label>
        <select class="select" id="content-placement" name="placement">${placementOptions}</select></div>
      <div class="field"><label for="content-status">Status</label>
        <select class="select" id="content-status" name="status">
          <option value="published" ${status !== 'draft' ? 'selected' : ''}>Published</option>
          <option value="draft" ${status === 'draft' ? 'selected' : ''}>Draft</option>
        </select></div>
      <div class="field"><label for="content-order">Sort order</label>
        <input class="input" id="content-order" name="order" type="number" min="0" max="999" value="${Number(model.order) || 100}" /></div>
    </div>
    <div class="inline-fields">
      ${contentField('seoTitle', 'SEO title', model.seoTitle || '', { max: 160 })}
      ${contentField('seoDescription', 'SEO description', model.seoDescription || '', { multiline: true })}
    </div>
    <p class="hint">Placement controls the public header/footer. Draft pages return 404 on the public site and stay visible here.</p>`;
}

function contentField(name, label, value, { multiline = false, placeholder = '', max = '' } = {}) {
  return `<div class="field"><label for="content-${name}">${escapeHtml(label)}</label>
    ${multiline
      ? `<textarea class="textarea" id="content-${name}" name="${name}" rows="3" placeholder="${escapeHtml(placeholder)}">${escapeHtml(value || '')}</textarea>`
      : `<input class="input" id="content-${name}" name="${name}" value="${escapeHtml(value || '')}" placeholder="${escapeHtml(placeholder)}" ${max ? `maxlength="${max}"` : ''} />`}
  </div>`;
}

function contentJsonField(name, label, value, hint) {
  return `<div class="field"><label for="content-${name}">${escapeHtml(label)}</label>
    <textarea class="textarea mono" id="content-${name}" name="${name}" rows="8" spellcheck="false">${escapeHtml(JSON.stringify(value || [], null, 2))}</textarea>
    <span class="hint">${escapeHtml(hint)}</span></div>`;
}

function parseContentJson(form, name, label) {
  const raw = fieldValue(form, name);
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) throw new Error('not an array');
    return value;
  } catch {
    throw new Error(`${label} must be valid JSON. Keep the [ ] brackets and quotes intact.`);
  }
}

function contentEditorBody(page, data, options = {}) {
  if (page === 'landing') {
    return `<form id="content-form" class="stack-12">
      ${contentMetaFields(page, data, options)}
      ${contentField('heroEyebrow', 'Hero eyebrow', data.heroEyebrow, { max: 160 })}
      ${contentField('heroTitle', 'Hero title', data.heroTitle, { max: 200 })}
      ${contentField('heroSubtitle', 'Hero subtitle', data.heroSubtitle, { multiline: true })}
      <div class="inline-fields">
        ${contentField('primaryCtaLabel', 'Primary button label', data.primaryCtaLabel, { max: 60 })}
        ${contentField('primaryCtaHref', 'Primary button link', data.primaryCtaHref, { max: 300 })}
        ${contentField('secondaryCtaLabel', 'Secondary button label', data.secondaryCtaLabel, { max: 60 })}
        ${contentField('secondaryCtaHref', 'Secondary button link', data.secondaryCtaHref, { max: 300 })}
      </div>
      ${contentField('trustLine', 'Trust line', data.trustLine, { max: 160 })}
      ${contentField('storiesHeading', 'Testimonials heading', data.storiesHeading, { max: 160 })}
      ${contentField('storiesIntro', 'Testimonials intro', data.storiesIntro, { multiline: true })}
      ${contentJsonField('testimonials', 'Testimonials (JSON)', data.testimonials, 'Each row: { "quote": "...", "name": "...", "detail": "...", "stars": 5 }')}
      ${contentField('faqHeading', 'FAQ heading', data.faqHeading, { max: 160 })}
      ${contentField('faqIntro', 'FAQ intro', data.faqIntro, { multiline: true })}
      ${contentJsonField('faqs', 'FAQs (JSON)', data.faqs, 'Each row: { "question": "...", "answer": "..." }')}
    </form>`;
  }
  if (page === 'contact') {
    return `<form id="content-form" class="stack-12">
      ${contentMetaFields(page, data, options)}
      ${contentField('heading', 'Heading', data.heading, { max: 160 })}
      ${contentField('intro', 'Intro', data.intro, { multiline: true })}
      <div class="inline-fields">
        ${contentField('email', 'General email', data.email, { max: 160 })}
        ${contentField('privacyEmail', 'Privacy email', data.privacyEmail, { max: 160 })}
        ${contentField('partnersEmail', 'Partners email', data.partnersEmail, { max: 160 })}
        ${contentField('responseTime', 'Response time', data.responseTime, { max: 120 })}
      </div>
      ${contentField('whatsapp', 'WhatsApp help text', data.whatsapp, { multiline: true })}
      ${contentField('notice', 'Security notice', data.notice, { multiline: true })}
    </form>`;
  }
  return `<form id="content-form" class="stack-12">
    ${contentMetaFields(page, data, options)}
    ${contentField('heading', 'Heading', data.heading || '', { max: 160 })}
    ${contentField('updatedAt', 'Last updated label', data.updatedAt, { max: 60 })}
    ${contentField('intro', 'Intro', data.intro, { multiline: true })}
    ${contentJsonField('sections', 'Sections (JSON)', data.sections, 'Each row: { "heading": "...", "body": "..." }')}
  </form>`;
}

function openContentEditor(page, data, { isNew = false } = {}) {
  const meta = isNew ? { label: 'New page', icon: '📄' } : contentMetaFor(page, data);
  const wrap = openModal({
    title: isNew ? 'Create a content page' : `Edit ${meta.label}`,
    subtitle: 'Changes publish to the live site within 60 seconds.',
    wide: true,
    body: contentEditorBody(page, data || {}, { isNew }),
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn btn-primary" type="button" id="content-save">${isNew ? 'Create page' : 'Save &amp; publish'}</button>`,
  });
  wrap.querySelector('#content-save')?.addEventListener('click', () => {
    const form = wrap.querySelector('#content-form');
    runAction(wrap.querySelector('#content-save'), async () => {
      const body = {};
      for (const input of form.querySelectorAll('input[name], textarea[name]')) body[input.name] = input.value;
      if (page === 'landing') {
        body.testimonials = parseContentJson(form, 'testimonials', 'Testimonials');
        body.faqs = parseContentJson(form, 'faqs', 'FAQs');
      }
      if (form.querySelector('[name="sections"]')) {
        body.sections = parseContentJson(form, 'sections', 'Sections');
      }
      const result = isNew
        ? await api('/api/super/content', { method: 'POST', body: JSON.stringify(body) })
        : await api(`/api/super/content/${encodeURIComponent(page)}`, { method: 'PUT', body: JSON.stringify(body) });
      closeOverlay();
      toast(isNew ? `${result.page?.label || 'Page'} created.` : `${meta.label} published.`, 'success');
      await refreshCurrent();
    });
  });
}

async function renderContent() {
  const [data, presenceData] = await Promise.all([
    api('/api/super/content'),
    api('/api/super/maintenance'),
  ]);
  const presence = presenceData.maintenance || { mode: 'live', pages: {}, drafts: {} };
  const pages = data.pages || {};
  const pageKeys = Object.keys(pages).sort((a, b) => {
    const left = Number(pages[a].order) || 100;
    const right = Number(pages[b].order) || 100;
    return left - right || a.localeCompare(b);
  });
  const published = pageKeys.filter((page) => pages[page].status !== 'draft').length;
  const rows = pageKeys
    .map((page) => {
      const value = pages[page];
      const meta = contentMetaFor(page, value);
      const placement = CONTENT_PLACEMENTS.find((row) => row.value === value.placement) || { label: 'Hidden' };
      const status = value.status === 'draft' ? '<span class="badge gold">Draft</span>' : '<span class="badge green">Published</span>';
      const reset = CONTENT_BUILT_INS.has(page)
        ? `<button class="btn btn-sm btn-ghost" type="button" data-content-reset="${escapeHtml(page)}">Reset</button>`
        : '';
      const remove = CONTENT_BUILT_INS.has(page)
        ? ''
        : `<button class="btn btn-sm btn-danger" type="button" data-content-delete="${escapeHtml(page)}">Delete</button>`;
      return `<article class="card card-pad stack-8">
        <div class="flex" style="justify-content:space-between;align-items:center">
          <h3 style="margin:0">${meta.icon} ${escapeHtml(meta.label)}</h3>
          <span class="badge dark">${escapeHtml(value.slug || page)}</span>
        </div>
        <div class="flex flex-wrap gap-8">${status}<span class="badge blue">${escapeHtml(placement.label)}</span></div>
        <p class="small muted" style="margin:0">${escapeHtml(value.heading || value.heroTitle || '—')}</p>
        <p class="small" style="margin:0">${escapeHtml(value.intro || value.heroSubtitle || '').slice(0, 170)}</p>
        <div class="small muted">${Array.isArray(value.sections) ? `${value.sections.length} sections` : value.faqs ? `${value.faqs.length} FAQs · ${(value.testimonials || []).length} testimonials` : `${Object.keys(value).length} fields`}</div>
        <div class="flex flex-wrap" style="gap:6px">
          <button class="btn btn-sm btn-primary" type="button" data-content-edit="${escapeHtml(page)}">Edit</button>
          ${reset}
          ${remove}
          <a class="btn btn-sm btn-link" href="${escapeHtml(contentPublicHref(page, value))}" target="_blank" rel="noopener">View ↗</a>
        </div>
      </article>`;
    })
    .join('');
  root.innerHTML = `${pageHeader(
    'content',
    '<button class="btn btn-primary" type="button" id="content-add">+ New page</button>'
  )}
    <div class="grid grid-3 mb-16">
      <div class="card kpi"><div class="kpi-label">Pages</div><div class="kpi-value">${number(pageKeys.length)}</div><div class="kpi-sub">${number(published)} published · ${number(pageKeys.length - published)} draft</div><span class="kpi-icon">📝</span></div>
      <div class="card kpi teal"><div class="kpi-label">Last published</div><div class="kpi-value" style="font-size:1.15rem">${escapeHtml(timeAgo(data.updatedAt))}</div><div class="kpi-sub">${escapeHtml(data.updatedBy || 'Seed content')}</div><span class="kpi-icon">🚀</span></div>
      <div class="card kpi violet"><div class="kpi-label">Public API</div><div class="kpi-value" style="font-size:1.15rem">/api/content</div><div class="kpi-sub">Header/footer links included</div><span class="kpi-icon">🔌</span></div>
    </div>
    <div class="card card-pad mb-16 stack-12">
      <div class="flex flex-wrap" style="justify-content:space-between;align-items:flex-start;gap:12px">
        <div>
          <h3 style="margin:0">Holding page studio</h3>
          <p class="small muted" style="margin:4px 0 0">Design the full-screen Maintenance and Coming soon pages, preview them privately, then publish without touching the live site.</p>
        </div>
        <div class="flex flex-wrap" style="gap:8px;align-items:center">
          <span class="badge ${presence.mode === 'live' ? 'green' : 'gold'}">Site mode: ${escapeHtml(
            presence.modeLabel || presence.mode
          )}</span>
          <a class="btn btn-sm btn-link" href="#maintenance">Open Site mode →</a>
        </div>
      </div>
      <div class="grid grid-2">
        ${holdingPageCard('maintenance', presence)}
        ${holdingPageCard('upcoming', presence)}
      </div>
      <div class="alert blue">
        <strong>Draft → preview → publish → switch on.</strong>
        <span>Edits stay private as drafts. The existing public page stays untouched until you publish and choose the mode in Site mode.</span>
      </div>
    </div>
    <div class="alert blue mb-16">Create policy pages, choose whether each link appears in the public header, footer, both or nowhere, and publish or keep a draft. Built-in pages can be hidden; extra pages can also be deleted.</div>
    <div class="grid grid-2">${rows}</div>`;
  root.querySelector('#content-add')?.addEventListener('click', () => openContentEditor('', {}, { isNew: true }));
  bindHoldingPageActions(presence);
  root.querySelectorAll('[data-content-edit]').forEach((button) => {
    const page = button.dataset.contentEdit;
    button.addEventListener('click', () => pages[page] && openContentEditor(page, pages[page]));
  });
  root.querySelectorAll('[data-content-reset]').forEach((button) => {
    button.addEventListener('click', async () => {
      const page = button.dataset.contentReset;
      const confirmed = await askConfirm({
        title: `Reset ${contentMetaFor(page, pages[page]).label}?`,
        message: 'The shipped copy will replace your edits on the live site. This cannot be undone.',
        confirmLabel: 'Reset content',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await api(`/api/super/content/${encodeURIComponent(page)}/reset`, { method: 'POST', body: '{}' });
        toast('Content reset.', 'success');
        await refreshCurrent();
      } catch (error) {
        reportError(error);
      }
    });
  });
  root.querySelectorAll('[data-content-delete]').forEach((button) => {
    button.addEventListener('click', async () => {
      const page = button.dataset.contentDelete;
      const confirmed = await askConfirm({
        title: `Delete ${contentMetaFor(page, pages[page]).label}?`,
        message: 'The page will stop resolving on the public site. This cannot be undone.',
        confirmLabel: 'Delete page',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await api(`/api/super/content/${encodeURIComponent(page)}`, { method: 'DELETE' });
        toast('Content page deleted.', 'success');
        await refreshCurrent();
      } catch (error) {
        reportError(error);
      }
    });
  });
}


/* ------------------------------ phase 4: ai themes ---------------------- */

function themeStatusBadge(status) {
  const tone = status === 'approved' ? 'green' : status === 'rejected' ? 'red' : 'gold';
  return `<span class="badge ${tone}">${escapeHtml(status)}</span>`;
}

/**
 * Theme 2.0 summary: the AI now also picks a background scene, a repeating
 * pattern and three animations. Reviewers need to see those at a glance, so the
 * same wording is reused in the generator preview and the review modal.
 */
function themeVibeSummary(theme) {
  const doc = theme && typeof theme === 'object' ? theme : {};
  const backgrounds = doc.backgrounds && typeof doc.backgrounds === 'object' ? doc.backgrounds : {};
  const animations = doc.animations && typeof doc.animations === 'object' ? doc.animations : {};
  return {
    scene: backgrounds.mainImageQuery || 'theme pattern only',
    pattern: backgrounds.patternQuery || 'none',
    motion:
      [animations.heroEntrance, animations.decorations, animations.buttonHover].filter(Boolean).join(' / ') ||
      'default motion',
  };
}

function themeVibeHint(theme, prefix = '') {
  const vibe = themeVibeSummary(theme);
  return `${prefix}Scene: ${vibe.scene} · pattern: ${vibe.pattern} · motion: ${vibe.motion}`;
}

function themeFormBody(theme, tenants) {
  const css = String(theme.css || '');
  return `<form id="theme-form" class="stack-12">
    <div class="inline-3">
      <div class="field"><label for="theme-name">Theme name</label>
        <input class="input" id="theme-name" name="name" value="${escapeHtml(theme.name || '')}" maxlength="80" /></div>
      <div class="field"><label for="theme-tenant">Tenant</label>
        <select class="select" id="theme-tenant" name="tenantSlug">
          <option value="">— Shared / none —</option>
          ${tenants.map((tenant) => `<option value="${escapeHtml(tenant.slug)}" ${theme.tenantSlug === tenant.slug ? 'selected' : ''}>${escapeHtml(tenant.name)} (${escapeHtml(tenant.slug)})</option>`).join('')}
        </select></div>
      <div class="field"><label for="theme-tier">Publish tier</label>
        <select class="select" id="theme-tier" name="tier">
          <option value="premium">Premium</option>
          <option value="free">Free</option>
        </select></div>
    </div>
    <div class="field"><label for="theme-prompt">Original AI prompt</label>
      <textarea class="textarea" id="theme-prompt" name="prompt" rows="3" maxlength="2000">${escapeHtml(theme.prompt || '')}</textarea>
      <div class="flex flex-wrap" style="gap:8px;align-items:center;margin-top:8px">
        <button class="btn btn-primary btn-sm" type="button" id="theme-generate">✨ Generate CSS</button>
        <span class="small muted" id="theme-generate-status">Calls the configured AI provider, validates the JSON and compiles the stylesheet.</span>
      </div>
    </div>
    ${css ? '' : '<div class="alert gold" id="theme-css-missing">No compiled CSS yet. Click <strong>Generate CSS</strong> above to run the AI provider and fill the stylesheet.</div>'}
    <div class="field"><label for="theme-css">Stylesheet (CSS)</label>
      <textarea class="textarea mono" id="theme-css" name="css" rows="12" spellcheck="false">${escapeHtml(css)}</textarea>
      <span class="hint" id="theme-css-status">${css ? `${css.length.toLocaleString()} characters` : 'Empty'} · scoped CSS only. @import, style tags, and javascript: are rejected. Max 60 KB.</span></div>
    <div class="field"><label for="theme-preview-frame">Live invitation preview</label>
      <iframe id="theme-preview-frame" title="Theme preview" sandbox="allow-same-origin"
        style="width:100%;height:380px;border:1px solid var(--line);border-radius:14px;background:#fff"
        srcdoc="${escapeHtml(aiPreviewDoc(css, theme.name || ''))}"></iframe>
      <span class="hint" id="theme-vibe">${escapeHtml(
        theme.generatedTheme ? themeVibeHint(theme.generatedTheme) : 'Scene, pattern and motion are shown here once the theme has been generated.'
      )}</span></div>
    <div class="field"><label for="theme-notes">Reviewer notes</label>
      <textarea class="textarea" id="theme-notes" name="notes" rows="3" maxlength="1000">${escapeHtml(theme.reviewNote || theme.notes || '')}</textarea></div>
  </form>`;
}

function themePayload(form, theme, generatedTheme = null) {
  const payload = {
    name: fieldValue(form, 'name'),
    tenantSlug: fieldValue(form, 'tenantSlug'),
    prompt: fieldValue(form, 'prompt'),
    css: fieldValue(form, 'css'),
    notes: fieldValue(form, 'notes'),
    palette: theme.palette || {},
    slug: theme.slug || '',
  };
  if (generatedTheme) {
    payload.generatedTheme = generatedTheme;
    payload.palette = {
      primary: generatedTheme.colors && generatedTheme.colors.primary,
      secondary: generatedTheme.colors && generatedTheme.colors.secondary,
      background: generatedTheme.colors && generatedTheme.colors.background,
      text: generatedTheme.colors && generatedTheme.colors.text,
    };
  }
  return payload;
}


function openAiThemeEditor(theme, tenants, { isNew = false } = {}) {
  let generatedTheme = theme.generatedTheme || null;
  const wrap = openModal({
    title: isNew ? 'New theme submission' : `Review “${theme.name}”`,
    subtitle: isNew ? 'Queue a manually supplied or generated theme for review.' : `${theme.status} · submitted ${timeAgo(theme.createdAt)}${theme.submittedBy ? ` by ${theme.submittedBy}` : ''}`,
    wide: true,
    body: themeFormBody(theme, tenants),
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      ${isNew ? '' : '<button class="btn btn-danger" type="button" id="theme-reject">Reject</button>'}
      <button class="btn" type="button" id="theme-save">${isNew ? 'Create submission' : 'Save changes'}</button>
      ${isNew ? '' : `<button class="btn btn-primary" type="button" id="theme-approve" ${theme.css ? '' : 'disabled'}>Approve &amp; publish</button>`}`,
  });
  const form = () => wrap.querySelector('#theme-form');
  const cssInput = wrap.querySelector('#theme-css');
  const previewFrame = wrap.querySelector('#theme-preview-frame');
  const cssStatus = wrap.querySelector('#theme-css-status');
  const generateStatus = wrap.querySelector('#theme-generate-status');
  const syncPreview = () => {
    const css = String((cssInput && cssInput.value) || '');
    if (previewFrame) previewFrame.srcdoc = aiPreviewDoc(css, fieldValue(form(), 'name') || theme.name || '');
    const missing = wrap.querySelector('#theme-css-missing');
    if (missing) missing.hidden = Boolean(css.trim());
    const approve = wrap.querySelector('#theme-approve');
    if (approve) approve.disabled = !css.trim();
    if (cssStatus) {
      cssStatus.textContent = `${css ? `${css.length.toLocaleString()} characters` : 'Empty'} · scoped CSS only. @import, style tags, and javascript: are rejected. Max 60 KB.`;
    }
  };
  cssInput?.addEventListener('input', syncPreview);
  wrap.querySelector('#theme-name')?.addEventListener('input', syncPreview);
  wrap.querySelector('#theme-generate')?.addEventListener('click', (event) => {
    const prompt = fieldValue(form(), 'prompt');
    if (prompt.length < 8) {
      toast('Describe the theme in at least 8 characters.', 'error');
      wrap.querySelector('#theme-prompt')?.focus();
      return;
    }
    runAction(event.currentTarget, async () => {
      if (generateStatus) generateStatus.textContent = 'Generating JSON and compiling CSS…';
      const data = await api('/api/super/themes/generate', {
        method: 'POST',
        body: JSON.stringify({ prompt }),
      });
      const css = String(data.css || '');
      if (!css.trim()) throw new Error('The server did not return compiled CSS.');
      generatedTheme = data.generatedTheme || null;
      if (cssInput) cssInput.value = css;
      const vibeLine = wrap.querySelector('#theme-vibe');
      if (vibeLine && generatedTheme) vibeLine.textContent = themeVibeHint(generatedTheme);
      const nameInput = wrap.querySelector('#theme-name');
      if (nameInput && !String(nameInput.value || '').trim() && generatedTheme?.name) {
        nameInput.value = generatedTheme.name;
      }
      syncPreview();
      if (generateStatus) {
        generateStatus.textContent = `${data.mock ? 'Demo provider' : `${data.provider} · ${data.model}`} · ${
          data.cssBytes || css.length
        } bytes CSS compiled`;
      }
    });
  });
  syncPreview();
  wrap.querySelector('#theme-save')?.addEventListener('click', () => {
    runAction(wrap.querySelector('#theme-save'), async () => {
      const payload = themePayload(form(), theme, generatedTheme);
      if (isNew) {
        await api('/api/super/ai-themes', { method: 'POST', body: JSON.stringify(payload) });
      } else {
        await api(`/api/super/ai-themes/${encodeURIComponent(theme.id)}`, { method: 'PUT', body: JSON.stringify(payload) });
      }
      closeOverlay();
      toast(isNew ? 'Theme queued for review.' : 'Theme submission saved.', 'success');
      await refreshCurrent();
    });
  });
  wrap.querySelector('#theme-approve')?.addEventListener('click', async () => {
    const confirmed = await askConfirm({
      title: 'Approve & publish?',
      message: `“${theme.name}” will be compiled and applied${theme.tenantSlug ? ` to ${theme.tenantSlug}` : ''}. The parent is emailed when it goes live.`,
      confirmLabel: 'Approve & publish',
    });
    if (!confirmed) return;
    runAction(wrap.querySelector('#theme-approve'), async () => {
      const payload = themePayload(form(), theme, generatedTheme);
      const saved = await api(`/api/super/ai-themes/${encodeURIComponent(theme.id)}`, { method: 'PUT', body: JSON.stringify(payload) });
      const result = await api(`/api/super/ai-themes/${encodeURIComponent(theme.id)}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          slug: payload.slug || saved.theme?.slug || '',
          name: payload.name,
          tier: fieldValue(form(), 'tier'),
          note: payload.notes,
        }),
      });
      closeOverlay();
      toast(`Published as theme “${result.slug}”.`, 'success', 5000);
      await refreshCurrent();
    });
  });
  wrap.querySelector('#theme-reject')?.addEventListener('click', () => {
    runAction(wrap.querySelector('#theme-reject'), async () => {
      await api(`/api/super/ai-themes/${encodeURIComponent(theme.id)}/reject`, {
        method: 'POST',
        body: JSON.stringify({ note: fieldValue(form(), 'notes') }),
      });
      closeOverlay();
      toast('Theme rejected.', 'success');
      await refreshCurrent();
    });
  });
}


function aiPreviewDoc(css, name) {
  const safeCss = String(css || '').replace(/<\/style/gi, '<\\/style');
  const title = escapeHtml(name || 'A very happy birthday');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>${safeCss}</style>
  <style>
    * { box-sizing: border-box; }
    html, body { min-height: 100%; }
    body { margin: 0; padding: 28px 16px; background-color: var(--paper, #fff7fb); color: var(--ink, #2a1a30); font-family: var(--font-body, 'Nunito', sans-serif); line-height: 1.55; }
    .invite { max-width: 560px; margin: 0 auto; overflow: hidden; border: 1px solid var(--line, rgba(42, 26, 48, .14)); border-radius: var(--radius, 18px); background: var(--paper-veil, rgba(255, 255, 255, .9)); box-shadow: var(--shadow, 0 18px 45px rgba(42, 26, 48, .16)); }
    .hero { padding: 34px 26px 28px; text-align: center; background: linear-gradient(135deg, rgba(255, 255, 255, .8), transparent 62%); }
    .eyebrow { margin: 0 0 8px; color: var(--pink, #e9407b); font-size: 11px; font-weight: 800; letter-spacing: .18em; text-transform: uppercase; }
    h1 { margin: 0 0 10px; color: var(--heading-colour, var(--ink, #2a1a30)); font-family: var(--font-display, 'Fredoka', sans-serif); font-size: clamp(2rem, 7vw, 3rem); line-height: 1.02; }
    .lede { max-width: 370px; margin: 0 auto 18px; color: var(--ink-soft, #6b5673); font-size: 14px; }
    .pill { display: inline-block; padding: 7px 13px; border-radius: 999px; background: var(--pink, #e9407b); color: var(--white, #fff); font-size: 11px; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; }
    .details { padding: 26px; }
    .details h2 { margin: 0 0 14px; color: var(--heading-colour, var(--ink, #2a1a30)); font-family: var(--font-display, 'Fredoka', sans-serif); font-size: 1.15rem; }
    .meta { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin: 0 0 18px; }
    .meta div { padding: 12px 14px; border: 1px solid var(--line, rgba(42, 26, 48, .14)); border-radius: var(--radius-sm, 12px); background: rgba(255, 255, 255, .62); }
    .meta span { display: block; margin-bottom: 3px; color: var(--pink, #e9407b); font-size: 10px; font-weight: 800; letter-spacing: .12em; text-transform: uppercase; }
    .meta strong { display: block; color: var(--ink, #2a1a30); font-size: 13px; }
    .note { margin: 0 0 20px; color: var(--ink-soft, #6b5673); font-size: 13px; }
    .btn { display: inline-block; padding: 12px 24px; border: 0; border-radius: var(--btn-radius, 999px); background: var(--pink, #e9407b); color: var(--white, #fff); font: 800 14px/1 var(--font-body, 'Nunito', sans-serif); cursor: pointer; box-shadow: var(--shadow-sm, 0 8px 20px rgba(42, 26, 48, .1)); }
    .footer { padding: 14px 26px; border-top: 1px solid var(--line, rgba(42, 26, 48, .14)); color: var(--ink-soft, #6b5673); font-size: 11px; text-align: center; }
    @media (max-width: 460px) { body { padding: 14px 10px; } .hero, .details { padding-left: 18px; padding-right: 18px; } .meta { grid-template-columns: 1fr; } }
  </style></head>
  <body><main class="invite">
    <header class="hero">
      <p class="eyebrow">You're invited</p>
      <h1>${title}</h1>
      <p class="lede">Cake, balloons and a whole lot of giggles. Join us for a day full of colour, music and surprises.</p>
      <span class="pill">Birthday celebration</span>
    </header>
    <section class="details">
      <h2>Party details</h2>
      <div class="meta">
        <div><span>When</span><strong>Saturday, 4:00 PM</strong></div>
        <div><span>Where</span><strong>The Garden Room</strong></div>
      </div>
      <p class="note">Please let us know if you can make it. There will be games, snacks and plenty of cake for everyone.</p>
      <button class="btn" type="button">RSVP now</button>
    </section>
    <footer class="footer">Made with love · Little Munchkins</footer>
  </main></body></html>`;
}

function openAiThemePreview(theme) {
  const name = (theme.generatedTheme && theme.generatedTheme.name) || theme.name;
  openModal({
    title: `Preview “${name || 'Custom theme'}”`,
    subtitle: theme.provider ? `${theme.provider}${theme.model ? ` · ${theme.model}` : ''}${theme.mock ? ' · mock mode' : ''}` : 'Generated stylesheet',
    wide: true,
    body: `<iframe title="Theme preview" sandbox="allow-same-origin" style="width:100%;height:360px;border:1px solid var(--line);border-radius:12px;background:#fff" srcdoc="${escapeHtml(
      aiPreviewDoc(theme.css, name)
    )}"></iframe>
    <div class="flex flex-wrap mt-12" style="gap:8px">
      ${theme.palette && theme.palette.primary ? `<span class="badge">${escapeHtml(theme.palette.primary)}</span>` : ''}
      ${theme.palette && theme.palette.secondary ? `<span class="badge">${escapeHtml(theme.palette.secondary)}</span>` : ''}
      ${theme.generatedTheme && theme.generatedTheme.fonts ? `<span class="badge dark">${escapeHtml(theme.generatedTheme.fonts.heading)} + ${escapeHtml(theme.generatedTheme.fonts.body)}</span>` : ''}
      ${theme.generatedTheme && theme.generatedTheme.backgrounds ? `<span class="badge dark">${escapeHtml(themeVibeSummary(theme.generatedTheme).scene)}</span>` : ''}
      ${theme.generatedTheme && theme.generatedTheme.animations ? `<span class="badge dark">${escapeHtml(themeVibeSummary(theme.generatedTheme).motion)}</span>` : ''}
    </div>`,
  });
}

function openAiTestResult(result) {
  const theme = result.theme || {};
  openModal({
    title: 'AI connection test',
    subtitle: `${result.provider} · ${result.model}${result.mock ? ' · mock mode (no API key saved)' : ''}`,
    wide: true,
    body: `<div class="alert ${result.mock ? 'blue' : 'green'}">${
      result.mock
        ? 'No API key is configured, so the built-in mermaid theme was returned. Save a key to test the live provider.'
        : `Generated “${escapeHtml(theme.name || 'Untitled')}” in ${Number(result.attempts) || 1} attempt(s).`
    }</div>
    <iframe title="Generated theme preview" sandbox="allow-same-origin" style="width:100%;height:330px;border:1px solid var(--line);border-radius:12px;background:#fff" srcdoc="${escapeHtml(
      aiPreviewDoc(result.css, theme.name)
    )}"></iframe>`,
  });
}

function aiSettingsPanel(ai, providerRows) {
  const rows = (providerRows || [])
    .map(({ id, label, envVar }) => {
      const cfg = (ai.providers && ai.providers[id]) || {};
      return `<div class="card card-pad stack-8" data-ai-provider="${escapeHtml(id)}">
        <div class="flex" style="justify-content:space-between;align-items:center;gap:8px">
          <div><strong>${escapeHtml(label)}</strong><div class="small muted mono">${escapeHtml(envVar || '')}</div></div>
          <label class="small"><input type="checkbox" name="enabled_${escapeHtml(id)}" ${cfg.enabled ? 'checked' : ''} /> Enabled</label>
        </div>
        <div class="field"><label for="key_${escapeHtml(id)}">API key</label>
          <div class="flex" style="gap:6px">
            <input class="input" id="key_${escapeHtml(id)}" name="key_${escapeHtml(id)}" type="password" autocomplete="off" placeholder="${escapeHtml(
              cfg.hasKey ? cfg.keyMask : 'Not set'
            )}" />
            <button class="btn btn-sm btn-ghost" type="button" data-ai-reveal="${escapeHtml(id)}" ${cfg.hasKey ? '' : 'disabled'}>Reveal</button>
          </div>
          <span class="hint">${cfg.hasKey ? (cfg.keySource === 'env' ? 'Using the environment variable' : 'Saved in config/platform.ai') : 'Not set — mock mode'}</span>
        </div>
        <div class="field"><label for="model_${escapeHtml(id)}">Text model</label>
          <input class="input" id="model_${escapeHtml(id)}" name="model_${escapeHtml(id)}" value="${escapeHtml(cfg.model || '')}" list="models_${escapeHtml(id)}" />
          <datalist id="models_${escapeHtml(id)}">${(cfg.models || [])
            .map((model) => `<option value="${escapeHtml(model)}"></option>`)
            .join('')}</datalist>
        </div>
        ${
          cfg.supportsImage
            ? `<div class="field"><label for="image_model_${escapeHtml(id)}">Image model</label>
          <input class="input" id="image_model_${escapeHtml(id)}" name="imageModel_${escapeHtml(id)}" value="${escapeHtml(
            cfg.imageModel || ''
          )}" list="image_models_${escapeHtml(id)}" />
          <datalist id="image_models_${escapeHtml(id)}">${(cfg.imageModels || [])
            .map((model) => `<option value="${escapeHtml(model)}"></option>`)
            .join('')}</datalist>
          <span class="hint">Used by AI Image Card and future picture elements.</span></div>`
            : '<div class="field"><span class="hint">This provider is text-only.</span></div>'
        }
      </div>`;
    })
    .join('');

  return `<form class="card card-pad stack-12 mb-16" id="ai-settings-form">
    <div class="page-head" style="margin:0">
      <div><h3>AI provider settings</h3><p>Saved to <span class="mono">config/platform.ai</span>. Every new parent theme uses the active provider.</p></div>
      <div class="flex" style="gap:6px">
        <button class="btn btn-sm btn-ghost" type="button" id="ai-test">Test connection</button>
        <button class="btn btn-sm btn-primary" type="submit">Save AI settings</button>
      </div>
    </div>
    <div class="inline-3">
      <label class="field"><span>AI theme generation</span>
        <span class="small"><input type="checkbox" name="enabled" ${ai.enabled ? 'checked' : ''} /> Enabled globally</span>
      </label>
      <div class="field"><label for="ai-provider">Active provider</label>
        <select class="select" id="ai-provider" name="activeProvider">
          ${(providerRows || [])
            .filter((row) => {
              const cfg = (ai.providers && ai.providers[row.id]) || {};
              return cfg.supportsText !== false;
            })
            .map(
              ({ id, label }) =>
                `<option value="${escapeHtml(id)}" ${id === ai.activeProvider ? 'selected' : ''}>${escapeHtml(
                  label
                )}</option>`
            )
            .join('')}
        </select>
      </div>
      <div class="field"><label for="ai-cost">Cost per theme (₹)</label>
        <input class="input" id="ai-cost" name="costToParent" type="number" min="0" max="100000" step="1" value="${Number(
          ai.costToParent
        ) || 0}" />
        <span class="hint">Plans with <span class="mono">aiTheme: true</span> skip this charge.</span>
      </div>
      <div class="field"><label for="ai-image-provider">Active image provider</label>
        <select class="select" id="ai-image-provider" name="activeImageProvider">
          ${(providerRows || [])
            .filter((row) => {
              const cfg = (ai.providers && ai.providers[row.id]) || {};
              return cfg.supportsImage !== false;
            })
            .map(
              ({ id, label }) =>
                `<option value="${escapeHtml(id)}" ${id === ai.activeImageProvider ? 'selected' : ''}>${escapeHtml(
                  label
                )}</option>`
            )
            .join('')}
        </select>
        <span class="hint">Powers AI Image Card and picture top-ups. DeepSeek and Anthropic stay text-only.</span>
      </div>
    </div>
    <div class="grid grid-3">${rows}</div>
  </form>`;
}

function wireAiSettings(root, providerRows) {
  const form = root.querySelector('#ai-settings-form');
  if (!form) return;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    runAction(form.querySelector('button[type="submit"]'), async () => {
      const providers = {};
      (providerRows || []).forEach(({ id }) => {
        providers[id] = {
          apiKey: fieldValue(form, `key_${id}`),
          model: fieldValue(form, `model_${id}`),
          imageModel: fieldValue(form, `imageModel_${id}`),
          enabled: fieldChecked(form, `enabled_${id}`),
        };
      });
      await api('/api/super/ai-settings', {
        method: 'PUT',
        body: JSON.stringify({
          enabled: fieldChecked(form, 'enabled'),
          activeProvider: fieldValue(form, 'activeProvider'),
          activeImageProvider: fieldValue(form, 'activeImageProvider'),
          costToParent: fieldNumber(form, 'costToParent', 499),
          providers,
        }),
      });
      toast('AI settings saved.', 'success');
      await refreshCurrent();
    });
  });

  form.querySelector('#ai-test')?.addEventListener('click', (event) => {
    runAction(event.currentTarget, async () => {
      const result = await api('/api/super/ai-themes/test', {
        method: 'POST',
        body: JSON.stringify({ provider: fieldValue(form, 'activeProvider') }),
      });
      openAiTestResult(result);
    });
  });

  form.querySelectorAll('[data-ai-reveal]').forEach((button) => {
    button.addEventListener('click', async () => {
      const provider = button.dataset.aiReveal;
      try {
        const result = await api('/api/super/ai-settings/reveal', {
          method: 'POST',
          body: JSON.stringify({ provider }),
        });
        const input = form.querySelector(`#key_${provider}`);
        if (input) {
          input.type = 'text';
          input.value = result.apiKey || '';
        }
        toast('API key revealed. This was written to the audit log.', 'success', 5000);
      } catch (error) {
        reportError(error);
      }
    });
  });
}


async function approveAiTheme(theme, button) {
  const target = theme.tenantSlug ? `the site “${theme.tenantSlug}”` : 'the theme catalogue';
  const confirmed = await askConfirm({
    title: 'Publish this theme?',
    message: `“${theme.name}” will be compiled to CSS and applied to ${target} immediately. The parent will be emailed.`,
    confirmLabel: 'Approve & publish',
  });
  if (!confirmed) return;
  runAction(button, async () => {
    const result = await api(`/api/super/ai-themes/${encodeURIComponent(theme.id)}/approve`, {
      method: 'POST',
      body: JSON.stringify({
        slug: theme.approvedThemeId || theme.slug || '',
        tenantSlug: theme.tenantSlug || '',
        name: theme.name,
        tier: 'premium',
        note: theme.reviewNote || '',
      }),
    });
    toast(`Published as “${result.slug}”${result.emailStatus === 'sent' ? ' — parent emailed.' : '.'}`, 'success', 5200);
    await refreshCurrent();
  });
}

function rejectAiTheme(theme) {
  const refundable = theme.payment && theme.payment.status === 'paid';
  const wrap = openModal({
    title: `Reject “${theme.name}”`,
    subtitle: 'The reason is included in the parent email.',
    body: `<div class="field"><label for="ai-reject-reason">Reason</label>
      <textarea class="textarea" id="ai-reject-reason" rows="4" maxlength="1000" placeholder="The colours were too dark for small screens…">${escapeHtml(
        theme.reviewNote || ''
      )}</textarea>
      <span class="hint">${refundable ? `₹${number(theme.cost)} will be refunded to the parent.` : 'No paid charge is attached to this theme.'}</span>
    </div>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn btn-danger" type="button" id="ai-reject-submit">Reject${refundable ? ' & refund' : ''}</button>`,
  });
  wrap.querySelector('#ai-reject-submit').addEventListener('click', (event) => {
    runAction(event.currentTarget, async () => {
      const note = String(wrap.querySelector('#ai-reject-reason').value || '').trim();
      const result = await api(`/api/super/ai-themes/${encodeURIComponent(theme.id)}/reject`, {
        method: 'POST',
        body: JSON.stringify({ note }),
      });
      closeOverlay();
      const refund = result.refund && result.refund.ok && result.refund.amount ? ` ₹${number(result.refund.amount)} refunded.` : '';
      toast(`Theme rejected.${refund}`, 'success', 5200);
      await refreshCurrent();
    });
  });
}


function openAiElementEditor(element, isNew) {
  const current = element || {
    id: '',
    name: '',
    icon: '✨',
    tagline: '',
    description: '',
    outputLabel: 'AI element',
    outputKind: 'text',
    dailyLimit: 8,
    enabled: true,
    fields: [],
    system: '',
  };
  const wrap = openModal({
    title: isNew ? 'New AI element' : `Edit ${current.name}`,
    subtitle: 'Custom elements use a generic title, summary, sections and checklist result. Image and video kinds map to the matching provider flow.',
    wide: true,
    body: `<form id="ai-element-def-form" class="stack-12">
      <div class="inline-3">
        <div class="field"><label for="aie-id">Element id</label>
          <input class="input" id="aie-id" name="id" maxlength="40" value="${escapeHtml(current.id || '')}" ${
            isNew ? 'required' : 'disabled'
          } placeholder="thank-you-planner" />
          <span class="hint">Permanent lowercase key used by plans.</span></div>
        <div class="field"><label for="aie-name">Name</label>
          <input class="input" id="aie-name" name="name" maxlength="80" value="${escapeHtml(current.name || '')}" required /></div>
        <div class="field"><label for="aie-icon">Icon</label>
          <input class="input" id="aie-icon" name="icon" maxlength="12" value="${escapeHtml(current.icon || '✨')}" /></div>
      </div>
      <div class="inline-3">
        <div class="field"><label for="aie-kind">Output kind</label>
          <select class="select" id="aie-kind" name="outputKind">
            ${['text', 'image', 'video']
              .map(
                (kind) =>
                  `<option value="${kind}" ${current.outputKind === kind ? 'selected' : ''}>${kind}</option>`
              )
              .join('')}
          </select></div>
        <div class="field"><label for="aie-limit">Daily limit per site</label>
          <input class="input" id="aie-limit" name="dailyLimit" type="number" min="1" max="1000" value="${Number(
            current.dailyLimit || 8
          )}" /></div>
        <label class="check" style="align-self:end"><input type="checkbox" id="aie-enabled" name="enabled" ${
          current.enabled !== false ? 'checked' : ''
        } /> Visible to parents</label>
      </div>
      <div class="field"><label for="aie-tagline">Tagline</label>
        <input class="input" id="aie-tagline" name="tagline" maxlength="160" value="${escapeHtml(current.tagline || '')}" /></div>
      <div class="field"><label for="aie-description">What it does</label>
        <textarea class="textarea" id="aie-description" name="description" maxlength="600" rows="3">${escapeHtml(
          current.description || ''
        )}</textarea></div>
      <div class="field"><label for="aie-output-label">Result label</label>
        <input class="input" id="aie-output-label" name="outputLabel" maxlength="80" value="${escapeHtml(
          current.outputLabel || ''
        )}" /></div>
      <div class="field"><label for="aie-fields">Form fields (JSON)</label>
        <textarea class="textarea mono" id="aie-fields" name="fields" rows="4" spellcheck="false">${escapeHtml(
          JSON.stringify(current.fields || [], null, 2)
        )}</textarea>
        <span class="hint">Array of { name, label, type: text|number|select, options?, defaultValue? }. Maximum 8 fields.</span></div>
      <div class="field"><label for="aie-system">Extra AI instruction (optional)</label>
        <textarea class="textarea" id="aie-system" name="system" maxlength="4000" rows="3">${escapeHtml(
          current.system || ''
        )}</textarea></div>
    </form>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn btn-primary" type="button" id="aie-save">${isNew ? 'Create element' : 'Save element'}</button>`,
  });
  wrap.querySelector('#aie-save')?.addEventListener('click', () => {
    const form = wrap.querySelector('#ai-element-def-form');
    let fields = [];
    try {
      fields = JSON.parse(fieldValue(form, 'fields') || '[]');
      if (!Array.isArray(fields)) throw new Error('Fields must be an array.');
    } catch (error) {
      toast(`Fields JSON: ${error.message}`, 'error');
      return;
    }
    runAction(wrap.querySelector('#aie-save'), async () => {
      const body = {
        id: isNew ? fieldValue(form, 'id') : current.id,
        name: fieldValue(form, 'name'),
        icon: fieldValue(form, 'icon'),
        tagline: fieldValue(form, 'tagline'),
        description: fieldValue(form, 'description'),
        outputLabel: fieldValue(form, 'outputLabel'),
        outputKind: fieldValue(form, 'outputKind'),
        dailyLimit: fieldNumber(form, 'dailyLimit', 8),
        enabled: fieldChecked(form, 'enabled'),
        fields,
        system: fieldValue(form, 'system'),
      };
      await api(isNew ? '/api/super/ai-elements' : `/api/super/ai-elements/${encodeURIComponent(current.id)}`, {
        method: isNew ? 'POST' : 'PUT',
        body: JSON.stringify(body),
      });
      closeOverlay();
      toast(isNew ? 'AI element created.' : 'AI element updated.', 'success');
      await refreshCurrent();
    });
  });
}

async function renderAiThemes(params) {
  const status = params?.get('status') || 'pending';
  const [data, settings, elementData] = await Promise.all([
    api(`/api/super/ai-themes?status=${encodeURIComponent(status)}`),
    api('/api/super/ai-settings'),
    api('/api/super/ai-elements'),
  ]);
  const themes = data.themes || [];
  const tenants = data.tenants || [];
  const counts = data.counts || { all: 0, pending: 0, approved: 0, rejected: 0 };
  const providerRows = settings.providers || [];
  const ai = settings.ai || { enabled: false, activeProvider: '', costToParent: 0, providers: {} };
  const elements = elementData.elements || [];
  const elementUsage = elementData.usage || { requests: 0, tokens: 0, images: 0, byElement: [], byTenant: [] };
  const activeLabel = (providerRows.find((row) => row.id === ai.activeProvider) || {}).label || ai.activeProvider;
  const activeCfg = (ai.providers && ai.providers[ai.activeProvider]) || {};
  const mode = !ai.enabled ? 'Disabled' : activeCfg.hasKey ? 'Live' : 'Mock mode (no key)';

  const tabs = ['pending', 'approved', 'rejected', 'all']
    .map(
      (key) => `<button class="btn btn-sm ${status === key ? 'btn-primary' : 'btn-ghost'}" type="button" data-theme-status="${key}">
        ${key === 'all' ? 'All' : key[0].toUpperCase() + key.slice(1)} <span class="small">${number(counts[key] || 0)}</span></button>`
    )
    .join('');

  const rows = themes
    .map((theme) => {
      const [primary, secondary] = themePalette(theme.palette || {});
      const swatch = theme.generatedTheme && theme.generatedTheme.colors
        ? [theme.generatedTheme.colors.primary, theme.generatedTheme.colors.secondary]
        : [primary, secondary];
      const provider = theme.provider
        ? `<span class="badge dark">${escapeHtml(theme.provider)}${theme.mock ? ' · mock' : ''}</span>`
        : '';
      const actions = `<div class="flex" style="gap:4px;justify-content:flex-end">
        <button class="btn btn-xs btn-ghost" type="button" data-theme-preview="${escapeHtml(theme.id)}">Preview</button>
        <button class="btn btn-xs btn-ghost" type="button" data-theme-open="${escapeHtml(theme.id)}">Review</button>
        ${
          theme.status === 'pending'
            ? `<button class="btn btn-xs btn-primary" type="button" data-theme-approve="${escapeHtml(theme.id)}">Approve</button>
               <button class="btn btn-xs btn-danger" type="button" data-theme-reject="${escapeHtml(theme.id)}">Reject</button>`
            : ''
        }
      </div>`;
      return `<tr>
        <td><span style="display:inline-block;width:30px;height:30px;border-radius:9px;border:1px solid var(--line);background:linear-gradient(135deg,${escapeHtml(swatch[0])},${escapeHtml(swatch[1])})"></span></td>
        <td><strong>${escapeHtml(theme.name)}</strong><div class="small muted">${escapeHtml(theme.description || '').slice(0, 70)}</div></td>
        <td>${theme.tenantSlug ? `<span class="mono small">${escapeHtml(theme.tenantSlug)}</span>` : '<span class="muted small">Shared</span>'}</td>
        <td class="small">${escapeHtml(theme.prompt || '—').slice(0, 90)}</td>
        <td class="small">${dateTimeLabel(theme.createdAt)}</td>
        <td>${themeStatusBadge(theme.status)} ${provider}</td>
        <td class="right">${actions}</td>
      </tr>`;
    })
    .join('');

  const table = themes.length
    ? `<div class="table-wrap"><table class="table">
        <thead><tr><th style="width:44px">Preview</th><th>Theme</th><th>Parent</th><th>Prompt</th><th>Submitted</th><th>Status</th><th class="right">Actions</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`
    : emptyState(
        'No themes here',
        status === 'pending'
          ? 'A theme appears the moment a parent generates one.'
          : 'Try another status tab.',
        '🎨'
      );
  const elementRows = elements
    .map(
      (element) => `<tr>
        <td><span style="font-size:1.2rem">${escapeHtml(element.icon || '✨')}</span> <strong>${escapeHtml(
          element.name
        )}</strong><div class="small muted mono">${escapeHtml(element.id)}${element.custom ? ' · custom' : ''}</div></td>
        <td><span class="badge ${element.outputKind === 'image' ? 'teal' : element.outputKind === 'video' ? 'violet' : 'blue'}">${escapeHtml(
          element.outputKind || 'text'
        )}</span></td>
        <td><div class="small">${escapeHtml(element.description || element.tagline || '')}</div><div class="small muted">${escapeHtml(
          (element.fields || []).map((field) => field.label || field.name).join(' · ') || 'prompt only'
        )}</div></td>
        <td class="num">${number(element.dailyLimit)}/day</td>
        <td class="num">${number(element.usage.requests)}<div class="small muted">${number(
          element.usage.tokens
        )} tokens</div></td>
        <td>${statusBadge(element.enabled === false ? 'disabled' : 'active')}</td>
        <td><div class="actions">
          <button class="btn btn-xs btn-ghost" type="button" data-ai-element-edit="${escapeHtml(
            element.id
          )}">Edit</button>
          <button class="btn btn-xs btn-link danger" type="button" data-ai-element-delete="${escapeHtml(
            element.id
          )}">Delete</button>
        </div></td>
      </tr>`
    )
    .join('');

  const tenantUsageRows = (elementUsage.byTenant || [])
    .slice(0, 8)
    .map(
      (row) => `<tr>
        <td><strong>${escapeHtml(row.name)}</strong><div class="small muted mono">${escapeHtml(row.slug)}</div></td>
        <td>${escapeHtml(row.planId || '—')}</td>
        <td class="num">${number(row.requests)}</td>
        <td class="num">${number(row.tokens)}</td>
        <td class="num">${number(row.images)}</td>
      </tr>`
    )
    .join('');

  root.innerHTML = `${pageHeader(
    'ai-themes',
    '<button class="btn btn-sm btn-primary" type="button" id="ai-element-new">New AI element</button>'
  )}
    <div class="alert blue mb-16">
      This is the full AI catalogue: text elements, <strong>AI Image Card</strong> (real provider-generated pictures) and
      <strong>AI Party Reel</strong> (scene plan plus browser video export). AI Themes still has a human review queue.
      Plan access is controlled under <strong>Plans &amp; pricing</strong>; usage budgets are shown here.
    </div>
    ${aiSettingsPanel(ai, providerRows)}
    <div class="alert ${ai.enabled ? 'blue' : 'gold'} mb-16">
      Active text provider <strong>${escapeHtml(activeLabel || '—')}</strong> · ${escapeHtml(mode)}
      · Active image provider <strong>${escapeHtml(ai.activeImageProvider || '—')}</strong>
      · Parent price <strong>${ai.costToParent > 0 ? money(ai.costToParent) : 'Free'}</strong>
      ${settings.updatedAt ? ` · last saved ${timeAgo(settings.updatedAt)}` : ''}
    </div>
    <div class="grid grid-4 mb-16">
      <div class="card kpi"><div class="kpi-label">AI elements</div><div class="kpi-value">${number(
        elements.length
      )}</div><div class="kpi-sub">${number(elementData.builtinCount || 0)} built-in + custom</div><span class="kpi-icon">✨</span></div>
      <div class="card kpi teal"><div class="kpi-label">Requests</div><div class="kpi-value">${number(
        elementUsage.requests
      )}</div><div class="kpi-sub">All AI runs recorded</div><span class="kpi-icon">⚡</span></div>
      <div class="card kpi violet"><div class="kpi-label">Tokens used</div><div class="kpi-value">${number(
        elementUsage.tokens
      )}</div><div class="kpi-sub">Estimated provider consumption</div><span class="kpi-icon">🪙</span></div>
      <div class="card kpi gold"><div class="kpi-label">Pictures</div><div class="kpi-value">${number(
        elementUsage.images
      )}</div><div class="kpi-sub">Image generations</div><span class="kpi-icon">🖼️</span></div>
    </div>
    <div class="card mb-16">
      <div class="page-head" style="margin:0 0 12px"><div><h3 style="margin:0">AI element catalogue</h3><p class="small muted">Every element, what it creates and how much it has been used.</p></div></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Element</th><th>Kind</th><th>What it does</th><th>Limit</th><th>Usage</th><th>State</th><th class="right">Actions</th></tr></thead><tbody>${
        elementRows || '<tr class="empty-row"><td colspan="7">No AI elements configured.</td></tr>'
      }</tbody></table></div>
    </div>
    <div class="grid grid-2 mb-16">
      <div class="card card-pad"><h3 style="margin-top:0">Usage by site</h3>
        <div class="table-wrap"><table><thead><tr><th>Site</th><th>Plan</th><th>Requests</th><th>Tokens</th><th>Pictures</th></tr></thead><tbody>${
          tenantUsageRows || '<tr class="empty-row"><td colspan="5">No AI usage yet.</td></tr>'
        }</tbody></table></div>
      </div>
      <div class="card card-pad"><h3 style="margin-top:0">AI Themes review</h3>
        <div class="grid grid-2">
          <div><div class="small muted">Pending</div><div class="kpi-value">${number(counts.pending)}</div></div>
          <div><div class="small muted">Approved</div><div class="kpi-value">${number(counts.approved)}</div></div>
          <div><div class="small muted">Rejected</div><div class="kpi-value">${number(counts.rejected)}</div></div>
          <div><div class="small muted">All submissions</div><div class="kpi-value">${number(counts.all)}</div></div>
        </div>
      </div>
    </div>
    <div class="toolbar mb-16">
      <div class="flex flex-wrap" style="gap:6px">${tabs}</div>
      <button class="btn btn-sm" type="button" id="theme-new">New theme submission</button>
    </div>
    ${table}`;

  wireAiSettings(root, providerRows);
  root.querySelectorAll('[data-ai-element-edit]').forEach((button) => {
    button.addEventListener('click', () =>
      openAiElementEditor(elements.find((row) => row.id === button.dataset.aiElementEdit), false)
    );
  });
  root.querySelectorAll('[data-ai-element-delete]').forEach((button) => {
    button.addEventListener('click', async () => {
      const ok = await askConfirm({
        title: `Delete ${button.dataset.aiElementDelete}?`,
        message: 'The element disappears from parent dashboards. Existing generated records are kept.',
        confirmLabel: 'Delete AI element',
        danger: true,
      });
      if (!ok) return;
      runAction(button, async () => {
        await api(`/api/super/ai-elements/${encodeURIComponent(button.dataset.aiElementDelete)}`, {
          method: 'DELETE',
        });
        toast('AI element deleted.', 'success');
        await refreshCurrent();
      });
    });
  });
  document.getElementById('ai-element-new')?.addEventListener('click', () => openAiElementEditor(null, true));
  const find = (id) => themes.find((row) => row.id === id);
  root.querySelectorAll('[data-theme-status]').forEach((button) =>
    button.addEventListener('click', () =>
      setQueryParam('status', button.dataset.themeStatus === 'all' ? '' : button.dataset.themeStatus)
    )
  );
  root.querySelectorAll('[data-theme-preview]').forEach((button) => {
    const theme = find(button.dataset.themePreview);
    button.addEventListener('click', () => theme && openAiThemePreview(theme));
  });
  root.querySelectorAll('[data-theme-open]').forEach((button) => {
    const theme = find(button.dataset.themeOpen);
    button.addEventListener('click', () => theme && openAiThemeEditor(theme, tenants));
  });
  root.querySelectorAll('[data-theme-approve]').forEach((button) => {
    const theme = find(button.dataset.themeApprove);
    button.addEventListener('click', () => theme && approveAiTheme(theme, button));
  });
  root.querySelectorAll('[data-theme-reject]').forEach((button) => {
    const theme = find(button.dataset.themeReject);
    button.addEventListener('click', () => theme && rejectAiTheme(theme));
  });
  document.getElementById('theme-new')?.addEventListener('click', () =>
    openAiThemeEditor({ name: '', status: 'pending', css: '', prompt: '', notes: '', palette: {} }, tenants, { isNew: true })
  );


}


/* --------------------------- phase 4: feature flags --------------------- */

function flagTone(risk) {
  return risk === 'high' ? 'red' : risk === 'medium' ? 'gold' : 'dark';
}

async function renderFlags(params) {
  const data = await api('/api/super/flags');
  const flags = data.flags || [];
  const tenants = data.tenants || [];
  const overrides = data.overrides || {};
  const selected = params?.get('tenant') || '';
  const selectedFlags = selected ? overrides[selected] || {} : null;
  const enabled = flags.filter((flag) => flag.enabled).length;
  const overrideCount = Object.keys(overrides).length;

  const flagRows = flags
    .map(
      (flag) => `<tr>
        <td><strong>${escapeHtml(flag.label)}</strong><div class="small muted">${escapeHtml(flag.description)}</div></td>
        <td><span class="badge ${flagTone(flag.risk)}">${escapeHtml(flag.risk)} risk</span></td>
        <td><label class="switch"><input type="checkbox" data-flag-toggle="${escapeHtml(flag.key)}" ${flag.enabled ? 'checked' : ''} /><span></span></label></td>
        <td><input class="input input-sm" data-flag-note="${escapeHtml(flag.key)}" value="${escapeHtml(flag.note || '')}" placeholder="Why did this change?" maxlength="300" /></td>
        <td class="small muted">${escapeHtml(flag.updatedBy || '—')}<br />${timeAgo(flag.updatedAt)}</td>
      </tr>`
    )
    .join('');

  const overrideRows = Object.entries(overrides)
    .map(
      ([tenant, values]) =>
        `<div class="flex flex-wrap" style="gap:6px;align-items:center;padding:6px 0;border-bottom:1px solid var(--line)">
          <a class="btn btn-sm btn-link" href="#features?tenant=${encodeURIComponent(tenant)}">${escapeHtml(tenant)}</a>
          ${Object.entries(values).map(([key, value]) => `<span class="badge ${value ? 'green' : 'red'}">${escapeHtml(key)}: ${value ? 'on' : 'off'}</span>`).join('')}
          <button class="btn btn-sm btn-ghost" type="button" data-override-remove="${escapeHtml(tenant)}" style="margin-left:auto">Remove</button>
        </div>`
    )
    .join('');

  const overrideFields = flags
    .map(
      (flag) => `<div class="field"><label for="override-${escapeHtml(flag.key)}">${escapeHtml(flag.label)}</label>
        <select class="select" id="override-${escapeHtml(flag.key)}" name="${escapeHtml(flag.key)}">
          <option value="inherit">Inherit (${flag.enabled ? 'on' : 'off'})</option>
          <option value="true" ${selectedFlags?.[flag.key] === true ? 'selected' : ''}>On for this tenant</option>
          <option value="false" ${selectedFlags?.[flag.key] === false ? 'selected' : ''}>Off for this tenant</option>
        </select></div>`
    )
    .join('');

  root.innerHTML = `${pageHeader('features')}
    <div class="grid grid-3 mb-16">
      <div class="card kpi teal"><div class="kpi-label">Enabled globally</div><div class="kpi-value">${number(enabled)}</div><div class="kpi-sub">of ${number(flags.length)} flags</div><span class="kpi-icon">🚩</span></div>
      <div class="card kpi pink"><div class="kpi-label">Disabled</div><div class="kpi-value">${number(flags.length - enabled)}</div><div class="kpi-sub">Off for every tenant</div><span class="kpi-icon">⛔</span></div>
      <div class="card kpi gold"><div class="kpi-label">Tenant overrides</div><div class="kpi-value">${number(overrideCount)}</div><div class="kpi-sub">Updated ${timeAgo(data.updatedAt)} · ${escapeHtml(data.updatedBy || '—')}</div><span class="kpi-icon">🔧</span></div>
    </div>
    <div class="card mb-16">
      <div class="card-body" style="padding-bottom:0"><h3 style="margin-top:0">Global flags</h3></div>
      <div class="table-wrap"><table><thead><tr><th>Flag</th><th>Risk</th><th>State</th><th>Change note</th><th>Updated</th></tr></thead><tbody>${flagRows}</tbody></table></div>
    </div>
    <div class="grid grid-2">
      <div class="card card-pad stack-8">
        <h3 style="margin:0">Tenant override</h3>
        <div class="field"><label for="override-tenant">Tenant</label>
          <select class="select" id="override-tenant" name="tenant">
            <option value="">Choose a tenant…</option>
            ${tenants.map((tenant) => `<option value="${escapeHtml(tenant.slug)}" ${selected === tenant.slug ? 'selected' : ''}>${escapeHtml(tenant.name)} (${escapeHtml(tenant.slug)})</option>`).join('')}
          </select></div>
        ${selected ? `<form id="override-form" class="stack-12"><div class="alert blue">Overrides win over global state only for this tenant. Choose “Inherit” to follow the global switch.</div>${overrideFields}<button class="btn btn-primary btn-sm" type="submit">Save overrides</button></form>` : '<p class="small muted">Pick a tenant to review or edit its overrides.</p>'}
      </div>
      <div class="card card-pad stack-8">
        <h3 style="margin:0">Active overrides</h3>
        ${overrideRows || '<p class="small muted">No tenant overrides yet.</p>'}
      </div>
    </div>`;

  document.getElementById('override-tenant')?.addEventListener('change', (event) => setQueryParam('tenant', event.currentTarget.value));
  document.getElementById('override-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await api(`/api/super/flags/overrides/${encodeURIComponent(selected)}`, {
        method: 'PUT',
        body: JSON.stringify({
          flags: Object.fromEntries(flags.map((flag) => [flag.key, fieldValue(form, flag.key)])),
        }),
      });
      toast('Tenant overrides saved.', 'success');
      await refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });
  root.querySelectorAll('[data-override-remove]').forEach((button) => {
    button.addEventListener('click', async () => {
      try {
        await api(`/api/super/flags/overrides/${encodeURIComponent(button.dataset.overrideRemove)}`, { method: 'DELETE' });
        toast('Override removed.', 'success');
        await refreshCurrent();
      } catch (error) {
        reportError(error);
      }
    });
  });
  root.querySelectorAll('[data-flag-toggle]').forEach((input) => {
    input.addEventListener('change', async () => {
      const key = input.dataset.flagToggle;
      const note = root.querySelector(`[data-flag-note="${key}"]`)?.value || '';
      input.disabled = true;
      try {
        await api(`/api/super/flags/${encodeURIComponent(key)}`, {
          method: 'PUT',
          body: JSON.stringify({ enabled: input.checked, note }),
        });
        toast(`${key} ${input.checked ? 'enabled' : 'disabled'} globally.`, 'success');
        await refreshCurrent();
      } catch (error) {
        input.checked = !input.checked;
        reportError(error);
      } finally {
        input.disabled = false;
      }
    });
  });
}


/* ----------------------------- phase 4: site mode ----------------------- */

const SITE_MODE_OPTIONS = [
  {
    id: 'live',
    icon: '✅',
    label: 'Live',
    tone: 'green',
    text: 'The real landing page, sign-up wizard and every published birthday site are open.',
  },
  {
    id: 'maintenance',
    icon: '🚧',
    label: 'Maintenance',
    tone: 'gold',
    text: 'Public pages show the 503 maintenance experience. Admins and health probes stay online.',
  },
  {
    id: 'upcoming',
    icon: '🚀',
    label: 'Coming soon',
    tone: 'violet',
    text: 'Public pages show the interactive launch teaser with a 200 response and noindex.',
  },
];

function siteModeCard(option, presence) {
  const active = presence.mode === option.id;
  return `<button class="card card-pad stack-8" type="button" data-site-mode="${option.id}" aria-pressed="${active}"
      style="text-align:left;border:2px solid ${
        active ? 'var(--pink)' : 'var(--line)'
      };background:${active ? 'var(--pink-soft)' : '#fff'};cursor:pointer">
    <div class="flex" style="justify-content:space-between;align-items:center;gap:8px">
      <h3 style="margin:0">${option.icon} ${option.label}</h3>
      <span class="badge ${active ? option.tone : 'dark'}">${active ? 'Current' : 'Switch'}</span>
    </div>
    <p class="small muted" style="margin:0">${escapeHtml(option.text)}</p>
  </button>`;
}

function siteModeOverviewHtml(current) {
  const tone = current.mode === 'live' ? 'green' : current.mode === 'upcoming' ? 'blue' : 'red';
  return `<div class="alert ${tone} mb-16" style="align-items:center">
      <strong>Site mode: ${escapeHtml(current.modeLabel || current.mode)}</strong>
      <span class="small">${
        current.mode === 'live'
          ? 'Public traffic is serving normally.'
          : `Holding page active since ${dateTimeLabel(current.startsAt)}.`
      } Last changed ${timeAgo(current.updatedAt)} by ${escapeHtml(current.updatedBy || '—')}.</span>
    </div>
    <div class="grid grid-3 mb-16">${SITE_MODE_OPTIONS.map((option) =>
      siteModeCard(option, current)
    ).join('')}</div>`;
}

function siteModeStudioHtml(current) {
  return `<div class="card card-pad mb-16 stack-12">
      <div class="flex flex-wrap" style="justify-content:space-between;align-items:flex-start;gap:12px">
        <div>
          <h3 style="margin:0">Holding page studio</h3>
          <p class="small muted" style="margin:4px 0 0">Every line of copy, both buttons, the countdown, colours, confetti, balloons and sparkles are editable here. Drafts never touch the live site.</p>
        </div>
        <a class="btn btn-sm btn-link" href="#content">Also in Content →</a>
      </div>
      <div class="grid grid-2">
        ${holdingPageCard('maintenance', current, { allowReset: true })}
        ${holdingPageCard('upcoming', current, { allowReset: true })}
      </div>
    </div>`;
}

function siteModeCoffeeHtml(current) {
  const support = current.support || {};
  const preview =
    support.enabled && support.url
      ? `<a class="btn btn-sm btn-soft" href="${escapeHtml(
          support.url
        )}" target="_blank" rel="noopener noreferrer">Open coffee link ↗</a>`
      : '';
  return `<form class="card card-pad stack-12" id="coffee-form">
      <div class="flex" style="justify-content:space-between;align-items:center;gap:8px">
        <h3 style="margin:0">☕ Buy me a coffee link</h3>
        <span class="badge ${support.enabled ? 'green' : 'dark'}">${
          support.enabled ? 'Configured' : 'Off'
        }</span>
      </div>
      <p class="small muted" style="margin:0">Set this here once and it appears in the Super Admin top bar. You can also show it on the holding pages.</p>
      <label class="check"><input type="checkbox" name="enabled" ${
        support.enabled ? 'checked' : ''
      } /> Switch the coffee link on</label>
      <div class="inline-fields">
        <div class="field"><label for="coffee-emoji-input">Emoji</label>
          <input class="input" id="coffee-emoji-input" name="emoji" maxlength="8" value="${escapeHtml(
            support.emoji || '☕'
          )}" /></div>
        <div class="field"><label for="coffee-label-input">Button label</label>
          <input class="input" id="coffee-label-input" name="label" maxlength="50" value="${escapeHtml(
            support.label || 'Buy me a coffee'
          )}" /></div>
      </div>
      <div class="field"><label for="coffee-url-input">Link URL</label>
        <input class="input" id="coffee-url-input" name="url" maxlength="500" placeholder="https://buymeacoffee.com/yourname" value="${escapeHtml(
          support.url || ''
        )}" /></div>
      <div class="field"><label for="coffee-note-input">Tooltip / holding-page note</label>
        <textarea class="textarea" id="coffee-note-input" name="note" rows="2" maxlength="180">${escapeHtml(
          support.note || ''
        )}</textarea></div>
      <div class="flex flex-wrap" style="gap:10px 20px">
        <label class="check"><input type="checkbox" name="showInSuperAdmin" ${
          support.showInSuperAdmin ? 'checked' : ''
        } /> Show in the Super Admin top bar</label>
        <label class="check"><input type="checkbox" name="showOnHoldingPage" ${
          support.showOnHoldingPage ? 'checked' : ''
        } /> Show on holding pages</label>
      </div>
      <div class="flex flex-wrap" style="justify-content:space-between;align-items:center;gap:8px">
        <span>${preview}</span>
        <button class="btn btn-primary btn-sm" type="submit">Save coffee link</button>
      </div>
    </form>`;
}

function siteModeTrafficHtml(current) {
  return `<div class="card card-pad stack-12">
      <h3 style="margin:0">Traffic controls</h3>
      <form id="maintenance-settings" class="stack-12">
        <label class="check"><input type="checkbox" name="allowAdminIps" ${
          current.allowAdminIps ? 'checked' : ''
        } /> Let localhost and configured admin IPs bypass the holding page</label>
        <div class="alert blue">The Super Admin console, login, health probes and webhooks are always reachable. Turn this bypass off to see exactly what visitors see from your own browser.</div>
        <button class="btn btn-primary btn-sm" type="submit">Save traffic controls</button>
      </form>
      <div class="alert green">Coming soon returns a friendly 200 page with <code>noindex</code>; Maintenance returns 503 with <code>Retry-After</code>. Both keep search engines out of the holding screen.</div>
      <div class="small muted">Need to speak to visitors? Add a support address to a button or footer note in the page designer.</div>
    </div>`;
}

async function renderMaintenance() {
  const data = await api('/api/super/maintenance');
  const current = data.maintenance || {};
  root.innerHTML = `${pageHeader('maintenance')}
    ${siteModeOverviewHtml(current)}
    ${siteModeStudioHtml(current)}
    <div class="grid grid-2 mb-16">${siteModeCoffeeHtml(current)}${siteModeTrafficHtml(current)}</div>`;
  bindSiteModeActions(current);
  bindHoldingPageActions(current, { allowReset: true });
}

function bindSiteModeActions(current) {
  root.querySelectorAll('[data-site-mode]').forEach((button) => {
    button.addEventListener('click', async () => {
      const mode = button.dataset.siteMode;
      if (!mode || mode === current.mode) return;
      const option = SITE_MODE_OPTIONS.find((row) => row.id === mode);
      if (mode !== 'live') {
        const confirmed = await askConfirm({
          title: `Switch the public site to ${option?.label || mode}?`,
          message:
            mode === 'upcoming'
              ? 'Every public page will show the Coming soon template until you switch back to Live.'
              : 'Every public page will show the maintenance holding page until you switch back to Live.',
          confirmLabel: `Switch to ${option?.label || mode}`,
          danger: true,
        });
        if (!confirmed) return;
      }
      button.disabled = true;
      try {
        await api('/api/super/maintenance', {
          method: 'PUT',
          body: JSON.stringify({ mode }),
        });
        toast(`Site mode switched to ${option?.label || mode}.`, 'success');
        await refreshCurrent();
      } catch (error) {
        button.disabled = false;
        reportError(error);
      }
    });
  });

  document.getElementById('coffee-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    runAction(form.querySelector('button[type="submit"]'), async () => {
      const result = await api('/api/super/maintenance', {
        method: 'PUT',
        body: JSON.stringify({
          support: {
            enabled: fieldChecked(form, 'enabled'),
            label: fieldValue(form, 'label'),
            url: fieldValue(form, 'url'),
            emoji: fieldValue(form, 'emoji'),
            note: fieldValue(form, 'note'),
            showInSuperAdmin: fieldChecked(form, 'showInSuperAdmin'),
            showOnHoldingPage: fieldChecked(form, 'showOnHoldingPage'),
          },
        }),
      });
      syncCoffeeLink(result.maintenance?.support);
      toast('Coffee link saved.', 'success');
      await refreshCurrent();
    });
  });

  document.getElementById('maintenance-settings')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    runAction(form.querySelector('button[type="submit"]'), async () => {
      await api('/api/super/maintenance', {
        method: 'PUT',
        body: JSON.stringify({ allowAdminIps: fieldChecked(form, 'allowAdminIps') }),
      });
      toast('Traffic controls saved.', 'success');
      await refreshCurrent();
    });
  });
}


/* --------------------------- phase 4: system health --------------------- */

function p4Duration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function p4Bytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function healthTone(status) {
  return status === 'operational' ? 'green' : status === 'degraded' ? 'gold' : status === 'maintenance' ? 'blue' : 'red';
}


function healthBackupRows(backups) {
  if (!backups.length) return '<tr class="empty-row"><td colspan="5">No configuration snapshot has been taken yet.</td></tr>';
  return backups
    .map(
      (backup) => `<tr>
        <td><strong>${escapeHtml(backup.label || backup.id)}</strong><div class="small muted">${escapeHtml(backup.id)}</div></td>
        <td class="small">${dateTimeLabel(backup.createdAt)}</td>
        <td class="small">${escapeHtml(backup.createdBy || '—')}</td>
        <td class="small">${number(backup.sizeBytes)} bytes</td>
        <td class="small muted">${Object.entries(backup.collections || {}).map(([key, value]) => `${key} (${number(value)})`).join(' · ') || '—'}</td>
      </tr>`
    )
    .join('');
}

async function renderHealth() {
  const [data, backupData] = await Promise.all([
    api('/api/super/health'),
    api('/api/super/health/backups').catch(() => ({ backups: [] })),
  ]);
  const snapshot = data.snapshot || {};
  const memoryMb = data.environment?.memoryMb || Math.round((snapshot.memory?.rss || 0) / 1024 / 1024);
  const checks = data.checks || [];
  const backups = backupData.backups || [];
  const hourly = data.hourly || [];
  const maxHour = Math.max(1, ...hourly.map((row) => row.count));

  root.innerHTML = `${pageHeader('health', '<button class="btn btn-sm btn-ghost" type="button" id="health-refresh">Refresh now</button>')}
    <div class="grid grid-4 mb-16">
      <div class="card kpi teal"><div class="kpi-label">Uptime</div><div class="kpi-value" style="font-size:1.3rem">${p4Duration(data.environment?.uptimeSeconds || snapshot.uptimeSeconds)}</div><div class="kpi-sub">Node ${escapeHtml(data.environment?.node || snapshot.node || '')}</div><span class="kpi-icon">⏱</span></div>
      <div class="card kpi ${Number(snapshot.errorRate) < 1 ? 'teal' : 'pink'}"><div class="kpi-label">Error rate</div><div class="kpi-value">${Number(snapshot.errorRate || 0).toFixed(2)}%</div><div class="kpi-sub">${number(snapshot.totalErrors)} of ${number(snapshot.totalRequests)} requests</div><span class="kpi-icon">⚠</span></div>
      <div class="card kpi gold"><div class="kpi-label">p95 latency</div><div class="kpi-value">${number(snapshot.p95Ms)}<span class="small"> ms</span></div><div class="kpi-sub">Rolling in-process sample</div><span class="kpi-icon">⚡</span></div>
      <div class="card kpi violet"><div class="kpi-label">Memory</div><div class="kpi-value">${number(memoryMb)}<span class="small"> MB</span></div><div class="kpi-sub">${escapeHtml(data.environment?.env || 'development')} · ${escapeHtml(data.environment?.version || 'dev')}</div><span class="kpi-icon">🧠</span></div>
    </div>
    <div class="grid grid-2 mb-16">
      <div class="card card-pad stack-8">
        <div class="flex" style="justify-content:space-between;align-items:center"><h3 style="margin:0">Service checks</h3><span class="small muted">${escapeHtml(timeAgo(data.at))}</span></div>
        ${checks.map((check) => `<div class="flex" style="gap:10px;align-items:flex-start;padding:6px 0;border-bottom:1px solid var(--line)">
          <span class="badge ${healthTone(check.status)}">${escapeHtml(check.status)}</span>
          <div><strong class="small">${escapeHtml(check.label)}</strong><div class="small muted">${escapeHtml(check.detail || '')}</div></div>
        </div>`).join('')}
      </div>
      <div class="card card-pad stack-8">
        <div class="flex" style="justify-content:space-between;align-items:center"><h3 style="margin:0">24-hour request volume</h3><span class="small muted">${number(hourly.reduce((sum, row) => sum + row.count, 0))} total</span></div>
        <canvas id="health-traffic" height="180" aria-label="Requests per hour"></canvas>
        ${hourly.length ? '' : '<p class="small muted">Telemetry is not available in this process.</p>'}
      </div>
    </div>`;

  root.insertAdjacentHTML('beforeend', `
    <div class="grid grid-2 mb-16">
      <div class="card card-pad stack-8">
        <h3 style="margin:0">Data volumes</h3>
        <div class="grid grid-3" style="gap:8px">
          ${Object.entries(data.counts || {}).map(([name, count]) => `<div class="mini-stat"><div class="small muted">${escapeHtml(name)}</div><strong>${count === null ? 'n/a' : number(count)}</strong></div>`).join('')}
        </div>
      </div>
      <div class="card card-pad stack-8">
        <h3 style="margin:0">Top IPs · last hour</h3>
        ${(data.topIps || []).length
          ? `<div class="table-wrap"><table><thead><tr><th>IP</th><th>Requests</th><th>Last path</th></tr></thead><tbody>${data.topIps
              .map((row) => `<tr><td class="small mono">${escapeHtml(row.ip)}</td><td>${number(row.count)}</td><td class="small muted">${escapeHtml(row.lastPath || '—')}</td></tr>`)
              .join('')}</tbody></table></div>`
          : '<p class="small muted">No traffic recorded yet.</p>'}
      </div>
    </div>
    <div class="card mb-16">
      <div class="card-body" style="display:flex;justify-content:space-between;align-items:center;gap:12px">
        <div><h3 style="margin:0">Configuration backups</h3><p class="small muted" style="margin:4px 0 0">${escapeHtml(backupData.retention || 'Snapshot config only.')}</p></div>
        <button class="btn btn-primary btn-sm" type="button" id="backup-create">Take snapshot</button>
      </div>
      <div class="table-wrap"><table><thead><tr><th>Snapshot</th><th>Created</th><th>By</th><th>Size</th><th>Collections</th></tr></thead><tbody>${healthBackupRows(backups)}</tbody></table></div>
    </div>
    <div class="grid grid-2 mb-16">
      <div class="card card-pad stack-8"><h3 style="margin:0">Rate-limit violations</h3>
        ${(data.violations || []).length
          ? `<div class="table-wrap"><table><thead><tr><th>When</th><th>IP</th><th>Endpoint</th><th>Reason</th></tr></thead><tbody>${data.violations
              .map((row) => `<tr><td class="small">${timeAgo(row.at)}</td><td class="small mono">${escapeHtml(row.ip)}</td><td class="small muted">${escapeHtml(row.endpoint)}</td><td><span class="badge red">${escapeHtml(row.reason)}</span></td></tr>`)
              .join('')}</tbody></table></div>`
          : '<p class="small muted">No rate-limit rejections recorded since the last restart.</p>'}
      </div>
      <div class="card card-pad stack-8"><h3 style="margin:0">Latest admin activity</h3>
        ${(data.latestAudit || []).length
          ? `<div class="table-wrap"><table><thead><tr><th>Action</th><th>Target</th><th>Actor</th><th>When</th></tr></thead><tbody>${data.latestAudit
              .map((row) => `<tr><td class="small mono">${escapeHtml(row.action)}</td><td class="small">${escapeHtml(row.targetType || '')} ${escapeHtml(row.targetId || '')}</td><td class="small">${escapeHtml(row.actor || '—')}</td><td class="small muted">${timeAgo(row.at)}</td></tr>`)
              .join('')}</tbody></table></div>`
          : '<p class="small muted">No audit entries yet.</p>'}
      </div>
    </div>`);

  if (hourly.length && (await chartReady())) {
    makeChart('health-traffic', {
      type: 'line',
      data: {
        labels: hourly.map((row) => row.hour.slice(11, 16)),
        datasets: [
          {
            label: 'Requests',
            data: hourly.map((row) => row.count),
            borderColor: '#5b6cff',
            backgroundColor: 'rgba(91,108,255,0.14)',
            fill: true,
            tension: 0.32,
            pointRadius: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: { y: { beginAtZero: true, suggestedMax: Math.ceil(maxHour * 1.2) } },
        plugins: { legend: { display: false } },
      },
    });
  }
  document.getElementById('health-refresh')?.addEventListener('click', () => refreshCurrent());
  document.getElementById('backup-create')?.addEventListener('click', (event) =>
    runAction(event.currentTarget, async () => {
      const result = await api('/api/super/health/backups', {
        method: 'POST',
        body: JSON.stringify({ label: `Manual snapshot ${new Date().toISOString().slice(0, 16).replace('T', ' ')}` }),
      });
      toast(`Snapshot ${result.backup?.id || 'created'} saved.`, 'success');
      await refreshCurrent();
    })
  );
}


/* --------------------------- phase 4: support inbox --------------------- */

function supportPriorityTone(priority) {
  return priority === 'urgent' ? 'red' : priority === 'high' ? 'gold' : priority === 'low' ? 'dark' : 'blue';
}

function supportStatusTone(status) {
  return status === 'new' ? 'gold' : status === 'open' ? 'blue' : status === 'waiting' ? 'violet' : status === 'resolved' ? 'green' : 'dark';
}

function supportRepliesHtml(ticket) {
  if (!ticket.replies.length) return '<p class="small muted">No replies yet. Send the first response below.</p>';
  return ticket.replies
    .map(
      (reply) => `<div class="card card-pad stack-8" style="margin-bottom:8px">
        <div class="flex flex-wrap" style="gap:6px;align-items:center">
          <span class="badge ${reply.channel === 'email' ? 'blue' : 'dark'}">${escapeHtml(reply.channel)}</span>
          <strong class="small">${escapeHtml(reply.by || '—')}</strong>
          <span class="small muted">${timeAgo(reply.at)}${reply.emailStatus ? ` · email ${escapeHtml(reply.emailStatus)}` : ''}</span>
        </div>
        <div class="small" style="white-space:pre-wrap">${escapeHtml(reply.body)}</div>
      </div>`
    )
    .join('');
}

function openSupportTicket(ticket) {
  const wrap = openDrawer({
    title: ticket.subject || ticket.id,
    subtitle: `${ticket.id} · ${ticket.name} <${ticket.email}>`,
    body: `<div class="stack-12">
      <div class="flex flex-wrap" style="gap:6px">
        <span class="badge ${supportStatusTone(ticket.status)}">${escapeHtml(ticket.status)}</span>
        <span class="badge ${supportPriorityTone(ticket.priority)}">${escapeHtml(ticket.priority)}</span>
        <span class="badge dark">${escapeHtml(ticket.topic)}</span>
        ${ticket.tenantSlug ? `<span class="badge blue">${escapeHtml(ticket.tenantSlug)}</span>` : ''}
      </div>
      <div class="small muted">Received ${dateTimeLabel(ticket.createdAt)} · last activity ${timeAgo(ticket.updatedAt)} · source ${escapeHtml(ticket.source)}</div>
      ${
        ticket.planRequest
          ? `<div class="card card-pad stack-8" style="border-color:#d9c9f2;background:#faf7ff">
              <div class="flex flex-wrap" style="gap:6px;align-items:center">
                <span class="badge violet">Plan request</span>
                <strong>${escapeHtml(ticket.planRequest.planName || ticket.planRequest.planId)}</strong>
              </div>
              <div class="small muted">
                ${ticket.planRequest.requestType === 'extend' ? 'Expiry extension' : 'Plan change'} · ${
                  ticket.planRequest.requestType === 'extend'
                    ? `${number(ticket.planRequest.periods)} period(s) · ${number(ticket.planRequest.days)} days`
                    : `move from ${escapeHtml(ticket.planRequest.currentPlanName || ticket.planRequest.currentPlanId || 'current plan')}`
                } · ${money(ticket.planRequest.planPrice)} per period
              </div>
              <div class="small">Current expiry: ${dateTimeLabel(ticket.planRequest.currentExpiry)}</div>
              <div><button class="btn btn-sm btn-soft" type="button" data-open-plan-tenant="${escapeHtml(
                ticket.tenantSlug
              )}">Open tenant to apply</button></div>
            </div>`
          : ''
      }
      <div class="card card-pad" style="white-space:pre-wrap">${escapeHtml(ticket.message)}</div>
      <form id="ticket-meta" class="inline-3">
        <div class="field"><label for="ticket-status">Status</label><select class="select" id="ticket-status" name="status">${['new', 'open', 'waiting', 'resolved', 'closed'].map((value) => `<option value="${value}" ${ticket.status === value ? 'selected' : ''}>${value}</option>`).join('')}</select></div>
        <div class="field"><label for="ticket-priority">Priority</label><select class="select" id="ticket-priority" name="priority">${['low', 'normal', 'high', 'urgent'].map((value) => `<option value="${value}" ${ticket.priority === value ? 'selected' : ''}>${value}</option>`).join('')}</select></div>
        <div class="field"><label>&nbsp;</label><button class="btn btn-sm" type="submit">Update ticket</button></div>
      </form>
      <h4 style="margin:4px 0">Conversation</h4>
      ${supportRepliesHtml(ticket)}
      <form id="ticket-reply" class="stack-8">
        <div class="inline-fields">
          <div class="field"><label for="reply-channel">Channel</label><select class="select" id="reply-channel" name="channel"><option value="email">Email the guest</option><option value="note">Internal note</option></select></div>
          <div class="field"><label for="reply-subject">Email subject</label><input class="input" id="reply-subject" name="subject" value="${escapeHtml(`Re: ${ticket.subject}`)}" maxlength="160" /></div>
        </div>
        <div class="field"><label for="reply-body">Reply</label><textarea class="textarea" id="reply-body" name="body" rows="5" maxlength="6000" placeholder="Write a helpful reply…"></textarea>
          <span class="hint">Email replies use the configured delivery provider. Notes stay internal.</span></div>
        <button class="btn btn-primary btn-sm" type="submit">Send reply</button>
      </form>
    </div>`,
  });
  wrap.querySelector('[data-open-plan-tenant]')?.addEventListener('click', (event) => {
    const slug = event.currentTarget.dataset.openPlanTenant;
    if (!slug) return;
    closeOverlay();
    window.location.hash = `#tenants?q=${encodeURIComponent(slug)}`;
  });
  wrap.querySelector('#ticket-meta')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await api(`/api/super/support/tickets/${encodeURIComponent(ticket.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: fieldValue(form, 'status'), priority: fieldValue(form, 'priority') }),
      });
      toast('Ticket updated.', 'success');
      closeOverlay();
      await refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });
  wrap.querySelector('#ticket-reply')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    await runAction(button, async () => {
      const result = await api(`/api/super/support/tickets/${encodeURIComponent(ticket.id)}/reply`, {
        method: 'POST',
        body: JSON.stringify({
          channel: fieldValue(form, 'channel'),
          subject: fieldValue(form, 'subject'),
          body: fieldValue(form, 'body'),
        }),
      });
      closeOverlay();
      toast(result.emailStatus ? `Reply saved · email ${result.emailStatus}.` : 'Internal note saved.', 'success', 5200);
      await refreshCurrent();
    });
  });
}


async function renderSupport(params) {
  const status = params?.get('status') || 'inbox';
  const search = params?.get('search') || '';
  const page = params?.get('page') || '';
  const query = new URLSearchParams({ status, limit: '20' });
  if (search) query.set('search', search);
  if (page) query.set('page', page);
  const data = await api(`/api/super/support/tickets?${query.toString()}`);
  const tickets = data.tickets || [];
  const counts = data.counts || {};
  const tabs = [
    ['inbox', 'Inbox'],
    ['new', 'New'],
    ['open', 'Open'],
    ['waiting', 'Waiting'],
    ['resolved', 'Resolved'],
    ['closed', 'Closed'],
    ['all', 'All'],
  ]
    .map(
      ([key, label]) => `<button class="btn btn-sm ${status === key ? 'btn-primary' : 'btn-ghost'}" type="button" data-ticket-status="${key}">
        ${label} <span class="small">${number(key === 'inbox' ? (counts.all || 0) - (counts.resolved || 0) - (counts.closed || 0) : counts[key] || 0)}</span></button>`
    )
    .join('');
  const rows = tickets
    .map(
      (ticket) => `<tr class="clickable-row" data-ticket-open="${escapeHtml(ticket.id)}">
        <td><strong>${escapeHtml(ticket.subject)}</strong><div class="small muted">${escapeHtml(ticket.id)} · ${escapeHtml(ticket.topic)}${ticket.tenantSlug ? ` · ${escapeHtml(ticket.tenantSlug)}` : ''}</div></td>
        <td>${escapeHtml(ticket.name)}<div class="small muted">${escapeHtml(ticket.email)}</div></td>
        <td><span class="badge ${supportStatusTone(ticket.status)}">${escapeHtml(ticket.status)}</span></td>
        <td><span class="badge ${supportPriorityTone(ticket.priority)}">${escapeHtml(ticket.priority)}</span></td>
        <td class="small muted">${ticket.replies.length} replies<div>${timeAgo(ticket.updatedAt)}</div></td>
      </tr>`
    )
    .join('');

  root.innerHTML = `${pageHeader('support')}
    <div class="grid grid-4 mb-16">
      <div class="card kpi gold"><div class="kpi-label">Needs attention</div><div class="kpi-value">${number((counts.new || 0) + (counts.open || 0))}</div><div class="kpi-sub">New or open conversations</div><span class="kpi-icon">📥</span></div>
      <div class="card kpi blue"><div class="kpi-label">Waiting on guest</div><div class="kpi-value">${number(counts.waiting || 0)}</div><div class="kpi-sub">Replied, no response yet</div><span class="kpi-icon">⏳</span></div>
      <div class="card kpi teal"><div class="kpi-label">Resolved</div><div class="kpi-value">${number(counts.resolved || 0)}</div><div class="kpi-sub">Closed loop</div><span class="kpi-icon">✅</span></div>
      <div class="card kpi"><div class="kpi-label">All tickets</div><div class="kpi-value">${number(counts.all || 0)}</div><div class="kpi-sub">Contact-form conversations</div><span class="kpi-icon">💬</span></div>
    </div>
    <div class="toolbar mb-16">
      <div class="flex flex-wrap" style="gap:6px">${tabs}</div>
      <form id="ticket-search" class="flex" style="gap:6px">
        <input class="input input-sm" name="search" value="${escapeHtml(search)}" placeholder="Search name, email, ticket…" />
        <button class="btn btn-sm" type="submit">Search</button>
      </form>
    </div>
    <div class="card">
      <div class="table-wrap"><table><thead><tr><th>Ticket</th><th>From</th><th>Status</th><th>Priority</th><th>Activity</th></tr></thead>
        <tbody>${rows || '<tr class="empty-row"><td colspan="5">No tickets match this view.</td></tr>'}</tbody></table></div>
      ${pagerHtml(data.pagination)}
    </div>`;

  root.querySelectorAll('[data-ticket-status]').forEach((button) =>
    button.addEventListener('click', () => setQueryParam('status', button.dataset.ticketStatus === 'inbox' ? '' : button.dataset.ticketStatus))
  );
  document.getElementById('ticket-search')?.addEventListener('submit', (event) => {
    event.preventDefault();
    setQueryParam('search', fieldValue(event.currentTarget, 'search'));
    setQueryParam('page', '1');
  });
  root.querySelectorAll('[data-ticket-open]').forEach((row) => {
    const ticket = tickets.find((item) => item.id === row.dataset.ticketOpen);
    row.addEventListener('click', () => ticket && openSupportTicket(ticket));
  });
  bindPager(root, data.pagination, (next) => setQueryParam('page', next));
}


/* -------------------------- admin panel visibility ---------------------- */

async function renderAdminPanels(params) {
  const data = await api('/api/super/admin-panels');
  const sections = data.sections || [];
  const tenants = data.tenants || [];
  const overrides = data.overrides || {};
  const selected = params?.get('tenant') || '';
  const current = selected ? overrides[selected] || {} : null;
  const currentItems = (current && current.items) || {};
  const elementCount = sections.reduce((sum, row) => sum + (row.items || []).length, 0);
  const elementOn = sections.reduce((sum, row) => sum + (row.items || []).filter((item) => item.enabled).length, 0);
  const enabled = sections.filter((row) => row.enabled).length;
  const overrideCount = Object.keys(overrides).length;

  /** Inherit / on / off, used for both the section switch and each element. */
  const choice = (id, name, value, onLabel, offLabel) => `<select class="select" id="${id}" name="${name}">
    <option value="inherit" ${value === undefined ? 'selected' : ''}>Inherit default</option>
    <option value="true" ${value === true ? 'selected' : ''}>${onLabel}</option>
    <option value="false" ${value === false ? 'selected' : ''}>${offLabel}</option>
  </select>`;

  const defaultTree = sections
    .map((row) => {
      const items = row.items || [];
      const itemsOn = items.filter((item) => item.enabled).length;
      return `<details class="panel-tree" open>
        <summary>
          <span class="panel-tree-title"><strong>${escapeHtml(row.label)}</strong>
            <span class="mono muted">${escapeHtml(row.id)}</span>
            <span class="small muted">${escapeHtml(row.description || '')} · ${number(itemsOn)}/${number(items.length)} elements on</span></span>
          <label class="switch" title="${row.enabled ? 'Visible' : 'Hidden'} for every site" data-summary-switch>
            <input type="checkbox" data-panel-default="${escapeHtml(row.id)}" ${row.enabled ? 'checked' : ''} /><span></span>
          </label>
        </summary>
        <div class="check-grid panel-tree-items">
          ${items
            .map(
              (item) => `<label class="check"><input type="checkbox" data-panel-item-default="${escapeHtml(item.key)}" ${item.enabled ? 'checked' : ''} /> <span>${escapeHtml(item.label)} <span class="mono muted">${escapeHtml(item.key)}</span></span></label>`
            )
            .join('')}
        </div>
      </details>`;
    })
    .join('');

  const overrideBadges = (values) =>
    [
      ...Object.entries(values).filter(([key, value]) => key !== 'items' && typeof value === 'boolean'),
      ...Object.entries(values.items || {}),
    ].map(([key, value]) => `<span class="badge ${value ? 'green' : 'red'}">${escapeHtml(key)} ${value ? 'on' : 'off'}</span>`);

  const overrideList = Object.entries(overrides)
    .map(([slug, values]) => {
      const badges = overrideBadges(values);
      return `<div class="stack-8" style="padding:8px 0;border-bottom:1px solid var(--line)">
        <div class="flex flex-wrap" style="gap:6px;align-items:center">
          <a class="btn btn-sm btn-link" href="#admin-panels?tenant=${encodeURIComponent(slug)}">${escapeHtml(slug)}</a>
          <span class="small muted">${number(badges.length)} change${badges.length === 1 ? '' : 's'}</span>
          <button class="btn btn-sm btn-ghost" type="button" data-panel-override-remove="${escapeHtml(slug)}" style="margin-left:auto">Remove</button>
        </div>
        <div class="flex flex-wrap" style="gap:4px">${badges.join('')}</div>
      </div>`;
    })
    .join('');

  const overrideFields = sections
    .map((row) => {
      const items = row.items || [];
      const sectionValue = current && typeof current[row.id] === 'boolean' ? current[row.id] : undefined;
      const itemFields = items
        .map((item) => {
          const value = item.key in currentItems ? currentItems[item.key] : undefined;
          return `<div class="field"><label for="panel-item-${escapeHtml(item.key)}">${escapeHtml(item.label)} <span class="small muted">(default ${item.enabled ? 'on' : 'off'})</span></label>
            ${choice(`panel-item-${escapeHtml(item.key)}`, `item:${item.key}`, value, 'Show', 'Hide')}</div>`;
        })
        .join('');
      const changed = sectionValue !== undefined || items.some((item) => item.key in currentItems);
      return `<details class="panel-tree" ${changed ? 'open' : ''}>
        <summary>
          <span class="panel-tree-title"><strong>${escapeHtml(row.label)}</strong>
            <span class="mono muted">${escapeHtml(row.id)}</span>
            <span class="small muted">${row.enabled ? 'on by default' : 'off by default'} · ${number(items.length)} elements</span></span>
        </summary>
        <div class="stack-12 panel-tree-form">
          <div class="field"><label for="panel-override-${escapeHtml(row.id)}">Section <span class="small muted">(default ${row.enabled ? 'on' : 'off'})</span></label>
            ${choice(`panel-override-${escapeHtml(row.id)}`, `panel:${row.id}`, sectionValue, 'On for this site', 'Off for this site')}</div>
          ${items.length ? `<div class="check-grid">${itemFields}</div>` : ''}
        </div>
      </details>`;
    })
    .join('');

  root.innerHTML = `${pageHeader('admin-panels')}
    <div class="grid grid-4 mb-16">
      <div class="card kpi teal"><div class="kpi-label">Sections visible</div><div class="kpi-value">${number(enabled)}</div><div class="kpi-sub">of ${number(sections.length)} Party HQ sections</div><span class="kpi-icon">🎛</span></div>
      <div class="card kpi violet"><div class="kpi-label">Elements visible</div><div class="kpi-value">${number(elementOn)}</div><div class="kpi-sub">of ${number(elementCount)} cards, forms &amp; tables</div><span class="kpi-icon">🧩</span></div>
      <div class="card kpi pink"><div class="kpi-label">Sites with an override</div><div class="kpi-value">${number(overrideCount)}</div><div class="kpi-sub">Everything else follows the default</div><span class="kpi-icon">🏠</span></div>
      <div class="card kpi gold"><div class="kpi-label">Last change</div><div class="kpi-value" style="font-size:1.1rem">${timeAgo(data.updatedAt)}</div><div class="kpi-sub">${escapeHtml(data.updatedBy || '—')}</div><span class="kpi-icon">🕒</span></div>
    </div>
    <div class="card mb-16">
      <div class="card-body" style="padding-bottom:0"><h3 style="margin-top:0">Default for every site</h3><p class="small muted">Open a section and switch its individual cards, forms and tables on or off. A site override wins over these defaults.</p></div>
      <div class="card-body" style="padding-top:6px">${defaultTree}</div>
    </div>
    <div class="grid grid-2">
      <div class="card card-pad stack-8">
        <h3 style="margin:0">Site override</h3>
        <div class="field"><label for="panel-tenant">Site</label>
          <select class="select" id="panel-tenant" name="tenant">
            <option value="">Choose a site…</option>
            ${tenants.map((tenant) => `<option value="${escapeHtml(tenant.slug)}" ${selected === tenant.slug ? 'selected' : ''}>${escapeHtml(tenant.name)} (${escapeHtml(tenant.slug)})</option>`).join('')}
          </select></div>
        ${
          selected
            ? `<form id="panel-override-form" class="stack-12"><div class="alert blue">An override replaces the default for this site only. Leave a control on “Inherit default” to follow the platform switch.</div>${overrideFields}<button class="btn btn-primary btn-sm" type="submit">Save overrides</button></form>`
            : '<p class="small muted">Pick a site to review or change its Party HQ sections and elements.</p>'
        }
      </div>
      <div class="card card-pad stack-8">
        <h3 style="margin:0">Active overrides</h3>
        ${overrideList || '<p class="small muted">No site overrides yet.</p>'}
      </div>
    </div>`;

  root.querySelectorAll('[data-panel-default]').forEach((input) => {
    input.addEventListener('change', async () => {
      input.disabled = true;
      try {
        await api('/api/super/admin-panels/defaults', {
          method: 'PUT',
          body: JSON.stringify({ sections: { [input.dataset.panelDefault]: input.checked } }),
        });
        toast(`${input.dataset.panelDefault} is now ${input.checked ? 'on' : 'off'} for every site.`, 'success');
        await refreshCurrent();
      } catch (error) {
        input.checked = !input.checked;
        reportError(error);
      } finally {
        input.disabled = false;
      }
    });
  });

  // A click on the section switch must not also fold/unfold the <details>.
  root.querySelectorAll('[data-summary-switch]').forEach((element) => {
    element.addEventListener('click', (event) => event.stopPropagation());
  });

  root.querySelectorAll('[data-panel-item-default]').forEach((input) => {
    input.addEventListener('change', async () => {
      const key = input.dataset.panelItemDefault;
      const [panelId, itemId] = key.split('.');
      input.disabled = true;
      try {
        await api('/api/super/admin-panels/defaults', {
          method: 'PUT',
          body: JSON.stringify({ sections: { [panelId]: { items: { [itemId]: input.checked } } } }),
        });
        toast(`${key} is now ${input.checked ? 'on' : 'off'} for every site.`, 'success');
        await refreshCurrent();
      } catch (error) {
        input.checked = !input.checked;
        reportError(error);
      } finally {
        input.disabled = false;
      }
    });
  });

  document
    .getElementById('panel-tenant')
    ?.addEventListener('change', (event) => setQueryParam('tenant', event.currentTarget.value));

  document.getElementById('panel-override-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const panels = {};
    for (const row of sections) {
      const items = {};
      for (const item of row.items || []) items[item.id] = fieldValue(form, `item:${item.key}`);
      panels[row.id] = { enabled: fieldValue(form, `panel:${row.id}`), items };
    }
    try {
      await api(`/api/super/admin-panels/overrides/${encodeURIComponent(selected)}`, {
        method: 'PUT',
        body: JSON.stringify({ panels }),
      });
      toast('Site overrides saved.', 'success');
      await refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  });

  root.querySelectorAll('[data-panel-override-remove]').forEach((button) => {
    button.addEventListener('click', async () => {
      try {
        await api(`/api/super/admin-panels/overrides/${encodeURIComponent(button.dataset.panelOverrideRemove)}`, {
          method: 'DELETE',
        });
        toast('Override removed - the site follows the default again.', 'success');
        await refreshCurrent();
      } catch (error) {
        reportError(error);
      }
    });
  });
}

/* --------------------------- banners & notices -------------------------- */

const ANNOUNCEMENT_KINDS = [
  { id: 'banner', label: 'Header banner' },
  { id: 'ticker', label: 'Scrolling header text' },
  { id: 'popup', label: 'Pop-up' },
  { id: 'notification', label: 'Notification' },
];
const ANNOUNCEMENT_STYLES = [
  { id: 'info', label: 'Dark / neutral' },
  { id: 'success', label: 'Green' },
  { id: 'warning', label: 'Amber' },
  { id: 'promo', label: 'Pink / purple promo' },
];

function announcementKindLabel(kind) {
  return (ANNOUNCEMENT_KINDS.find((row) => row.id === kind) || {}).label || kind || 'Banner';
}

function announcementDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function announcementSchedule(item) {
  if (!item.startsAt && !item.endsAt) return 'Always on while enabled';
  return `${item.startsAt ? dateTimeLabel(item.startsAt) : 'now'} → ${
    item.endsAt ? dateTimeLabel(item.endsAt) : 'no end'
  }`;
}

async function renderAnnouncements() {
  const data = await api('/api/super/announcements');
  const items = data.items || [];
  const tenants = data.tenants || [];
  const tenantNames = Object.fromEntries(tenants.map((row) => [row.slug, row.name]));
  const active = items.filter((item) => item.enabled !== false).length;
  const siteTargeted = items.filter((item) => item.scope === 'site').length;
  const rows = items
    .map(
      (item) => `<article class="card card-pad stack-8">
        <div class="flex flex-wrap" style="gap:6px;align-items:center;justify-content:space-between">
          <div class="flex flex-wrap" style="gap:6px;align-items:center">
            <h3 style="margin:0">${escapeHtml(item.title || announcementKindLabel(item.kind))}</h3>
            <span class="badge blue">${escapeHtml(announcementKindLabel(item.kind))}</span>
            <span class="badge ${item.scope === 'site' ? 'violet' : 'dark'}">${escapeHtml(
              item.scope === 'site' ? tenantNames[item.tenant] || item.tenant : 'Global'
            )}</span>
            <span class="badge ${item.enabled ? 'green' : 'dark'}">${item.enabled ? 'Enabled' : 'Paused'}</span>
          </div>
          <span class="small muted">${escapeHtml(announcementSchedule(item))}</span>
        </div>
        <p class="small" style="margin:0">${escapeHtml((item.message || '').slice(0, 240) || '—')}</p>
        <div class="flex flex-wrap small muted" style="gap:12px">
          <span>Order ${number(item.order)}</span>
          <span>${item.dismissible ? 'Dismissible' : 'Sticky'}</span>
          ${item.ctaLabel ? `<span>CTA: ${escapeHtml(item.ctaLabel)}</span>` : ''}
        </div>
        <div class="flex flex-wrap" style="gap:6px">
          <button class="btn btn-sm btn-primary" type="button" data-announcement-edit="${escapeHtml(item.id)}">Edit</button>
          <button class="btn btn-sm btn-ghost" type="button" data-announcement-toggle="${escapeHtml(
            item.id
          )}" data-enabled="${item.enabled ? 'false' : 'true'}">${item.enabled ? 'Pause' : 'Enable'}</button>
          <button class="btn btn-sm btn-danger" type="button" data-announcement-delete="${escapeHtml(item.id)}">Delete</button>
        </div>
      </article>`
    )
    .join('');

  root.innerHTML = `${pageHeader(
    'announcements',
    '<button class="btn btn-primary" type="button" id="announcement-add">+ New notice</button>'
  )}
    <div class="grid grid-3 mb-16">
      <div class="card kpi blue"><div class="kpi-label">Published notices</div><div class="kpi-value">${number(
        active
      )}</div><div class="kpi-sub">of ${number(items.length)} total</div><span class="kpi-icon">📣</span></div>
      <div class="card kpi violet"><div class="kpi-label">Site-specific</div><div class="kpi-value">${number(
        siteTargeted
      )}</div><div class="kpi-sub">The rest are global</div><span class="kpi-icon">🏠</span></div>
      <div class="card kpi teal"><div class="kpi-label">Last change</div><div class="kpi-value" style="font-size:1.15rem">${escapeHtml(
        timeAgo(data.updatedAt)
      )}</div><div class="kpi-sub">${escapeHtml(data.updatedBy || 'Seed / never')}</div><span class="kpi-icon">🕒</span></div>
    </div>
    <div class="alert blue mb-16">A <strong>global</strong> notice appears on the landing page and every birthday site. A <strong>site</strong> notice appears only on that site, alongside the global notices. Banners and tickers sit above the header; pop-ups and notifications float above the page.</div>
    <div class="grid grid-2">${rows || emptyState('No notices yet', 'Create a header banner, ticker, pop-up or notification.', '📣')}</div>`;

  document.getElementById('announcement-add')?.addEventListener('click', () =>
    openAnnouncementEditor(null, tenants, true)
  );
  root.querySelectorAll('[data-announcement-edit]').forEach((button) => {
    const item = items.find((row) => row.id === button.dataset.announcementEdit);
    button.addEventListener('click', () => item && openAnnouncementEditor(item, tenants, false));
  });
  root.querySelectorAll('[data-announcement-toggle]').forEach((button) => {
    button.addEventListener('click', () =>
      runAction(button, async () => {
        await api(`/api/super/announcements/${encodeURIComponent(button.dataset.announcementToggle)}`, {
          method: 'PUT',
          body: JSON.stringify({ enabled: button.dataset.enabled === 'true' }),
        });
        toast('Notice updated.', 'success');
        await refreshCurrent();
      })
    );
  });
  root.querySelectorAll('[data-announcement-delete]').forEach((button) => {
    button.addEventListener('click', async () => {
      const item = items.find((row) => row.id === button.dataset.announcementDelete);
      const confirmed = await askConfirm({
        title: 'Delete this notice?',
        message: `“${item ? item.title || announcementKindLabel(item.kind) : 'This notice'}” will disappear from every page immediately.`,
        confirmLabel: 'Delete notice',
        danger: true,
      });
      if (!confirmed) return;
      runAction(button, async () => {
        await api(`/api/super/announcements/${encodeURIComponent(button.dataset.announcementDelete)}`, {
          method: 'DELETE',
        });
        toast('Notice deleted.', 'success');
        await refreshCurrent();
      });
    });
  });
}

function openAnnouncementEditor(item, tenants, isNew) {
  const value = item || {
    kind: 'banner',
    scope: 'global',
    tenant: '',
    style: 'info',
    order: 100,
    enabled: true,
    dismissible: true,
  };
  const kindOptions = ANNOUNCEMENT_KINDS.map(
    (row) => `<option value="${row.id}" ${value.kind === row.id ? 'selected' : ''}>${escapeHtml(row.label)}</option>`
  ).join('');
  const styleOptions = ANNOUNCEMENT_STYLES.map(
    (row) => `<option value="${row.id}" ${value.style === row.id ? 'selected' : ''}>${escapeHtml(row.label)}</option>`
  ).join('');
  const tenantOptions = tenants
    .map(
      (tenant) =>
        `<option value="${escapeHtml(tenant.slug)}" ${value.tenant === tenant.slug ? 'selected' : ''}>${escapeHtml(
          tenant.name
        )} (${escapeHtml(tenant.slug)})</option>`
    )
    .join('');
  const wrap = openModal({
    title: isNew ? 'Create a notice' : 'Edit notice',
    subtitle: 'Publish a global message, or target a single birthday site.',
    wide: true,
    body: `<form id="announcement-form" class="stack-12">
      <div class="grid grid-3">
        <div class="field"><label for="announcement-kind">Type</label>
          <select class="select" id="announcement-kind" name="kind">${kindOptions}</select></div>
        <div class="field"><label for="announcement-scope">Audience</label>
          <select class="select" id="announcement-scope" name="scope">
            <option value="global" ${value.scope !== 'site' ? 'selected' : ''}>Every site (global)</option>
            <option value="site" ${value.scope === 'site' ? 'selected' : ''}>One site</option>
          </select></div>
        <div class="field" id="announcement-site-field" ${value.scope === 'site' ? '' : 'hidden'}><label for="announcement-site">Site</label>
          <select class="select" id="announcement-site" name="tenant">
            <option value="">Choose a site…</option>${tenantOptions}
          </select></div>
      </div>
      <div class="inline-fields">
        <div class="field"><label for="announcement-title">Title</label>
          <input class="input" id="announcement-title" name="title" maxlength="120" value="${escapeHtml(
            value.title || ''
          )}" placeholder="Diwali offer / Venue update" /></div>
        <div class="field"><label for="announcement-style">Colour</label>
          <select class="select" id="announcement-style" name="style">${styleOptions}</select></div>
        <div class="field"><label for="announcement-order">Order</label>
          <input class="input" id="announcement-order" name="order" type="number" min="0" max="999" value="${number(
            value.order
          )}" /></div>
      </div>
      <div class="field"><label for="announcement-message">Message</label>
        <textarea class="textarea" id="announcement-message" name="message" rows="3" maxlength="1000" placeholder="Tell visitors what they need to know.">${escapeHtml(
          value.message || ''
        )}</textarea></div>
      <div class="inline-fields">
        <div class="field"><label for="announcement-cta-label">Button label</label>
          <input class="input" id="announcement-cta-label" name="ctaLabel" maxlength="40" value="${escapeHtml(
            value.ctaLabel || ''
          )}" placeholder="Book now" /></div>
        <div class="field"><label for="announcement-cta-href">Button link</label>
          <input class="input" id="announcement-cta-href" name="ctaHref" maxlength="500" value="${escapeHtml(
            value.ctaHref || ''
          )}" placeholder="https://… or /start" /></div>
      </div>
      <div class="inline-fields">
        <div class="field"><label for="announcement-starts">Starts</label>
          <input class="input" id="announcement-starts" name="startsAt" type="datetime-local" value="${announcementDateTime(
            value.startsAt
          )}" /></div>
        <div class="field"><label for="announcement-ends">Ends</label>
          <input class="input" id="announcement-ends" name="endsAt" type="datetime-local" value="${announcementDateTime(
            value.endsAt
          )}" /></div>
      </div>
      <label class="check"><input type="checkbox" name="enabled" ${
        value.enabled !== false ? 'checked' : ''
      } /> Enabled</label>
      <label class="check"><input type="checkbox" name="dismissible" ${
        value.dismissible !== false ? 'checked' : ''
      } /> Visitors can dismiss it (recommended)</label>
      <div class="alert blue">Dates are optional. A notice without dates stays live whenever it is enabled. Banners and tickers appear above the header; pop-ups and notifications float above the page.</div>
    </form>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button>
      <button class="btn btn-primary" type="button" id="announcement-save">${isNew ? 'Publish notice' : 'Save notice'}</button>`,
  });
  const form = wrap.querySelector('#announcement-form');
  const scope = wrap.querySelector('#announcement-scope');
  const siteField = wrap.querySelector('#announcement-site-field');
  scope?.addEventListener('change', () => {
    if (siteField) siteField.hidden = scope.value !== 'site';
  });
  wrap.querySelector('#announcement-save')?.addEventListener('click', () => {
    runAction(wrap.querySelector('#announcement-save'), async () => {
      const body = {
        kind: fieldValue(form, 'kind'),
        scope: fieldValue(form, 'scope'),
        tenant: fieldValue(form, 'scope') === 'site' ? fieldValue(form, 'tenant') : '',
        title: fieldValue(form, 'title'),
        message: fieldValue(form, 'message'),
        style: fieldValue(form, 'style'),
        order: fieldNumber(form, 'order', 100),
        ctaLabel: fieldValue(form, 'ctaLabel'),
        ctaHref: fieldValue(form, 'ctaHref'),
        startsAt: fieldValue(form, 'startsAt'),
        endsAt: fieldValue(form, 'endsAt'),
        enabled: fieldChecked(form, 'enabled'),
        dismissible: fieldChecked(form, 'dismissible'),
      };
      if (body.scope === 'site' && !body.tenant) throw new Error('Choose the site for this notice.');
      const result = isNew
        ? await api('/api/super/announcements', { method: 'POST', body: JSON.stringify(body) })
        : await api(`/api/super/announcements/${encodeURIComponent(item.id)}`, {
            method: 'PUT',
            body: JSON.stringify(body),
          });
      closeOverlay();
      toast(result.item ? 'Notice saved.' : 'Notice published.', 'success');
      await refreshCurrent();
    });
  });
}

/* ----------------------------- sign-in & demo --------------------------- */

async function renderSiteSettings(params) {
  const selected = params?.get('site') || '';
  const data = await api(`/api/super/site-settings${selected ? `?site=${encodeURIComponent(selected)}` : ''}`);
  const tenants = data.tenants || [];
  const meta = data.meta || {};
  const settings = data.settings || {};
  const web = (settings.firebase && settings.firebase.webConfig) || {};
  const account = (settings.firebase && settings.firebase.serviceAccount) || {};
  const provider = (settings.sms && settings.sms.provider) || 'fast2sms';
  const mode = (settings.sms && settings.sms.mode) || 'fast2sms';
  const site = data.site || '';
  const override = data.override || null;
  const source = data.source || 'global';
  const globalDefaults = data.defaults || {};
  const globalWeb = (globalDefaults.firebase && globalDefaults.firebase.webConfig) || {};
  const globalProvider = (globalDefaults.sms && globalDefaults.sms.provider) || 'fast2sms';
  const sourceLabel = {
    global: 'Following global defaults',
    site: 'Site override',
    'legacy-site': 'Older site-specific values',
  }[source] || source;
  const sessionInfo = site
    ? await api(`/api/super/session-policy?site=${encodeURIComponent(site)}`).catch(() => null)
    : null;
  const sessionRule = sessionInfo && sessionInfo.effective ? sessionInfo.effective : null;

  const globalForm = `<div class="card card-pad stack-12 mb-16">
    <div class="flex flex-wrap" style="justify-content:space-between;align-items:flex-start;gap:10px">
      <div>
        <h3 style="margin:0">Global default</h3>
        <p class="small muted" style="margin:4px 0 0">Applies to every site without an explicit override, and to every new site created from now on.</p>
      </div>
      <span class="badge blue">${escapeHtml(globalProvider === 'firebase' ? 'Firebase SMS' : 'Fast2SMS')}</span>
    </div>
    <div class="grid grid-2">
      <div class="card card-pad">
        <h4 style="margin:0 0 6px">Demo mode</h4>
        <p class="small muted">Opens any site with <span class="mono">?demo=1</span> and a fake guest.</p>
        <label class="check"><input id="global-demo-toggle" type="checkbox" ${
          globalDefaults.demoEnabled === false ? '' : 'checked'
        } /> <span>Allow the demo invitation by default</span></label>
      </div>
      <div class="card card-pad">
        <h4 style="margin:0 0 6px">Sign-in SMS</h4>
        <label class="field"><span>SMS provider</span>
          <select class="select" id="global-sms-provider">
            <option value="fast2sms" ${globalProvider === 'fast2sms' ? 'selected' : ''}>Fast2SMS (server side)</option>
            <option value="firebase" ${globalProvider === 'firebase' ? 'selected' : ''}>Firebase phone sign-in</option>
          </select>
        </label>
        <p class="small muted">Fast2SMS key: <span class="mono">${meta.fast2sms ? 'configured' : 'missing in .env'}</span> · Dev OTP: <span class="mono">${
          meta.devOtp ? 'active' : 'off'
        }</span></p>
      </div>
    </div>
    <div class="card card-pad">
      <div class="flex flex-wrap" style="justify-content:space-between;gap:8px;align-items:flex-start">
        <div><h4 style="margin:0 0 6px">Firebase web config</h4>
          <p class="small muted" style="margin:0">The web config is public. The private service account is read from <span class="mono">FIREBASE_SERVICE_ACCOUNT</span> only.</p></div>
        <span class="badge ${(meta.firebase && meta.firebase.configured) ? 'green' : 'gold'}">${
          meta.firebase && meta.firebase.configured
            ? `Service account: ${escapeHtml(meta.firebase.projectId || 'ready')}`
            : 'Service account missing'
        }</span>
      </div>
      <div class="grid grid-2 mt-12">
        <div class="field"><label for="global-fb-api-key">API key</label><input class="input" id="global-fb-api-key" type="text" maxlength="300" autocomplete="off" placeholder="AIza…" value="${escapeHtml(globalWeb.apiKey || '')}" /></div>
        <div class="field"><label for="global-fb-auth-domain">Auth domain</label><input class="input" id="global-fb-auth-domain" type="text" maxlength="300" placeholder="my-party.firebaseapp.com" value="${escapeHtml(globalWeb.authDomain || '')}" /></div>
        <div class="field"><label for="global-fb-project-id">Project ID</label><input class="input" id="global-fb-project-id" type="text" maxlength="300" placeholder="my-party" value="${escapeHtml(globalWeb.projectId || '')}" /></div>
        <div class="field"><label for="global-fb-storage-bucket">Storage bucket</label><input class="input" id="global-fb-storage-bucket" type="text" maxlength="300" placeholder="my-party.appspot.com" value="${escapeHtml(globalWeb.storageBucket || '')}" /></div>
        <div class="field"><label for="global-fb-sender-id">Messaging sender ID</label><input class="input" id="global-fb-sender-id" type="text" maxlength="300" placeholder="123456789012" value="${escapeHtml(globalWeb.messagingSenderId || '')}" /></div>
        <div class="field"><label for="global-fb-app-id">App ID</label><input class="input" id="global-fb-app-id" type="text" maxlength="300" placeholder="1:1234:web:abcd" value="${escapeHtml(globalWeb.appId || '')}" /></div>
      </div>
    </div>
    <div class="flex flex-wrap" style="gap:8px;align-items:center">
      <button class="btn btn-primary btn-sm" type="button" id="global-save">Save global defaults</button>
      <button class="btn btn-sm btn-soft" type="button" id="global-firebase-test">Test Firebase</button>
      <span class="small muted" id="global-firebase-test-result" role="status"></span>
    </div>
    <div class="alert blue">Saving applies these values to every site that has no explicit override. Sites with an override keep their own values.</div>
  </div>`;

  const picker = `<div class="card card-pad stack-8 mb-16">
      <div class="field"><label for="settings-site">Site</label>
        <select class="select" id="settings-site" name="site">
          <option value="">Choose a site…</option>
          ${tenants.map((tenant) => `<option value="${escapeHtml(tenant.slug)}" ${selected === tenant.slug ? 'selected' : ''}>${escapeHtml(tenant.name)} (${escapeHtml(tenant.slug)})</option>`).join('')}
        </select></div>
      <p class="small muted" style="margin:0">Demo mode opens the invitation with <span class="mono">?demo=1</span> and a fake guest. Sign-in codes can come from Fast2SMS (server side) or Firebase phone sign-in.</p>
    </div>`;

  const collectFirebase = (prefix) => ({
    apiKey: document.getElementById(`${prefix}-api-key`)?.value.trim() || '',
    authDomain: document.getElementById(`${prefix}-auth-domain`)?.value.trim() || '',
    projectId: document.getElementById(`${prefix}-project-id`)?.value.trim() || '',
    storageBucket: document.getElementById(`${prefix}-storage-bucket`)?.value.trim() || '',
    messagingSenderId: document.getElementById(`${prefix}-sender-id`)?.value.trim() || '',
    appId: document.getElementById(`${prefix}-app-id`)?.value.trim() || '',
  });

  const bindGlobalSettings = () => {
    document.getElementById('global-save')?.addEventListener('click', async () => {
      try {
        const result = await api('/api/super/site-settings/defaults', {
          method: 'PUT',
          body: JSON.stringify({
            settings: {
              demoEnabled: Boolean(document.getElementById('global-demo-toggle')?.checked),
              sms: { provider: document.getElementById('global-sms-provider')?.value || 'fast2sms' },
              firebase: { webConfig: collectFirebase('global-fb') },
            },
          }),
        });
        toast(result.message || 'Global defaults saved.', 'success', 6500);
        await refreshCurrent();
      } catch (error) {
        reportError(error);
      }
    });
    document.getElementById('global-firebase-test')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const result = document.getElementById('global-firebase-test-result');
      if (button) button.disabled = true;
      try {
        const data = await api('/api/super/firebase-test', { method: 'POST', body: JSON.stringify({}) });
        if (result) result.textContent = `✅ Connected to ${data.projectId} as ${data.clientEmail}`;
        toast(`Firebase looks good (project ${data.projectId}).`, 'success');
      } catch (error) {
        if (result) result.textContent = `⚠️ ${error.message || 'Could not reach Firebase.'}`;
        reportError(error);
      } finally {
        if (button) button.disabled = false;
      }
    });
  };

  if (!site) {
    root.innerHTML = `${pageHeader('site-settings')}${globalForm}${picker}
      <div class="card card-pad"><p class="small muted" style="margin:0">Pick a site to review its effective demo mode, SMS provider and Firebase web config, or set an override.</p></div>`;
    document
      .getElementById('settings-site')
      ?.addEventListener('change', (event) => setQueryParam('site', event.currentTarget.value));
    bindGlobalSettings();
    return;
  }

  const overrideNote = `<div class="alert ${override ? 'gold' : source === 'legacy-site' ? 'gold' : 'blue'}">
    <strong>${escapeHtml(sourceLabel)}.</strong>
    ${
      override
        ? 'This site keeps its own values even when the global default changes.'
        : source === 'legacy-site'
          ? 'This site still has older per-site values. Save an override to keep them, or use the global default.'
          : 'Changes to the global default will flow to this site.'
    }
    ${override ? '<button class="btn btn-sm btn-ghost" type="button" id="site-inherit" style="margin-left:8px">Use global default</button>' : ''}
  </div>`;

  root.innerHTML = `${pageHeader('site-settings', `<span class="small muted mono">/${escapeHtml(site)} · ${escapeHtml(sourceLabel)}</span>`)}
    ${picker}
    ${globalForm}
    ${overrideNote}
    <div class="grid grid-3 mb-16">
      <div class="card kpi ${settings.demoEnabled === false ? 'gold' : 'teal'}"><div class="kpi-label">Demo mode</div><div class="kpi-value" style="font-size:1.15rem">${settings.demoEnabled === false ? 'Off' : 'On'}</div><div class="kpi-sub">${settings.demoEnabled === false ? '?demo=1 is refused' : '?demo=1 opens the invitation'}</div><span class="kpi-icon">🎭</span></div>
      <div class="card kpi pink"><div class="kpi-label">SMS / OTP</div><div class="kpi-value" style="font-size:1.15rem">${escapeHtml(provider === 'firebase' ? 'Firebase' : 'Fast2SMS')}</div><div class="kpi-sub">Active now: ${escapeHtml(mode)}</div><span class="kpi-icon">📱</span></div>
      <div class="card kpi blue"><div class="kpi-label">Firebase project</div><div class="kpi-value" style="font-size:1.15rem">${escapeHtml(web.projectId || 'Not set')}</div><div class="kpi-sub">${account.configured ? 'Service account ready' : 'Service account missing'}</div><span class="kpi-icon">🔥</span></div>
    </div>
    <div class="grid grid-2">
      <div class="card card-pad">
        <h3 style="margin-top:0">Demo mode</h3>
        <p class="small muted">Opens the invitation with <span class="mono">?demo=1</span> and a fake guest, so anyone can look around without an OTP. Switch it off before the real party.</p>
        <label class="check"><input id="demo-toggle" type="checkbox" ${settings.demoEnabled === false ? '' : 'checked'} /> <span>Let visitors open the demo invitation</span></label>
        <div class="actions" style="margin-top:12px"><button class="btn btn-primary btn-sm" type="button" id="demo-save">Save demo setting</button></div>
      </div>
      <div class="card card-pad">
        <h3 style="margin-top:0">Sign-in &amp; SMS</h3>
        <label class="field"><span>SMS provider</span>
          <select class="select" id="sms-provider">
            <option value="fast2sms" ${provider === 'fast2sms' ? 'selected' : ''}>Fast2SMS (FAST2SMS_API_KEY in .env)</option>
            <option value="firebase" ${provider === 'firebase' ? 'selected' : ''}>Firebase phone sign-in</option>
          </select>
        </label>
        <p class="small muted">Fast2SMS key: <span class="mono">${meta.fast2sms ? 'configured' : 'missing in .env'}</span> · Dev OTP: <span class="mono">${meta.devOtp ? 'active' : 'off'}</span> · Active now: <span class="mono">${escapeHtml(mode)}</span></p>
        <div class="actions">
          <button class="btn btn-primary btn-sm" type="button" id="sms-save">Save provider</button>
          <button class="btn btn-sm" type="button" id="firebase-test">Test Firebase</button>
        </div>
        <p class="hint" id="firebase-test-result" role="status"></p>
      </div>
    </div>
    <div class="card card-pad" style="margin-top:16px">
      <h3 style="margin-top:0">Invitee sessions</h3>
      <p class="small muted">How long a guest stays signed in after the OTP on this site. The full ladder (platform default, partner and per-site overrides) lives in <a href="#sessions">Sessions &amp; cookies</a>.</p>
      <p class="small" style="margin:0">${
        sessionRule
          ? `<strong>${number(sessionRule.days)} days</strong> · ${sessionRule.remember ? 'remembered device' : 'until the tab closes'} · <span class="mono">${escapeHtml(sessionRule.source)}</span>`
          : 'Not resolved yet.'
      }</p>
    </div>
    <div class="card card-pad" style="margin-top:16px">
      <h3 style="margin-top:0">Firebase project</h3>
      <p class="small muted">Web config comes from Firebase console → Project settings → Your apps. The server service account is read from the FIREBASE_SERVICE_ACCOUNT environment variable only - the dashboard cannot install it.</p>
      <form id="firebase-form" class="stack-12">
        <div class="grid grid-2">
          <div class="field"><label for="fb-api-key">API key</label><input class="input" id="fb-api-key" type="text" maxlength="300" autocomplete="off" placeholder="AIza…" value="${escapeHtml(web.apiKey || '')}" /></div>
          <div class="field"><label for="fb-auth-domain">Auth domain</label><input class="input" id="fb-auth-domain" type="text" maxlength="300" placeholder="my-party.firebaseapp.com" value="${escapeHtml(web.authDomain || '')}" /></div>
          <div class="field"><label for="fb-project-id">Project ID</label><input class="input" id="fb-project-id" type="text" maxlength="300" placeholder="my-party" value="${escapeHtml(web.projectId || '')}" /></div>
          <div class="field"><label for="fb-storage-bucket">Storage bucket</label><input class="input" id="fb-storage-bucket" type="text" maxlength="300" placeholder="my-party.appspot.com" value="${escapeHtml(web.storageBucket || '')}" /></div>
          <div class="field"><label for="fb-sender-id">Messaging sender ID</label><input class="input" id="fb-sender-id" type="text" maxlength="300" placeholder="123456789012" value="${escapeHtml(web.messagingSenderId || '')}" /></div>
          <div class="field"><label for="fb-app-id">App ID</label><input class="input" id="fb-app-id" type="text" maxlength="300" placeholder="1:1234:web:abcd" value="${escapeHtml(web.appId || '')}" /></div>
        </div>
        <p class="small muted">Service account: <span class="mono">${account.configured ? `${escapeHtml(account.projectId || 'unknown project')} (${escapeHtml(account.source || 'saved')})` : 'not configured'}</span></p>
        <div class="flex" style="justify-content:space-between;align-items:center;gap:12px">
          <span class="small muted">Web config is public; the private key stays on the server.</span>
          <button class="btn btn-primary btn-sm" id="firebase-save" type="submit">Save Firebase settings</button>
        </div>
        <p class="error" id="firebase-error" role="alert" aria-live="polite"></p>
      </form>
    </div>
  `;

  document
    .getElementById('settings-site')
    ?.addEventListener('change', (event) => setQueryParam('site', event.currentTarget.value));
  bindGlobalSettings();

  document.getElementById('site-inherit')?.addEventListener('click', async (event) => {
    const confirmed = await askConfirm({
      title: 'Use the global default for this site?',
      message: 'This removes the site override and copies the current global demo, SMS and Firebase settings here.',
      confirmLabel: 'Use global default',
    });
    if (!confirmed) return;
    runAction(event.currentTarget, async () => {
      const result = await api(`/api/super/site-settings/overrides/${encodeURIComponent(site)}`, {
        method: 'DELETE',
      });
      toast(result.message || 'Global default applied.', 'success');
      await refreshCurrent();
    });
  });

  const saveSettings = async (payload, message) => {
    try {
      await api('/api/super/site-settings', {
        method: 'POST',
        body: JSON.stringify({ site, settings: payload }),
      });
      toast(message, 'success');
      await refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  };

  document.getElementById('demo-save')?.addEventListener('click', () =>
    saveSettings({ demoEnabled: Boolean(document.getElementById('demo-toggle')?.checked) }, 'Demo setting saved.')
  );

  document.getElementById('sms-save')?.addEventListener('click', () =>
    saveSettings({ sms: { provider: document.getElementById('sms-provider')?.value || 'fast2sms' } }, 'SMS provider saved.')
  );

  document.getElementById('firebase-test')?.addEventListener('click', async () => {
    const button = document.getElementById('firebase-test');
    const result = document.getElementById('firebase-test-result');
    if (button) button.disabled = true;
    try {
      const data = await api('/api/super/firebase-test', { method: 'POST', body: JSON.stringify({}) });
      if (result) result.textContent = `✅ Connected to ${data.projectId} as ${data.clientEmail}`;
      toast(`Firebase looks good (project ${data.projectId}).`, 'success');
    } catch (error) {
      if (result) result.textContent = `⚠️ ${error.message || 'Could not reach Firebase.'}`;
      reportError(error);
    } finally {
      if (button) button.disabled = false;
    }
  });

  document.getElementById('firebase-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const error = document.getElementById('firebase-error');
    if (error) error.textContent = '';
    saveSettings(
      {
        firebase: {
          webConfig: {
            apiKey: document.getElementById('fb-api-key')?.value.trim() || '',
            authDomain: document.getElementById('fb-auth-domain')?.value.trim() || '',
            projectId: document.getElementById('fb-project-id')?.value.trim() || '',
            storageBucket: document.getElementById('fb-storage-bucket')?.value.trim() || '',
            messagingSenderId: document.getElementById('fb-sender-id')?.value.trim() || '',
            appId: document.getElementById('fb-app-id')?.value.trim() || '',
          },
        },
      },
      'Firebase settings saved.'
    );
  });
}

/* -------------------------- sessions & cookies -------------------------- */

/**
 * The invitee session ladder: one platform default, an optional override for a
 * single site, and an optional override for every site a partner manages
 * (site > partner > platform). The server mints the OTP token with the resolved
 * lifetime, so a change here applies to the next sign-in - open sessions keep
 * the expiry they were given.
 */
async function renderSessions(params) {
  const site = params?.get('site') || '';
  const partnerId = params?.get('partner') || '';
  const data = await api(`/api/super/session-policy${site ? `?site=${encodeURIComponent(site)}` : ''}`);
  const policy = data.policy || {};
  const fallback = policy.default || { days: 7, remember: true };
  const tenants = data.tenants || [];
  const partners = data.partners || [];
  const limits = data.limits || { minDays: 1, maxDays: 365 };
  const effective = data.effective;

  const ruleText = (rule) => {
    if (!rule) return 'inherit';
    const days = rule.days === undefined ? fallback.days : rule.days;
    const remember = rule.remember === undefined ? fallback.remember : rule.remember;
    return `${number(days)} day${days === 1 ? '' : 's'} · ${remember ? 'remembered device' : 'until the tab closes'}`;
  };
  const sourceLabel = { platform: 'platform default', tenant: 'site override', partner: 'partner override' };

  const tenantList = Object.entries(policy.tenants || {})
    .map(
      ([slug, rule]) => `<div class="flex flex-wrap" style="gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid var(--line)">
        <a class="btn btn-sm btn-link" href="#sessions?site=${encodeURIComponent(slug)}">${escapeHtml(slug)}</a>
        <span class="small muted">${escapeHtml(ruleText(rule))}</span>
        <button class="btn btn-sm btn-ghost" type="button" data-session-clear="tenants" data-key="${escapeHtml(slug)}" style="margin-left:auto">Remove</button>
      </div>`
    )
    .join('');

  const partnerList = Object.entries(policy.partners || {})
    .map(([id, rule]) => {
      const partner = partners.find((row) => row.partnerId === id);
      return `<div class="flex flex-wrap" style="gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid var(--line)">
        <a class="btn btn-sm btn-link" href="#sessions?partner=${encodeURIComponent(id)}">${escapeHtml((partner && partner.businessName) || id)}</a>
        <span class="small muted">${escapeHtml(ruleText(rule))}</span>
        <button class="btn btn-sm btn-ghost" type="button" data-session-clear="partners" data-key="${escapeHtml(id)}" style="margin-left:auto">Remove</button>
      </div>`;
    })
    .join('');

  const siteRule = site ? (policy.tenants || {})[site] : null;
  const partnerRule = partnerId ? (policy.partners || {})[partnerId] : null;
  const siteName = (tenants.find((row) => row.slug === site) || {}).name || site;
  const partnerName = (partners.find((row) => row.partnerId === partnerId) || {}).businessName || partnerId;

  root.innerHTML = `${pageHeader('sessions')}
    <div class="grid grid-3 mb-16">
      <div class="card kpi teal"><div class="kpi-label">Every site</div><div class="kpi-value">${number(fallback.days)}d</div><div class="kpi-sub">${fallback.remember === false ? 'Until the tab closes' : 'Remembered device'}</div><span class="kpi-icon">⏱</span></div>
      <div class="card kpi pink"><div class="kpi-label">Site overrides</div><div class="kpi-value">${number(Object.keys(policy.tenants || {}).length)}</div><div class="kpi-sub">A site rule beats its partner</div><span class="kpi-icon">🏠</span></div>
      <div class="card kpi gold"><div class="kpi-label">Partner overrides</div><div class="kpi-value">${number(Object.keys(policy.partners || {}).length)}</div><div class="kpi-sub">Applies to every site they manage</div><span class="kpi-icon">🤝</span></div>
    </div>
    <div class="alert blue mb-16">An invitee signs in with an OTP once and stays signed in for the resolved window. <strong>Site</strong> beats <strong>partner</strong>, which beats the <strong>platform default</strong>. “Until the tab closes” keeps the session in the tab, so closing it signs the guest out even inside the day window.</div>
    <div class="grid grid-2">
      <form class="card card-pad stack-8" id="session-default-form">
        <h3 style="margin:0">Platform default</h3>
        <p class="small muted" style="margin:0">Every site follows this unless it (or its partner) has an override.</p>
        <div class="grid grid-2">
          <div class="field"><label for="session-default-days">Stay signed in for (days)</label>
            <input class="input" id="session-default-days" type="number" min="${limits.minDays}" max="${limits.maxDays}" step="1" value="${number(fallback.days)}" required /></div>
          <div class="field"><label for="session-default-remember">Remember the device</label>
            <select class="select" id="session-default-remember">
              <option value="true" ${fallback.remember === false ? '' : 'selected'}>Yes - survive a browser restart</option>
              <option value="false" ${fallback.remember === false ? 'selected' : ''}>No - until the tab closes</option>
            </select></div>
        </div>
        <div class="actions"><button class="btn btn-primary btn-sm" type="submit">Save default</button></div>
      </form>
      <div class="card card-pad stack-8">
        <h3 style="margin:0">Effective for a site</h3>
        <div class="field"><label for="session-site">Site</label>
          <select class="select" id="session-site">
            <option value="">Choose a site…</option>
            ${tenants.map((tenant) => `<option value="${escapeHtml(tenant.slug)}" ${site === tenant.slug ? 'selected' : ''}>${escapeHtml(tenant.name)} (${escapeHtml(tenant.slug)})</option>`).join('')}
          </select></div>
        ${
          site && effective
            ? `<p class="small" style="margin:0"><strong>${escapeHtml(siteName)}</strong> mints ${number(effective.days)}-day sessions (${escapeHtml(sourceLabel[effective.source] || effective.source)}${effective.remember ? ', remembered' : ', until the tab closes'}).</p>
               <p class="small muted" style="margin:0">${siteRule ? 'This site has its own override.' : 'No site override - following the partner/platform rule.'}</p>`
            : '<p class="small muted" style="margin:0">Pick a site to see the rule it actually uses.</p>'
        }
      </div>
    </div>
    <div class="grid grid-2" style="margin-top:16px">
      <div class="card card-pad stack-8">
        <h3 style="margin:0">Active site overrides</h3>
        ${tenantList || '<p class="small muted" style="margin:0">Every site follows the platform default.</p>'}
      </div>
      <div class="card card-pad stack-8">
        <h3 style="margin:0">Active partner overrides</h3>
        ${partnerList || '<p class="small muted" style="margin:0">No partner override yet.</p>'}
      </div>
    </div>`;

  root.insertAdjacentHTML(
    'beforeend',
    `<div class="grid grid-2" style="margin-top:16px">
      <form class="card card-pad stack-8" id="session-tenant-form">
        <h3 style="margin:0">Override one site</h3>
        <div class="field"><label for="session-tenant-site">Site</label>
          <select class="select" id="session-tenant-site">
            <option value="">Choose a site…</option>
            ${tenants.map((tenant) => `<option value="${escapeHtml(tenant.slug)}" ${site === tenant.slug ? 'selected' : ''}>${escapeHtml(tenant.name)} (${escapeHtml(tenant.slug)})</option>`).join('')}
          </select></div>
        <div class="grid grid-2">
          <div class="field"><label for="session-tenant-days">Stay signed in for (days)</label>
            <input class="input" id="session-tenant-days" type="number" min="${limits.minDays}" max="${limits.maxDays}" step="1" value="${siteRule && siteRule.days !== undefined ? number(siteRule.days) : ''}" placeholder="Inherit (${number(fallback.days)})" /></div>
          <div class="field"><label for="session-tenant-remember">Remember the device</label>
            <select class="select" id="session-tenant-remember">
              <option value="inherit" ${siteRule && siteRule.remember !== undefined ? '' : 'selected'}>Inherit</option>
              <option value="true" ${siteRule && siteRule.remember === true ? 'selected' : ''}>Yes</option>
              <option value="false" ${siteRule && siteRule.remember === false ? 'selected' : ''}>No</option>
            </select></div>
        </div>
        <p class="small muted" style="margin:0">Leave a field on “Inherit” to keep the partner/platform value for that part.</p>
        <div class="actions">
          <button class="btn btn-primary btn-sm" type="submit" ${site ? '' : 'disabled'}>Save site rule</button>
          <button class="btn btn-sm" type="button" id="session-tenant-clear" ${siteRule ? '' : 'disabled'}>Inherit again</button>
        </div>
      </form>
      <form class="card card-pad stack-8" id="session-partner-form">
        <h3 style="margin:0">Override a partner</h3>
        <div class="field"><label for="session-partner">Partner</label>
          <select class="select" id="session-partner">
            <option value="">Choose a partner…</option>
            ${partners.map((partner) => `<option value="${escapeHtml(partner.partnerId)}" ${partnerId === partner.partnerId ? 'selected' : ''}>${escapeHtml(partner.businessName || partner.partnerId)} (${escapeHtml(partner.status || '—')})</option>`).join('')}
          </select></div>
        <div class="grid grid-2">
          <div class="field"><label for="session-partner-days">Stay signed in for (days)</label>
            <input class="input" id="session-partner-days" type="number" min="${limits.minDays}" max="${limits.maxDays}" step="1" value="${partnerRule && partnerRule.days !== undefined ? number(partnerRule.days) : ''}" placeholder="Inherit (${number(fallback.days)})" /></div>
          <div class="field"><label for="session-partner-remember">Remember the device</label>
            <select class="select" id="session-partner-remember">
              <option value="inherit" ${partnerRule && partnerRule.remember !== undefined ? '' : 'selected'}>Inherit</option>
              <option value="true" ${partnerRule && partnerRule.remember === true ? 'selected' : ''}>Yes</option>
              <option value="false" ${partnerRule && partnerRule.remember === false ? 'selected' : ''}>No</option>
            </select></div>
        </div>
        <p class="small muted" style="margin:0">${partnerId ? `Applies to every site ${escapeHtml(partnerName)} currently manages; a site override still wins.` : 'Pick a partner to set a rule for all of their sites.'}</p>
        <div class="actions">
          <button class="btn btn-primary btn-sm" type="submit" ${partnerId ? '' : 'disabled'}>Save partner rule</button>
          <button class="btn btn-sm" type="button" id="session-partner-clear" ${partnerRule ? '' : 'disabled'}>Inherit again</button>
        </div>
      </form>
    </div>`
  );

  const saveRule = async (url, payload, message, method = 'PUT') => {
    try {
      await api(url, { method, body: JSON.stringify(payload) });
      toast(message, 'success');
      await refreshCurrent();
    } catch (error) {
      reportError(error);
    }
  };

  const readRuleForm = (daysId, rememberId) => {
    const rawDays = (document.getElementById(daysId)?.value || '').trim();
    const remember = document.getElementById(rememberId)?.value || 'inherit';
    const body = {};
    if (rawDays !== '') body.days = Number(rawDays);
    if (remember === 'true' || remember === 'false') body.remember = remember === 'true';
    return body;
  };

  document
    .getElementById('session-site')
    ?.addEventListener('change', (event) => setQueryParam('site', event.currentTarget.value));
  document
    .getElementById('session-tenant-site')
    ?.addEventListener('change', (event) => setQueryParam('site', event.currentTarget.value));
  document
    .getElementById('session-partner')
    ?.addEventListener('change', (event) => setQueryParam('partner', event.currentTarget.value));

  document.getElementById('session-default-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const body = readRuleForm('session-default-days', 'session-default-remember');
    if (body.days === undefined) return toast('Enter how many days the sign-in should last.', 'error');
    saveRule('/api/super/session-policy/default', body, 'Platform default saved.');
  });

  document.getElementById('session-tenant-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!site) return toast('Choose a site first.', 'error');
    saveRule(
      `/api/super/session-policy/tenants/${encodeURIComponent(site)}`,
      readRuleForm('session-tenant-days', 'session-tenant-remember'),
      'Site session rule saved.'
    );
  });

  document.getElementById('session-partner-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!partnerId) return toast('Choose a partner first.', 'error');
    saveRule(
      `/api/super/session-policy/partners/${encodeURIComponent(partnerId)}`,
      readRuleForm('session-partner-days', 'session-partner-remember'),
      'Partner session rule saved.'
    );
  });

  document.getElementById('session-tenant-clear')?.addEventListener('click', () => {
    if (!site) return;
    saveRule(
      `/api/super/session-policy/tenants/${encodeURIComponent(site)}`,
      {},
      'Site follows the partner/platform rule again.',
      'DELETE'
    );
  });

  document.getElementById('session-partner-clear')?.addEventListener('click', () => {
    if (!partnerId) return;
    saveRule(
      `/api/super/session-policy/partners/${encodeURIComponent(partnerId)}`,
      {},
      'Partner follows the platform default again.',
      'DELETE'
    );
  });

  root.querySelectorAll('[data-session-clear]').forEach((button) => {
    button.addEventListener('click', () => {
      const kind = button.dataset.sessionClear;
      const key = button.dataset.key;
      saveRule(`/api/super/session-policy/${kind}/${encodeURIComponent(key)}`, {}, 'Override removed.', 'DELETE');
    });
  });
}

/* ------------------------------ user directory --------------------------- */

const USER_TYPE_META = {
  admin: { label: 'Admin', badge: 'pink' },
  vendor: { label: 'Vendor', badge: 'blue' },
  partner: { label: 'Partner', badge: 'violet' },
};

function userTypeMeta(type) {
  return USER_TYPE_META[type] || { label: String(type || 'User'), badge: 'dark' };
}

function initials(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return '?';
  return parts
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('');
}

function userAvatar(name) {
  return `<span class="badge dark" style="min-width:30px;justify-content:center">${escapeHtml(initials(name))}</span>`;
}

function groupBadges(groups) {
  if (!groups || !groups.length) return '<span class="muted small">—</span>';
  return groups
    .map(
      (group) =>
        `<span class="badge ${escapeHtml(group.color || 'violet')}">${escapeHtml(group.name)}</span>`
    )
    .join(' ');
}

function splitUserKey(key) {
  const raw = String(key || '');
  const at = raw.indexOf(':');
  if (at < 0) return { type: '', id: '' };
  return { type: raw.slice(0, at), id: raw.slice(at + 1) };
}

async function renderUsers(params) {
  const type = ['admin', 'vendor', 'partner'].includes(params.get('type')) ? params.get('type') : '';
  const status = ['active', 'suspended', 'expired'].includes(params.get('status')) ? params.get('status') : '';
  const group = params.get('group') || '';
  const q = params.get('q') || '';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const query = new URLSearchParams({ page: String(page), limit: '25' });
  if (type) query.set('type', type);
  if (status) query.set('status', status);
  if (group) query.set('group', group);
  if (q) query.set('q', q);

  const data = await api(`/api/super/users?${query.toString()}`);
  const users = data.users || [];
  const groups = data.groups || [];
  const counts = data.counts || {};

  const tabs = `<div class="tabs">
    <button class="tab ${type === '' ? 'active' : ''}" type="button" data-user-type="">All users <span class="count">${number(
      counts.total || 0
    )}</span></button>
    ${Object.entries(USER_TYPE_META)
      .map(
        ([id, meta]) =>
          `<button class="tab ${type === id ? 'active' : ''}" type="button" data-user-type="${id}">${
            meta.label
          }s <span class="count">${number(counts[id] || 0)}</span></button>`
      )
      .join('')}
  </div>`;

  const kpis = `<div class="grid grid-4 mb-16">
    <div class="card kpi"><div class="kpi-label">Total users</div><div class="kpi-value">${number(
      counts.total || 0
    )}</div><div class="kpi-sub">${number(counts.active || 0)} active · ${number(
      counts.suspended || 0
    )} suspended</div><span class="kpi-icon">👥</span></div>
    <div class="card kpi violet"><div class="kpi-label">Site admins</div><div class="kpi-value">${number(
      counts.admin || 0
    )}</div><div class="kpi-sub">Tenant owners</div><span class="kpi-icon">🏠</span></div>
    <div class="card kpi blue"><div class="kpi-label">Vendors</div><div class="kpi-value">${number(
      counts.vendor || 0
    )}</div><div class="kpi-sub">Marketplace sellers</div><span class="kpi-icon">🏪</span></div>
    <div class="card kpi teal"><div class="kpi-label">Partners</div><div class="kpi-value">${number(
      counts.partner || 0
    )}</div><div class="kpi-sub">Referral programme</div><span class="kpi-icon">🤝</span></div>
  </div>`;

  const filters = `<div class="card card-pad mb-16">
    <form id="user-filter-form" class="grid grid-4" style="gap:12px">
      <div class="field"><label for="user-search">Search</label>
        <input class="input" id="user-search" name="q" value="${escapeHtml(
          q
        )}" placeholder="Name, email, phone or site" /></div>
      <div class="field"><label for="user-status">Status</label>
        <select class="select" id="user-status">
          <option value="">Every status</option>
          <option value="active" ${status === 'active' ? 'selected' : ''}>Active</option>
          <option value="suspended" ${status === 'suspended' ? 'selected' : ''}>Suspended</option>
          <option value="expired" ${status === 'expired' ? 'selected' : ''}>Expired</option>
        </select></div>
      <div class="field"><label for="user-group">Group</label>
        <select class="select" id="user-group">
          <option value="">Every group</option>
          <option value="none" ${group === 'none' ? 'selected' : ''}>Not in a group</option>
          ${groups
            .map(
              (row) =>
                `<option value="${escapeHtml(row.id)}" ${group === row.id ? 'selected' : ''}>${escapeHtml(
                  row.name
                )} (${number(row.memberCount || 0)})</option>`
            )
            .join('')}
        </select></div>
      <div class="field"><label>&nbsp;</label>
        <div class="actions">
          <button class="btn btn-primary" type="submit">Apply filters</button>
          <button class="btn btn-ghost" type="button" id="user-filter-clear">Clear</button>
        </div></div>
    </form>
  </div>`;

  const tableRows = users
    .map((user) => {
      const meta = userTypeMeta(user.type);
      const canSuspend = user.status === 'active' && !(user.type === 'admin' && user.id === 'default');
      const canActivate = user.status === 'suspended';
      return `<tr>
        <td><div style="display:flex;align-items:center;gap:9px">${userAvatar(user.name)}<div>
          <div class="primary-cell">${escapeHtml(user.name)}</div>
          <div class="sub-cell">${escapeHtml(user.email || user.phone || user.id)}</div>
        </div></div></td>
        <td><span class="badge ${meta.badge}">${meta.label}</span></td>
        <td>${escapeHtml(user.organisation || '—')}${
          user.tenantSlug ? `<div class="sub-cell mono">${escapeHtml(user.tenantSlug)}</div>` : ''
        }</td>
        <td>${groupBadges(user.groups)}</td>
        <td>${timeAgo(user.lastLoginAt)}</td>
        <td>${statusBadge(user.status)}</td>
        <td><div class="actions">
          <button class="btn btn-xs btn-ghost" type="button" data-user-open="${escapeHtml(
            user.key
          )}">Open</button>
          <button class="btn btn-xs btn-soft" type="button" data-user-reset="${escapeHtml(
            user.key
          )}">Reset password</button>
          ${
            canSuspend
              ? `<button class="btn btn-xs btn-danger" type="button" data-user-suspend="${escapeHtml(
                  user.key
                )}">Suspend</button>`
              : ''
          }
          ${
            canActivate
              ? `<button class="btn btn-xs btn-soft" type="button" data-user-activate="${escapeHtml(
                  user.key
                )}">Activate</button>`
              : ''
          }
        </div></td>
      </tr>`;
    })
    .join('');

  root.innerHTML = `${pageHeader(
    'users',
    `<button class="btn btn-sm btn-ghost" type="button" id="users-refresh">Refresh</button>`
  )}
  ${kpis}${tabs}
  ${filters}
  <div class="card"><div class="card-head"><div><h3>Directory</h3><p>${number(
    data.filtered?.total ?? users.length
  )} account${(data.filtered?.total ?? users.length) === 1 ? '' : 's'} match these filters.</p></div></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>User</th><th>Type</th><th>Organisation</th><th>Groups</th><th>Last sign-in</th><th>Status</th><th class="right">Actions</th></tr></thead><tbody>
      ${tableRows || '<tr class="empty-row"><td colspan="7">No accounts match these filters.</td></tr>'}
    </tbody></table></div>
    ${data.pagination ? `<div class="card-pad">${pagerHtml(data.pagination)}</div>` : ''}
  </div>`;

  root.querySelectorAll('[data-user-type]').forEach((button) => {
    button.addEventListener('click', () => setQueryParam('type', button.dataset.userType));
  });
  root.querySelector('#users-refresh')?.addEventListener('click', () => refreshCurrent());
  root.querySelector('#user-filter-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const next = new URLSearchParams();
    if (type) next.set('type', type);
    const nextStatus = root.querySelector('#user-status')?.value || '';
    const nextGroup = root.querySelector('#user-group')?.value || '';
    const term = root.querySelector('#user-search')?.value.trim() || '';
    if (nextStatus) next.set('status', nextStatus);
    if (nextGroup) next.set('group', nextGroup);
    if (term) next.set('q', term);
    window.location.hash = `#users${next.toString() ? `?${next}` : ''}`;
  });
  root.querySelector('#user-filter-clear')?.addEventListener('click', () => {
    window.location.hash = `#users${type ? `?type=${type}` : ''}`;
  });
  if (data.pagination) bindPager(root, data.pagination, (nextPage) => setQueryParam('page', nextPage));
  root.querySelectorAll('[data-user-open]').forEach((button) => {
    button.addEventListener('click', () => openUserDrawer(button.dataset.userOpen));
  });
  root.querySelectorAll('[data-user-reset]').forEach((button) => {
    button.addEventListener('click', () => resetUserPassword(button.dataset.userReset));
  });
  root.querySelectorAll('[data-user-suspend]').forEach((button) => {
    button.addEventListener('click', () => setUserStatus(button.dataset.userSuspend, 'suspended'));
  });
  root.querySelectorAll('[data-user-activate]').forEach((button) => {
    button.addEventListener('click', () => setUserStatus(button.dataset.userActivate, 'active'));
  });
}

async function setUserStatus(key, status) {
  const { type, id } = splitUserKey(key);
  if (!type || !id) return;
  const meta = userTypeMeta(type);
  const suspend = status === 'suspended';
  const ok = await askConfirm({
    title: suspend
      ? `Suspend this ${meta.label.toLowerCase()}?`
      : `Reactivate this ${meta.label.toLowerCase()}?`,
    message: suspend
      ? type === 'admin'
        ? 'The whole birthday site goes offline (503) and Party HQ stops accepting sign-ins.'
        : 'They can no longer sign in to their portal. Orders, commissions and data are untouched.'
      : 'Sign-in and their portal become available again.',
    confirmLabel: suspend ? 'Suspend' : 'Reactivate',
    danger: suspend,
  });
  if (!ok) return;
  try {
    const nextStatus = type === 'partner' && !suspend ? 'approved' : status;
    const result = await api(
      `/api/super/users/${encodeURIComponent(type)}/${encodeURIComponent(id)}/status`,
      { method: 'POST', body: JSON.stringify({ status: nextStatus }) }
    );
    toast(result.message || 'Status updated.', 'success');
    closeOverlay();
    refreshCurrent();
  } catch (error) {
    reportError(error);
  }
}

async function resetUserPassword(key) {
  const { type, id } = splitUserKey(key);
  if (!type || !id) return;
  const meta = userTypeMeta(type);
  const wrap = openModal({
    title: 'Reset password',
    subtitle: `${meta.label} · ${id}`,
    body: `<div class="alert red mb-12"><span>The current password stops working immediately. The new one is shown once - share it over a secure channel.</span></div>
      <div class="field"><label for="reset-password">New password (optional)</label>
        <input class="input" id="reset-password" type="text" minlength="8" placeholder="Leave blank to generate a strong password" />
        <span class="hint">At least 8 characters. Leave blank and the platform generates one.</span></div>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button><button class="btn btn-danger" type="button" id="reset-password-confirm">Issue new password</button>`,
  });
  wrap.querySelector('#reset-password-confirm')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const value = String(wrap.querySelector('#reset-password').value || '').trim();
    if (value && value.length < 8) {
      toast('Use at least 8 characters for the new password.', 'error');
      return;
    }
    button.disabled = true;
    try {
      const result = await api(
        `/api/super/users/${encodeURIComponent(type)}/${encodeURIComponent(id)}/reset-password`,
        { method: 'POST', body: JSON.stringify(value ? { password: value } : {}) }
      );
      openModal({
        title: 'New password issued',
        subtitle: result.user?.name || id,
        body: `<p class="small muted mb-12">${escapeHtml(result.message || '')}</p>
          <div class="code-box">${escapeHtml(result.temporaryPassword || '')}</div>`,
        footer: `<button class="btn" type="button" data-close>Done</button>`,
      });
      refreshCurrent();
    } catch (error) {
      reportError(error);
      button.disabled = false;
    }
  });
}

async function openUserDrawer(key) {
  const { type, id } = splitUserKey(key);
  if (!type || !id) return;
  try {
    const [detail, groupPayload] = await Promise.all([
      api(`/api/super/users/${encodeURIComponent(type)}/${encodeURIComponent(id)}`),
      api('/api/super/groups'),
    ]);
    const user = detail.user;
    const groups = groupPayload.groups || [];
    const meta = userTypeMeta(type);
    const groupChecks = groups.length
      ? groups
          .map(
            (group) => `<label class="small" style="display:flex;align-items:center;gap:7px;padding:4px 0">
          <input type="checkbox" value="${escapeHtml(group.id)}" ${
              user.groupIds.includes(group.id) ? 'checked' : ''
            } />
          <span class="badge ${escapeHtml(group.color)}">${escapeHtml(group.name)}</span>
          <span class="muted">${number(group.memberCount)} member${group.memberCount === 1 ? '' : 's'}</span>
        </label>`
          )
          .join('')
      : '<p class="small muted">No groups yet. Create one from the Groups section.</p>';
    const activity = (detail.activity || [])
      .map(
        (event) => `<div class="list-row"><span class="avatar">${escapeHtml(
          initials(event.action)
        )}</span>
          <div class="body"><strong>${escapeHtml(event.action)}</strong>
            <span>${escapeHtml(event.actor || 'system')}${
              event.note ? ` · ${escapeHtml(event.note)}` : ''
            }</span></div>
          <span class="when">${timeAgo(event.at)}</span></div>`
      )
      .join('');
    const footerStatus = detail.canSuspend
      ? `<button class="btn btn-danger btn-sm" type="button" id="user-drawer-status" data-status="suspended">Suspend</button>`
      : detail.canActivate
      ? `<button class="btn btn-soft btn-sm" type="button" id="user-drawer-status" data-status="active">Activate</button>`
      : '';

    const drawer = openDrawer({
      title: user.name,
      subtitle: `${meta.label} · ${user.organisation || user.id}`,
      body: `<div class="grid grid-2 mb-16">
        <div class="card card-pad"><div class="kpi-label">Status</div><div class="mt-8">${statusBadge(
          user.status
        )}</div><div class="small muted mt-8">Source status: ${escapeHtml(
          user.sourceStatus || '—'
        )}</div></div>
        <div class="card card-pad"><div class="kpi-label">Groups</div><div class="mt-8">${groupBadges(
          user.groups
        )}</div></div>
      </div>
      <dl class="kv mb-16">
        <dt>Email</dt><dd>${escapeHtml(user.email || '—')}</dd>
        <dt>Phone</dt><dd>${escapeHtml(user.phone || '—')}</dd>
        <dt>Organisation</dt><dd>${escapeHtml(user.organisation || '—')}</dd>
        <dt>Account id</dt><dd class="mono">${escapeHtml(user.id)}</dd>
        <dt>Last sign-in</dt><dd>${
          user.lastLoginAt ? `${dateTimeLabel(user.lastLoginAt)} · ${timeAgo(user.lastLoginAt)}` : '—'
        }</dd>
        <dt>Created</dt><dd>${dateLabel(user.createdAt)}</dd>
      </dl>
      <p class="field-label mb-8">Group membership</p>
      <div id="user-group-checks">${groupChecks}</div>
      <div class="mt-12"><button class="btn btn-soft btn-sm" type="button" id="user-groups-save">Save groups</button></div>
      <p class="field-label mb-8 mt-20">Internal notes</p>
      <textarea class="textarea" id="user-notes" placeholder="Why was this account suspended? Who spoke to them? What is the next step?">${escapeHtml(
        user.notes || ''
      )}</textarea>
      <div class="mt-12"><button class="btn btn-primary btn-sm" type="button" id="user-notes-save">Save notes</button></div>
      <p class="field-label mb-8 mt-20">Recent Super Admin activity</p>
      <div class="list">${activity || '<p class="small muted">No Super Admin activity yet.</p>'}</div>`,
      footer: `<button class="btn btn-soft btn-sm" type="button" id="user-drawer-reset">Reset password</button>${footerStatus}<button class="btn btn-ghost btn-sm" type="button" data-close>Close</button>`,
    });

    const userPath = `/api/super/users/${encodeURIComponent(type)}/${encodeURIComponent(id)}`;
    drawer.querySelector('#user-drawer-reset')?.addEventListener('click', () => resetUserPassword(user.key));
    drawer.querySelector('#user-drawer-status')?.addEventListener('click', (event) => {
      setUserStatus(user.key, event.currentTarget.dataset.status);
    });
    drawer.querySelector('#user-groups-save')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const groupIds = Array.from(
        drawer.querySelectorAll('#user-group-checks input[type="checkbox"]:checked')
      ).map((input) => input.value);
      button.disabled = true;
      try {
        await api(userPath, { method: 'PATCH', body: JSON.stringify({ groupIds }) });
        toast('Groups updated.', 'success');
        closeOverlay();
        refreshCurrent();
      } catch (error) {
        reportError(error);
        button.disabled = false;
      }
    });
    drawer.querySelector('#user-notes-save')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const notes = String(drawer.querySelector('#user-notes').value || '');
      button.disabled = true;
      try {
        await api(userPath, { method: 'PATCH', body: JSON.stringify({ notes }) });
        toast('Notes saved.', 'success');
        closeOverlay();
        refreshCurrent();
      } catch (error) {
        reportError(error);
        button.disabled = false;
      }
    });

  } catch (error) {
    reportError(error);
  }
}

async function renderGroups() {
  const data = await api('/api/super/groups');
  const groups = data.groups || [];
  const counts = data.counts || {};

  const kpis = `<div class="grid grid-4 mb-16">
    <div class="card kpi"><div class="kpi-label">Groups</div><div class="kpi-value">${number(
      counts.groups || 0
    )}</div><div class="kpi-sub">Reusable teams</div><span class="kpi-icon">🧩</span></div>
    <div class="card kpi violet"><div class="kpi-label">Assignments</div><div class="kpi-value">${number(
      counts.members || 0
    )}</div><div class="kpi-sub">User-to-group links</div><span class="kpi-icon">🔗</span></div>
    <div class="card kpi blue"><div class="kpi-label">Users</div><div class="kpi-value">${number(
      counts.users || 0
    )}</div><div class="kpi-sub">In the directory</div><span class="kpi-icon">👥</span></div>
    <div class="card kpi gold"><div class="kpi-label">Ungrouped</div><div class="kpi-value">${number(
      counts.ungrouped || 0
    )}</div><div class="kpi-sub">No group yet</div><span class="kpi-icon">📭</span></div>
  </div>`;

  const cards = groups
    .map((group) => {
      const preview = group.members
        .slice(0, 4)
        .map(
          (member) => `<div class="list-row"><span class="avatar">${escapeHtml(
            initials(member.name)
          )}</span>
            <div class="body"><strong>${escapeHtml(member.name)}</strong>
              <span>${escapeHtml(userTypeMeta(member.type).label)} · ${escapeHtml(
            member.email || '—'
          )}</span></div></div>`
        )
        .join('');
      return `<div class="card card-pad">
        <div class="card-head" style="padding:0 0 10px;border:0;align-items:flex-start">
          <div><h3>${escapeHtml(group.name)}</h3><p>${escapeHtml(
        group.description || 'No description yet.'
      )}</p></div>
          <span class="badge ${escapeHtml(group.color)}">${escapeHtml(group.scope)}</span>
        </div>
        <div class="small muted mb-12">${number(group.memberCount)} member${
        group.memberCount === 1 ? '' : 's'
      } · ${number(group.counts.admin)} admins · ${number(group.counts.vendor)} vendors · ${number(
        group.counts.partner
      )} partners</div>
        <div class="list">${preview || '<p class="small muted">No members yet.</p>'}</div>
        ${
          group.memberCount > 4
            ? `<p class="small muted mt-8">+${number(group.memberCount - 4)} more</p>`
            : ''
        }
        <div class="actions mt-12" style="justify-content:flex-start">
          <button class="btn btn-xs btn-soft" type="button" data-group-open="${escapeHtml(
            group.id
          )}">Manage</button>
          <button class="btn btn-xs btn-danger" type="button" data-group-delete="${escapeHtml(
            group.id
          )}" data-group-name="${escapeHtml(group.name)}" data-group-members="${
        Number(group.memberCount) || 0
      }">Delete</button>
        </div>
      </div>`;
    })
    .join('');

  root.innerHTML = `${pageHeader(
    'groups',
    `<button class="btn btn-primary btn-sm" type="button" id="group-new">+ New group</button>`
  )}
  ${kpis}
  ${
    groups.length
      ? `<div class="grid grid-3">${cards}</div>`
      : `<div class="card">${emptyState(
          'No groups yet',
          'Create a group to bundle admins, vendors and partners for support and reporting.',
          '🧩'
        )}</div>`
  }`;

  root.querySelector('#group-new')?.addEventListener('click', createGroupModal);
  root.querySelectorAll('[data-group-open]').forEach((button) => {
    button.addEventListener('click', () => openGroupDrawer(button.dataset.groupOpen));
  });
  root.querySelectorAll('[data-group-delete]').forEach((button) => {
    button.addEventListener('click', () =>
      deleteGroup(
        button.dataset.groupDelete,
        button.dataset.groupName,
        Number(button.dataset.groupMembers) || 0
      )
    );
  });
}

function groupColorOptions(selected = 'violet') {
  return ['pink', 'violet', 'blue', 'teal', 'gold']
    .map(
      (color) =>
        `<option value="${color}" ${selected === color ? 'selected' : ''}>${color[0].toUpperCase()}${color.slice(
          1
        )}</option>`
    )
    .join('');
}

function groupScopeOptions(selected = 'mixed') {
  return [
    ['mixed', 'Mixed (admins, vendors and partners)'],
    ['admin', 'Admins only'],
    ['vendor', 'Vendors only'],
    ['partner', 'Partners only'],
  ]
    .map(
      ([value, label]) =>
        `<option value="${value}" ${selected === value ? 'selected' : ''}>${label}</option>`
    )
    .join('');
}

function createGroupModal() {
  const wrap = openModal({
    title: 'New group',
    subtitle: 'Groups are labels for support and reporting. They do not change what a user can do.',
    body: `<div class="field mb-12"><label for="group-name">Name</label>
        <input class="input" id="group-name" maxlength="60" placeholder="e.g. Bengaluru vendors" /></div>
      <div class="field mb-12"><label for="group-description">Description</label>
        <textarea class="textarea" id="group-description" placeholder="What is this group for?"></textarea></div>
      <div class="grid grid-2" style="gap:12px">
        <div class="field"><label for="group-color">Colour</label>
          <select class="select" id="group-color">${groupColorOptions('violet')}</select></div>
        <div class="field"><label for="group-scope">Scope</label>
          <select class="select" id="group-scope">${groupScopeOptions('mixed')}</select></div>
      </div>`,
    footer: `<button class="btn btn-ghost" type="button" data-close>Cancel</button><button class="btn btn-primary" type="button" id="group-create-confirm">Create group</button>`,
  });
  wrap.querySelector('#group-create-confirm')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const name = String(wrap.querySelector('#group-name').value || '').trim();
    if (name.length < 2) {
      toast('Give the group a name of at least 2 characters.', 'error');
      return;
    }
    button.disabled = true;
    try {
      const result = await api('/api/super/groups', {
        method: 'POST',
        body: JSON.stringify({
          name,
          description: wrap.querySelector('#group-description').value,
          color: wrap.querySelector('#group-color').value,
          scope: wrap.querySelector('#group-scope').value,
        }),
      });
      closeOverlay();
      toast(result.message || 'Group created.', 'success');
      refreshCurrent();
    } catch (error) {
      reportError(error);
      button.disabled = false;
    }
  });
}

async function openGroupDrawer(id) {
  try {
    const data = await api('/api/super/groups');
    const group = (data.groups || []).find((row) => row.id === id);
    if (!group) {
      toast('That group no longer exists.', 'error');
      return;
    }
    const candidates = (data.users || []).filter(
      (row) =>
        !group.memberIds.includes(row.key) && (group.scope === 'mixed' || row.type === group.scope)
    );
    const members = group.members
      .map(
        (member) => `<div class="list-row"><span class="avatar">${escapeHtml(
          initials(member.name)
        )}</span>
          <div class="body"><strong>${escapeHtml(member.name)}</strong>
            <span>${escapeHtml(userTypeMeta(member.type).label)} · ${escapeHtml(
          member.email || '—'
        )}</span></div>
          <button class="btn btn-xs btn-ghost" type="button" data-group-remove="${escapeHtml(
            member.key
          )}">Remove</button></div>`
      )
      .join('');

    const drawer = openDrawer({
      title: group.name,
      subtitle: `${number(group.memberCount)} member${group.memberCount === 1 ? '' : 's'} · ${group.scope}`,
      body: `<div class="field mb-12"><label for="group-edit-name">Name</label>
          <input class="input" id="group-edit-name" maxlength="60" value="${escapeHtml(group.name)}" /></div>
        <div class="field mb-12"><label for="group-edit-description">Description</label>
          <textarea class="textarea" id="group-edit-description">${escapeHtml(group.description)}</textarea></div>
        <div class="grid grid-2 mb-12" style="gap:12px">
          <div class="field"><label for="group-edit-color">Colour</label>
            <select class="select" id="group-edit-color">${groupColorOptions(group.color)}</select></div>
          <div class="field"><label for="group-edit-scope">Scope</label>
            <select class="select" id="group-edit-scope">${groupScopeOptions(group.scope)}</select></div>
        </div>
        <button class="btn btn-primary btn-sm" type="button" id="group-save">Save details</button>
        <p class="field-label mb-8 mt-20">Members</p>
        <div class="list" id="group-member-list">${
          members || '<p class="small muted">No members yet.</p>'
        }</div>
        <div class="field mt-16"><label for="group-add-member">Add a user</label>
          <div class="actions" style="gap:8px">
            <select class="select" id="group-add-member" style="flex:1" ${
              candidates.length ? '' : 'disabled'
            }>
              ${
                candidates.length
                  ? candidates
                      .map(
                        (row) =>
                          `<option value="${escapeHtml(row.key)}">${escapeHtml(row.name)} · ${escapeHtml(
                            userTypeMeta(row.type).label
                          )}${row.email ? ` · ${escapeHtml(row.email)}` : ''}</option>`
                      )
                      .join('')
                  : '<option value="">No matching users left to add</option>'
              }
            </select>
            <button class="btn btn-soft" type="button" id="group-add-confirm" ${
              candidates.length ? '' : 'disabled'
            }>Add</button>
          </div>
          <span class="hint">${
            group.scope === 'mixed'
              ? 'Any admin, vendor or partner can join this group.'
              : `Only ${group.scope} accounts can join while the scope is "${group.scope}".`
          }</span>
        </div>
        <div class="mt-20"><button class="btn btn-danger btn-sm" type="button" id="group-delete">Delete group</button></div>`,
      footer: `<button class="btn btn-ghost btn-sm" type="button" data-close>Close</button>`,
    });

    const groupPath = `/api/super/groups/${encodeURIComponent(id)}`;
    const reload = async () => {
      await refreshCurrent();
      await openGroupDrawer(id);
    };
    drawer.querySelector('#group-save')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api(groupPath, {
          method: 'PATCH',
          body: JSON.stringify({
            name: drawer.querySelector('#group-edit-name').value,
            description: drawer.querySelector('#group-edit-description').value,
            color: drawer.querySelector('#group-edit-color').value,
            scope: drawer.querySelector('#group-edit-scope').value,
          }),
        });
        toast('Group saved.', 'success');
        await reload();
      } catch (error) {
        reportError(error);
        button.disabled = false;
      }
    });
    drawer.querySelector('#group-add-confirm')?.addEventListener('click', async (event) => {
      const key = drawer.querySelector('#group-add-member')?.value;
      if (!key) return;
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api(`${groupPath}/members`, { method: 'POST', body: JSON.stringify({ add: [key] }) });
        toast('Member added.', 'success');
        await reload();
      } catch (error) {
        reportError(error);
        button.disabled = false;
      }
    });
    drawer.querySelectorAll('[data-group-remove]').forEach((button) => {
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          const result = await api(`${groupPath}/members`, {
            method: 'POST',
            body: JSON.stringify({ remove: [button.dataset.groupRemove] }),
          });
          toast(result.message || 'Member removed.', 'success');
          await reload();
        } catch (error) {
          reportError(error);
          button.disabled = false;
        }
      });
    });
    drawer.querySelector('#group-delete')?.addEventListener('click', () =>
      deleteGroup(id, group.name, group.memberCount)
    );

  } catch (error) {
    reportError(error);
  }
}

async function deleteGroup(id, name, memberCount = 0) {
  const ok = await askConfirm({
    title: `Delete "${name}"?`,
    message:
      memberCount > 0
        ? `The group is removed. Its ${memberCount} member${memberCount === 1 ? '' : 's'} keep their accounts.`
        : 'The group is removed. No user accounts are deleted.',
    confirmLabel: 'Delete group',
    danger: true,
  });
  if (!ok) return;
  try {
    const result = await api(`/api/super/groups/${encodeURIComponent(id)}`, { method: 'DELETE' });
    toast(result.message || 'Group deleted.', 'success');
    closeOverlay();
    refreshCurrent();
  } catch (error) {
    reportError(error);
  }
}








Object.assign(renderers, {
  users: renderUsers,
  groups: renderGroups,
  themes: renderThemes,
  plans: renderPlans,
  'vendor-commission': renderVendorCommission,
  marketplace: renderMarketplace,
  'product-storage': renderProductStorage,
  shipping: renderShipping,
  finance: renderFinance,
  ledger: renderLedger,
  payouts: renderPayouts,
  coupons: renderCoupons,
  audit: renderAudit,
  gateways: renderGateways,
  providers: renderProviders,
  content: renderContent,
  announcements: renderAnnouncements,
  'ai-themes': renderAiThemes,
  features: renderFlags,
  'admin-panels': renderAdminPanels,
  'site-settings': renderSiteSettings,
  sessions: renderSessions,
  support: renderSupport,
  maintenance: renderMaintenance,
  health: renderHealth,
});

async function boot() {
  try {
    const me = await api('/api/super/auth/me');
    state.admin = me.admin;
    if (document.getElementById('sidebar-admin')) {
      document.getElementById('sidebar-admin').textContent = me.admin?.email || 'Super Admin';
    }
  } catch (error) {
    if (error?.status !== 401) reportError(error);
    return;
  }

  loadCoffeeLink();
  renderNav();
  window.addEventListener('hashchange', route);
  hamburger?.addEventListener('click', () => {
    if (sidebar?.classList.contains('open')) closeSidebar();
    else openSidebar();
  });
  overlay?.addEventListener('click', closeSidebar);

  document.getElementById('logout')?.addEventListener('click', async () => {
    try {
      await api('/api/super/auth/logout', { method: 'POST', body: '{}' });
    } catch {
      /* clear the client anyway */
    }
    window.location.replace('/super/login.html');
  });

  document.getElementById('global-search')?.addEventListener('click', () => {
    toast('Global search is coming in Phase 6.', 'info');
  });

  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      document.getElementById('global-search')?.click();
    }
  });

  if (!window.location.hash) window.location.hash = '#overview';
  else route();
}

boot();





