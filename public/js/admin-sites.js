// The console hub (`/admin` when the number owns more than one site).
//
// The page is server-rendered and the picker is a plain GET form, so every link
// works without JavaScript. This module only adds:
//   - the auto-submit when another site is chosen in the dropdown,
//   - the "add another site" toggle that reveals the assistant,
//   - sign-out (the session cookie is httpOnly, so the server clears it).

const select = document.getElementById('site-select');
if (select && select.form) {
  select.addEventListener('change', () => {
    if (select.value) select.form.submit();
  });
}

const toggle = document.getElementById('wizard-toggle');
const panel = document.getElementById('wizard-panel');
if (toggle && panel) {
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') === 'true';
    toggle.setAttribute('aria-expanded', String(!open));
    panel.hidden = open;
  });
}

const signout = document.getElementById('host-signout');
if (signout) {
  signout.addEventListener('click', async () => {
    signout.disabled = true;
    try {
      await fetch('/api/start/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: '{}',
      });
    } catch {
      /* the cookie is httpOnly; leave for the sign-in page anyway */
    }
    window.location.assign('/host');
  });
}
