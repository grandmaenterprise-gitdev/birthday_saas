// Super-admin sign-in. The session lives in an httpOnly cookie, so this page
// never stores a token in localStorage.

const form = document.getElementById('login-form');
const alertBox = document.getElementById('login-alert');
const submit = document.getElementById('login-submit');
const submitLabel = document.getElementById('login-submit-label');
const emailInput = document.getElementById('email');
const passwordInput = document.getElementById('password');

function showAlert(message, kind = 'error') {
  if (!alertBox) return;
  alertBox.textContent = message;
  alertBox.className = `login-alert show${kind === 'info' ? ' info' : ''}`;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

// Already signed in? Go straight to the control centre.
api('/api/super/auth/me')
  .then(() => {
    window.location.replace('/super/dashboard.html');
  })
  .catch(() => {
    /* no session - show the form */
  });

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const email = String(emailInput?.value || '').trim();
  const password = String(passwordInput?.value || '');
  if (!email || !password) {
    showAlert('Enter your admin email and password.');
    return;
  }

  submit.disabled = true;
  submitLabel.textContent = 'Signing in…';
  alertBox.className = 'login-alert';
  try {
    await api('/api/super/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    submitLabel.textContent = 'Welcome back';
    window.location.replace('/super/dashboard.html');
  } catch (error) {
    showAlert(
      error.status === 429
        ? error.message
        : error.status === 401
          ? 'Invalid email or password.'
          : error.message
    );
    passwordInput.value = '';
    passwordInput.focus();
    submit.disabled = false;
    submitLabel.textContent = 'Sign in securely';
  }
});
