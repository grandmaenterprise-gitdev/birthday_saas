# Security review

**Scope:** `server.js` (~4,600 lines, 49 route registrations / 50 paths), `lib/store.js`, `lib/firebase.js`,
`lib/drive.js`, `public/js/{app,admin,api,config,spreadsheet}.js`, `firebase.json`,
`.env.example`, `DEPLOY.md`, plus the live baseline run on port 4123.

**Method:** white-box code review, route-by-route authz tracing, data-flow tracing for
phone numbers, tokens and media, and comparison against the multi-tenant target in
`MULTITENANT_ARCHITECTURE.md`. No exploitation was attempted against production; the
baseline was a local process on a scratch copy of the store.

**Result:** 1 critical, 7 high, 11 medium (three of them medium-high) and 5 low (three of them low-medium). The critical and the first three high
findings must be closed **before** the platform accepts a second customer. The medium
findings are cheaper to fix now than after ten tenants are live.

---

## 1. Severity scale

| Level | Meaning |
| --- | --- |
| Critical | Anyone on the internet can take over the site or its data with no credentials. |
| High | Guest/child PII, payments or tenant separation can be compromised; or a secret is exposed at rest. |
| Medium | Requires a chain, a misconfiguration or a malicious tenant, but is reachable today. |
| Low | Defence-in-depth, hygiene, or an operational gap with no direct exploit. |

---

## 2. Summary

| ID | Sev | Finding | Phase |
| --- | --- | --- | --- |
| S-01 | Critical | `DEV_OTP` is a universal code **and** is returned to the client | 1 |
| S-02 | High | Any phone number yields a guest's name, invitee and child ids without authentication | 1 |
| S-03 | High | Firebase service-account private key stored in the app data store | 1 |
| S-04 | High | One shared admin password; the raw password is accepted as a bearer credential | 2 |
| S-05 | High | Sessions cannot be revoked (7-day guest, 12-hour admin, no `tokenVersion`) | 2 |
| S-06 | High | No tenant scoping or central authorisation in the data layer | 2 |
| S-07 | High | Media is public by construction; Drive galleries cannot be private | 3, 8 |
| S-08 | High | No retention, erasure or consent machinery for child data | 5 |
| S-09 | Medium-High | Share tokens stored in plaintext and rescopable without limit | 3–4 |
| S-10 | Medium-High | Rate limits are in-memory and IP-spoofable behind a wrong `TRUST_PROXY` | 1 |
| S-11 | Medium-High | Guest page has no HTML-escaping helper; no CSP anywhere | 1 |
| S-12 | Medium | SHA-256 (with the JWT secret as salt) used for passwords and OTPs | 2 |
| S-13 | Medium | Missing CSP, HSTS and frame-ancestors headers | 1 |
| S-14 | Medium | CORS allows every origin when `ALLOWED_ORIGIN` is unset | 1 |
| S-15 | Medium | PII in logs; a 300-row ring buffer erases the audit trail | 2 |
| S-16 | Medium | No document schema: config/settings writes are spread, not validated against an allowlist | 3 |
| S-17 | Medium | Password change needs no re-auth, allows 6 chars, keeps old tokens alive | 2 |
| S-18 | Medium | Firebase phone auth without App Check; no per-tenant SMS budget | 2, 5 |
| S-19 | Medium | No entitlement/quota enforcement for guests, storage or media proxy use | 5 |
| S-20 | Low-Med | `/health` and `/api/config` disclose store mode, budget state and party state | 1 |
| S-21 | Low-Med | JWT secret and service-account paths persist on disk with no rotation plan | 1 |
| S-22 | Low-Med | No alerting, no incident runbook, no restore drill | 7 |
| S-23 | Low | Google Fonts / CDN assets without SRI; no dependency auditing | continuous |
| S-24 | Low | Upstream errors are echoed to clients (`err.message` from Drive) | 1 |

---

## 3. Critical and high findings

### S-01 — `DEV_OTP` is a universal code and is returned to the client · Critical

**Evidence:** `server.js:690-692` makes SMS mode `dev` whenever `DEV_OTP` is a 4–8 digit
string, regardless of `NODE_ENV`. `server.js:1703-1704` then uses `DEV_OTP` as the code for
every guest, `server.js:1764` returns it as `devHint`, and `server.js:1910-1911` accepts it
in `/api/verify-otp` even when the stored session has a different code.

**Impact:** with one environment variable set in production, anyone who knows a guest's
phone number signs in as that guest — and `/api/check-guest` confirms which numbers are on
the list. Guest sessions expose RSVP data, the guest list projection and gift claims.
Worse, `sms.otp` in `/api/config` advertises `devMode: true`, so the bypass is discoverable.

**Fix:** (a) refuse to boot when `NODE_ENV=production` and `DEV_OTP` is set; (b) never accept
`DEV_OTP` unless the store is `local` **and** the request comes from loopback; (c) delete
`devHint` from the response entirely; (d) in multi-tenant, dev mode becomes a per-tenant
`testMode` that can only issue codes to a seeded test guest.

**Test:** boot with `NODE_ENV=production DEV_OTP=123456` → process exits non-zero; local
boot → `/api/send-otp` response contains no code field.

### S-02 — Guest PII enumeration without authentication · High

**Evidence:** `/api/check-guest` (`server.js:1660-1679`) returns `name`, `guestPhone`,
`invitedBy` and `kids` for any valid phone, with **no rate limiter** (every other OTP route
calls `limitByIp`; this one does not). `/api/send-otp` and `/api/otp/start` return the same
fields as part of their success payload.

**Impact:** an attacker can walk the Indian mobile number space and harvest the guest list —
names, which child invited them, and which numbers are registered. That is children's-event
data, i.e. exactly what the multi-tenant product must protect. It also turns S-01 from
"needs a phone number" into "needs a phone number and a few requests".

**Fix:** make the pre-check answer a generic `{ ok: true }` and never return the name before
verification; move the name/kids into the post-verification session payload (they are
already there). Add `limitByIp(5/h)` and a per-number failure counter. In multi-tenant, the
lookup is scoped by `siteId`, so a phone only resolves inside the site it was invited to.

**Test:** 10 sequential `/api/check-guest` calls with different numbers → 429 after 5; 200
responses never contain `name`/`kids`.

### S-03 — Firebase service-account private key stored in the app data store · High

**Evidence:** `server.js:1257-1264` writes the parsed service account (including
`private_key`) into `settings/app.firebase.serviceAccount`; `server.js:4550-4573` reads it
back at boot to build the Firestore client, and `.data/store.json` holds the same JSON in
local mode.

**Impact:** a private key with full project access sits in the same database the app reads
guest data from — one Firestore misconfiguration, one exported backup, one `store.json`
pasted into a support ticket, and the whole project is compromised. `safeSettings` correctly
masks it (`server.js:1213-1225`), but masking the UI does not protect the record.

**Fix:** secrets move to the platform secret store (`FIREBASE_SERVICE_ACCOUNT` path or
Secret Manager), the store document keeps only `{projectId, clientEmail, source}`; add a
boot-time check that fails when the document still contains `private_key`; rotate the key as
part of the migration (the old key was stored at rest, assume exposure).

**Test:** a startup assertion that `settings/app` and the local store contain no
`private_key`; CI grep over migration output.

### S-04 — One shared admin password, accepted as a bearer credential · High

**Evidence:** `server.js:1414-1441`. `currentAdminHash()` falls back to
`process.env.ADMIN_PASSWORD` or the literal `change_me`. `requireAdmin` accepts a valid JWT
**or the raw password itself** in `x-admin-key`, and that path is not rate limited (only
`/api/admin/login` is, at 12 per 10 minutes).

**Impact:** (a) no attribution — the log says "admin", not who; (b) no tenant boundary in the
`admin` role, so in a multi-tenant build one password owns every site; (c) because the raw
password is a valid credential, every admin API call is an unlimited online password guess,
and the password travels on every request instead of once; (d) a forgotten env var silently
sets the password to `change_me`.

**Fix:** Phase 2 replaces this with Firebase Auth + `users`/`memberships` (§7 of the
architecture). Interim hardening: delete the raw-password branch, fail boot when
`ADMIN_PASSWORD` is unset in production, reject `change_me` explicitly, add per-account
lockout with exponential backoff, and log the actor on every mutation.

**Test:** `/api/admin/guests` with `x-admin-key: <password>` → 401; 20 bad logins → 429 and a
lockout record.

### S-05 — Sessions cannot be revoked · High

**Evidence:** `signToken` (`server.js:402-408`) embeds only the payload, `iat` and `exp`;
`verifyToken` checks the signature and expiry and nothing else. Guest tokens live 7 days
(`GUEST_TOKEN_TTL`), admin tokens 12 hours, share sessions as long as the link (up to
`ttlDays`). There is no `jti`, no denylist, no `tokenVersion`.

**Impact:** deleting a guest, demoting a host, revoking a share link or changing the admin
password does **not** invalidate an already-issued token. `requireViewer` re-reads the share
document (good), but the guest and admin roles do not. In a SaaS, "remove this parent's
access now" is a support and safety requirement.

**Fix:** add `tokenVersion` per user/membership and per guest, include it in the JWT and
compare on every request; add `jti` + a short-lived denylist for immediate revocation; drop
guest TTL to 30 days of *inactivity* via a refresh token, admin TTL to 30 minutes with
refresh; reuse the same mechanism for share sessions.

**Test:** rotate `tokenVersion` → the old token returns 401 on the next request.

### S-06 — No tenant scoping or central authorisation in the data layer · High

**Evidence:** `lib/store.js` exposes `get/set/list/update/delete/transaction` over
collection names only; all 12 collections are global and keyed by phone or a random id
(`server.js` throughout). Authorisation is per route (`requireAdmin`, `requireGuest`,
`requireViewer`, `requireShare`); nothing checks that the record being read or written
belongs to the caller's tenant because tenancy does not exist yet.

**Impact:** this is the structural finding behind the whole project. Any single missed
`requireSiteRole` becomes a cross-tenant leak of children's names, phone numbers and RSVPs —
and with a shared admin password there is no second line of defence.

**Fix:** the plan in `MULTITENANT_ARCHITECTURE.md` §6–7: repositories take `(siteId, …)` and
stamp/filter `tenantId`; one `requireSiteRole(siteId, action)` used by every dashboard route;
a route inventory test that fails when a new route is added without a policy annotation;
per-route isolation tests as the Phase 2 release gate.

**Test:** the isolation matrix in §5 below; the suite fails if a route reads another site's
document.

### S-07 — Media is public by construction · High

**Evidence:** `/api/music/:id` and `/api/media/:id` (`server.js:1509-1561`) are
unauthenticated, unthrottled, accept any Drive file id matching `^[\w-]{10,}$`, and answer
with `Cache-Control: public, max-age=86400`. Photos render directly from
`lh3.googleusercontent.com`. Drive folder listings are scraped from the public
`embeddedfolderview` HTML (`lib/drive.js`).

**Impact:** a gallery of children's photographs is reachable by anyone who obtains one id,
and the folder must be "anyone with the link" for the scrape to work. The proxy also makes
the server an open, cacheable Drive relay — bandwidth is paid by the host platform.

**Fix:** the signed-URL model in §8 of the architecture: `/api/media/:siteId/:mediaId` with
`exp` + HMAC, an entitlement/status check, a per-site rate limit, `Cache-Control: private`
for guest-only media, and no cross-site file ids. Private galleries require platform-hosted
uploads; Drive mode is labelled "anyone with the link" in the UI and is disallowed for
`guests-only`.

**Test:** a media URL without a valid signature → 403; a URL for site B used on site A's
session → 403; 100 rapid requests → 429.

### S-08 — No retention, erasure or consent machinery for child data · High

**Evidence:** the platform stores children's names, dates of birth, photographs, guest phone
numbers and RSVPs (`config/main.kids`, `allowedUsers`, `media`, `rsvps`, `logs`) with no
retention setting, no export, no erasure endpoint and no consent step. `logs` is capped by
deleting the oldest rows (`server.js:504-508`) — deletion is a side effect of volume, not
policy. Nothing records what a parent agreed to.

**Impact:** India's DPDP Act 2023 treats every person under 18 as a child: processing their
data needs verifiable parental consent, and behavioural tracking or targeted advertising
directed at children is prohibited. A celebration site is built almost entirely from child
data, so "we will handle it later" is not defensible once the platform sells to strangers.
The host is the data fiduciary for their event; the platform is the processor — and the
processor is the one who gets asked for the deletion tooling.

**Fix:** (a) per-site consent record with timestamp, versioned privacy notice and a
parent/guardian attestation at checkout; (b) `retentionDays` in the plan, enforced by the
retention job; (c) self-service export (JSON + media manifest) and "delete this site's data"
with a 7-day undo window; (d) no third-party analytics or ad pixels on guest pages; (e) a
published privacy policy and a named grievance officer; (f) a processor-agreement template
for tenants.

**Test:** a delete-site request removes guests/RSVPs/media/logs within the SLA and leaves
only the anonymised billing record; the consent version is stored on the tenant.

---

## 4. Medium findings

### S-09 — Share tokens stored in plaintext · Medium-High

`shareLinks/{token}` uses the raw token as the document id (`server.js:2629-2648`), and the
same token is embedded in the session JWT. A database dump, a backup or an admin screen
yields working links to a private invitation. **Fix:** store `sha256(token)` as the id, keep
the raw token only in the URL the guest holds, add `revokedAt`, cap live links per guest, and
log each open. Migration is a re-key, not a reissue (§3 of `DATABASE_DESIGN.md`).

### S-10 — Rate limits are in-memory and IP-spoofable · Medium-High

`limitByIp` (`server.js:1289`) keeps counters in a process-local Map: a restart or a second
instance resets them, and `app.set('trust proxy', 1)` (`server.js:458-466`) trusts the last
`X-Forwarded-For` hop — correct behind one proxy, wrong if the Node port is reachable
directly, where a client can spoof the header and rotate IPs for free. **Fix:** durable
counters keyed by (scope, subject) in Firestore/Redis, per-phone and per-site budgets, and a
startup check that refuses `trust proxy` when `NODE_ENV=production` and `TRUST_PROXY` is
unset.

### S-11 — Guest page has no escaping helper and no CSP · Medium-High

`public/js/app.js` has no `esc()` helper and 30+ `innerHTML` assignments (`admin.js` has
`esc()` and uses it consistently). Today the interpolated strings are host-authored, so the
impact is self-inflicted — but marketplace vendors, partner content and guest-entered RSVP
messages make it a cross-user vector the moment the platform is multi-tenant. **Fix:**
template rendering with `textContent`/DOM APIs (or one shared `esc()`), a sanitising pass on
`customSections`/`customCss` server-side, and a CSP that forbids inline script.

### S-12 — Weak password and OTP hashing · Medium

`hashPassword` is one SHA-256 over `password:JWT_SECRET:admin` (`server.js:432-434`); OTPs
are `sha256(phone:code:JWT_SECRET)` (`server.js:428-430`). The JWT secret is not a password
hash salt and is shared with token signing, so rotating one breaks the other. A leaked
`config/security` plus the secret is crackable offline, and a 6-digit OTP space has no
margin. **Fix:** Argon2id/bcrypt for passwords, HMAC with a dedicated `OTP_PEPPER`,
per-record salt, and a separate rotation path for `JWT_SECRET`.

### S-13 — Missing security headers · Medium

Only `X-Content-Type-Options` and `Referrer-Policy` are set (`server.js:470-474`). There is
no CSP, no `Strict-Transport-Security`, no `X-Frame-Options`/`frame-ancestors`, no
`Permissions-Policy`. The admin dashboard can be framed and clickjacked, and injected markup
runs unrestricted. **Fix:** `helmet` with a strict CSP (nonce for the inline theme script if
needed), HSTS once HTTPS is guaranteed, `frame-ancestors 'none'` for `/admin`, and
`Referrer-Policy: no-referrer` for guest pages.

### S-14 — CORS allows every origin by default · Medium

`server.js:481-492`: when `ALLOWED_ORIGIN` is empty, any origin is accepted
(`credentials: false`, so cookies are not at risk). Any website can therefore call the public
API from a visitor's browser: enumerate guest numbers, brute-force share tokens and burn the
SMS budget from many residential IPs. **Fix:** default to same-origin in production (explicit
allowlist required); keep the permissive mode only for local development.

### S-15 — PII in logs, and the log is a 300-row ring buffer · Medium

`logEvent` writes guest names and phone numbers to the persisted log and to stdout
(`server.js:496-511`, e.g. `Guest Mayuri (9198…) verified`), then deletes the oldest rows
beyond 300. PII therefore lands in container logs (often shipped to a third-party aggregator
with different retention), and security evidence is destroyed by traffic volume. **Fix:**
structured logs with `requestId` and masked identifiers (`91******1234`), a separate
append-only `auditLogs` for security events, and a documented retention period.

### S-16 — No document schema: config/settings writes are spread, not validated · Medium

The save path is safer than it looks — `sanitizeConfig` caps every media list
(`LIMITS`: 60 photos, 20 videos, 10 tracks, 30 slides, 5 folders), truncates strings
(`shortText`) and slugifies ids — but there is no schema per document. `mergeConfig`
spreads the whole stored document (`...s`, `server.js:3218-3256`) and sub-objects such as
`venue`, `copy`, `sections`, `rsvp`, `share` and `theme` are `{...defaults, ...stored}`,
so **any extra key an older or future client sends is persisted and echoed back** to both
the admin and the guest payload. `sanitizeSettings` likewise accepts unknown keys silently
and only understands `demoEnabled`, `sms.provider` and `firebase.*`. Consequences: a
malformed or malicious write cannot be rejected, deprecated fields never die, and a key
that a future feature reads (`share.enabled`, `rsvp.maxGuests`, …) can be seeded today by
anyone holding an admin token. **Fix:** one schema object per document
(`config`, `settings`, `security`) with allowlisted keys, numeric bounds, string lengths,
URL schemes and enum values; reject unknown fields instead of spreading them; version the
document (`schemaVersion`) and migrate on read.

### S-17 — Password change is under-protected · Medium

`POST /api/admin/password` (`server.js:4257-4274`) needs no current password, allows 6
characters, has no rate limit, sends no notification, and leaves existing admin tokens valid
(S-05). A stolen session takes the account permanently. **Fix:** require re-authentication,
enforce a length/entropy policy (12+ or passphrase), bump `tokenVersion` on change, and
notify the owner.

### S-18 — Firebase phone auth without App Check; no per-tenant SMS budget · Medium

`/api/firebase-session` verifies an ID token (`lib/firebase.js`) but nothing proves the
request came from the real web app, and the Firebase project pays for every SMS. A scripted
attacker can pump verifications, and the current budget counters are global. **Fix:** enable
Firebase App Check (reCAPTCHA Enterprise) and verify the app-check claim, add per-tenant and
per-phone send budgets with a hard daily cap, and alert on anomalies.

### S-19 — No entitlement or quota enforcement · Medium

Nothing limits guests, media, storage or proxy usage; `users.length > 0` is the only global
signal. The first customer could upload 10 GB and serve it through the free proxy, and a
paying plan would have no meaning. **Fix:** the entitlement model in `DATABASE_DESIGN.md`
§4.8, enforced on write (guest add/import, media add, upload size) and on render (expired
site), with counters updated transactionally.

---

## 5. Low findings

* **S-20 — Information disclosure in `/health` and `/api/config`.** `/health` reports store
  mode and uptime; `/api/config` reports `devMode`, `partyMode` (whether any guest exists),
  the SMS budget state and the Firebase web config (`server.js:1459-1469`, `2137-2166`).
  Together they tell an attacker whether dev mode is on (S-01) and whether the party has
  started. Fix: `/health` → `{ok:true}`, rich diagnostics behind admin auth, drop `devMode`
  and `partyMode` from the guest payload.
* **S-21 — Secrets persist on disk with no rotation plan.** `resolveJwtSecret()` writes
  `.data/jwt-secret` when `JWT_SECRET` is unset (`server.js:374-393`); the service account
  can be read from `FIREBASE_SERVICE_ACCOUNT`. `.gitignore` covers both, but images,
  backups and copied workspaces carry them. Fix: require secrets from the environment in
  production, rotate with a `kid` header and a 24-hour overlap, scan images for key material.
* **S-22 — No monitoring, alerting or incident runbook.** Failures are console-only, with no
  error tracker and no alert on webhook signature failure, provisioning failure, OTP spikes
  or 5xx changes. Fix: structured logs + error tracking + five alerts + a one-page runbook.
* **S-23 — Third-party assets without SRI; no dependency auditing.** `index.html` preconnects
  to Google Fonts and loads a remote stylesheet; `npm audit` is not wired into any script.
  Fix: self-host fonts (also a privacy win — no visitor IP to Google), add
  `npm audit --omit=dev` to CI, pin versions, enable Dependabot.
* **S-24 — Upstream errors echoed to clients.** `server.js:1533-1535` returns
  `Could not reach Google Drive for that track (${err.message})`, exposing internal hostnames
  and library text. Fix: stable error codes plus a `requestId`, log the detail, never echo
  upstream text.

---

## 6. Threat model for the multi-tenant platform

| Actor | Capability | Primary threats | Controls |
| --- | --- | --- | --- |
| Anonymous guest | Knows a site URL and their own phone | Guest-list enumeration, OTP brute force, share-token guessing, media scraping | Generic pre-check responses, durable rate limits, signed media URLs, hashed share tokens. |
| Invited guest | Valid guest session for one site | Reading another site's data, claiming gifts beyond limits, posting abusive RSVP text, replaying another guest's share link | `siteId`-scoped queries, transactional claim limits, input validation/escaping, share re-read + revocation. |
| Malicious tenant (host) | Full rights on **their** site, dashboard access | Reaching another tenant's data through ids, uploading malware, storing illegal content, abusing the proxy/CDN, injecting script into the platform console | Tenant-scoped repositories, `assertSameTenant`, upload scanning + MIME limits, per-site quotas, CSP, output encoding. |
| Tenant staff | Narrower role (editor/viewer) | Escalating to owner, exporting the guest list, deleting audit trails | Server-side role checks per action, export permission, append-only audit log. |
| Partner / vendor | Own dashboard, masked customer data | Scraping buyer PII, self-referral fraud, fake orders, commission manipulation | Field-level projection, self-referral detection, immutable append-only ledger, staff approval for payouts. |
| Platform staff | Support / finance / admin | Snooping on children's data, overrides without trace, refund fraud | Least-privilege roles, every read of PII audited, reason-required overrides, dual approval above a threshold. |
| Compromised dependency | Runs in the server process | Reading secrets, exfiltrating Firestore | Minimal dependency surface, lockfile + audit, secrets not in the app store (S-03), egress monitoring. |
| Network attacker | Can spoof headers, replay requests | Rate-limit bypass, forged webhooks, CSRF-style abuse | Trusted-proxy configuration, webhook signature + event-id idempotency, no cookie auth for the API. |

**Highest residual risks after Phase 1–2:** a missed `requireSiteRole` in a new route (S-06)
and a leaked long-lived guest token (S-05). Both are covered by release gates, not by hope.

---

## 7. Isolation test matrix (Phase 2 release gate)

Every row is an automated test. A failure blocks the release.

| # | Scenario | Expected |
| --- | --- | --- |
| 1 | Tenant A's manager calls `GET /api/sites/{B}/guests` | 403, no data, audit entry |
| 2 | A's editor posts an RSVP for B's guest id | 404/403 (never a write) |
| 3 | A's guest session calls `POST /api/sites/{B}/gifts/claim` | 403 |
| 4 | A's share token opened against B's site | 403 |
| 5 | A's manager edits `siteConfigs/{B}` | 403 |
| 6 | A's `viewer` attempts a write | 403 |
| 7 | B's slug is requested while suspended | 410/404 page, no config payload |
| 8 | Media signed URL minted for A used on B | 403 |
| 9 | Platform `support` reads a guest list without a reason | 403, or 200 + audit entry with reason |
| 10 | Repository called with a foreign `tenantId` | throws `TENANT_MISMATCH`, no write |
| 11 | Guest import that exceeds `guestLimit` | rejected atomically, counter unchanged |
| 12 | Two guests claim the last gift unit concurrently | exactly one succeeds |
| 13 | Expired entitlement: dashboard save | 402/403 with a clear message; guest page archived |
| 14 | Deleted guest's token used | 401 (tokenVersion mismatch) |
| 15 | Route added without a policy annotation | CI fails |

---

## 8. Compliance notes (India)

* **DPDP Act 2023** — children under 18: verifiable parental consent, no behavioural
  monitoring, no targeted ads. Guests under 18 must not be asked for their own data beyond
  the RSVP; the host's attestation is the consent record. Breach notification to the Data
  Protection Board and affected data principals is required; the runbook must name an owner.
* **IT (Intermediary Guidelines) Rules** — the platform hosts user content (photos, messages):
  publish terms, a grievance officer and a takedown path with a 36-hour action window for
  certain categories.
* **Payments** — PCI-DSS scope is minimised by using the gateway's hosted checkout (no card
  data touches the server); GST invoices and records must be retained for 8 financial years.
* **Records** — processor agreements with Drive/Cloud provider, sub-processor list, and a
  documented data-residency statement (asia-south1 keeps data in India).

---

## 9. Fix order and residual risk

1. **Before Phase 1 ships:** S-01, S-02, S-03, S-10, S-11, S-13, S-14, S-20, S-21, S-24.
2. **Before the second tenant exists:** S-04, S-05, S-06, S-12, S-15, S-17.
3. **Before paid launch:** S-07, S-08, S-09, S-16, S-18, S-19, S-22 — scheduled earlier in
   practice: S-09 in P4, S-16 in P3, S-08/S-18/S-19 in P5, S-07 in P8, S-22 in P7 (the phase
   board in `IMPLEMENTATION_STATUS.md` is authoritative for dates).
4. **Continuous:** S-23, plus an annual third-party penetration test and a quarterly
   restore drill.

Acceptance for the security track: zero critical/high findings open, the isolation matrix
green in CI, `npm audit` clean, and a signed-off DPDP checklist for the reference tenant.