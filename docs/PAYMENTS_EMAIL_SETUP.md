# Checkout, email & auto-login (Task 4)

![Welcome email preview](./welcome-email-preview.png)

![Checkout success page](./checkout-success-preview.png)

The paid path is now:

```
landing modal → POST /api/checkout/create-order → Cashfree JS SDK
  → Cashfree payment → GET /checkout-success?order_id=…&token=…
  → GET /api/checkout/status/:orderId?token=…
  → POST /api/webhooks/cashfree → provision tenant + welcome email
  → success page → /{slug}/dashboard?token=… → httpOnly cookie → dashboard
```

## Environment

```dotenv
# Cashfree (sandbox first, then production)
CASHFREE_ENV=sandbox
CASHFREE_CLIENT_ID=TEST_xxxxxxxx
CASHFREE_CLIENT_SECRET=xxxxxxxx
# Optional. Cashfree normally signs webhooks with the client secret; set this
# only when the merchant dashboard has a separate webhook secret configured.
CASHFREE_WEBHOOK_SECRET=
# Local-only. Never active when NODE_ENV=production or CASHFREE_ENV=production.
CASHFREE_MOCK=false

# Resend
RESEND_API_KEY=re_xxxxxxxx
EMAIL_FROM=hello@yourdomain.in
EMAIL_FROM_NAME=Little Munchkins
EMAIL_REPLY_TO=

# Required in production for return_url, webhook notify_url and emails
PUBLIC_URL=https://yourdomain.in
```

The Resend variables above are the **environment fallback**. A provider saved and
made active in Super Admin → Email & SMS (Resend, Brevo, SendGrid, Mailgun,
Postmark, Zoho, Microsoft 365, Google Workspace, Amazon SES or custom SMTP)
takes precedence. SMTP providers use app passwords/relay credentials; no
additional npm package is required.

`PUBLIC_URL` is stored on each order, so a later host change cannot rewrite a
parent's success/dashboard links. Run the plan sync once after pulling this
version, against the same store the server uses:

```bash
npm run plans:sync
```

The landing page and `/api/platform/plans` must both offer `starter`, `classic`,
`premium` and `grand`.

## Cashfree sandbox setup

1. Create a merchant account at <https://merchant.cashfree.com> and switch to
   **Test / Sandbox**.
2. Open **Developers → API Keys** and copy the sandbox **Client ID** and
   **Client Secret** into Super Admin → Payment gateways (recommended), or into
   `CASHFREE_CLIENT_ID` / `CASHFREE_CLIENT_SECRET`. Checkout reads the saved
   gateway first; the environment is only the fallback.
3. Open **Developers → Webhooks** and add:

   ```
   https://YOUR_PUBLIC_URL/api/webhooks/cashfree
   ```

   Subscribe to payment success/failure events. The server also fetches the
   order from Cashfree before provisioning, so a forged/replayed body cannot
   create a tenant.
4. No return URL has to be configured in the dashboard: every order sends
   `order_meta.return_url` pointing at
   `/checkout-success?order_id={order_id}&token=…`.
5. For production, save the live keys in Super Admin → Payment gateways with
   environment **Live** (or put them in the production secret manager with
   `CASHFREE_ENV=production` and `CASHFREE_MOCK=false` when no gateway record is
   saved). Use **Test connection**; a 404 from the nonexistent probe order is a
   pass, while 401/403 means the keys were rejected.

The server uses the official `cashfree-pg` SDK. A REST fallback is kept for an
older deployment image that has not installed the dependency yet.

## Resend setup

1. Create a Resend account at <https://resend.com>.
2. Add and verify the sending domain (DNS records: SPF, DKIM, and DMARC as
   instructed by Resend).
3. Create an API key and set `RESEND_API_KEY`.
4. Set `EMAIL_FROM` to an address on that verified domain, e.g.
   `hello@littlemunchkins.in`, and choose `EMAIL_FROM_NAME`.
5. Verify a test address during beta, or restrict the key to your own domain.
   Resend refuses unverified domains.

A missing key never fails the payment. Two console fallbacks make sure the first
password is never lost when no email goes out:

```
[email] password: 1a2b3c4d5e6f7a8b          # send skipped: RESEND_API_KEY is not set
[provision] test-child-birthday has no emailed password (missing). Dev-only first password for /admin?site=test-child-birthday: 1a2b3c4d5e6f7a8b
```

The `[email] …` lines come from `lib/email.js` whenever it skips a send (local
dev without `RESEND_API_KEY`). The `[provision] …` line from
`deliverOrderEmails()` covers the two cases that fallback cannot reach — the
order carried no email address (`missing`) or Resend rejected the send
(`failed`) — and is printed only while `NODE_ENV` is not `production`. A
production log therefore never contains a password, and API responses never
include the parent's email or the fallback password.

## What the welcome email contains

- Child's name and site URL
- Dashboard URL
- The 16-character first password
- A one-time dashboard sign-in link (24 hours, single use)
- The three next steps (Drive folder, guest list, WhatsApp share)

A payment receipt is also sent best-effort. Email failures are recorded on the
tenant and payment (`welcomeEmailStatus`, `welcomeEmailError`) without rolling
back the site.

## Local mock-mode test

No Cashfree or Resend account is needed:

```powershell
npm run test:checkout
npm run check
npm run smoke
```

`npm run test:checkout` starts its own server on port 4127 and uses
`.data/checkout-test-store.json`. It verifies:

- landing → mock order → success status
- the same push webhook sent **five times** creates **exactly one tenant**
- wrong amount → `409`, no tenant
- one-time login link → httpOnly tenant cookie → dashboard API
- reuse of the same login link → normal password login
- missing/invalid return token → `403`
- welcome-email fallback logs the password and dashboard link

Last local result: **43/43 checkout checks passed**. The full smoke suite was
**161/161 checks passed** against a clean copy of the seeded store. (Re-running
smoke against a store that still holds yesterday's OTP cooldown/budget can skip
or fail those SMS checks; use a fresh `LOCAL_STORE_FILE` for a clean run.)

## Known limitations / notes

- **Real sandbox credentials were not available in this environment.** The
  network path is implemented with the official SDK, but the first live sandbox
  payment still has to be run by the operator. Check Cashfree's webhook delivery
  log and the server log line `[provision] … is live at …`.
- The success URL carries a high-entropy return token for 7 days. It is a bearer
  credential: do not paste it into public chats or analytics tools. After that it
  expires; the email sign-in link remains the recovery path.
- The first password is encrypted at rest with AES-256-GCM keyed from
  `JWT_SECRET`. Changing the JWT secret makes the success-page recovery copy
  unreadable (the password still works through the email link only if it was
  already delivered).
- The dashboard session is the single `__session` cookie Firebase Hosting
  forwards to Cloud Run. It is `httpOnly`, `SameSite=Lax`, and `Secure` in
  production, and carries the site's `adminTenant` scope (or the owner's phone
  identity) so Party HQ survives a reload without slug-named cookies.
- Checkout reads the Cashfree credentials saved in Super Admin → Payment
  gateways (`config/gateways`) before falling back to `CASHFREE_*` environment
  variables. Saving new live/test keys therefore changes checkout immediately,
  and a saved gateway is never silently replaced by `CASHFREE_MOCK=true`.
- If Cashfree redirects back before its webhook arrives, the success page polls
  for up to ~24 seconds and then keeps retrying every 4 seconds. It never asks
  the parent to pay a second time.
- The success page uses **one-click passwordless auto-login** rather than a
  forced redirect: the parent can copy the password first, then tap *Go to
  Dashboard*. The server still exchanges the one-time token automatically.
- `/default` and the legacy `/index.html` routes are unchanged.
