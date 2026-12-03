// Host sign-in (`/host`).
//
// The same phone-code flow the wizard uses (`/api/start/otp/*`), but as a page of
// its own: a returning host lands here from the landing page, the guest footer or
// a bounced `/admin`, signs in, and is handed to the console that fits their
// account:
//
//   - no site at all       -> /start                (sign up, build, pay, console)
//   - only an unpaid draft -> /start?draft=<slug> (finish and pay for it)
//   - one or more sites    -> ?next= (usually /admin: the site or the hub)
//
// The number may own several sites; every decision is made from the session the
// server returns, never from anything stored in this page.

const $ = (id) => document.getElementById(id);

const el = {
  alert: $('host-alert'),
  signedIn: $('host-signed-in'),
  signedInName: $('host-signed-in-name'),
  signedInDetail: $('host-signed-in-detail'),
  continueBtn: $('host-continue'),
  switchNumber: $('host-switch'),
  phoneForm: $('host-phone-form'),
  phone: $('host-phone'),
  sendCode: $('host-send-code'),
  verifyForm: $('host-verify-form'),
  code: $('host-code'),
  codeHint: $('host-code-hint'),
  verify: $('host-verify'),
  changeNumber: $('host-change-number'),
};

const state = { phone: '', busy: false };

function say(message, kind) {
  if (!el.alert) return;
  el.alert.textContent = message || '';
  el.alert.classList.toggle('is-info', kind === 'info');
  el.alert.hidden = !message;
}

function setBusy(button, busy, label) {
  state.busy = busy;
  if (!button) return;
  if (busy) {
    if (!button.dataset.label) button.dataset.label = button.textContent;
    button.disabled = true;
    button.textContent = label || 'Working…';
  } else {
    if (button.dataset.label) button.textContent = button.dataset.label;
    button.disabled = false;
  }
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    ...options,
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok || (payload && payload.ok === false)) {
    const message =
      (payload && (payload.error || payload.message)) || 'Something went wrong. Please try again.';
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return payload || {};
}

/** `?next=` may only name a page on this site, never `/host` itself. */
function nextDestination() {
  const raw = String(new URLSearchParams(window.location.search).get('next') || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw, window.location.origin);
    if (url.origin !== window.location.origin) return '';
    if (url.pathname === window.location.pathname) return '';
    if (url.pathname.startsWith('/host/')) return '';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '';
  }
}

const isActive = (site) => String((site && site.status) || '').toLowerCase() === 'active';
const isDraft = (site) => String((site && site.status) || '').toLowerCase() === 'draft';

/**
 * The console a signed-in number goes to. A number with two or more sites is
 * sent to `/admin` (or the `?next=` page), where the server shows the picker.
 */
function destinationFor(session) {
  const sites = Array.isArray(session.tenants) ? session.tenants : [];
  const next = nextDestination();
  const draft = sites.find(isDraft) || null;
  if (!sites.length) {
    // A brand-new host builds (and pays for) a site before the console exists.
    // No `?next=` is carried into the wizard: it would bounce back out again.
    return '/start';
  }
  if (!sites.some(isActive) && draft) {
    return `/start?draft=${encodeURIComponent(draft.slug)}`;
  }
  return next || '/admin';
}

function showSignedIn(session) {
  if (!el.signedIn) return;
  const last4 = session.phoneLast4 || String(session.phone || '').replace(/\D/g, '').slice(-4);
  const count = Number(session.siteCount || (session.tenants || []).length || 0);
  if (el.signedInName) el.signedInName.textContent = session.name || 'Signed in';
  if (el.signedInDetail) {
    el.signedInDetail.textContent = `••••${last4}${
      count ? ` · ${count} site${count === 1 ? '' : 's'}` : ''
    }`;
  }
  el.signedIn.hidden = false;
  if (el.phoneForm) el.phoneForm.hidden = true;
  if (el.verifyForm) el.verifyForm.hidden = true;
}

function showPhoneForm() {
  if (el.signedIn) el.signedIn.hidden = true;
  if (el.verifyForm) el.verifyForm.hidden = true;
  if (el.phoneForm) el.phoneForm.hidden = false;
  if (el.phone) {
    el.phone.value = '';
    el.phone.focus();
  }
  say('');
}


async function loadSession() {
  const session = await request('/api/start/session');
  if (session && session.signedIn) showSignedIn(session);
  return session;
}

async function sendCode(event) {
  event.preventDefault();
  if (state.busy) return;
  const phone = String((el.phone && el.phone.value) || '').replace(/\D/g, '');
  if (!/^[6-9]\d{9}$/.test(phone)) {
    say('Enter the 10-digit mobile number that owns your site.');
    if (el.phone) el.phone.focus();
    return;
  }
  say('');
  setBusy(el.sendCode, true, 'Sending…');
  try {
    const result = await request('/api/start/otp/send', {
      method: 'POST',
      body: JSON.stringify({ phone, name: '' }),
    });
    state.phone = result.phone || phone;
    const screenCode = result.screen && result.code ? String(result.code) : '';
    if (el.codeHint) {
      el.codeHint.textContent = screenCode
        ? `Your one-time code is ${screenCode}. It expires in ${Math.round(
            (result.expiresIn || 300) / 60
          )} minutes.`
        : result.dev
          ? 'Test mode: enter the DEV_OTP code from the server .env file.'
          : `We sent a code to ${state.phone}. It expires in ${Math.round(
              (result.expiresIn || 300) / 60
            )} minutes.`;
    }
    if (el.phoneForm) el.phoneForm.hidden = true;
    if (el.verifyForm) el.verifyForm.hidden = false;
    if (el.code) {
      el.code.value = screenCode;
      el.code.focus();
    }
    say(result.message || 'Code sent.', 'info');
  } catch (err) {
    say(err.message);
  } finally {
    setBusy(el.sendCode, false);
  }
}

async function verifyCode(event) {
  event.preventDefault();
  if (state.busy) return;
  const code = String((el.code && el.code.value) || '').replace(/\D/g, '');
  if (!code) {
    say('Enter the code we sent you.');
    if (el.code) el.code.focus();
    return;
  }
  say('');
  setBusy(el.verify, true, 'Signing in…');
  try {
    await request('/api/start/otp/verify', {
      method: 'POST',
      body: JSON.stringify({ phone: state.phone, code }),
    });
    const session = await request('/api/start/session');
    window.location.assign(destinationFor(session || {}));
  } catch (err) {
    say(err.message);
    setBusy(el.verify, false);
  }
}

function start() {
  if (el.phoneForm) el.phoneForm.addEventListener('submit', sendCode);
  if (el.verifyForm) el.verifyForm.addEventListener('submit', verifyCode);
  if (el.changeNumber) {
    el.changeNumber.addEventListener('click', () => {
      if (el.verifyForm) el.verifyForm.hidden = true;
      if (el.phoneForm) el.phoneForm.hidden = false;
      if (el.phone) el.phone.focus();
      say('');
    });
  }
  if (el.switchNumber) el.switchNumber.addEventListener('click', showPhoneForm);
  if (el.continueBtn) {
    el.continueBtn.addEventListener('click', async () => {
      setBusy(el.continueBtn, true, 'Opening…');
      try {
        const session = await request('/api/start/session');
        window.location.assign(destinationFor(session || {}));
      } catch (err) {
        setBusy(el.continueBtn, false);
        say(err.message);
      }
    });
  }

  loadSession()
    .then((session) => {
      if (!(session && session.signedIn) && el.phone) el.phone.focus();
    })
    .catch(() => {
      /* offline: the form is still usable */
    });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
