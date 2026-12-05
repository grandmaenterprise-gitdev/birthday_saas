// Task 12B/12C: three onboarding journeys share one wizard script. Each service
// has its own page and URL - /start (birthday sites), /vendor/start (vendor
// storefronts) and /partner/start (partner programme) - and the journey is taken
// from the path, so the pages never offer another service's form.
//
// The build happens on a real draft (a `temp-…` tenant for parents, an
// application draft for businesses), so the preview is the actual site and
// nothing is charged until the final step.

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

/** Where each journey lives. Kept in step with `START_PATHS` in server.js. */
const JOURNEY_PATHS = { parent: '/start', vendor: '/vendor/start', partner: '/partner/start' };
const JOURNEY_ALIASES = { '/vendor/signup': 'vendor', '/partner/signup': 'partner' };

const STEP_LABELS = {
  parent: ['Phone', 'Your child', 'Photos', 'Theme', 'Preview & pay', 'Done'],
  vendor: ['Phone', 'Business', 'Profile', 'Preview', 'Go live', 'Done'],
  partner: ['Phone', 'Business', 'Profile', 'Preview', 'Go live', 'Done'],
};

const JOURNEY_COPY = {
  parent: {
    eyebrow: 'Build first. Pay to publish.',
    title: "Your child's birthday site, in minutes",
    sub: 'Sign up with your phone, build the whole site, preview it, and pay only when you publish.',
  },
  vendor: {
    eyebrow: 'Sell to party-planning parents',
    title: 'Set up your storefront before you pay',
    sub: 'Add your business, one test product and a short profile. Preview the storefront, then go live.',
  },
  partner: {
    eyebrow: 'Earn on every birthday you send',
    title: 'Join the partner programme',
    sub: 'Tell us about your business and how you want to be paid, preview your profile, then submit.',
  },
};

const JOURNEY_TITLES = {
  parent: 'Start your site',
  vendor: 'Start your vendor store',
  partner: 'Join the partner programme',
};

const state = {
  journey: 'parent',
  step: 1,
  // Furthest step this session has reached. Back navigation may reopen any step
  // up to here; anything beyond it is still locked until it is saved.
  maxStep: 1,
  session: null,
  draft: null,
  application: null,
  options: null,
  planId: '',
  themeId: '',
  pendingOrder: null,
  busy: false,
  // Task 14B: the business phone must answer an OTP before the application can
  // be saved or submitted. The ticket is what the server trusts.
  phoneVerified: false,
  phoneTicket: '',
};

const esc = (value) =>
  String(value === undefined || value === null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);

const money = (value, symbol = '₹') => {
  const number = Number(value) || 0;
  return `${symbol}${number.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
};

async function api(path, { method = 'GET', body, headers = {}, rawBody = null } = {}) {
  const options = { method, headers: { accept: 'application/json', ...headers } };
  if (body !== undefined) {
    options.headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  if (rawBody) options.body = rawBody;

  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error('Cannot reach the server. Check your connection and try again.');
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const error = new Error((payload && payload.error) || `Request failed (HTTP ${response.status}).`);
    error.status = response.status;
    error.details = payload && payload.details;
    throw error;
  }
  return payload || {};
}

let alertTimer = 0;
function notify(message, kind = 'error') {
  const box = $('#wizard-alert');
  if (!box) return;
  box.textContent = message || '';
  box.hidden = !message;
  box.classList.toggle('is-ok', kind === 'ok');
  window.clearTimeout(alertTimer);
  if (message && kind === 'ok') alertTimer = window.setTimeout(() => (box.hidden = true), 5000);
  if (message) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function setBusy(button, busy, label) {
  if (!button) return;
  if (busy) {
    button.dataset.label = button.textContent;
    button.textContent = label || 'Working…';
    button.disabled = true;
  } else {
    if (button.dataset.label) button.textContent = button.dataset.label;
    button.disabled = false;
  }
}

const isBusiness = () => state.journey !== 'parent';
const panelScope = () => (isBusiness() ? 'business' : 'parent');

/**
 * The live sites this phone already hosts (newest first). A number may own more
 * than one site, each with its own subscription, so this is a list - never a
 * reason to block the wizard.
 */
function activeOwnedSites() {
  if (isBusiness()) return [];
  const tenants = (state.session && Array.isArray(state.session.tenants) && state.session.tenants) || [];
  return tenants.filter((row) => row && String(row.status || '').toLowerCase() === 'active');
}

/**
 * A reminder above the steps for a host who already runs sites: building another
 * one is allowed, it just adds a subscription, and the console is where the
 * existing sites are managed. Never hides the steps.
 */
function renderExistingSitesNotice() {
  const box = $('#existing-site');
  if (!box) return false;
  const sites = activeOwnedSites();
  if (!sites.length || state.step > 2) {
    box.hidden = true;
    return false;
  }

  const title = $('#existing-site-title');
  const name = $('#existing-site-name');
  const count = sites.length;
  if (title) {
    title.textContent =
      count === 1 ? 'You already host a site' : `You already host ${count} sites`;
  }
  if (name) name.textContent = sites[0].childName || 'Your site';
  const open = $('#existing-site-link');
  if (open) open.href = '/admin';
  const view = $('#existing-site-view');
  if (view) {
    // One site has a page to preview; several live in the console hub.
    view.hidden = count !== 1;
    if (count === 1 && sites[0].siteUrl) view.href = sites[0].siteUrl;
  }
  box.hidden = false;
  return true;
}

/**
 * The page decides the service: `/vendor/start`, `/partner/start` or `/start`.
 * `?journey=` remains a fallback for links that predate the split (the server
 * redirects those anyway).
 */
function journeyFromLocation() {
  const path = String(window.location.pathname || '/').replace(/\/+$/, '').toLowerCase() || '/';
  if (JOURNEY_ALIASES[path]) return JOURNEY_ALIASES[path];
  const match = Object.keys(JOURNEY_PATHS).find((journey) => JOURNEY_PATHS[journey] === path);
  if (match) return match;
  const wanted = String(new URLSearchParams(window.location.search).get('journey') || '').toLowerCase();
  return JOURNEY_PATHS[wanted] ? wanted : 'parent';
}

/**
 * `?next=` is how other pages hand a visitor back to where they were headed.
 * The landing page's *Log in* button opens `/host`, which sends a host who owns a
 * site on to `/admin` (or straight back to `?next=`); once the code is verified
 * the wizard goes straight there instead of guessing a step. Only same-origin
 * paths are honoured (and never the page we are already on) so this can not be
 * used as an open redirect or a reload loop.
 */
function nextDestination() {
  const raw = String(new URLSearchParams(window.location.search).get('next') || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw, window.location.origin);
    if (url.origin !== window.location.origin) return '';
    if (url.pathname === window.location.pathname) return '';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '';
  }
}

/**
 * `?next=` wins over guessing a step, with one exception: a console URL can only
 * open once the number owns a live site. A host who owns none (or only an unpaid
 * draft) stays in the wizard, because `/admin` would send them straight back here
 * - and a host who already owns one can still enter the wizard to build another.
 */
function resumeDestination() {
  const destination = nextDestination();
  if (!destination) return '';
  if (destination.startsWith('/admin') && !activeOwnedSites().length) return '';
  return destination;
}

function go(step) {
  if (step > 1 && !(state.session && state.session.signedIn)) {
    state.step = 1;
  } else {
    state.step = Math.min(6, Math.max(1, step));
  }
  render();
}

/**
 * Moving forward is only valid after the step was saved, and it unlocks that
 * step (and everything before it) in the stepper.
 */
function advance(step) {
  const target = Math.min(6, Math.max(1, Number(step) || 1));
  state.maxStep = Math.min(6, Math.max(state.maxStep, target));
  go(target);
}

/**
 * Back/previous-step navigation. It never reloads and never clears a form: the
 * panels stay in the DOM, only hidden, so every answer is still there when the
 * visitor returns. Server-backed steps (photos, theme, slug, plan) keep their
 * state in `state.draft` and are re-rendered on entry.
 */
function stepBack() {
  if (state.step > 1) go(state.step - 1);
}

/** Stepper jumps: backwards freely, forwards only to a step already reached. */
function stepTo(step) {
  const target = Math.min(6, Math.max(1, Number(step) || 1));
  if (target === state.step) return;
  if (target > 1 && target > state.maxStep) return;
  go(target);
}

/**
 * A returning host is already signed in, so the phone form would ask for a code
 * they do not need. Show a Continue button instead - it resumes the furthest
 * step, with everything saved so far.
 */
function renderStepOne() {
  const signed = Boolean(state.session && state.session.signedIn);
  const box = $('#step1-signed');
  if (!box) return;
  box.hidden = !signed;

  const phoneForm = $('#phone-form');
  if (phoneForm) phoneForm.hidden = signed;
  if (signed) {
    const verifyForm = $('#verify-form');
    if (verifyForm) verifyForm.hidden = true;
  }

  const continueBtn = $('#step1-continue');
  if (continueBtn) {
    const next = state.maxStep > 1 ? state.maxStep : 2;
    continueBtn.textContent = next > 2 ? `Continue to step ${next}` : 'Continue';
  }
  const hint = $('#step1-signed-hint');
  if (hint) {
    const last4 =
      (state.session && (state.session.phoneLast4 || String(state.session.phone || '').replace(/\D/g, '').slice(-4))) || '';
    hint.textContent = `You are already signed in${last4 ? ` as ••••${last4}` : ''}. Nothing you entered is lost - continue where you left off.`;
  }
}


// The intro copy, tab title and step labels belong to the service the page is for,
// so they are applied before the first network call - a vendor never sees the
// birthday-site headline while the wizard is still loading.
function applyJourneyChrome() {
  const labels = STEP_LABELS[state.journey] || STEP_LABELS.parent;
  const copy = JOURNEY_COPY[state.journey] || JOURNEY_COPY.parent;

  $('#journey-eyebrow').textContent = copy.eyebrow;
  $('#journey-title').textContent = copy.title;
  $('#journey-sub').textContent = copy.sub;
  document.title = `${JOURNEY_TITLES[state.journey] || JOURNEY_TITLES.parent} · Little Munchkins`;

  $$('#stepper li').forEach((item, index) => {
    item.textContent = labels[index] || `Step ${index + 1}`;
  });
}

function render() {
  applyJourneyChrome();

  $$('#stepper li').forEach((item, index) => {
    const number = index + 1;
    item.classList.toggle('is-current', number === state.step);
    item.classList.toggle('is-done', number < state.step);
    item.setAttribute('aria-current', number === state.step ? 'step' : 'false');
    // Reopening a step already reached is allowed; anything further stays locked.
    const reachable = number <= state.maxStep;
    item.classList.toggle('is-reachable', reachable && number !== state.step);
    item.setAttribute('role', 'button');
    item.setAttribute('tabindex', reachable ? '0' : '-1');
    item.setAttribute('aria-disabled', reachable ? 'false' : 'true');
  });

  renderStepOne();

  $$('[data-panel]').forEach((panel) => {
    const only = panel.dataset.only;
    const visible = Number(panel.dataset.panel) === state.step && (!only || only === panelScope());
    panel.hidden = !visible;
  });
  // A host who already runs sites sees a reminder (never a block).
  renderExistingSitesNotice();

  const chip = $('#session-chip');
  const signout = $('#signout');
  if (state.session && state.session.signedIn) {
    chip.hidden = false;
    const last4 =
      state.session.phoneLast4 || String(state.session.phone || '').replace(/\D/g, '').slice(-4);
    chip.textContent = `${state.session.name || 'Signed in'}${last4 ? ` · ••••${last4}` : ''}`;
    signout.hidden = false;
  } else {
    chip.hidden = true;
    signout.hidden = true;
  }

  if (state.step === 3 && !isBusiness()) renderMediaState();
  if (state.step === 4 && !isBusiness()) renderThemes();
  if (state.step === 4 && isBusiness()) renderStorefront();
  if (state.step === 5 && !isBusiness()) renderCheckout();
  if (state.step === 5 && isBusiness()) renderApplicationSummary();
}

/* ------------------------------ session + OTP ----------------------------- */

async function loadOptions() {
  if (state.options) return state.options;
  state.options = await api('/api/start/options');
  return state.options;
}

async function loadSession() {
  const payload = await api('/api/start/session');
  state.session = payload;
  state.draft = payload.draft || null;
  if (state.draft) {
    state.themeId = state.draft.theme || '';
    if (!state.planId) {
      const plans = (state.draft.plans || []).length ? state.draft.plans : state.options && state.options.plans;
      state.planId = (plans && plans[0] && plans[0].id) || '';
    }
  }
  return payload;
}

async function loadApplication() {
  if (!isBusiness()) return null;
  const payload = await api(`/api/start/application?journey=${encodeURIComponent(state.journey)}`);
  state.application = payload.application || null;
  return state.application;
}

function resumeStep() {
  if (isBusiness()) {
    if (!state.application) return 2;
    if (!state.application.ready.business) return 2;
    if (!state.application.ready.profile || !state.application.ready.payout) return 3;
    if (state.journey === 'vendor' && !state.application.ready.product) return 3;
    return 5;
  }
  if (!state.draft) return 2;
  if (!state.draft.checklist.details) return 2;
  if (!state.draft.checklist.theme || !state.draft.checklist.slug) return 4;
  return 5;
}

async function sendCode() {
  const phone = String(($('#phone') && $('#phone').value) || '').replace(/\D/g, '');
  const name = String(($('#phone-name') && $('#phone-name').value) || '').trim();
  if (phone.length < 10) return notify('Enter your 10-digit mobile number.');
  const button = $('#send-code');
  setBusy(button, true, 'Sending…');
  try {
    const result = await api('/api/start/otp/send', { method: 'POST', body: { phone, name } });
    $('#verify-form').hidden = false;
    const screenCode = result.screen && result.code ? String(result.code) : '';
    $('#code-hint').textContent = screenCode
      ? `Your one-time code is ${screenCode}. It expires in ${Math.round(result.expiresIn / 60)} minutes.`
      : result.dev
        ? 'Test mode: enter the DEV_OTP code from the server .env file.'
        : `We sent a code to ${result.phone}. It expires in ${Math.round(result.expiresIn / 60)} minutes.`;
    const otpInput = $('#otp');
    if (otpInput) otpInput.value = screenCode;
    notify(result.message, 'ok');
    if (otpInput) otpInput.focus();
  } catch (err) {
    notify(err.message);
  } finally {
    setBusy(button, false);
  }
}

async function verifyCode() {
  const phone = String(($('#phone') && $('#phone').value) || '').replace(/\D/g, '');
  const code = String(($('#otp') && $('#otp').value) || '').replace(/\D/g, '');
  const name = String(($('#phone-name') && $('#phone-name').value) || '').trim();
  if (!code) return notify('Enter the code we sent you.');
  const button = $('#verify-form button[type="submit"]');
  setBusy(button, true, 'Checking…');
  try {
    await api('/api/start/otp/verify', { method: 'POST', body: { phone, code, name } });
    await loadSession();
    fillDetailsForm();
    if (isBusiness()) {
      await loadApplication();
      fillBusinessForm();
      fillVendorProfileForm();
      fillPartnerProfileForm();
    }
    notify('Signed in.', 'ok');
    // `?next=` (the Log in button -> `/admin`) wins over guessing a step.
    const destination = resumeDestination();
    if (destination) return window.location.assign(destination);
    advance(resumeStep());
  } catch (err) {
    notify(err.message);
  } finally {
    setBusy(button, false);
  }
}

/* ------------------------- step 2: details / business --------------------- */

const MAX_KIDS = 6;

/** Task 14E: highlight the "1 / 2 / 3 / 4 / 5+" chooser for the current rows. */
function syncKidCount() {
  const count = $$('#kid-rows .kid-row').length;
  $$('#kid-count .chip').forEach((chip) => {
    const target = Number(chip.dataset.kidCount) || 0;
    const active = target === 5 ? count >= 5 : target === count;
    chip.classList.toggle('is-active', active);
    chip.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

/** Builds exactly `count` child forms, keeping whatever is already typed. */
function applyKidCount(count) {
  const target = Math.min(MAX_KIDS, Math.max(1, Number(count) || 1));
  const rows = $$('#kid-rows .kid-row');
  for (let index = rows.length - 1; index >= target; index -= 1) rows[index].remove();
  for (let index = rows.length; index < target; index += 1) addKidRow();
  syncKidCount();
}

function kidRow(kid = {}) {
  const row = document.createElement('div');
  row.className = 'kid-row';
  row.innerHTML = `
    <label class="field"><span>Child's name *</span>
      <input data-kid="name" maxlength="60" required value="${esc(kid.name || '')}" placeholder="Aarav" />
    </label>
    <label class="field"><span>Turning *</span>
      <input data-kid="turningAge" type="number" min="1" max="99" required value="${esc(kid.turningAge || '')}" placeholder="7" />
    </label>
    <label class="field"><span>Date of birth *</span>
      <input data-kid="dateOfBirth" type="date" required value="${esc(kid.dateOfBirth || '')}" />
    </label>
    <button class="btn btn-ghost" type="button" data-remove-kid aria-label="Remove this child">Remove</button>`;
  row.querySelector('[data-remove-kid]').addEventListener('click', () => {
    row.remove();
    if (!$('#kid-rows').children.length) addKidRow();
    syncKidCount();
  });
  $('#kid-rows').append(row);
  syncKidCount();
  return row;
}

function addKidRow(kid) {
  const row = kidRow(kid);
  const nameInput = row.querySelector('[data-kid="name"]');
  if (nameInput && !kid) nameInput.focus();
}

function readKids() {
  return $$('#kid-rows .kid-row').map((row) => ({
    name: row.querySelector('[data-kid="name"]').value,
    turningAge: row.querySelector('[data-kid="turningAge"]').value,
    dateOfBirth: row.querySelector('[data-kid="dateOfBirth"]').value,
  }));
}

function fillDetailsForm() {
  const form = $('#details-form');
  const draft = state.draft || {};
  if (draft.parentName) form.parentName.value = draft.parentName;
  if (draft.parentEmail) form.parentEmail.value = draft.parentEmail;
  if (draft.venueName) form.venueName.value = draft.venueName;
  if (draft.venueAddress) form.venueAddress.value = draft.venueAddress;
  const rows = $('#kid-rows');
  rows.textContent = '';
  const kids = Array.isArray(draft.kids) && draft.kids.length ? draft.kids : [{}];
  kids.forEach((kid) => addKidRow(kid));
  syncKidCount();
}

async function saveDetails(event) {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('button[type="submit"]');
  const details = {
    parentName: form.parentName.value,
    parentEmail: form.parentEmail.value,
    kids: readKids(),
    venueName: form.venueName.value,
    venueAddress: form.venueAddress.value,
  };
  if (!details.parentName.trim()) return notify('Enter your name.');
  if (!details.kids.length) return notify('Add at least one child.');
  for (const kid of details.kids) {
    if (!kid.name.trim()) return notify("Enter each child's name.");
    if (!kid.turningAge) return notify(`Enter the age ${kid.name} is turning.`);
    if (!kid.dateOfBirth) return notify(`Enter ${kid.name}'s date of birth.`);
  }

  setBusy(button, true, 'Saving…');
  try {
    const result = await api('/api/start/draft', { method: 'POST', body: { details } });
    state.draft = result.draft;
    notify(result.message, 'ok');
    advance(3);
  } catch (err) {
    notify(err.message);
  } finally {
    setBusy(button, false);
  }
}

const fieldValue = (root, name) => {
  const input = root && root.querySelector(`[name="${name}"]`);
  return input ? input.value : '';
};

/* --------------------- Task 14B: verify the business phone ----------------- */

function setPhoneStatus(message, kind = '') {
  const box = $('#business-phone-status');
  if (!box) return;
  box.textContent = message || '';
  box.classList.toggle('is-ok', kind === 'ok');
  box.classList.toggle('is-error', kind === 'error');
}

function setPhoneVerified(verified) {
  state.phoneVerified = Boolean(verified);
  const submit = $('#business-submit');
  if (submit) {
    submit.disabled = !state.phoneVerified;
    submit.textContent = state.phoneVerified
      ? 'Save & continue'
      : 'Verify your phone to continue';
  }
  if (state.phoneVerified) setPhoneStatus('✅ Phone verified', 'ok');
}

function businessPhoneValue() {
  const input = $('#business-phone');
  const raw = String((input && input.value) || (state.session && state.session.phone) || '');
  return raw.replace(/\D/g, '').slice(-10);
}

async function sendBusinessOtp() {
  const phone = businessPhoneValue();
  if (phone.length !== 10) return notify('We could not read your phone number. Sign in again with a mobile number.');
  const button = $('#business-send-otp');
  setBusy(button, true, 'Sending…');
  try {
    const result = await api('/api/onboarding/send-otp', {
      method: 'POST',
      body: { phone, journey: state.journey },
    });
    $('#business-otp-row').hidden = false;
    const screenCode = result.screen && result.code ? String(result.code) : '';
    setPhoneStatus(
      screenCode
        ? `Your one-time code is ${screenCode}. It expires in ${Math.round(result.expiresIn / 60)} minutes.`
        : result.dev
          ? 'Test mode: enter the DEV_OTP code from the server .env file.'
          : `We sent a 6-digit code to ${result.phone}. It expires in ${Math.round(result.expiresIn / 60)} minutes.`
    );
    const code = $('#business-otp');
    if (code) {
      code.value = screenCode;
      code.focus();
    }
  } catch (err) {
    setPhoneStatus(err.message, 'error');
    notify(err.message);
  } finally {
    setBusy(button, false);
  }
}

async function verifyBusinessOtp() {
  const phone = businessPhoneValue();
  const code = String(($('#business-otp') && $('#business-otp').value) || '').replace(/\D/g, '');
  if (!code) return notify('Enter the 6-digit code we sent you.');
  const button = $('#business-verify-otp');
  setBusy(button, true, 'Checking…');
  try {
    const result = await api('/api/onboarding/verify-otp', {
      method: 'POST',
      body: { phone, code, journey: state.journey },
    });
    state.phoneTicket = result.ticket || '';
    setPhoneVerified(true);
    notify('Phone verified - you can submit your application now.', 'ok');
  } catch (err) {
    setPhoneStatus(err.message, 'error');
    notify(err.message);
  } finally {
    setBusy(button, false);
  }
}

function fillBusinessForm() {
  const form = $('#business-form');
  const business = (state.application && state.application.business) || {};
  ['businessName', 'contactName', 'email', 'gstNumber', 'panNumber'].forEach((key) => {
    const input = form.querySelector(`[name="${key}"]`);
    if (input && business[key]) input.value = business[key];
  });

  // Task 14B: the number is the one the parent signed in with (already E.164).
  const phoneInput = $('#business-phone');
  if (phoneInput) {
    const phone = String(
      (state.application && state.application.phone) || (state.session && state.session.phone) || ''
    ).replace(/\D/g, '').slice(-10);
    phoneInput.value = phone;
  }
  setPhoneVerified(Boolean(state.application && state.application.phoneVerified) || Boolean(state.phoneTicket));

  const vendorBlock = form.querySelector('[data-vendor-only]');
  const partnerBlock = form.querySelector('[data-partner-only]');
  if (state.journey === 'vendor') {
    ['line1', 'line2', 'city', 'state', 'pincode'].forEach((key) => {
      const input = vendorBlock && vendorBlock.querySelector(`[name="${key}"]`);
      if (input && business[key]) input.value = business[key];
    });
    if (business.category && form.category) form.category.value = business.category;
  } else {
    ['address', 'city', 'website'].forEach((key) => {
      const input = partnerBlock && partnerBlock.querySelector(`[name="${key}"]`);
      if (input && business[key]) input.value = business[key];
    });
    if (business.businessType && form.businessType) form.businessType.value = business.businessType;
  }
}

/**
 * Finds the input the message belongs to. The vendor and partner blocks reuse
 * `city`, so the journey decides which block to look in.
 */
function businessField(form, name) {
  const vendorBlock = form.querySelector('[data-vendor-only]');
  const partnerBlock = form.querySelector('[data-partner-only]');
  const vendorKeys = ['line2', 'state', 'pincode'];
  const partnerKeys = ['address', 'website'];
  if (vendorKeys.includes(name) && vendorBlock) return vendorBlock.querySelector(`[name="${name}"]`);
  if (partnerKeys.includes(name) && partnerBlock) return partnerBlock.querySelector(`[name="${name}"]`);
  if (name === 'city') {
    const block = state.journey === 'partner' ? partnerBlock : vendorBlock;
    const input = block && block.querySelector('[name="city"]');
    if (input) return input;
  }
  return form.querySelector(`[name="${name}"]`);
}

/**
 * Mirrors `normalizeBusinessDetails()` in lib/onboarding.js so the wizard can
 * focus the offending field instead of only showing a toast.
 */
function businessProblems(business) {
  const value = (key) => String(business[key] || '').trim();
  const problems = [];
  if (value('businessName').length < 2) problems.push(['businessName', 'Enter your business name.']);
  if (value('contactName').length < 2) problems.push(['contactName', 'Enter the contact person name.']);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value('email'))) {
    problems.push(['email', 'Enter a valid business email address.']);
  }
  if (state.journey === 'partner') {
    if (!value('businessType')) problems.push(['businessType', 'Choose the kind of business you run.']);
    if (value('address').length < 5) problems.push(['address', 'Enter your business address.']);
    if (value('city').length < 2) problems.push(['city', 'Enter your city.']);
    return problems;
  }
  if (!value('category')) problems.push(['category', 'Choose a business category.']);
  if (value('line1').length < 3) problems.push(['line1', 'Enter the street address.']);
  if (value('city').length < 2) problems.push(['city', 'Enter your city.']);
  if (value('state').length < 2) problems.push(['state', 'Enter your state.']);
  if (!/^\d{6}$/.test(value('pincode').replace(/\D/g, ''))) {
    problems.push(['pincode', 'Enter a valid 6-digit PIN code.']);
  }
  return problems;
}

async function saveBusiness(event) {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('button[type="submit"]');
  const vendorBlock = form.querySelector('[data-vendor-only]');
  const partnerBlock = form.querySelector('[data-partner-only]');
  const business = {
    businessName: fieldValue(form, 'businessName'),
    contactName: fieldValue(form, 'contactName'),
    email: fieldValue(form, 'email'),
    gstNumber: fieldValue(form, 'gstNumber'),
    panNumber: fieldValue(form, 'panNumber'),
  };
  if (state.journey === 'vendor') {
    Object.assign(business, {
      category: fieldValue(form, 'category'),
      line1: fieldValue(vendorBlock, 'line1'),
      line2: fieldValue(vendorBlock, 'line2'),
      city: fieldValue(vendorBlock, 'city'),
      state: fieldValue(vendorBlock, 'state'),
      pincode: fieldValue(vendorBlock, 'pincode'),
    });
  } else {
    Object.assign(business, {
      businessType: fieldValue(form, 'businessType'),
      address: fieldValue(partnerBlock, 'address'),
      city: fieldValue(partnerBlock, 'city'),
      website: fieldValue(partnerBlock, 'website'),
    });
  }

  const problems = businessProblems(business);
  if (problems.length) {
    const [name, message] = problems[0];
    notify(message);
    const input = businessField(form, name);
    if (input && typeof input.focus === 'function') {
      input.focus({ preventScroll: true });
      input.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    return;
  }

  if (!state.phoneVerified && !state.phoneTicket) {
    setPhoneStatus('Verify your mobile number before saving the application.', 'error');
    return notify('Send the OTP and verify your mobile number first.');
  }

  setBusy(button, true, 'Saving…');
  try {
    const result = await api('/api/start/application', {
      method: 'POST',
      body: {
        journey: state.journey,
        business,
        ...(state.phoneTicket ? { phoneTicket: state.phoneTicket } : {}),
      },
    });
    state.application = result.application;
    notify(result.message, 'ok');
    advance(3);
  } catch (err) {
    notify(err.message);
  } finally {
    setBusy(button, false);
  }
}


/* ------------------------------ step 3: media ----------------------------- */

function renderMediaState() {
  const draft = state.draft || {};
  const media = draft.media || { mode: 'none', uploads: [] };
  const mode = media.mode === 'platform' || (media.uploads || []).length ? 'upload' : media.mode;
  $$('#media-choices .choice').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.media === mode);
  });
  $('#drive-panel').hidden = mode !== 'drive';
  $('#upload-panel').hidden = mode !== 'upload';
  if (media.driveFolder) $('#drive-url').value = media.driveFolder;
  $('#drive-status').textContent = media.driveFolder
    ? `Linked: ${media.driveFolder}`
    : 'No Drive folder linked yet.';
  renderUploads();
}

/** Drive file id out of an upload row (Task 15 rows arrive as `uc?id=` links). */
function uploadDriveId(file) {
  const raw = String((file && (file.driveId || file.url)) || '').trim();
  if (!raw) return '';
  const query = raw.match(/[?&]id=([\w-]{10,})/);
  if (query) return query[1];
  const path = raw.match(/\/d\/([\w-]{10,})/);
  if (path) return path[1];
  return /^[\w-]{10,}$/.test(raw) ? raw : '';
}

function uploadPreview(file) {
  const id = uploadDriveId(file);
  if (file.kind === 'video') {
    const src = id ? `/api/media/${encodeURIComponent(id)}` : file.url;
    return `<video src="${esc(src)}" muted playsinline preload="metadata"></video>`;
  }
  // Drive photos render straight from Google's CDN, exactly like the live site.
  const src = id ? `https://lh3.googleusercontent.com/d/${id}=w640` : file.url;
  return `<img src="${esc(src)}" alt="${esc(file.name || 'Photo')}" loading="lazy" />`;
}

function renderUploads() {
  const draft = state.draft || {};
  const uploads = (draft.media && draft.media.uploads) || [];
  const quota = draft.quota || { used: uploads.length, limit: 20 };
  const list = $('#upload-list');
  const hint = $('#quota-hint');
  if (!list) return;
  list.textContent = '';
  if (hint) {
    hint.textContent = `${uploads.length} of ${quota.limit} uploaded while building (your plan sets the final limit). JPG, PNG, WEBP, GIF or MP4/WEBM - up to 12 MB each.`;
  }
  uploads.forEach((file) => {
    const item = document.createElement('div');
    item.className = 'upload-item';
    item.innerHTML = `${uploadPreview(file)}<button type="button" aria-label="Remove ${esc(file.name || 'photo')}">×</button>`;
    item.querySelector('button').addEventListener('click', () => removeUpload(file.id).catch((err) => notify(err.message)));
    list.append(item);
  });
}

async function refreshDraft() {
  const payload = await api('/api/start/draft');
  state.draft = payload.draft;
  renderUploads();
  return state.draft;
}

async function setMediaMode(mode) {
  const result = await api('/api/start/draft/media', { method: 'POST', body: { mode } });
  state.draft = result.draft;
  return result;
}

async function chooseMedia(mode) {
  $$('#media-choices .choice').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.media === mode);
  });
  $('#drive-panel').hidden = mode !== 'drive';
  $('#upload-panel').hidden = mode !== 'upload';
  try {
    if (mode !== 'drive') await setMediaMode(mode);
    if (mode === 'upload' && state.draft) renderUploads();
  } catch (err) {
    notify(err.message);
  }
}

async function connectDrive(event) {
  event.preventDefault();
  const url = $('#drive-url').value.trim();
  if (!url) return notify('Paste your Google Drive folder link.');
  const button = $('#drive-form button[type="submit"]');
  setBusy(button, true, 'Checking folder…');
  try {
    const result = await api('/api/start/draft/media', { method: 'POST', body: { mode: 'drive', driveFolder: url } });
    state.draft = result.draft;
    $('#drive-status').textContent = `Linked: ${result.media.driveFolder}`;
    notify(result.message, 'ok');
  } catch (err) {
    notify(err.message);
  } finally {
    setBusy(button, false);
  }
}

async function removeUpload(id) {
  if (!state.draft) return;
  await api(`/api/dashboard/upload/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { 'x-tenant': state.draft.slug },
  });
  await refreshDraft();
  notify('Photo removed.', 'ok');
}

async function uploadFiles(files) {
  if (!state.draft) return notify('Add your child details first.');
  const list = Array.from(files || []).filter(Boolean);
  if (!list.length) return;
  const dropzone = $('#dropzone');
  dropzone.classList.add('is-over');
  let failed = false;
  for (const file of list) {
    try {
      const response = await fetch('/api/dashboard/upload', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': file.type || 'application/octet-stream',
          'x-tenant': state.draft.slug,
          'x-file-name': encodeURIComponent(file.name || 'photo'),
        },
        body: file,
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error((payload && payload.error) || `Upload failed (HTTP ${response.status}).`);
      state.draft.quota = payload.quota || state.draft.quota;
      state.draft.media = state.draft.media || { uploads: [] };
      state.draft.media.uploads = [...(state.draft.media.uploads || []), payload.file];
      state.draft.media.mode = 'platform';
      renderUploads();
    } catch (err) {
      failed = true;
      notify(err.message);
      break;
    }
  }
  dropzone.classList.remove('is-over');
  if (!failed) notify('Photos uploaded.', 'ok');
}


/* --------------------- step 3: vendor/partner profile --------------------- */

function fillVendorProfileForm() {
  const form = $('#vendor-profile-form');
  const app = state.application || {};
  if (app.profile) {
    form.tagline.value = app.profile.tagline || '';
    form.about.value = app.profile.about || '';
  }
  if (app.product) {
    form.productName.value = app.product.name || '';
    form.productDescription.value = app.product.description || '';
    form.sku.value = app.product.sku || '';
    form.price.value = app.product.price || '';
    form.stock.value = app.product.stock !== undefined ? app.product.stock : 10;
    if (app.product.category) form.productCategory.value = app.product.category;
  }
  if (app.payout && app.payout.accountName) form.accountName.value = app.payout.accountName;
  if (app.payout && app.payout.ifsc) form.ifsc.value = app.payout.ifsc;
}

async function saveVendorProfile(event) {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('button[type="submit"]');
  const body = {
    journey: 'vendor',
    profile: { tagline: form.tagline.value, about: form.about.value },
    payout: { accountNumber: form.accountNumber.value, ifsc: form.ifsc.value, accountName: form.accountName.value },
    product: {
      name: form.productName.value,
      description: form.productDescription.value,
      category: form.productCategory.value,
      price: form.price.value,
      stock: form.stock.value,
      sku: form.sku.value,
    },
  };
  setBusy(button, true, 'Saving…');
  try {
    const result = await api('/api/start/application', { method: 'POST', body });
    state.application = result.application;
    notify(result.message, 'ok');
    advance(4);
  } catch (err) {
    notify(err.message);
  } finally {
    setBusy(button, false);
  }
}

function fillPartnerProfileForm() {
  const form = $('#partner-profile-form');
  const app = state.application || {};
  if (app.profile) {
    form.tagline.value = app.profile.tagline || '';
    form.about.value = app.profile.about || '';
  }
  if (app.payout && app.payout.method) {
    const methodSelect = $('#payout-method');
    if (methodSelect) methodSelect.value = app.payout.method;
    syncPayoutFields();
  }
  if (app.payout && app.payout.accountName) {
    form.upiName.value = app.payout.accountName;
    form.accountName.value = app.payout.accountName;
  }
  if (app.payout && app.payout.ifsc) form.ifsc.value = app.payout.ifsc;
}

function syncPayoutFields() {
  const method = ($('#payout-method') && $('#payout-method').value) || 'upi';
  $$('[data-payout]').forEach((block) => {
    block.hidden = block.dataset.payout !== method;
  });
}

async function savePartnerProfile(event) {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('button[type="submit"]');
  const method = fieldValue(form, 'method') || 'upi';
  const payout =
    method === 'upi'
      ? { method: 'upi', upiId: fieldValue(form, 'upiId'), accountName: fieldValue(form, 'upiName') }
      : {
          method: 'bank',
          accountNumber: fieldValue(form, 'accountNumber'),
          ifsc: fieldValue(form, 'ifsc'),
          accountName: fieldValue(form, 'accountName'),
        };
  setBusy(button, true, 'Saving…');
  try {
    const result = await api('/api/start/application', {
      method: 'POST',
      body: {
        journey: 'partner',
        profile: { tagline: fieldValue(form, 'tagline'), about: fieldValue(form, 'about') },
        payout,
      },
    });
    state.application = result.application;
    notify(result.message, 'ok');
    advance(4);
  } catch (err) {
    notify(err.message);
  } finally {
    setBusy(button, false);
  }
}


/* ------------------------- step 4: theme + slug --------------------------- */

function themeCard(theme) {
  const palette = Array.isArray(theme.palette) ? theme.palette : ['#ff6b9d', '#7a5af8'];
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'theme-card';
  card.dataset.theme = theme.id;
  card.setAttribute('role', 'listitem');
  card.innerHTML = `
    <span class="swatches">
      <span style="background:${esc(palette[0])}"></span>
      <span style="background:${esc(palette[1] || palette[0])}"></span>
    </span>
    <strong>${esc(theme.name)}</strong>
    <span class="hint">${esc(theme.blurb || '')}</span>`;
  card.addEventListener('click', () => selectTheme(theme.id).catch((err) => notify(err.message)));
  return card;
}

function renderThemes() {
  const grid = $('#theme-grid');
  if (!grid || !state.options) return;
  const themes = [...(state.options.themes || []), ...(state.options.globalThemes || [])];
  grid.textContent = '';
  themes.forEach((theme) => {
    const card = themeCard(theme);
    card.classList.toggle('is-active', theme.id === state.themeId);
    grid.append(card);
  });
  const slugInput = $('#slug');
  const draft = state.draft || {};
  if (slugInput && !slugInput.value) slugInput.value = draft.desiredSlug || draft.suggestedSlug || '';
}

async function selectTheme(id) {
  const result = await api('/api/start/draft/theme', { method: 'POST', body: { theme: id } });
  state.draft = result.draft;
  state.themeId = id;
  $$('#theme-grid .theme-card').forEach((card) => card.classList.toggle('is-active', card.dataset.theme === id));
  notify(result.message, 'ok');
}

async function checkSlug(save) {
  const value = ($('#slug') && $('#slug').value.trim()) || '';
  if (!value) {
    $('#slug-hint').textContent = 'Pick the web address for your site.';
    return false;
  }
  const result = await api('/api/start/draft/slug', { method: 'POST', body: { slug: value, save: Boolean(save) } });
  state.draft = result.draft || state.draft;
  $('#slug-hint').textContent = result.message || '';
  $('#slug-hint').style.color = result.available ? '#0b6b4d' : '#8c1d3f';
  return Boolean(result.available);
}

async function saveSlug(event) {
  event.preventDefault();
  const button = event.target.querySelector('button[type="submit"]');
  setBusy(button, true, 'Saving…');
  try {
    const available = await checkSlug(true);
    if (!available) return;
    notify('Web address saved.', 'ok');
    advance(5);
  } catch (err) {
    notify(err.message);
  } finally {
    setBusy(button, false);
  }
}

/* --------------------- step 4: business storefront ------------------------ */

function renderStorefront() {
  const box = $('#storefront');
  if (!box) return;
  const app = state.application || {};
  const business = app.business || {};
  const profile = app.profile || {};
  const product = app.product || null;
  const name = business.businessName || 'Your business';
  const tagline =
    profile.tagline || (state.journey === 'vendor' ? 'Thoughtful gifts for little celebrations' : 'Birthdays, handled beautifully');
  const about =
    profile.about ||
    'Add a short profile in the previous step and it will appear here, exactly like this.';
  const productHtml =
    state.journey === 'vendor' && product
      ? `<div class="storefront-product">
           <div class="storefront-thumb" aria-hidden="true">🎁</div>
           <div>
             <strong>${esc(product.name)}</strong>
             <div class="plan-meta">${esc(product.sku || '')} · ${money(product.price)}</div>
             <div class="hint">${esc((product.description || '').slice(0, 120))}</div>
           </div>
         </div>`
      : `<p class="hint">${
          state.journey === 'vendor'
            ? 'Your test product will appear here.'
            : 'Parents see your profile, city and how to reach you.'
        }</p>`;
  box.innerHTML = `
    <div class="storefront">
      <div class="storefront-hero">
        <h3>${esc(name)}</h3>
        <p style="margin:0;opacity:.92">${esc(tagline)}</p>
      </div>
      <div class="storefront-body">
        <p>${esc(about)}</p>
        ${productHtml}
      </div>
    </div>`;
}


/* --------------------- step 5 (parent): preview + pay --------------------- */

const symbol = () => (state.options && state.options.currencySymbol) || '₹';

function currentPlans() {
  const draftPlans = (state.draft && state.draft.plans) || [];
  return draftPlans.length ? draftPlans : (state.options && state.options.plans) || [];
}

function updatePublishLabel() {
  const plan = currentPlans().find((row) => row.id === state.planId) || currentPlans()[0] || null;
  const button = $('#publish-btn');
  if (!button) return;
  button.textContent = plan ? `Publish my site for ${money(plan.price, symbol())}` : 'Publish my site';
  const hint = $('#publish-hint');
  if (hint && plan) {
    const uploads = (state.draft && state.draft.media && state.draft.media.uploads) || [];
    hint.textContent =
      uploads.length > plan.mediaQuota
        ? `${plan.name} allows ${plan.mediaQuota} uploaded photos and you have ${uploads.length}. Choose a bigger plan or remove some photos.`
        : `You are only charged now. ${plan.name} keeps the site online for ${plan.durationDays} days.`;
  }
}

function renderCheckout() {
  const plans = currentPlans();
  if (!plans.some((plan) => plan.id === state.planId)) {
    state.planId = plans[0] ? plans[0].id : '';
  }
  const grid = $('#plan-grid');
  if (grid) {
    grid.textContent = '';
    plans.forEach((plan) => {
      const price = Number(plan.price) || 0;
      const compareAtPrice = Number(plan.compareAtPrice) > price ? Number(plan.compareAtPrice) : 0;
      const savings = compareAtPrice ? compareAtPrice - price : 0;
      const discountPercent = compareAtPrice ? Math.max(1, Math.round((savings / compareAtPrice) * 100)) : 0;
      const offerLabel = compareAtPrice
        ? String(plan.offerLabel || '').trim() || `${discountPercent}% off`
        : '';
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'plan-card';
      card.dataset.plan = plan.id;
      card.classList.toggle('is-active', plan.id === state.planId);
      card.innerHTML = `
        <div class="plan-meta">${esc(plan.durationDays)} days · ${esc(plan.maxGuests)} guests</div>
        <div class="plan-price">${money(price, symbol())}${
          compareAtPrice ? `<s class="plan-old">${money(compareAtPrice, symbol())}</s>` : ''
        }</div>
        <strong>${esc(plan.name)}</strong>
        <div class="plan-meta">${esc(plan.mediaQuota)} photo uploads${
          savings ? ` · <span class="plan-save">${esc(offerLabel)} · Save ${money(savings, symbol())}</span>` : ''
        }</div>`;
      card.addEventListener('click', () => {
        state.planId = plan.id;
        $$('#plan-grid .plan-card').forEach((row) => row.classList.toggle('is-active', row.dataset.plan === plan.id));
        updatePublishLabel();
      });
      grid.append(card);
    });
  }
  updatePublishLabel();

  const draft = state.draft || {};
  if (draft.previewUrl) {
    const frame = $('#preview-frame');
    if (frame && frame.getAttribute('src') !== draft.previewUrl) frame.setAttribute('src', draft.previewUrl);
    const open = $('#preview-open');
    if (open) open.href = draft.previewUrl;
  }
}

async function publishSite() {
  const button = $('#publish-btn');
  setBusy(button, true, 'Creating your order…');
  try {
    const result = await api('/api/start/checkout', {
      method: 'POST',
      body: { planId: state.planId, couponCode: ($('#coupon') && $('#coupon').value.trim()) || '' },
    });
    const order = result.order;
    if (order.mock) {
      state.pendingOrder = order;
      $('#mock-panel').hidden = false;
      notify('Demo order created - press “Simulate payment” to finish.', 'ok');
      return;
    }
    await openCashfree(order);
  } catch (err) {
    notify(err.message);
  } finally {
    setBusy(button, false);
  }
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const existing = $$('script').find((script) => script.src === src);
    if (existing) return resolve();
    const script = document.createElement('script');
    script.src = src;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Could not load the payment window.'));
    document.head.append(script);
  });
}

async function openCashfree(order) {
  if (order.paymentSessionId) {
    await loadScript('https://sdk.cashfree.com/js/v3/cashfree.js');
    if (typeof window.Cashfree !== 'function') throw new Error('The payment window is unavailable right now.');
    const cashfree = window.Cashfree({ mode: order.environment === 'production' ? 'production' : 'sandbox' });
    await cashfree.checkout({ paymentSessionId: order.paymentSessionId, redirectTarget: '_self' });
    return;
  }
  if (order.checkoutUrl) {
    window.location.assign(order.checkoutUrl);
    return;
  }
  throw new Error('Payment could not be opened. Please try again.');
}


async function simulatePayment(kind) {
  const order = state.pendingOrder;
  if (!order) return notify('Create the order first.');
  const button = kind === 'application' ? $('#application-mock-pay') : $('#mock-pay');
  setBusy(button, true, 'Paying…');
  try {
    const result = await api('/api/checkout/mock-pay', {
      method: 'POST',
      body: { order_id: order.id, token: order.returnToken },
    });
    if (kind === 'application') finishApplication();
    else finishParent(result.slug || order.desiredSlug || '');
  } catch (err) {
    notify(err.message);
  } finally {
    setBusy(button, false);
  }
}

function finishParent(slug) {
  // Each site has its own console address. A number that now owns several sites
  // still lands on the one it just published, not on the hub.
  const dashboard = slug ? `/admin?site=${encodeURIComponent(slug)}` : '/admin';
  const site = slug ? `/${encodeURIComponent(slug)}` : '/';
  state.step = 6;
  render();
  $('#done-title').textContent = 'Your site is live!';
  $('#done-message').textContent =
    'Your invitation is published. Guests can RSVP, and you can edit everything from your admin panel.';
  $('#done-actions').innerHTML = `
    <a class="btn btn-primary" href="${esc(dashboard)}">Open my admin panel</a>
    <a class="btn btn-secondary" href="${esc(site)}" target="_blank" rel="noopener">View my site</a>`;
}

function finishApplication() {
  state.step = 6;
  render();
  const isPartner = state.journey === 'partner';
  $('#done-title').textContent = 'Application received!';
  $('#done-message').textContent = isPartner
    ? 'Our team reviews partner applications within 2 working days. We will email you as soon as your account is approved.'
    : 'Our team reviews vendor applications within 2 working days. We will email you when your storefront can go live.';
  $('#done-actions').innerHTML = `
    <a class="btn btn-primary" href="${isPartner ? '/partner/dashboard' : '/vendor/dashboard'}">Open the portal</a>
    <a class="btn btn-secondary" href="/">Back to Little Munchkins</a>`;
}

/* ------------------- step 5 (business): submit application ---------------- */

function renderApplicationSummary() {
  const app = state.application || {};
  const business = app.business || {};
  const profile = app.profile || {};
  const list = $('#application-summary');
  if (list) {
    const rows = [
      ['Business', business.businessName || '—'],
      ['Contact', business.contactName || '—'],
      ['Email', business.email || '—'],
      ['Profile', profile.about ? `${profile.about.slice(0, 90)}${profile.about.length > 90 ? '…' : ''}` : '—'],
      ['Payout', app.payout ? (app.payout.method === 'upi' ? `UPI ${app.payout.upiId}` : `Bank ••••${app.payout.accountLast4 || ''}`) : '—'],
    ];
    if (state.journey === 'vendor') {
      rows.push(['Test product', app.product ? `${app.product.name} · ${money(app.product.price, symbol())}` : '—']);
    }
    list.innerHTML = rows
      .map(([label, value]) => `<li><span>${esc(label)}</span><strong>${esc(value)}</strong></li>`)
      .join('');
  }

  const fee = Number(app.fee) || 0;
  const hint = $('#application-hint');
  if (hint) {
    hint.textContent =
      fee > 0
        ? `A one-off ${money(fee, symbol())} activation fee is charged when you submit. Our team reviews the application next.`
        : 'No activation fee is configured - submit now and our team reviews your application within 2 working days.';
  }
  const button = $('#application-submit');
  if (button) button.textContent = fee > 0 ? `Pay ${money(fee, symbol())} & submit` : 'Submit application';
}

async function submitApplication() {
  const button = $('#application-submit');
  setBusy(button, true, 'Submitting…');
  try {
    const result = await api('/api/start/application/submit', {
      method: 'POST',
      body: {
        journey: state.journey,
        ...(state.phoneTicket ? { phoneTicket: state.phoneTicket } : {}),
      },
    });
    if (result.order) {
      if (result.order.mock) {
        state.pendingOrder = result.order;
        $('#application-mock').hidden = false;
        notify('Demo order created - press “Simulate payment” to finish.', 'ok');
        return;
      }
      await openCashfree(result.order);
      return;
    }
    state.application = { ...(state.application || {}), status: 'submitted', applicationId: result.applicationId };
    notify(result.message, 'ok');
    finishApplication();
  } catch (err) {
    notify(err.message);
  } finally {
    setBusy(button, false);
  }
}

/* -------------------------------- bootstrap ------------------------------- */

function hydrateSelects() {
  const options = state.options || {};
  const fill = (select, rows) => {
    if (!select) return;
    select.innerHTML = rows.map((row) => `<option value="${esc(row.id)}">${esc(row.label)}</option>`).join('');
  };
  fill($('#business-category'), options.categories || []);
  fill($('#product-category'), options.categories || []);
  fill($('#business-type'), options.businessTypes || []);
}

function wire() {
  $('#phone-form').addEventListener('submit', (event) => {
    event.preventDefault();
    sendCode();
  });
  $('#verify-form').addEventListener('submit', (event) => {
    event.preventDefault();
    verifyCode();
  });
  $('#resend-code').addEventListener('click', () => sendCode());
  $('#change-phone').addEventListener('click', () => {
    $('#verify-form').hidden = true;
    $('#phone').focus();
  });

  // Previous-step navigation and stepper jumps never reload: the forms stay in
  // the DOM, so every answer typed so far is still there when the visitor returns.
  $$('[data-back]').forEach((button) => button.addEventListener('click', stepBack));
  $$('#stepper li').forEach((item) => {
    item.addEventListener('click', () => stepTo(item.dataset.step));
    item.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        stepTo(item.dataset.step);
      }
    });
  });
  const stepOneContinue = $('#step1-continue');
  if (stepOneContinue) {
    stepOneContinue.addEventListener('click', () => stepTo(state.maxStep > 1 ? state.maxStep : 2));
  }
  const stepOneSignout = $('#step1-signout');
  if (stepOneSignout) stepOneSignout.addEventListener('click', () => $('#signout').click());

  $('#add-kid').addEventListener('click', () => addKidRow());
  $$('#kid-count .chip').forEach((chip) => {
    chip.addEventListener('click', () => applyKidCount(chip.dataset.kidCount));
  });
  $('#details-form').addEventListener('submit', saveDetails);
  $('#business-form').addEventListener('submit', saveBusiness);
  const sendBusinessBtn = $('#business-send-otp');
  if (sendBusinessBtn) sendBusinessBtn.addEventListener('click', sendBusinessOtp);
  const verifyBusinessBtn = $('#business-verify-otp');
  if (verifyBusinessBtn) verifyBusinessBtn.addEventListener('click', verifyBusinessOtp);

  $$('#media-choices .choice').forEach((button) => {
    button.addEventListener('click', () => chooseMedia(button.dataset.media));
  });
  $('#drive-form').addEventListener('submit', connectDrive);
  $('#media-next').addEventListener('click', () => advance(4));

  const dropzone = $('#dropzone');
  const fileInput = $('#file-input');
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      fileInput.click();
    }
  });
  fileInput.addEventListener('change', () => {
    uploadFiles(fileInput.files);
    fileInput.value = '';
  });
  ['dragenter', 'dragover'].forEach((type) =>
    dropzone.addEventListener(type, (event) => {
      event.preventDefault();
      dropzone.classList.add('is-over');
    })
  );
  ['dragleave', 'drop'].forEach((type) =>
    dropzone.addEventListener(type, (event) => {
      event.preventDefault();
      dropzone.classList.remove('is-over');
    })
  );
  dropzone.addEventListener('drop', (event) => {
    if (event.dataTransfer && event.dataTransfer.files) uploadFiles(event.dataTransfer.files);
  });

  $('#vendor-profile-form').addEventListener('submit', saveVendorProfile);
  $('#partner-profile-form').addEventListener('submit', savePartnerProfile);
  $('#payout-method').addEventListener('change', syncPayoutFields);

  $('#slug-form').addEventListener('submit', saveSlug);
  $('#check-slug').addEventListener('click', () => checkSlug(false).catch((err) => notify(err.message)));
  $('#preview-next').addEventListener('click', () => advance(5));

  $('#publish-btn').addEventListener('click', publishSite);
  $('#mock-pay').addEventListener('click', () => simulatePayment('parent'));
  $('#preview-refresh').addEventListener('click', () => {
    if (state.draft && state.draft.previewUrl) {
      const frame = $('#preview-frame');
      frame.setAttribute('src', `${state.draft.previewUrl}&refresh=${Date.now()}`);
    }
  });

  $('#application-submit').addEventListener('click', submitApplication);
  $('#application-mock-pay').addEventListener('click', () => simulatePayment('application'));

  $('#signout').addEventListener('click', async () => {
    try {
      await api('/api/start/logout', { method: 'POST', body: {} });
    } catch {
      /* the cookie is httpOnly: if this fails the page still reloads */
    }
    // Stay on this service's page (/start, /vendor/start or /partner/start).
    window.location.reload();
  });
}

async function bootstrap() {
  wire();
  const params = new URLSearchParams(window.location.search);
  state.journey = journeyFromLocation();
  const planParam = String(params.get('plan') || '').trim().toLowerCase();
  if (planParam) state.planId = planParam;
  document.body.dataset.journey = state.journey;
  applyJourneyChrome();

  try {
    await Promise.all([loadOptions(), loadSession()]);
  } catch (err) {
    notify(err.message || 'Could not load the wizard.');
  }
  hydrateSelects();

  if (state.session && state.session.signedIn) {
    // A deep link (`/host` and `/admin` hand a visitor back with `?next=`)
    // resumes where the visitor was headed, before any step is guessed - unless
    // that page is a console this number cannot open yet (see resumeDestination).
    const destination = resumeDestination();
    if (destination) {
      window.location.assign(destination);
      return;
    }
    // A host who already runs sites may still build another one (it is a new
    // subscription); the reminder above the steps links to the console.
    fillDetailsForm();
    if (isBusiness()) {
      await loadApplication().catch(() => {});
      fillBusinessForm();
      fillVendorProfileForm();
      fillPartnerProfileForm();
      if (state.application && state.application.status === 'submitted') {
        finishApplication();
        return;
      }
    }
    // Deep links from the landing page or the draft banner land on the next
    // unfinished step; `?draft=temp-…` simply restores the same latest draft.
    advance(resumeStep());
  } else {
    go(1);
  }
  render();
  if (state.step === 3 && !isBusiness()) renderMediaState();
}

document.addEventListener('DOMContentLoaded', () => {
  bootstrap().catch((err) => notify(err.message || 'Could not start the wizard.'));
});

