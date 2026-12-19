# Current architecture (as-is) — Little Munchkins birthday site

**Status:** Phase 0 audit. Describes the code that is running today; nothing here is a
proposal. Verified against the working tree on 2026-11-14 (see §9).

---

## 1. What the product is today

A **single-tenant, invite-only birthday website** for three children (Shivani, Shivangi,
Shivanshi). It has five jobs:

1. **Invitation / celebration site** — hero, countdown, "journey" story, venue details,
   photo & video gallery, background music, custom notes sections.
2. **Guest access control** — only phone numbers on the host's guest list can open the
   full site. Access is granted by Firebase phone sign-in or by an SMS OTP.
3. **RSVP** — attendance, head count, meal/plate split, message, per-guest defaults.
4. **Gift registry** — curated gifts with limited quantities and per-guest claims.
5. **Host dashboard** — one admin password, ten tabs: guests, RSVPs, gifts, content,
   media, ambience (music), fonts/theme, OTP usage, settings, activity log.

There is **no** notion of a customer, account, tenant, slug, theme catalogue, package,
payment, subscription or marketplace in the code today. Every record is global.

---

## 2. Stack and dependencies

| Layer | Technology | Notes |
| --- | --- | --- |
| Runtime | Node.js ≥ 18 (`engines` in `package.json`) | Uses global `fetch`, `AbortSignal.timeout`, `node:crypto`. |
| HTTP | Express 4.19.2 | One process, one app, no routers mounted. |
| Auth (guests) | Firebase Auth phone sign-in, verified server-side by `firebase-admin` 12.7.0 | Plus a self-hosted SMS-OTP flow. |
| Session tokens | Hand-rolled HS256 JWT (`crypto.createHmac`) | Three roles: `guest`, `share`, `admin`. |
| Data | Firebase Firestore via Admin SDK, **or** a local JSON file store | Same interface (`lib/store.js`). |
| Media | Google Drive (shared folders/files) | Folder listing by scraping Drive's `embeddedfolderview` HTML; binaries proxied by our server. |
| Frontend | Static HTML + native ES modules, no bundler, no framework | `public/index.html` + `public/js/app.js`; `public/admin.html` + `public/js/admin.js`. |
| Spreadsheets | `public/js/spreadsheet.js` (hand-written XLSX/CSV reader in the browser) | Used by guest import. |
| Tests | `scripts/smoke.js` (1,623 lines, black-box HTTP) | No unit test framework. Scripts: `npm run check`, `npm run smoke`. |
| Hosting | Firebase Hosting (`public/`) + Cloud Run rewrite in `firebase.json`; `DEPLOY.md` also describes a plain Node host | See §8 discrepancy. |

Other packages: `cors` 2.8.5, `dotenv` 16.4.5. Firebase client SDKs are loaded from CDN
inside `index.html`/`admin.html` — not bundled.

---

## 3. Repository layout and size

```
server.js                4,078 lines / 173 KB   HTTP API + all business logic + bootstrap
lib/store.js               229 lines            Firestore <-> local JSON adapter
lib/firebase.js            100 lines            Admin SDK init, ID-token verification, cache
lib/drive.js               253 lines            Drive folder listing + file streaming
public/index.html        2,278 lines            Guest page markup (all sections inline)
public/js/app.js         3,009 lines            Guest page controller (state, render, auth, media)
public/admin.html        2,256 lines            Dashboard markup (10 tabs)
public/js/admin.js       3,731 lines            Dashboard controller
public/js/config.js        560 lines            Shared defaults, theme tokens, Drive URL helpers
public/js/api.js           363 lines            fetch wrapper + token/localStorage handling
public/js/spreadsheet.js   466 lines            XLSX/CSV parsing for guest import
scripts/seed.js            184 lines            Idempotent seed of config/guests/gifts/media
scripts/smoke.js         1,623 lines            End-to-end smoke suite
public/assets/...          —                    Real photos of the children, fonts, audio
.data/store.json           —                    Local JSON store used for dev / non-Firebase runs
service-account.json       —                    Local Firebase key (see SECURITY_REVIEW S-02)
firebase.json, firestore.rules, firestore.indexes.json, Dockerfile, .env.example, DEPLOY.md
```

`server.js` is a **monolith**: config sanitisation, auth, OTP accounting, every route,
static serving and bootstrap all live in one file. There are 49 route registrations
(48 API routes plus `/health`; one registration serves both media paths — see §11). Front-end
files are similarly monolithic and share global mutable state.

Super Admin APIs are the exception: `lib/super/routes.js` (dashboard, tenants, subscriptions,
partners, security), `lib/super/commercial.js` (plans, coupons, finance, ledger, payouts),
`lib/super/domains.js`, `lib/super/phase4.js` (gateways, providers, content, flags, support,
maintenance, health), `lib/super/announcements.js` (global/site banners, tickers, pop-ups and
notifications), `lib/super/audit.js`, `lib/super/telemetry.js` and `lib/super/users.js`
(the admin/vendor/partner directory plus `userGroups`/`platformUserProfiles`). They mount after
the single `/api/super` RBAC gate in `server.js`. Sign-in/demo defaults and per-site overrides
live in `config/siteSettings` (routes in `server.js`); per-site rate limits live in
`config/platform.securityOverrides` (routes in `lib/super/routes.js`).

---

## 4. Runtime topology

```
Browser (guest)                          Browser (host)
  index.html + app.js                      admin.html + admin.js
  Firebase client SDK (CDN)                x-admin-key (JWT or raw password)
        |                                        |
        |  JSON over HTTPS, Bearer JWT            |
        v                                        v
+--------------------------------------------------------------+
|  Express app (server.js)                                       |
|  - static files from public/                                   |
|  - /api/* JSON routes                                          |
|  - /health                                                     |
|  - in-process memory caches: Drive listings (5 min),           |
|    Firebase app per credential, IP rate-limit windows          |
+----------------------------+---------------------------------+
                             |
        +--------------------+---------------------+
        |                                          |
        v                                          v
  Firestore (Admin SDK)                     Google Drive (public folders)
  or local .data/store.json                 listing + /api/media/:id streaming
```

Two persistence modes exist, chosen at boot by `lib/store.js`:

* **Firestore** — when a service account is available (env `FIREBASE_SERVICE_ACCOUNT`
  path/JSON, or a service account previously saved in the dashboard and therefore present
  in the local JSON store).
* **Local JSON** — otherwise. `.data/store.json` is read into memory and written atomically
  on every mutation. This is how the app runs on a laptop and how this audit booted it.

The mode is surfaced by `/health` as `{"store":"firestore"|"local"}`. The local store keeps
the last 100 OTP sends and 300 log lines; Firestore keeps the same shapes.

---

## 5. Boot sequence and middleware pipeline

`main()`:

1. `dotenv` loads `.env`.
2. `createStore()` resolves Firestore credentials, else local JSON; it refuses to start in
   production with non-persistent storage (confirm exact guard in `lib/store.js` before
   changing anything).
3. Optional idempotent seed when `SEED=true`.
4. `app.listen(PORT)` (default `4000`) with graceful `SIGINT`/`SIGTERM` shutdown.

Middleware order (top to bottom):

| # | Middleware | Effect |
| --- | --- | --- |
| 1 | `app.disable('x-powered-by')` | No framework fingerprint. |
| 2 | `app.set('trust proxy', …)` | `TRUST_PROXY` (default `1`, `true`/hop count supported). **Every rate limit keys off `req.ip`**, so this must match the real proxy chain (Hosting → Cloud Run = 2). |
| 3 | `express.json({limit:'256kb'})`, `express.urlencoded` | 256 KB JSON cap. |
| 4 | Security headers | `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`. Nothing else. |
| 5 | `cors()` | Origin allowlist from `ALLOWED_ORIGIN` (comma list). **Unset ⇒ every origin allowed.** Headers: `Content-Type, Authorization, x-admin-key`. No credentials. |
| 6 | Routes | `/health`, 47 `/api/*` routes. |
| 7 | `express.static(public/)` | `extensions:['html']`; HTML is `no-cache`, other assets `max-age=1h` in production. |
| 8 | `/api` 404 JSON, then the error handler | Uniform `{ok:false,error}`; 5xx text is masked. |

---

## 6. Data model as it exists today (12 collections)

All collections are **global**; there is no tenant key anywhere. Names come from the `C`
map near the top of `server.js`.

| Collection | Doc id | Written by | Shape (abridged) |
| --- | --- | --- | --- |
| `config` | `main`, `security` | Admin → `/api/admin/config`, `/api/admin/password` | `main`: the whole site config (below). `security`: `{passwordHash, updatedAt}`. |
| `settings` | `app` | Admin settings + OTP routes | `{demoEnabled, sms:{provider}, otp:{…budget, requests[]}, firebase:{webConfig, serviceAccount, updatedAt}, updatedAt}` — share and theme settings live in `config/main`. |
| `allowedUsers` | E.164 phone | Admin guests CRUD/import | `{phone, countryCode, national, name, invitedBy, phones[], seats?, veg?, nonVeg?, addedAt, updatedAt}` — the `seats/veg/nonVeg` trio seeds the guest's RSVP form. |
| `guestPhones` | E.164 phone | `upsertGuest()` → `indexGuestNumbers()` | `{phone, primary, at}` — an extra number → the invite (`primary`) that owns it. |
| `otpSessions` | E.164 phone | `/api/send-otp`, `/api/otp/*` | `{phone, sendId, mode, counted, hashedOtp, createdAt, expiresAt, attempts}` — hash only (`sha256(phone:code:JWT_SECRET)`), 10-min TTL, 5 attempts. |
| `otpSends` | send id (`<ts>-<hex>`) | OTP routes | Send ledger for budgets/daily caps: `{phone, name, mode, ip, counted, at}`; trimmed to the newest 200 (`OTP_SEND_LOG_LIMIT`). |
| `rsvps` | E.164 phone | `POST /api/rsvp` | `{phone, name, invitedBy, attending, guests, veg, nonVeg, nonVegPreference, menuChoices[], note, updatedAt}` — normalised against `config.rsvp`. |
| `gifts` | `<ts36><hex>` | Admin gifts CRUD | `{name, emoji, desc, forKids:[kidId], totalWanted, claimed, createdAt, updatedAt}` |
| `giftClaims` | E.164 phone | `/api/gifts/claim`, `/unclaim` | `{phone, claims:{<giftId>: qty}}` — one doc per guest, updated inside a transaction. |
| `media` | `<ts36><hex>` or admin-supplied | Admin media CRUD | `{kidId, type:'photo'\|'video'\|'folder', url, driveId?, caption, order, updatedAt}` |
| `logs` | `<ts>-<hex>` | `logEvent()` everywhere | `{type, message, meta, at}`; trimmed to 300. |
| `shareLinks` | 32-hex token (`randomBytes(16)`) | `/api/share*` | `{phone, name, depth, parentId, createdAt, expiresAt, views, lastViewAt, revokedAt?, revokedBy?}` — TTL and hop limit live in `config.share`, not on the link. |

`config/main` (merged with `DEFAULT_CONFIG` from `public/js/config.js`, then sanitised
server-side by `sanitizeConfig`) carries: `heroTitle`, `heroSubtitle`, `eventDate`,
`partyMode`, `venue{…}`, `story[]`, `notes[]`/custom sections with `placement`
(`top|middle|end`), `sections` (booleans for `notes, journey, venue, gifts, clips, photos,
rsvp`), `theme` (colours + `headingFont`/`bodyFont` + weights), `rsvp` (labels, options,
defaults, messages), `gifts` copy, `share` defaults, `media` copy, and `kids` profile
overrides (name, emoji, colour, photo). The **same object is the entire site** — there is
no section registry, no page model, no versioning.

Local store snapshot at audit time (dev data, not production): `config` 2, `allowedUsers` 8,
`gifts` 6, `media` 3, `logs` 300, `giftClaims` 2, `rsvps` 2, `settings` 1, `otpSends` 100,
`shareLinks` 53, `otpSessions` 0, `guestPhones` 0.

### Identity and ownership notes

* A guest's identity **is** their phone number: `allowedUsers/<phone>`, `rsvps/<phone>`,
  `giftClaims/<phone>`, `otpSessions/<phone>`. Changing a number means deleting and
  re-creating docs; `guestPhones` exists to soften that.
* Share links are read-only sessions bound to a guest phone (`shareLinks.token → phone`),
  with a hop `depth`/`parentId`, a per-link TTL, a hop limit from `config.share`, and
  revoke-one / revoke-all.
* There is exactly **one admin**; its password hash lives in `config/security`. The
  dashboard also accepts the raw password in `x-admin-key` (a documented convenience).
* `store.list()` is used for almost every read (guests, gifts, RSVPs, logs, shares, media).
  There is **no pagination, no query by field, no limit**: each request loads whole
  collections. This is fine for 500 guests and is the first thing that breaks at SaaS scale.

---

## 7. Authentication and sessions

### Guest sign-in

Two interchangeable paths, both ending in the same JWT:

1. **Firebase phone sign-in** (browser SDK sends the SMS): the guest page obtains a
   Firebase ID token, posts it to `/api/firebase-session`, the server verifies it with the
   Admin SDK (`verifyIdToken(token, true)` — checks revocation) and looks the *phone number*
   up in `allowedUsers`. The Firebase identity is used only as proof of number ownership;
   all app identity is the guest record.
2. **Server-side SMS OTP**: `/api/send-otp` (Fast2SMS "quick" route) or the two-step
   `/api/otp/start` → `/api/otp/request` handshake; `/api/verify-otp` checks the hash and
   returns the same guest JWT. Screen-code fallback exists for when texts cannot be sent.

Both paths are gated earlier by `/api/check-guest`, which answers whether a number is on
the list (and the guest's display name) before any credit is spent.

### Token format

Hand-written JWT: `base64url(header).base64url(payload).base64url(HMAC-SHA256)`.

| Role | Claims | TTL | Sent as |
| --- | --- | --- | --- |
| `guest` | `role, phone, name, invitedBy, iat, exp` | **7 days** (`GUEST_TOKEN_TTL`) | `Authorization: Bearer …` |
| `share` | `role, shareId, iat, exp` | link TTL | `Authorization: Bearer …` |
| `admin` | `role:'admin', tid, iat, exp` | **12 hours** (`ADMIN_TOKEN_TTL`) | `x-admin-key: …` (legacy cookie accepted read-only) |
| `account` | `role:'account', phone, email, name, vid, pid, adminTenant, iat, exp` | **30 days** (`ACCOUNT_TOKEN_TTL`; site password 12 h) | httpOnly `__session` |
| `parent` (legacy) | `role, phone, name, iat, exp` | **30 days** | httpOnly `parent_session` (read-only migration) |
| `vendor` / `partner` | `role, vid\|pid, email, iat, exp` | **7 days** | Bearer token; browser uses `__session` |
| `super` | `role:'super', sub, email, iat, exp` | **12 hours** | httpOnly `__session` |

Firebase Hosting forwards only `__session`; every other legacy cookie name is
accepted read-only during migration but is never written by a new sign-in.

Secret: `JWT_SECRET`. If unset, a random secret is generated and persisted to
`.data/jwt-secret` with a loud warning; losing it invalidates every session. There is no
issuer/audience claim, no key id, no rotation and no refresh token.

Admin password: `sha256(password + ':' + JWT_SECRET + ':admin')` compared with
`timingSafeEqual`, stored in `config/security`; first boot falls back to
`ADMIN_PASSWORD` (default `change_me`). Only the legacy `/default` site may fall back to
`ADMIN_PASSWORD`; every paid site is provisioned with its own generated password.
`/api/admin/login` exchanges the password for an admin JWT; `requireAdmin` also accepts
the **raw password** in `x-admin-key`.

The console pages accept more than one credential. `/admin` and `/admin/party` open for
the owner's phone/account session (`parentSession` + `consoleSitesFor`), and
`adminCookieTenant()` also opens the site named by `?site=` when the single
`__session` token carries that site's `adminTenant` scope, so a password sign-in
survives a reload. A signed-out visitor is bounced to
`/host?next=<the console URL>`, keeping the site in `next` so the host lands back where
they asked instead of on the site picker.

Share links: `/api/share` creates `shareLinks/<16-hex>` bound to the creator's phone; the
link is `/?share=<token>`; `/api/share/open` exchanges it for a `share` JWT. Share sessions
are `readOnly` (server sets `req.readOnly = true`), may only re-share, and respect
`depth`/`maxReshares`, expiry, single-link revoke and revoke-all.

### Request guards

`requireGuest` (guest JWT + still on the list) → `req.guest`; `requireViewer` (guest **or**
share) → sets `req.readOnly`; `requireShare` (share only); `requireAdmin` (admin JWT or
password). Guest identity is always re-read from `allowedUsers`, so removing a guest takes
effect immediately even with a live token.

---

## 8. OTP and SMS accounting

Every code costs money, so the flow is deliberately transactional:

* `reserveOtpSend()` runs a store transaction that checks the per-phone cooldown (60 s),
  per-phone daily cap (3), per-IP hourly cap (6), global bucket (`maxSends`, default 100)
  and daily cap (20), then writes a reserved `otpSends` row and the `otpSessions` hash.
* Provider failure refunds the credit (`refundOtpSend`) and increments a per-phone failure
  counter; after `fallbackAfter` failures (host-configurable, 1–5) the guest is offered a
  screen code (`/api/otp/fallback`) which is single-use and logged as such.
* Counters live inside **one** `settings/app` document (`otp.phones`, `otp.ips`, `otp.boost`,
  `otp.failures`, bounded maps) and roll over on the **Asia/Kolkata** day key. Every OTP
  request therefore contends on a single Firestore document.
* Guests can raise a top-up request (`/api/otp/request`, last 40 kept) that the host
  approves/declines in the OTP tab.
* Providers: `fast2sms` (server-side, `FAST2SMS_API_KEY`) or `firebase` (browser SDK);
  login mode can be `both|sms|screen`. In `screen` mode the one-time code is shown on the
  guest gate, host sign-in (`/host`, `/start`) and vendor/partner phone verification; no
  SMS/Firebase call is attempted. `DEV_OTP` (4–8 digits) bypasses sending entirely and
  is printed to the console — **must never be set in production**.
* Transactional email is selected in Super Admin → Email & SMS. Resend, Brevo, SendGrid,
  Mailgun and Postmark use HTTP APIs; Zoho, Microsoft 365, Google Workspace, Amazon SES
  and custom SMTP use `lib/smtp-client.js`. `RESEND_API_KEY` remains the environment
  fallback when no provider is active.

---

## 9. Media pipeline

* **Photos**: a `media` row with `type:'photo'` and either a Drive URL (id parsed by
  `parseDriveId`) or a local `/assets/...` path. The browser builds
  `https://lh3.googleusercontent.com/d/<id>=w<width>` (`driveImageUrl`) with a
  `drive.google.com/thumbnail` fallback — i.e. **images are fetched directly from Google by
  the visitor**, so the Drive file must be link-shared publicly.
* **Drive folders**: `type:'folder'` rows are expanded server-side by
  `lib/drive.js`, which downloads the public `embeddedfolderview` HTML of the folder and
  scrapes file ids/names (5-minute in-process cache). Fragile by nature: any Drive markup
  change breaks galleries, and it only works when the folder is "anyone with the link".
* **Video**: `/api/media/:id` proxies `drive.usercontent.google.com/download` (or
  `drive.google.com/uc`) with Range pass-through so iOS Safari can play it inline. This
  endpoint is **public**: no session, no tenant check.
* **Audio**: `/api/music/:id` does the same for background music, also **public**.
* Limits enforced by `sanitizeConfig`: 30 background slides, 10 music tracks, 20 videos,
  60 photos, 5 folders, 24 custom sections, 12 menu options, 8 preference options; 500
  guests per spreadsheet import; 20 max RSVP head count.
* The repo also ships real photographs of the children under `public/assets/photos/` and a
  coffee-shop-style audio track; `express.static` serves them to anyone.

---

## 10. Front-end feature inventory

### Guest page — `public/index.html` + `public/js/app.js`

* **Gate**: country dial-code picker (`COUNTRIES` in `config.js`), phone entry,
  `/api/check-guest`, then either Firebase phone sign-in, SMS OTP, or screen-code fallback.
  A share token (`?share=…`) opens a read-only session instead.
* **Sections** (each toggled by `config.sections`): hero with background slideshow
  (photos + muted video), event countdown, "journey" story timeline, venue card with map
  link, gift registry (claim/unclaim with remaining counts), clips, photo gallery with a
  lightbox, notes/custom sections, RSVP form.
* **Custom sections**: up to 24, each with `placement` `top|middle|end`.
* **Party mode**: when the event date passes, `partyMode` switches the hero copy and
  decorations (`DEFAULT_CONFIG` + `mergeConfig`).
* **Sharing**: create a link, copy/native-share it, "shared with you" banner, re-share
  within the allowed depth; read-only UI when `readOnly` is true.
* **Demo mode**: `?demo=1` plus `settings.demoEnabled` renders `DEMO_GUEST`,
  `DEMO_GIFTS`, `DEMO_MEDIA` from `config.js` entirely client-side — no auth call.
* **Resilience**: `DEFAULT_CONFIG`/`THEME_DEFAULTS` mean the page still paints if the API
  is unreachable; theme is applied as CSS custom properties (`themeVars`, `themeFont`).
* **Fonts**: 14 Google-Font pairings (`FONT_CHOICES`) plus heading/body weights, scale,
  line-height, letter-spacing and 8 colours (`THEME_DEFAULTS`).

### Host dashboard — `public/admin.html` + `public/js/admin.js`

Login (password → admin JWT in `localStorage`) then ten tabs:
Overview · Guests (add/edit/delete, XLSX/CSV import via `spreadsheet.js`) · RSVPs ·
Gifts · Content (hero, story, notes, section toggles, kid profiles) · Media (photos,
videos, Drive folders, browse a folder) · Ambience (background slides + music) · Fonts &
theme · OTP (budget, limits, top-up requests, send log, provider test) · Settings (demo
toggle, SMS provider, Firebase web config **and service account**, share defaults,
password change, activity log).

Everything is one global site: the dashboard edits `config/main` and the whole experience
changes for every visitor.

### Browser storage keys (global, must be namespaced later)

`birthday_token`, `birthday_guest`, `birthday_share_token`, `birthday_share`, `admin_key`
(`config.js`). Two tenants open in one browser would overwrite each other's session; this
is addressed in `BACKWARD_COMPATIBILITY.md` §6.

---

## 11. API surface (48 API routes)

`GET /health`, `GET /`, static assets, then 48 JSON route registrations covering 49 paths
(`GET /api/music/:id` and `GET /api/media/:id` share one handler). Full request/response
reference in `API_DOCUMENTATION.md`. Grouped:

| Group | Routes |
| --- | --- |
| Guest access | `POST /api/check-guest`, `/api/send-otp`, `/api/otp/start`, `/api/otp/cancel`, `/api/otp/request`, `/api/otp/fallback`, `/api/verify-otp`, `/api/firebase-session` |
| Site data | `GET /api/config` |
| RSVP | `POST /api/rsvp`, `GET /api/rsvp/me` |
| Gifts | `GET /api/gifts`, `POST /api/gifts/claim`, `POST /api/gifts/unclaim` |
| Shares | `POST /api/share`, `GET /api/share`, `DELETE /api/share/mine`, `POST /api/share/open`, `POST /api/share/reshare` |
| Admin | `POST /api/admin/login`, `GET`/`POST /api/admin/config`, `POST /api/admin/drive/folder`, guests CRUD + `POST /api/admin/guests/import`, shares CRUD + `POST /api/admin/shares/settings`, `POST /api/admin/shares/revoke-all`, `GET /api/admin/rsvps`, gifts CRUD, media CRUD, `POST /api/admin/password`, `GET`/`POST /api/admin/settings`, `GET`/`POST /api/admin/otp`, `POST /api/admin/otp/requests/:id`, `POST /api/admin/firebase-test`, `GET /api/admin/logs`, `GET /api/admin/overview` |
| Binary proxies | `GET /api/media/:id`, `GET /api/music/:id` (public, no session) |

Error shape is always `{ok:false, error:"human message", details?}`; success is
`{ok:true, …}`.

---

## 12. Verified baseline (Phase 0)

Performed on 2026-11-14, locally only, with no production contact:

1. `node --check` on `server.js`, `lib/*.js`, `scripts/*.js` → clean.
2. Copied `.data/store.json` to a scratch file with the stored service account stripped,
   booted the server on port 4123 with `LOCAL_STORE_FILE` pointing at the copy →
   `[store] FIREBASE_SERVICE_ACCOUNT not set -> using local JSON store`.
3. `GET /health` → `200 {"ok":true,"store":"local","uptimeSeconds":3,...}`.
4. `GET /api/config` → `200`, hero title present, 3 media items, 3 kid profiles.
5. `GET /` → `200`, 75,864 bytes.
6. Stopped the process. No Firestore, Drive, SMS, DNS or Firebase Hosting call was made;
   no repository file changed apart from the new `docs/` folder.

This confirms the monolith is runnable and observable as documented. It is **not** a
production smoke test — `scripts/smoke.js` is the tool for that, and it needs a running
server plus credentials.

---

## 13. Constraints of the current design (why this is not "just add tenants")

1. **Every record is global.** `config/main`, `settings/app`, one guest namespace. A tenant
   key must be added to nearly every read and write, and to every doc id whose current id is
   a phone number.
2. **Phone number = document id.** In a SaaS the same person can be a guest at several
   celebrations; ids must become `(tenantId, phone)` composites or random ids.
3. **The site is one opaque config blob.** There is no section registry, schema version or
   page model, so themes/packages/drag-and-drop layouts cannot be expressed without a
   renderer contract.
4. **No tenant resolution.** No middleware, host mapping, slug routing, cache keying or
   per-tenant theming at request time.
5. **No accounts or roles.** One shared admin password; no user table, no ownership checks,
   no team members, no vendors, no partners, no super-admin.
6. **No commercial layer.** No packages, pricing, orders, payments, invoices,
   subscriptions, entitlements, renewals, refunds or GST handling.
7. **Media is public by construction.** Drive must be link-shared; `/api/media/:id` and
   `/api/music/:id` accept any file id from anyone. Private galleries need a different
   model (`SECURITY_REVIEW` S-04).
8. **The store adapter cannot query.** `list()/get()/set()/update()/delete()/transaction()`
   only — no `where`, `orderBy`, `limit` or pagination. Tenant dashboards will need it.
9. **Process-local state.** IP rate limits, Drive cache and Firebase app cache live in
   memory; OTP counters live in one document. Horizontally scaled instances weaken limits
   and serialise OTP.
10. **No migration/versioning tools.** No git repository is initialised, no schema version
    field, no data migration scripts, and no rollback procedure beyond redeploying a
    container.
11. **Front-end is three monoliths.** `app.js` (3,009 lines) and `admin.js` (3,731 lines)
    each own a page; a shared renderer/admin shell has to be extracted, not wrapped.
12. **Deployment path is ambiguous** (next section). Phase 1 must pin it before any
    infrastructure change.

---

## 14. Deployment-path discrepancy (needs a decision)

* `firebase.json` rewrites `/api/**` and `/health` to **Cloud Run** service
  `birthday-invite` in `asia-south1`, and `DEPLOY.md`/`Dockerfile` support that.
* The programme brief states the live site runs on **CasaOS behind a Cloudflare Tunnel**,
  which is not represented anywhere in the repository.

Both are plausible, and the difference matters for `TRUST_PROXY`, IP-based rate limiting,
cookies/TLS, custom-domain support and rollback. **Action (Phase 1, no code change now):**
record the real production path, including how TLS and the origin are provided, and make
`ALLOWED_ORIGIN`, `TRUST_PROXY` and the health probe match it. See `DEPLOYMENT.md` §7.

