# API documentation

Describes the API **as it exists today** (v1, single tenant) and the tenant-scoped shape
planned for v2. For the multi-tenant design see `MULTITENANT_ARCHITECTURE.md`; for the
storage layer see `DATABASE_DESIGN.md`.

**Base URL:** the origin that serves the pages (`API_BASE = ''` in `public/js/config.js`, so
every call is same-origin). Locally that is `http://localhost:4000` (`PORT`, default 4000).

---

## 1. Conventions

| Topic | v1 behaviour |
| --- | --- |
| Format | JSON in, JSON out. `express.json({limit:'256kb'})` — no multipart on this API. |
| Guest auth | `Authorization: Bearer <jwt>` (`role:'guest'`) — 7-day HS256 token |
| Share auth | `Authorization: Bearer <jwt>` (`role:'share'`, carries `shareId`) — lifetime = link TTL |
| Admin auth | `x-admin-key: <jwt>` (`role:'admin'`, 12 hours) — the raw password is also accepted today and is removed in P1 |
| Success | `{ "ok": true, ... }` |
| Failure | `{ "ok": false, "error": "human message", "details": { ... } }` |
| Unknown route | `404 { ok:false, error:"Unknown API route: …" }` |
| Unexpected error | `500` with a generic message; the stack is logged, never returned |
| Rate limits | In-memory per IP, per scope (§3), reset on restart (S-10) |
| CORS | Wide open when `ALLOWED_ORIGIN` is unset (S-14) |
| Caching | `/api/config` is `no-store`; static assets 1 h in production |
| Idempotency | Only OTP top-up requests are de-duplicated; nothing else |

**Browser storage the API contract depends on:** `birthday_token`, `birthday_guest`,
`birthday_share_token`, `birthday_share` (localStorage) and `admin_key` (sessionStorage).

---

## 2. Authorisation matrix

| Middleware | Accepts | Sets | Used by |
| --- | --- | --- | --- |
| *(public)* | — | — | `/health`, `/api/config`, `/api/check-guest`, `/api/send-otp`, `/api/otp/start`, `/api/otp/cancel`, `/api/otp/request`, `/api/verify-otp`, `/api/otp/fallback`, `/api/firebase-session`, `/api/share/open`, `/api/admin/login`, `/api/account/session`, the media proxy |
| `requireGuest` | `guest` only (a share token gets 403 with an explanation) | `req.guest` | `/api/rsvp`, `/api/gifts/claim`, `/api/gifts/unclaim`, `POST`/`GET /api/share`, `DELETE /api/share/mine` |
| `requireViewer` | `guest` **or** `share` | `req.guest`, `req.readOnly`, `req.share` | `/api/rsvp/me`, `/api/gifts` |
| `requireShare` | `share` only, re-reads the link on every call | `req.shareDoc`, `req.guest` | `/api/share/reshare` |
| `requireAdmin` | `admin` token, the raw admin password, or the **owning parent session** | `req.parentSession` | every other `/api/admin/*` (Party HQ at `/admin/party`) |
| `requireParent` | the single `__session` account token with a phone (legacy `parent_session` still accepted) | `req.parentSession` | `/api/start/draft*`, `/api/start/checkout`, `/api/start/logout` |
| `requireTenantOwnership` | admin token/password, the owning parent/account session, or an approved partner delegation | `req.parentSession` / `req.partnerDelegation` | `/api/dashboard/*`, `/api/dashboard/upload` |

Guest-facing error copy is part of the product. Keep these messages when refactoring:
`"Your session expired. Please verify your phone number again."` (401),
`"This number is no longer on the guest list."` (403),
`"Shared invitations are view-only - ask the hosts to add your own number so you can reply for yourself."` (403),
`SWEET_NOT_FOUND` (404, `details.notFound = true`).

---

## 3. Public endpoints

### `GET /health`
Returns `{ok, store: "firestore"|"local"|"uninitialised", uptimeSeconds, time}`.
Trimmed to `{ok:true}` in P1 (S-20).

### `GET /api/config`
The guest page's bootstrap payload, built by `guestConfigView()`: theme and fonts, hero copy,
kids, sections, gifts summary, media, share settings, RSVP field config, `devMode`,
`partyMode`, SMS budget state and (when Firebase is configured) the Firebase web config.
`devMode`/`partyMode` are removed from this payload in P1.

### `POST /api/check-guest`
`{phone}` → `{ok, phone, guestPhone, name, invitedBy, kids[]}`.
Rate limit: none today (fixed in P1). Returns `404 SWEET_NOT_FOUND` when the number is not on
the list; any number mapped to the invite resolves to the primary guest (`guestPhones`).
**P1 removes `name`/`kids`** and returns only `{ok, phone, found:true}` (S-02).

### `POST /api/send-otp`
`{phone}` → `{ok, phone, guestPhone, name, sendId, delivered:'sms'|'dev', expiresIn:600,
resendIn, budget}`. Refuses with `409` when the site is in Firebase mode
(“use the Firebase sign-in button”), `403` in screen-only mode, `429` when the per-IP or
per-phone budget is exhausted, or when the daily SMS budget is spent (`details.budget`).
15 sends/hour/IP. The code is hashed, TTL 10 minutes, 5 attempts.

### `POST /api/otp/request`
`{phone, message?}` → `{ok, duplicate, message}`. Adds a dashboard-visible top-up request;
10/hour/IP; de-duplicated per phone.

### `POST /api/verify-otp`
`{phone, code}` → `{ok, token, expiresIn, guest:{phone,name,invitedBy,kids,defaults}}`.
40 attempts/15 min/IP. A wrong code returns `401` with the attempts left in the message,
`423` once the 5 attempts are spent, `410` when the code expired.

### `POST /api/otp/start`, `POST /api/otp/cancel`
The Firebase path, where the **browser** sends the SMS. `start {phone}` spends the credit and
returns `{ok, phone, guestPhone, name, sendId, expiresIn:900, budget}`. The reservation is
keyed by `sendId` so one send is never counted twice. `cancel {phone, sendId, failed?,
reason?}` refunds the credit when the browser never triggered the text, logs a failed send
(`auth/…` reason included) and returns `{ok, fallback}`. Both are rate-limited per IP and
refuse phones that are not on the guest list.

### `POST /api/otp/fallback`
The “the text will not arrive” path: `{phone}` → a one-time code rendered on the guest's own
screen, only after the server has seen this number's texts fail and only while the login mode
allows it (`400/403` with `details.fallback` otherwise). The code is stored as a normal
`otpSessions` row with `mode:'screen'`, so `/api/verify-otp` burns it on first use. When the
host selects **Code on screen only** (`otp.login:'screen'`), the code is issued immediately and
no SMS/Firebase call is attempted. The same mode also makes `POST /api/start/otp/send` and
`POST /api/onboarding/send-otp` return `{screen:true, code, sent:false}` for host and business
sign-in, so the code can be shown on the page without an SMS provider.

### `POST /api/firebase-session`
`{idToken}` → the same payload as `/api/verify-otp`, after Firebase verifies the phone. No App
Check today (S-18). Admins can test the configuration with `POST /api/admin/firebase-test`.

### `GET /api/music/:id`, `GET /api/media/:id`
Drive-backed streaming proxy with `Range` pass-through, `Content-Type` normalisation and an
optional 302 bounce to `MEDIA_BASE_URL` so Hosting's 60-second limit is not hit. `id` must
match `/^[\w-]{10,}$/`. Unsigned and unauthenticated today; signed from P8 (S-07).

---

## 4. Guest endpoints (`requireGuest`)

### `POST /api/rsvp`
Body (validated by `normalizeRsvp` against `config.rsvp`): `{attending, guests, veg, nonVeg,
nonVegPreference, menuChoices, note}`. `guests` is clamped to the invite's allowance, `note`
to `rsvp.noteMax` (≤1000), unknown keys dropped. → `{ok, rsvp}` where `rsvp` carries
`phone`, `name`, `invitedBy`, `updatedAt`. A share token is refused with `403`.

### `GET /api/rsvp/me` (`requireViewer`)
→ `{ok, rsvp|null, guest:{phone,name,invitedBy,kids,defaults}, readOnly, share|null}`.
`readOnly:true` tells the UI to hide the form and show the holder's name.

---

## 5. Gifts and sharing

### `GET /api/gifts` (`requireViewer`)
→ `{ok, gifts:[{id,name,emoji,desc,forKids,shared,totalWanted,claimed,remaining,myQty}],
guest:{phone,name,invitedBy,kids}, readOnly}`. Only gifts for the invitee's kids (plus
site-wide “shared” gifts) are listed; a share session always sees `myQty:0`.

### `POST /api/gifts/claim` · `POST /api/gifts/unclaim` (`requireGuest`)
`{giftId, qty?}` (qty clamped 1–10) → `{ok, gift, myQty}`; unclaim `{giftId}` → the same shape
with `released`. Both run in a store transaction, so `totalWanted` cannot be over-claimed by
two guests at once.

### `POST /api/share` (`requireGuest`)
Mints the guest's link, retiring the previous tree (`revokeInviteShares(phone,'rotated')`).
→ `{ok, settings, share, links[], active, totalViews, hops}` (the payload below).
`403` when sharing is disabled.

### `GET /api/share` (`requireGuest`)
The same payload with no side effects: `share` is the guest's live root link (or `null`),
`links` includes re-shares, `active` counts live links, `hops` is the deepest level reached.
Each link view is `{token, url, phone, name, depth, parentId, maxReshares, canReshare,
views, createdAt, lastViewAt, expiresAt, revokedAt, status}` (`maxReshares` comes from the
site's share settings, not the link).

### `DELETE /api/share/mine` (`requireGuest`)
Revokes every live link of the invitation → `{ok, revoked: <count>}`.

### `POST /api/share/open`
`{token}` → `{ok, token: sessionToken, expiresIn: ttlDays*86400, readOnly:true, guest:{phone,
name, invitedBy, kids}, share:{token, depth, maxReshares, canReshare, views, expiresAt}}`.
120/hour/IP. `404/410` when the link was revoked, expired or unknown, all with
`details.share = true`. Increments `views` and `lastViewAt` inside a transaction.

### `POST /api/share/reshare` (`requireShare`)
→ `{ok, shared, settings}` for the child link; `429 details.shareLimit` when the hop limit is
reached, `403` when sharing is off. A child link dies with its parent.

---

## 6. Admin endpoints (`requireAdmin`, header `x-admin-key`)

### Session and configuration
| Endpoint | Body | Returns |
| --- | --- | --- |
| `POST /api/admin/login` | `{password}` | `{ok, key, expiresIn, store}` — the admin JWT; 12 attempts / 10 min / IP |
| `POST /api/admin/password` | `{newPassword}` (or `password`) | `{ok, message}` — min 6 chars, no current-password check today (S-17) |
| `GET /api/admin/config` | — | the editable config (never the security doc) |
| `POST /api/admin/config` | partial config | merged, sanitised config |
| `GET /api/admin/overview` | — | counters for the dashboard home |
| `GET/POST /api/admin/settings` | settings patch | OTP/SMS/login settings, secrets masked |
| `GET /api/admin/logs` | — | the newest 100 event rows (the buffer holds 300) |

### Guests
| Endpoint | Body | Notes |
| --- | --- | --- |
| `GET /api/admin/guests` | — | every guest with RSVP/claim counts |
| `POST /api/admin/guests` | `{name, phone, countryCode?, phones?[], invitedBy?, seats?, veg?, nonVeg?}` | `201` created / `200` updated; `phones[]` are extra numbers that resolve to the same invite. New extra numbers return `403` when the plan has `multipleGuestPhones:false`; already-saved extras may stay on an edit. |
| `POST /api/admin/guests/import` | `{rows[]}` | bulk import, de-duplicates by phone; rows that add an extra number under a one-number plan are skipped with that reason |
| `DELETE /api/admin/guests/:phone` | — | removes the guest, RSVP, claims and links |

### Gifts, media and RSVPs
| Endpoint | Body | Notes |
| --- | --- | --- |
| `GET /api/admin/rsvps` | — | full RSVP list for the export sheet |
| `GET/POST /api/admin/gifts` | `{id?, name, emoji?, desc?, forKids[], totalWanted}` | `{ok, gifts[], summary}` / add or update; `201` for new |
| `DELETE /api/admin/gifts/:id` | — | removes the gift and its claims |
| `GET/POST /api/admin/media` | `{id?, kidId, type:'photo'\|'video'\|'folder', url, caption?, order?}` | list/add; `201` for new, `200` for an edit |
| `DELETE /api/admin/media/:id` | — | removes the row (the Drive file is untouched) |
| `POST /api/admin/drive/folder` | `{folderId}` or `{url}`, `refresh?` | previews a Drive folder before saving; `502` with the upstream message (S-24) |

### Sharing
| Endpoint | Body | Notes |
| --- | --- | --- |
| `GET /api/admin/shares` | — | every live/revoked link with depth and views |
| `POST /api/admin/shares/settings` | `{enabled,maxReshares,ttlDays}` | bounds enforced |
| `DELETE /api/admin/shares/:token` | — | revokes one link and its children |
| `POST /api/admin/shares/revoke-all` | — | revokes every live link |

### OTP operations
| Endpoint | Body | Notes |
| --- | --- | --- |
| `GET /api/admin/otp` | — | login mode, budgets, pending top-up requests |
| `POST /api/admin/otp` | settings patch | switch provider/mode, reset the budget |
| `POST /api/admin/otp/requests/:id` | `{action:'approve'\|'dismiss', extra?}` | grants an extra code/bucket top-up, or dismisses |
| `POST /api/admin/firebase-test` | — | verifies Firebase credentials, returns the project |

---

## 6b. Parent photo uploads (Task 15)

The dashboard uploader sends **one raw file per request** (no multipart): `x-file-name`
holds the original name, the real `Content-Type` decides the kind, and the body is the
bytes (12 MB limit). Both routes need `requireTenantOwnership` (the tenant owner's
parent phone session, admin token or partner delegation) and the draft's `x-tenant`.

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/dashboard/upload` | `201 {ok, file, quota:{used,limit}, message}`. `file` is `onboarding.uploadView()`: `{id, name, kind:'photo'\|'video', size, at, url, driveId?, storage}`. |
| `DELETE` | `/api/dashboard/upload/:id` | `{ok, removed, quota:{used,limit}, message}`; the stored file is deleted too, then the plan quota is recomputed. `404` when the row is not on this tenant. |

Storage is decided per request by `lib/platform-drive.js`:

| Situation | `file.storage` | `file.url` |
| --- | --- | --- |
| `PLATFORM_DRIVE_SA_JSON` + `PLATFORM_DRIVE_ROOT_FOLDER_ID` set | `platform-drive` | `https://drive.google.com/uc?id=<driveId>` — `Tenant_<slug>/` under the root folder, shared as anyone-with-the-link |
| Not configured (or `PLATFORM_DRIVE_MOCK=1` in tests) | `local` | `/uploads/<slug>/<id>.<ext>` (guarded, so a draft's photos stay private) |
| Drive call fails | — | `502` with *Photo storage is not available right now…*; nothing is written |

The tenant's `media.uploads[]` row keeps `driveId` and `storage`, `media.storage` mirrors
the last upload, and `GET /api/config` exposes both as `media[].driveId`/`media[].storage`,
so pages can build the `lh3.googleusercontent.com/d/<id>=w<width>` thumbnail.

---

## 7. Error catalogue worth knowing

| Status | When | `details` |
| --- | --- | --- |
| 400 | invalid phone, malformed share token, invalid RSVP field | field hints |
| 401 | missing/expired token, revoked share session | `{share:true}` for share flows |
| 403 | guest deleted, share disabled, share trying to write | — |
| 404 | number not on the list, unknown gift/guest/share | `{notFound:true}` / `{share:true}` |
| 409 | OTP requested while the site is in Firebase mode | — |
| 410 | share expired or guest removed | `{share:true}` |
| 429 | IP/phone/budget limits, reshare hop limit | `{budget}` / `{shareLimit:true}` |
| 500 | anything unexpected | — (generic message only) |

---

## 8. What changes in v2

1. **Every tenant-scoped route sits under `/api/sites/:siteId/…`**; `siteId` must match the
   token's `siteId` claim, otherwise `403 TENANT_MISMATCH` plus an audit entry.
2. **Auth headers do not change** — still Bearer; the token simply carries `siteId` and
   `tokenVersion`.
3. **New platform routes** `/api/platform/…` for staff, kept apart from tenant admin.
4. **New lifecycle routes**: `POST /api/sites/:siteId/publish`, `/export`, `/delete`,
   `/transfer`, and `/archive` for expired reads.
5. **Commerce**: `POST /api/quotes`, `POST /api/orders`, `POST /api/payments/webhook`
   (signature-verified, raw body), `GET /api/orders/:id`.
6. **Entitlements**: write endpoints return `402` with `{code:'LIMIT_REACHED', limit, used}`
   when a plan cap is hit.
7. **Errors gain `code`** (`LIMIT_REACHED`, `TENANT_MISMATCH`, `SITE_EXPIRED`,
   `SHARE_REVOKED`) while `ok`, `error` and `details` keep their shapes.
8. **Rate limits move to durable counters** keyed by `(scope, subject)`; the `429` contract
   and a `Retry-After` header stay the same.

v1 endpoints stay mounted as an adapter for the reference tenant until P4; see
`BACKWARD_COMPATIBILITY.md` §4 for the sunset table.

---

## 9. Cookbook

```bash
# guest sign-in (dev only - DEV_OTP must never be set in production)
curl -s localhost:4000/api/send-otp -H 'content-type: application/json' \
  -d '{"phone":"+9198XXXXXXXX"}'
TOKEN=$(curl -s localhost:4000/api/verify-otp -H 'content-type: application/json' \
  -d '{"phone":"+9198XXXXXXXX","code":"123456"}' | jq -r .token)

curl -s localhost:4000/api/gifts -H "authorization: Bearer $TOKEN"
curl -s -X POST localhost:4000/api/gifts/claim -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"giftId":"g1","count":1}'

# admin
KEY=$(curl -s localhost:4000/api/admin/login -H 'content-type: application/json' \
  -d '{"password":"…"}' | jq -r .key)
curl -s localhost:4000/api/admin/overview -H "x-admin-key: $KEY"
```

Every name, phone and id in this document is a placeholder. Never commit a real guest list,
OTP, share token or admin password to a document, an issue or a screenshot.

---

## 10. Partner portal (Task 6)

Partners are party organisers, restaurants, venues and referral agents. They
refer parents with a `?ref=CODE` link, earn commission when the subscription is
paid, and may create a site on a parent's behalf only after the parent approves
a consent code. Partner routes are platform-scoped (they never resolve a tenant).

### Public

| Method | Path | Body / notes |
| --- | --- | --- |
| `GET` | `/api/partner/business-types` | Dropdown values for the signup form. |
| `GET` | `/api/partner/config` | Commission percentage, fixed amounts, hold days, payout minimum, attribution window. |
| `POST` | `/api/partner/apply` | `businessName`, `contactName`, `email`, `phone`, `businessType`, `address`, `city`, `panNumber`, optional `gstNumber`/`website`, `agreeToTerms:true`, **`phoneTicket`** (Task 14B: from `POST /api/onboarding/verify-otp`; without it → `400`). Returns `{application:{id,status}, emailStatus}`. Duplicate email/phone → `409`. |
| `POST` | `/api/referrals/track` | `{code}` → `{tracked, clickId}`. Unknown/suspended codes return `tracked:false` (no account enumeration). |
| `GET` | `/api/consent/:token` | Parent's approval summary (partner, child, plan, status, expiry). |
| `POST` | `/api/consent/:token/approve` | Parent approves the magic link. |
| `POST` | `/api/consent/:token/decline` | Parent declines. |

### Phone verification (Task 14B/14D)

Platform-scoped; never resolves a tenant. Codes are hashed in `applicationOtps`,
one send per minute per number+journey (8/day), 5 wrong attempts, 10-minute
expiry. `DEV_OTP` short-circuits SMS delivery.

| Method | Path | Body / notes |
| --- | --- | --- |
| `POST` | `/api/onboarding/send-otp` | `{phone,journey:'vendor'\|'partner'}` → `{sent,dev,screen,code?,expiresIn,message}`. In `screen` login mode `sent:false, screen:true` and the one-time code is returned for display; no SMS/Firebase call is made. |
| `POST` | `/api/onboarding/verify-otp` | `{phone,code,journey}` → `{verified:true,ticket,expiresIn}`. The ticket is an HMAC-signed one-hour proof bound to that number and journey. |

### Shared identity (Task 16)

One phone/email is one person on the platform, whichever service they signed in
through. Firebase Hosting forwards only the **`__session`** cookie to Cloud Run,
so every sign-in endpoint writes that one httpOnly cookie (30 days,
`{role:'account', phone, email, name, vid, pid, adminTenant}`):

| Sign-in | Endpoint | Identity written |
| --- | --- | --- |
| Parent (OTP) | `POST /api/start/otp/verify` | `phone`, `name` (+ `email` once the wizard saves it) |
| Vendor | `POST /api/vendor/auth/login`, `/api/vendor/auth/phone` | `phone`, `email`, `vid` |
| Partner | `POST /api/partner/auth/login`, `/api/partner/auth/phone` | `phone`, `email`, `pid` |
| Site password | `POST /api/admin/login` | `adminTenant` (that site only) |
| Super Admin | `POST /api/super/auth/login` | `role:'super'` |

Sign-ins that share a phone **or** email merge (a vendor sign-in keeps an earlier
partner id); a different person replaces the cookie. Every guard reads
`__session` directly:

- `parent_session` guards (and therefore `/api/start/*`, `/admin`,
  `/api/dashboard/*`) read the account token's phone
- `requireVendor()` resolves the vendor by `vid`, else phone/email
- `requirePartner()` resolves the partner by `pid`, else phone/email
- Party HQ accepts `adminTenant` for the named site, or the owning parent session
- `x-admin-key` remains available for CLI/API clients

The legacy names (`parent_session`, `account_session`, `vendor_session`,
`partner_session`, `tenant_session*`) are accepted read-only so existing browsers
finish their session, but no endpoint writes them any more.

`GET /api/account/session` → `{ok, signedIn, name, phoneLast4, email, site,
areas:[{id:'admin'|'vendor'|'partner', label, url}]}`. `areas` is exactly the
list of consoles this sign-in can open.

Signing out (`/api/start/logout`, `/api/vendor/auth/logout`,
`/api/partner/auth/logout`, `/api/admin/logout`, `/api/super/auth/logout`) clears
the one cookie, so one *Sign out* ends the identity on every surface.

### One website per number

`POST /api/start/draft`, `POST /api/start/checkout`, `POST
/api/checkout/create-order` and `POST /api/partner/checkout/create-order` refuse a
second site for a number that already owns one:

```json
{ "ok": false, "error": "This number already has a website. Open your admin panel to edit it - one number can own one site.",
  "details": { "code": "SITE_LIMIT", "phone": "+919876543210", "adminUrl": "/admin" } }
```

`409`. The rule is checked before a coupon is reserved or a gateway order exists,
so a refused attempt leaves no payment row behind.

### Partner session

`POST /api/partner/auth/login` `{email,password}` writes the httpOnly
`__session` identity cookie and returns `{token, partner}` for API clients. The
login matches `loginEmail` (falling back to `email`) and accepts `approved` or
`active` accounts. `POST /api/partner/auth/phone` `{phone, code}` (or
`{phone, ticket}`) verifies the OTP and mints the same cookie, so the dashboard
does not care which method was used.
Then:

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/partner/auth/logout` | Clears the cookie. |
| `POST` | `/api/partner/auth/phone` | `{phone,code,journey}` or `{phone,ticket}`. `404` when no partner uses that number, `403` when the account is not active. |
| `POST` | `/api/partner/auth/password` | `{currentPassword,newPassword}`. |
| `GET` | `/api/partner/me` | Partner profile + `stats` (referrals, conversions, conversion rate, lifetime/available earnings, managed sites). |
| `PUT` | `/api/partner/profile` | Business fields; optional `payoutAccount` `{method:'upi',upiId,accountName}` or `{method:'bank',accountNumber,ifsc,accountName}` (encrypted at rest). |
| `GET` | `/api/partner/referral-link` | `{code,url,whatsappText}` built from the request host. |
| `GET` | `/api/partner/referrals?status=` | Partner's referral rows only. |
| `GET` | `/api/partner/earnings` | Commission ledger, payout history, `minimumPayout`, `holdDays`. |
| `POST` | `/api/partner/payout/request` | `{amount?,note?}`. Available = pending commission past `holdUntil`; minimum ₹1,000; one in-flight request at a time. |
| `GET` | `/api/partner/delegated-tenants` | Managed sites (parent consent + 90-day expiry). |
| `DELETE` | `/api/partner/delegated-tenants/:tenantId` | Partner removes their own access. |
| `POST` | `/api/partner/consent/request` | `{parentName,parentPhone,parentEmail?,childName,partyDate?,planId}` → `{consent, consentUrl, delivery, devCode?}`. |
| `GET` | `/api/partner/consents` | All consent requests for this partner. |
| `GET` | `/api/partner/consent/status/:token` | Poll for the parent's approval. |
| `POST` | `/api/partner/consent/verify` | `{token,code}` verifies the parent's 6-digit code (5 attempts, 30-minute expiry). |
| `POST` | `/api/partner/checkout/create-order` | `{token,parentEmail}`. Requires a verified/approved consent; returns the same Cashfree order shape as the public checkout, with `delegation` stored on the payment. |

### Super admin

All routes require `x-admin-key` (or `x-super-admin-key`) / an admin session.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/super/partner-applications?status=` | Applications + per-status counts; each row carries `phoneVerified`. |
| `GET` | `/api/super/partner-applications/:id` | One application. |
| `POST` | `/api/super/partner-applications/:id/approve` | `{commissionType?,commissionValue?,referralCode?,password?,notes?}`. Creates the partner and sends the welcome email; a supplied `referralCode` is validated (6-12 `A-Z 0-9 -`, not reserved) and checked for uniqueness, otherwise a unique code is generated. Returns `temporaryPassword` when generated. |
| `POST` | `/api/super/partner-applications/:id/reject` | `{reason}`. |
| `POST` | `/api/super/partner-applications/:id/request-info` | `{notes}`. |
| `GET` | `/api/super/partners` | All partner accounts, including `commissionGroup`. |
| `PUT` | `/api/super/partners/:id/commission` | `{commissionType,commissionValue,commissionGroup}`. Applies one partner's override. |
| `POST` | `/api/super/partners/commission/bulk` | `{partnerIds[],commissionType,commissionValue,commissionGroup}`. Applies the same terms to a selected group of partners. |
| `GET` | `/api/super/partners/referral-code?code=` | Task 14C: with no query generates a secure 5-4 code (e.g. `M4G1C-X9F2`); with `?code=` validates and reports `{available,message}`. `400` for malformed/reserved codes. |
| `POST` | `/api/super/partners` | Task 14C: creates an approved partner without an application — `businessName`, `contactName`, `email`, `phone`, optional `businessType`/`city`/`address`/`panNumber`/`gstNumber`/`website`, optional `referralCode`, `commissionType`, `commissionValue`, `commissionGroup`, `password`. Returns `{partner, temporaryPassword?}`. |
| `POST` | `/api/super/partners/:id/status` | `{status:'approved'|'suspended'}`. |
| `GET` | `/api/super/partner-payouts?status=` | Finance queue. |
| `POST` | `/api/super/partner-payouts/:id/paid` | Marks the payout paid and its commissions `settled`. |
| `POST` | `/api/super/partner-payouts/:id/reject` | Releases the commissions back to `pending`. |

### Parent-side

| Method | Path | Notes |
| --- | --- | --- |
| `GET/PUT/DELETE` | `/api/dashboard/media` | Parent gallery. `PUT` accepts `{photoFolder,videoFolder,introVideo?,test?}` (`driveFolder` remains a photo-folder alias); `?test=true` previews both folders without saving. Returns `media.photoFolderId`, `media.videoFolderId`, counts and thumbnails. |
| `POST` | `/api/dashboard/guests` | `{name,phone,countryCode,status?,phones?}`. A 10-digit local number with no code is treated as India (`+91`); any other country keeps the supplied code. |
| `POST` | `/api/dashboard/plan-request` | `{requestType:'change'|'extend',planId,periods?,note?}`. Creates a `supportTickets` row with `source:'plan-request'` and `planRequest` metadata for Super Admin follow-up. |
| `GET` | `/api/dashboard/partners` | Who can manage this tenant (tenant owner auth). |
| `DELETE` | `/api/dashboard/partners/:partnerId` | Revoke one partner immediately. |
| `GET` | `/api/dashboard/marketplace?purpose&state&pincode` | Gift-shop tab: host event summary, approved vendor catalogue, featured products and a `storefrontUrl` with host delivery preselected. `purpose=return-gift` limits the host shop to return-gift-enabled products. `state`/`pincode` filter the catalogue with the same rules as the public shop; `host.state`, `host.pincode`, `wishlistProductIds` and `filters.inferred` (host venue location) are returned. |
| `POST` | `/api/dashboard/marketplace/gifts` | `{productId,totalWanted?,forKids?,emoji?}` adds a published product to the invitation wishlist (updates the existing row when that product is already listed). Copies name, vendor, sale price and image; the public invitation keeps the *buy this gift* link. |

---

## 10b. Vendor portal (Task 14A/14B/14D)

Platform-scoped (`/api/vendor/*` never resolves a tenant, and a browser
`Referer` from `/vendor/*` cannot be mistaken for a tenant slug).

| Method | Path | Body / notes |
| --- | --- | --- |
| `GET` | `/vendor`, `/vendor/login`, `/vendor/dashboard` | The portal page (sign-in when there is no session). `/vendor/signup` redirects to `/vendor/start`. |
| `GET` | `/vendor/start` | The vendor-store onboarding wizard (its own page; `/start` is the birthday-site wizard and `/partner/start` the partner programme). `?journey=vendor` on `/start` redirects here. |
| `POST` | `/api/vendor/apply` | Task 5 application fields **+ `phoneTicket`** from `POST /api/onboarding/verify-otp`. Missing/invalid ticket → `400`; the stored row records `phoneVerified: true`. |
| `POST` | `/api/vendor/auth/login` | `{email,password}`. Matches `loginEmail` (falling back to `email`), accepts `active`/`approved`, writes the shared `__session` identity (`vid`) and backfills `loginEmail` once. |
| `POST` | `/api/vendor/auth/phone` | `{phone,code}` (send it with `POST /api/onboarding/send-otp`, `journey:'vendor'`) or `{phone,ticket}`. Writes the same `__session` cookie; `404` when no vendor uses that number. |
| `POST` | `/api/vendor/auth/logout` | Clears the cookie. |
| `GET` | `/api/vendor/me` | Vendor profile + stats (products, orders, earnings). |
| `GET` | `/api/vendor/products?status&stock&q&sort` | Product workspace. `stock=low|out`, `sort=updated|name|price_asc|price_desc|stock|best_selling`. Returns counts for the full catalogue (not just the filtered page), `stats` and the category list. |
| `POST` | `/api/vendor/products/:id/duplicate` | Creates a draft copy with a unique `-COPY` SKU, stock `0` and no sales history. |
| `GET/PUT/DELETE` | `/api/vendor/products/:id` | Product detail / save / archive. Products accept `lowStockThreshold`, `tags[]`, `hsnCode`, `deliveryZones[]`, `weightGrams`, `sellAllIndia`, `sellStates[]`, `sellPincodes[]` and `returnGift:{enabled,unitPrice,minQty,bundleQty,bundlePrice,note}`. A return-gift bundle needs `bundleQty >= 2` and a `bundlePrice`; the server never stores a bundle with only one of the two. |
| `POST` | `/api/vendor/products/:id/suspend` / `.../resume` | Temporarily hides a live product from the gift shop (`status: 'suspended'`) or makes it live again. Suspending needs `published`; resuming needs `suspended`. Both keep the existing approval, so no new moderation round is required. |
| `POST` | `/api/vendor/images` | Raw `image/*` body (JPG/PNG/WebP, max 2 MB). The Super Admin product-photo destination decides whether the bytes go to local disk, Google Drive, FTP/FTPS or a remote HTTPS upload endpoint. Returns `{image:{id,url,provider}}`. |
| `GET` | `/api/marketplace/products?q&category&vendorId&product&purpose&state&pincode&sort&page&limit` | Public catalogue. `purpose=return-gift` limits results to products with `returnGift.enabled`; `state` and `pincode` apply `sellStates`/`sellPincodes` (a 6-digit PIN is exact, `560*` is a prefix; no location shows everything). Response includes `states` and `filters:{purpose,state,pincode}`. |
| `GET` | `/api/marketplace/vendors/:id?state&pincode` | One active vendor and its published products, filtered by the same regional rules. |
| `GET` | `/api/marketplace/images/:id` | Public image endpoint. Remote providers return a `302` to the stored HTTPS URL; local files are streamed from the configured local directory. |
| `GET` | `/api/marketplace/shipping/quote?subtotal&pincode&country&weightGrams&deliveryType` | Public checkout quote from the Super Admin shipping configuration. Returns fee, provider, source (`flat`, `free`, `live`, `fallback`), ETA and any fallback reason. |

### Delivery targets

Marketplace checkout accepts `deliveryType:'invitee'` (default) or `'host'`.
Both use a validated postal address; the order stores `deliveryType`,
`deliveryTypeLabel`, the selected `shippingProvider`/`shippingProviderName`,
`shippingMode`, `shippingEta` and the quote source. Vendor and Super Admin order
views expose these fields so fulfilment can distinguish an invitee delivery from
a delivery to the birthday host's premises.


Approval (`POST /api/super/vendors/applications/:id/approve`) writes
`loginEmail`, `emailVerified`, `phoneVerified` and `status:'active'`; the
`applicationView()` rows expose `phoneVerified`/`phoneVerifiedAt`.

---

## 11. Super Admin control centre (`/super`)

The platform owner signs in at `/super/login.html` with `SUPER_ADMIN_EMAIL`
(default `admin@littlemunchkins.in`) and `SUPER_ADMIN_PASSWORD`. A successful
login sets the httpOnly `__session` JWT (role `super`, 12 hours). The name is
reserved by Firebase Hosting, which strips every other cookie before forwarding
a request to Cloud Run; using anything else makes the login appear successful
while every follow-up API call is unauthenticated. Five failed attempts from one
IP lock that IP for 15 minutes. The legacy
`x-admin-key` / raw `ADMIN_PASSWORD` header remains accepted for the existing
partner/vendor probes and is marked `legacy:true` in every audit row.

`GET /api/super/auth/me` returns the current session; `POST /api/super/auth/logout`
clears the cookie. Every other `/api/super/*` route passes through one RBAC gate
(`requireSuperAdmin`) before its handler. Successful mutations are written to
`auditLogs` with actor, IP, target and before/after snapshots; secrets are
redacted recursively.

### Phase 1–2 routes

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/super/dashboard/stats` | KPI totals (tenants, revenue, active sites, guests, pending actions). Cached 60 s. |
| `GET` | `/api/super/dashboard/charts` | 30-day revenue/tenant series + direct/partner/vendor revenue mix. Cached 60 s. |
| `GET` | `/api/super/dashboard/alerts` | Expiring tenants, failed webhooks, approval/payout/ticket counts, rate-limit blocks. Cached 60 s. |
| `GET` | `/api/super/dashboard/activity` | Last 20 audit rows. |
| `GET` | `/api/super/tenants?q&status&plan&sort&page&limit` | Paginated table (default 25). |
| `GET` | `/api/super/tenants/export.csv` | Same filters, CSV download. |
| `GET` | `/api/super/tenants/:id` | Detail, counts, recent payments and audit activity. |
| `PUT` | `/api/super/tenants/:id/extend` | `{days}` from max(today, expiry). |
| `PUT` | `/api/super/tenants/:id/plan` | `{planId,extendExpiry?}`; guest limit follows the plan. |
| `PUT` | `/api/super/tenants/:id/suspend` / `unsuspend` | Suspended public pages/APIs return 503. `/default` is protected. |
| `DELETE` | `/api/super/tenants/:id` | Soft delete (`status:'deleted'`), data retained. |
| `POST` | `/api/super/tenants/:id/impersonate` | One-time 15-minute dashboard URL. Audited without storing the token. |
| `POST` | `/api/super/tenants/bulk/extend` | `{ids[],days}`; returns per-tenant results. |
| `GET` | `/api/super/subscriptions?from&to&status&gateway&q&page` | Payment list + sold/revenue/refund/conversion summary. Default range 30 days. |
| `GET` | `/api/super/subscriptions/:orderId` | Payment detail; token hashes/credential cipher are removed. |
| `POST` | `/api/super/subscriptions/:orderId/refund` | `{amount?,reason?}`. Calls Cashfree (or mock), marks refunded, reverses partner commission. |
| `POST` | `/api/super/subscriptions/:orderId/retry-webhook` | Re-reads the gateway state and runs the idempotent provisioner. |
| `POST` | `/api/super/vendor-applications/:id/reveal-bank` | Decrypts bank details and writes a `vendor.bank_reveal` audit row. |
| `GET` | `/api/super/partners/summary` | Per-partner clicks/signups/conversions/owed. |
| `GET` | `/api/super/partners/:id/referrals` | Referral + commission ledger for one partner. |
| `GET/PUT` | `/api/super/commission/partner` | Reads/saves `config/platform.commission.partner`. |
| `GET/PUT` | `/api/super/commission/vendor` | Reads/saves the platform vendor policy: `mode` (`percentage`, `flat_per_order`, `flat_per_unit`, `subscription`), percentage, flat fees, minimum order value, MOQ, subscription amount/interval and payout hold. |
| `PUT` | `/api/super/commission/vendor/:id` | Saves/clears one vendor's `commissionPolicy` override (`{reset:true}` returns the vendor to the platform policy). |
| `POST` | `/api/super/commission/vendor/bulk` | `{vendorIds[],mode,percentage,flatPerOrder,flatPerUnit,minOrderValue,minQty,subscriptionAmount,subscriptionIntervalDays,holdDays}` or `{vendorIds[],reset:true}`. Applies one policy to a selected vendor group. |
| `GET/PUT` | `/api/super/security/config` | All `config/platform.security` limits; `GET` also returns `securityOverrides`, `defaults` and the site list. Save invalidates the cache immediately. |
| `PUT` | `/api/super/security/overrides/:tenant` | `{security:{limitKey:number\|null}}` saves one site's overrides; `null` (or `"inherit"`) removes a single limit, and an empty result removes the whole override. Audited as `security.override.update`. |
| `DELETE` | `/api/super/security/overrides/:tenant` | Removes the site override so the site follows the global limits again. Audited as `security.override.delete`. |
| `GET` | `/api/super/security/rate-limit-monitor` | Top IPs (last hour), requests/hour (24 h), P95, violations. |
| `GET` | `/api/super/security/violations?endpoint=` | Last 100 in-memory rate-limit rejections. |
| `GET` | `/api/super/security/otp-health` | OTP policy, remaining budget, last 20 sends. |
| `POST` | `/api/super/security/otp/reset` | `{reset:'today'|'all'}`; clears counters/buckets, keeps policy. |
| `GET` | `/api/super/storage` | Task 15: `{ok, storage:{platformDrive:{enabled,mock,rootFolderId,subject,folderPrefix,clientEmail,reason}}}` — the live config of the Super Admin Drive that receives parent uploads (never echoes the key). |

Per-site limits live in `config/platform.securityOverrides[slug]`. The rate limiter
resolves that map first and falls back to `config/platform.security`, so a changed
override applies on the next request without a restart.

Vendor approval, rejection and product moderation reuse the existing
`/api/super/vendors/*` endpoints from Task 5; they are now behind the same RBAC
gate and are covered by the audit fallback.

### Plans and sale pricing

Plan writes accept the optional sale fields `compareAtPrice` (the regular or
"original" price) and `offerLabel` (a short badge such as `Friday Sale`).
`price` is always what checkout charges; `compareAtPrice` is display-only and
must be **strictly higher** than `price` or the write returns `400`. Sending
`compareAtPrice: 0` clears the offer and blanks the label. Public plan
responses add the derived fields below, and a stored compare price that is not
higher than the sale price is ignored rather than advertised.

| Field | Type | Notes |
| --- | --- | --- |
| `price` | number | Charged amount; coupons apply to this value. |
| `compareAtPrice` | number | Optional higher regular price; `0` when no offer. |
| `offerLabel` | string | Optional badge text, max 40 chars. |
| `savings` | number | `compareAtPrice - price`; `0` when no offer. |
| `discountPercent` | number | Rounded `savings / compareAtPrice` percentage; `0` when no offer. |

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/super/plans` | Every plan through `planView()`, including the sale fields above, plus addons and feature choices. |
| `POST` | `/api/super/plans` | Creates a plan; `compareAtPrice`/`offerLabel` are validated as described. |
| `POST` | `/api/super/plans/:id/duplicate` | Copies a plan (including any sale pricing) as an inactive draft. |
| `PUT` | `/api/super/plans/:id` | Updates a plan; omit the sale fields to keep the stored values. `multipleGuestPhones` controls whether one guest may hold extra mobile numbers (default `true` for old plans). |
| `POST` | `/api/super/plans/:id/suspend` | Sets `active:false`. The plan disappears from `/api/plans`, `/api/start/options`, new checkouts and new registrations; existing tenants keep the plan, limits and entitlements until Super Admin changes them. Audited as `plan.suspend`. |
| `POST` | `/api/super/plans/:id/resume` | Sets `active:true` so new signups and checkouts can see and buy the plan again. Existing tenants are unchanged. Audited as `plan.resume`. |
| `DELETE` | `/api/super/plans/:id` | Deletes an unused plan; plans assigned to tenants are refused. |

`GET /api/plans` (public), the onboarding plan list, the dashboard payload and
the `/start` page serializers share the same derived fields, so the landing
pricing grid, plan picker and Party HQ → Plan tab always render the same offer.

### Vendor catalogue and master product control

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/super/vendors/products?status&vendorId&q` | Every vendor's catalogue. `status=all` lists everything; `counts` are calculated across the whole catalogue and include `low_stock` / `out_of_stock`. |
| `GET` | `/api/super/vendors/products/:id` | One product plus its vendor summary. |
| `PUT` | `/api/super/vendors/products/:id` | Master edit: name, description, category, SKU, price, sale price, stock, low-stock alert, weight, dimensions, HSN, tags, images, delivery rules, status and vendor assignment. Writes `marketplace.product.master-update` to the audit log. |

The Super Admin SPA's **Vendors → Catalogue & moderation** tab renders this data
and opens the master editor from each row.

### Shipping master control (`lib/super/shipping.js`)

One `config/shipping` document controls the gift-shop delivery layer. Provider
credentials are write-only (responses return masked values and
`credentialState` booleans); every mutation is audited.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/super/shipping` | Settings, provider adapters and masked credential state. |
| `PUT` | `/api/super/shipping` | `{enabled,mode:'flat'|'free'|'live',activeProviderId,defaultFee,freeAbove,handlingFee,currency,origin,zones[]}`. |
| `PUT` | `/api/super/shipping/providers/:id` | `{enabled,priority,credentials,settings,clearCredentials?}`. Supports `manual`, `shiprocket`, `shippo`, `easypost`, `delhivery` and a generic `custom` HTTPS adapter. |
| `POST` | `/api/super/shipping/providers/:id/test` | Safe credential probe; Shiprocket signs in or checks the saved token. |
| `POST` | `/api/super/shipping/quote-test` | `{subtotal,pincode,weightGrams,deliveryType}`; runs the same quote path as checkout. |

Live mode asks the active provider for a rate. If credentials are missing or the
carrier call fails, checkout falls back to the platform rate table and records
`shippingQuoteSource:'fallback'` with the reason on the order. Manual/flat and
free modes never call an external service.

### Product-photo storage (`lib/super/product-storage.js`)

One `config/productStorage` document chooses where every new marketplace
product photo is written. The vendor upload route, public image route and the
Super Admin console share `lib/marketplace/storage.js`, so changing the
destination never changes catalogue or checkout code. Credentials
(Google service-account JSON, FTP password, remote auth token) are AES-256-GCM
encrypted with `STORAGE_ENCRYPTION_KEY` (falling back to
`BANK_ENCRYPTION_KEY`) and are write-only: responses return masks and
`has…` booleans, and a blank or bullet-masked field keeps the saved value.
A failed provider returns its real error; it never silently falls back to local
disk.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/super/product-storage` | `{storage:{provider,enabled,local,gdrive,ftp,remote,providers,updatedAt,updatedBy}}` with masked credentials. |
| `PUT` | `/api/super/product-storage` | `{provider:'local'\|'gdrive'\|'ftp'\|'remote',enabled,local:{directory},gdrive:{folderId,subject,serviceAccountJson},ftp:{host,port,secure,user,password,remoteDir,publicBaseUrl},remote:{uploadUrl,publicBaseUrl,method,authHeader,authToken}}`. Rejects an enabled provider that is missing its required fields. Audited as `storage.product.update`. |
| `POST` | `/api/super/product-storage/test` | Safe connection probe for the submitted draft (or the saved document). Local checks writability, Drive reads the folder, FTP signs in, remote performs a `HEAD`. Works while uploads are paused. Audited as `storage.product.test`. |

### Global sign-in, demo and Firebase settings (`config/siteSettings`)

`config/siteSettings` keeps one `defaults` object (demo mode, SMS provider and
Firebase web config) plus a map of per-site `overrides`. Saving global defaults
resolves each tenant's effective values and copies them into that tenant's
`settings/app`, so all existing sign-in and invitation paths keep reading the
same document. Sites with an override keep their values; new sites inherit the
global defaults during provisioning.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/super/site-settings?site=<slug>` | Returns `tenants`, `defaults`, `overrides` and, when `site` is supplied, the site's effective `settings`, stored `override` and `source` (`global`, `site` or `legacy-site`). `meta.firebase` reports the environment service-account status and project ID. |
| `PUT` | `/api/super/site-settings/defaults` | `{settings:{demoEnabled,sms:{provider},firebase:{webConfig:{apiKey,authDomain,projectId,storageBucket,messagingSenderId,appId}}}}` (or the settings object directly). Applies the resolved values to every site without an override and reports `applied`, `keptOverrides` and `failed`. Audited as `site_settings.defaults.update`. |
| `POST` | `/api/super/site-settings` | `{site,settings}` saves one site's values and records an explicit override for the fields supplied. Audited as `site_settings.update`. |
| `DELETE` | `/api/super/site-settings/overrides/:tenant` | Removes the site override and copies the current global defaults into the site's `settings/app`. Audited as `site_settings.override.delete`. |
| `POST` | `/api/super/firebase-test` | Tests the service account from `FIREBASE_SERVICE_ACCOUNT`; returns `{ok, projectId, clientEmail}` or `400` when the variable is missing. The dashboard cannot store the private key. |

The Firebase web config fields are public by design; the service account is read
only from the server environment.

### Payment gateways (`config/gateways`)

`config/gateways` stores each gateway's `enabled` flag, `priority`,
`environment` (`test` or `live`), write-only credentials and last test result.
Responses mask credentials and expose `credentialState` booleans.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/super/gateways` | All gateway definitions with masked credentials, routing (`auto` or manual), `activeGatewayId` and `environments`. |
| `PUT` | `/api/super/gateways/routing` | `{mode:'auto'\|'manual',gatewayId?,hours?,reason?}` changes routing; manual mode requires an enabled gateway. |
| `PUT` | `/api/super/gateways/:id` | `{enabled,priority,environment,credentials}`; blank or bullet-masked secret fields keep the stored value. |
| `POST` | `/api/super/gateways/:id/test` | Probes the saved credentials and stores `lastTest:{success,message,details,at,by}`. |

The Cashfree probe calls `GET /orders/lm-connection-probe-000001`: HTTP `404` or
any `2xx` means the credentials authenticated, while `401`/`403` means they were
rejected. On `401`/`403` the server probes the opposite environment; if that
succeeds, the message names the test/live mismatch instead of showing a generic
failure. Failed probes include a short excerpt of Cashfree's reply. When no
gateway keys are saved, the probe falls back to `CASHFREE_CLIENT_ID` and
`CASHFREE_CLIENT_SECRET`, matching checkout.

### Email & SMS providers (`lib/super/phase4.js`, `lib/provider-catalog.js`)

`config/providers` stores one active delivery provider per channel plus its
write-only credentials. Responses mask secrets and expose `credentialState`
booleans. The catalogue contains:

- **Email API:** `resend`, `brevo`, `sendgrid`, `mailgun`, `postmark`.
- **Email SMTP:** `zoho`, `outlook` (Microsoft 365), `google` (Workspace/Gmail),
  `ses` (Amazon SES SMTP) and `smtp` (any relay). SMTP defaults fill the host,
  port and TLS mode until an admin overrides them.
- **SMS:** `fast2sms`, `firebase`.

`lib/email.js` resolves the active email provider at send time. HTTP adapters use
the provider's JSON API; SMTP providers use `lib/smtp-client.js` (AUTH
PLAIN/LOGIN, STARTTLS and implicit TLS). If no provider is active or configured,
the original `RESEND_API_KEY` environment fallback still applies.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/super/providers` | All providers with `transport`, masked credentials, `configured` (including Resend's environment key) and last test result. |
| `PUT` | `/api/super/providers/active` | `{id,channel}`. The provider must be enabled and configured; audited. |
| `PUT` | `/api/super/providers/:id` | `{enabled,credentials,config}`. Blank/masked secrets keep the stored value; SMTP config accepts `host,port,secure,fromAddress,fromName`. |
| `POST` | `/api/super/providers/:id/test` | HTTP APIs are probed with a read-only request; SMTP providers are checked with EHLO + STARTTLS + AUTH. |

### Editable content pages (`lib/super/phase4.js`)

`config/content.pages` is a map of page keys. The shipped keys are `landing`,
`contact`, `privacy`, `terms`, `vendor-policy` and `shipping-policy`; admins can
create additional pages. Every page carries `slug`, `label`, `navLabel`,
`placement` (`none|footer|header|both`), `status` (`published|draft`) and
`order`. Navigation is computed from the published pages, so the public header
and footer are controlled only from the Super Admin console.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/super/content` | All pages plus computed `navigation:{header,footer}`. |
| `POST` | `/api/super/content` | Create a page: `{slug,label,heading,intro,sections[],placement,status,order,seoTitle,seoDescription}`. Slugs are unique and reserved platform paths are rejected. |
| `PUT` | `/api/super/content/:page` | Update copy and metadata. A custom page may change its `slug`; built-in pages keep their route. |
| `DELETE` | `/api/super/content/:page` | Delete a custom page. Built-in pages are hidden with `placement:'none'` instead. |
| `POST` | `/api/super/content/:page/reset` | Restore shipped copy for a built-in page while preserving its placement/status. |
| `GET` | `/api/content` | Public, published pages only, with the computed header/footer navigation. |
| `GET` | `/api/content?page=<slug>` | Public page payload; `404` for unknown or draft pages. |

Public routes: `/privacy`, `/terms`, `/contact`, `/vendor-policy`,
`/shipping-policy`, `/support` (a `302` to `/contact#contact-form`) and
`/p/<slug>` for pages created in the console. A draft page returns the site
`404` page and is removed from public navigation.

### Announcements (`lib/super/announcements.js`, `public/announcements.js`)

One `config/announcements` document holds banners, tickers, pop-ups and
notifications. Each item is either `scope:'global'` or `scope:'site'` with a
`tenant` slug, and carries `kind` (`banner|ticker|popup|notification`), `title`,
`message`, `style` (`info|success|warning|promo`), optional `ctaLabel`/`ctaHref`,
`order` (0–999), `enabled`, `dismissible`, and optional `startsAt`/`endsAt`.
CTA links must start with `https://`, `http://`, `/`, `mailto:` or `tel:`.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/super/announcements` | Every notice plus the `tenants` picker list and `updatedAt`/`updatedBy`. |
| `POST` | `/api/super/announcements` | Creates a notice. A `site` scope must name an existing tenant. Audited as `announcement.create`. |
| `PUT` | `/api/super/announcements/:id` | Updates a notice; `updatedAt` changes so dismissed visitors see the new copy. Audited as `announcement.update`. |
| `DELETE` | `/api/super/announcements/:id` | Removes a notice. Audited as `announcement.delete`. |
| `GET` | `/api/announcements?tenant=<slug>` | Public reader. Returns only enabled, currently scheduled global notices plus the requested site's notices; unknown tenants receive global notices only. Cached for 30 seconds. |

Both `public/announcements.js` and the Super Admin console render copy with
`textContent`; no raw HTML is accepted. The script is loaded by the landing page,
the legal pages and the invitation page.

### Site mode and holding pages (`lib/site-presence.js`)

`config/maintenance` is now a versioned `{mode, allowAdminIps, pages, drafts,
support}` document. `mode` is `live`, `maintenance` or `upcoming`.
`pages.maintenance` and `pages.upcoming` hold the published copy; `drafts` hold
private revisions. The old `{enabled, message}` shape is read as maintenance
mode with its message folded into `pages.maintenance.message`, so existing
deployments need no migration. `support` stores the Super Admin coffee link.

Public behaviour is centralised in `runtime-config.maintenanceMiddleware`:
Maintenance returns HTTP `503` with `Retry-After: 300`; Coming soon returns HTTP
`200` with `X-Robots-Tag: noindex, nofollow`. Both return `503` JSON for `/api/*`
with `mode`, `maintenance` and `upcoming` flags. `/super`, `/api/super`, health
probes, gateway webhooks and the brand fonts used by the holding pages always
remain reachable. With `allowAdminIps:true`
(legacy default) loopback and `MAINTENANCE_ADMIN_IPS`/`ADMIN_IP_WHITELIST`/
`SUPER_ADMIN_IPS` addresses also see the live site; switch it off to preview
exactly what visitors see. The authenticated preview route works either way.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/super/maintenance` | `{maintenance, previewUrls}` with `mode`, `modeLabel`, `pages`, `drafts`, `hasDraft`, `support`, timestamps and legacy `message`. |
| `PUT` | `/api/super/maintenance` | `{mode?, enabled?, allowAdminIps?, message?, support?}`. `mode` wins over `enabled`; a legacy `message` updates the published Maintenance page. |
| `PUT` | `/api/super/maintenance/draft/:kind` | Save a private revision for `maintenance` or `upcoming`. Body is the page object or `{page:{…}}`. Nothing changes on the public site. |
| `POST` | `/api/super/maintenance/publish/:kind` | Publish the saved draft. `{activate:true}` also switches the public site to that mode. |
| `POST` | `/api/super/maintenance/reset/:kind` | Restore the shipped copy and visuals for one template and clear its draft. The current mode is unchanged. |
| `GET` | `/api/super/maintenance/preview?kind=maintenance\|upcoming&draft=1` | Session-protected HTML preview. `draft=0` previews the published copy; `draft=1` previews the private revision. |

Holding-page fields: `eyebrow`, `badge`, `title`, `highlight`, `message`,
`countdownAt`, `countdownLabel`, **showCountdown**, `primaryCtaLabel`,
`primaryCtaHref`, `secondaryCtaLabel`, `secondaryCtaHref`, `footerNote`,
`progressLabel`, `accent` (`#rrggbb`), **showConfetti**, **showBalloons** and
**showSparkles**. Button links must start with `https://`, `http://`, `/`,
`mailto:` or `tel:`. All copy is escaped; the editor never accepts raw HTML.

The coffee link fields are `{enabled,label,url,emoji,note,showInSuperAdmin,
showOnHoldingPage}`. `url` follows the same safe-link rule. When enabled and
`showInSuperAdmin` is true, the button appears in the control-centre top bar and
on every Super Admin console section; `showOnHoldingPage` adds it to the
maintenance/upcoming page.

### User directory and groups (`lib/super/users.js`)

The directory is derived at request time, not copied: an **admin** row comes from
`tenants/<slug>` (name/email/phone from `tenant.parent`, status from
`tenantLiveStatus`), a **vendor** row from `vendors`, and a **partner** row from
`partners`. A user key is `type:id` (`admin:<slug>`, `vendor:<vendorId>`,
`partner:<partnerId>`). Internal notes are the only per-user document
(`platformUserProfiles/<type>__<id>`); group membership lives in
`userGroups/<groupId>.memberIds`.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/super/users?type&status&group&q&page&limit` | Paginated directory (default 25). `group=none` returns users without a group. Response also carries `groups` (id/name/colour/memberCount), `counts` for the whole directory and `filtered` counts for the current query. |
| `GET` | `/api/super/users/options` | Compact `{key,type,id,name,email,organisation,status}` list for the group member picker. |
| `GET` | `/api/super/users/:type/:id` | One account with `activity` (last 12 audit rows) and `canSuspend`/`canActivate`. |
| `PATCH` | `/api/super/users/:type/:id` | `{notes?, groupIds?}`. Notes are trimmed to 2,000 characters; `groupIds` replaces the account's membership and ignores unknown ids. |
| `POST` | `/api/super/users/:type/:id/status` | `{status, reason?}`. Admin → tenant `active|suspended` (`/default` protected); vendor → `active|suspended`; partner → `approved|suspended`. |
| `POST` | `/api/super/users/:type/:id/reset-password` | `{password?}` (≥ 8 characters). Generates a password when blank. Returns `temporaryPassword` **once**; the response/cookie is `no-store`. Admin resets write the Party HQ hash into `config__<slug>/security`; vendor/partner resets write the same `scrypt$salt$hash` envelope their portals verify. |
| `GET` | `/api/super/groups` | Groups with resolved members, per-type counts, `users` (for the picker) and totals. |
| `POST` | `/api/super/groups` | `{name, description?, color?, scope?, memberIds?}`. Names are unique (case-insensitive) and 2–60 characters; `color` ∈ pink/violet/blue/teal/gold; `scope` ∈ mixed/admin/vendor/partner. |
| `PATCH` | `/api/super/groups/:id` | `{name?, description?, color?, scope?}`. |
| `POST` | `/api/super/groups/:id/members` | `{add?:[], remove?:[], replace?:[]}` user keys. Unknown keys are `404`, malformed keys `400`. |
| `DELETE` | `/api/super/groups/:id` | Deletes the group only; accounts are untouched. |

All eleven paths pass through `requireSuperAdmin`. Every mutation writes an audit
row (`user.status_update`, `user.password_reset`, `user.notes_update`,
`user.groups_update`, `group.create`, `group.update`, `group.members_update`,
`group.delete`); password values are never included because the audit helper
redacts secret keys and the reset route passes `null` snapshots.

### Delegated partner access

| Method | Path | Notes |
| --- | --- | --- |
| `DELETE` | `/api/parent/delegated/:tenantId` | Revoke every active delegation for this tenant. |

A partner with an active `delegatedTenants` document may call the normal
`/api/dashboard/*` routes for that tenant; `requireTenantOwnership` accepts a
partner identity in `__session` only when the delegation is `active`, unexpired
and belongs to an approved partner. Revoking it blocks the very next request.

### AI theme generation (Task 8)

`config/platform.ai` controls the feature:

```json
{
  "enabled": true,
  "activeProvider": "deepseek",
  "costToParent": 499,
  "providers": {
    "deepseek": { "apiKey": "", "model": "deepseek-chat", "enabled": true },
    "openai": { "apiKey": "", "model": "gpt-4o-mini", "enabled": false },
    "anthropic": { "apiKey": "", "model": "claude-3-haiku-20240307", "enabled": false }
  }
}
```

Keys may also come from `DEEPSEEK_API_KEY`, `OPENAI_API_KEY` and
`ANTHROPIC_API_KEY`. When no key is configured the generator returns the
built-in `Underwater Mermaid` theme so the flow can be tested end-to-end.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/super/ai-settings` | Masked keys, active provider, price and model lists. |
| `PUT` | `/api/super/ai-settings` | `{enabled,activeProvider,costToParent,providers}`. Blank keys keep the stored value. Syncs the `aiThemeGenerator` feature flag. |
| `POST` | `/api/super/ai-settings/reveal` | `{provider}` → raw key (audited as `ai_settings.reveal`, never logged). |
| `POST` | `/api/super/ai-themes/test` | Generates (but does not queue) a sample theme with the active provider. |
| `GET` | `/api/super/ai-themes?status=` | Review queue, status counts and tenant list. Rows with `generatedTheme` but no CSS are compiled on read. |
| `POST` | `/api/super/ai-themes` | Creates a pending row. If `generatedTheme` is supplied without `css`, the server compiles and stores the stylesheet. |
| `POST` | `/api/super/ai-themes/:id/approve` | Re-validates the JSON, compiles `ai-<slug>.css`, applies `tenant.theme` and emails the parent. |
| `POST` | `/api/super/ai-themes/:id/reject` | `{note}`; refunds the ₹ charge (Cashfree or mock), stores the reason and emails the parent. |
| `GET` | `/api/dashboard/ai-theme` | Parent view: enabled, included, price, provider, mock flag and own themes. |
| `POST` | `/api/dashboard/ai-theme` | `{prompt}`. Free when the plan has `aiTheme: true`; otherwise creates a Cashfree order (auto-paid in mock mode) and queues the theme. |
| `POST` | `/api/dashboard/ai-theme/:orderId/confirm` | Verifies a pending Cashfree order and generates the theme once paid. |

Generated themes are JSON only (`name`, `description`, `colors`, `fonts`,
`decorations`, `borderRadius`, `buttonStyle`). `lib/ai-themes.js` rejects
non-hex colours, fonts outside the allowlist, and any text/background pair below
a 4.5:1 contrast ratio; bad output is retried once with the failure appended to
the prompt. `lib/theme-compiler.js` turns the approved JSON into CSS variables
(`--pink`, `--paper`, `--font-display`, …) served from `/themes/ai-*.css`.

### AI Elements suite

AI Elements is the subscription-gated umbrella around AI themes. A plan's
`aiElements` object is the source of truth:

```json
{
  "invitation": true,
  "cutout": true,
  "introVideo": false,
  "menu": true,
  "special": true,
  "theme": true,
  "background": true,
  "song": true,
  "status": true
}
```

`aiTheme` is kept in sync with `aiElements.theme` for older theme endpoints.
`GET /api/dashboard/ai-elements` returns the 9-row catalogue with `included`,
`includedIn` (cheapest active plan that unlocks a locked row), `usedToday` and
`remaining`. Generation is open to active/trial tenants on a plan that includes
the element; the default daily cap is 40 total generations and each element also
has its own cap. Outputs are stored in the `aiElements` collection.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/dashboard/ai-elements` | Plan, master AI state, provider/mock flag, 9 element cards, today's usage. |
| `POST` | `/api/dashboard/ai-elements/:elementId/generate` | `{prompt?, options?}`. Supports `invitation`, `cutout`, `introVideo`, `menu`, `special`, `background`, `song` and `status`. `theme` redirects callers to the theme studio. |
| `POST` | `/api/dashboard/content/generate` | `{prompt?, tone?}` returns normalised invitation-page copy for Party HQ: `brandName`, hero/branding, notes, section headings, RSVP/gate copy and child taglines/wishes. Uses the plan's `invitation` AI entitlement and the same AI budget; factual party fields are never changed. |

Element ids are case-insensitive and accept aliases such as `intro-video`,
`website-song` and `whatsapp-status`. Every response is normalised JSON: no raw
HTML/CSS reaches the browser, backgrounds use allow-listed hex colours and
patterns, and song melodies only accept note names `A-G[#b][0-4]`. With no AI
key, `mock: true` returns deterministic demo content so the whole flow is
testable. The browser cutout tool removes a sampled background locally and
downloads a transparent PNG; no photo leaves the device.

### Global AI themes, custom domains and DNS (Task 9)

A Super Admin can turn an AI-generated theme into a reusable catalogue entry. The
same JSON validation and compiler used for parent themes applies; the route only
adds a catalogue id (`ai-<slug>`), tier/category metadata and the stylesheet. The
Super Admin generator shows the compiled CSS and injects it into a sandboxed sample
invitation iframe, so the preview uses the real background, fonts and buttons. The
same **Generate CSS** action is available inside an AI-theme review row; **Save
changes** stores the filled CSS on the queue and **Approve & publish** writes it to
`public/themes/`. Saving the global generator writes the stylesheet and catalogue
metadata in one step.

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/super/themes/generate` | `{prompt,provider?}` → validated `generatedTheme`, compiled CSS, provider/model/mock and `suggestedId`. |
| `POST` | `/api/super/themes/save` | `{generatedTheme,id,name,category,tier,status,tags,prompt,…}`. Writes `/themes/ai-*.css`, appends `config/platform.themes`, audits `theme.create`. |
| `GET` | `/api/super/themes/:slug` | Catalogue metadata plus the stylesheet text (`theme.css`) and `cssBytes` for the review modal preview. |
| `PUT` | `/api/super/themes/:slug` | Updates catalogue metadata and `status` (`published` or `hidden`). Hiding removes the theme from new-site pickers but leaves it on sites already using it. The site-wide default (`happy-cloud`) cannot be hidden. |
| `DELETE` | `/api/super/themes/:slug` | Removes the stylesheet and catalogue entry, writes a tombstone so a later deploy cannot restore it, moves every tenant using it to the site-wide default (`happy-cloud`), deletes a local theme video and audits `theme.delete`. The default theme cannot be deleted. |

#### Custom domains

The parent-facing flow is plan-gated. The Super Admin flow exists so an operator
can connect any hosted event to a customer's hostname during a sales or support
call, even when that event's plan does not include custom domains.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/dashboard/domain` | `{enabled,plan,domain,dns}`. Hidden from the parent UI unless the plan has `customDomain: true`. |
| `POST` | `/api/dashboard/domain/request` | `{domain}`. Accepts a hostname or URL, rejects IPs/platform hosts, enforces one owner per hostname and stores `tenant.customDomain` as `pending`. |
| `POST` | `/api/dashboard/domain/verify` | Resolves the CNAME and moves the record to `verified` (or `failed`). The 15-minute sweep retries `pending` records. |
| `GET` | `/api/super/domains?status=` | Every claimed hostname with tenant, plan, DNS/SSL state, counts and the current `target` CNAME. |
| `GET` | `/api/super/domains/options` | Every tenant (`slug`, child/parent, plan, current domain and status) plus the current `target` CNAME. `no-store`; feeds the Super Admin *Connect a domain* picker. |
| `POST` | `/api/super/domains` | `{slug,domain,notes?}`. Connects a hostname to any hosted event, including plans without `customDomain`. Returns `201` with a `pending` record and the DNS record, `200` when the same event already has that hostname, or `409` when another event owns it. Audits `domain.assign`. |
| `POST` | `/api/super/domains/:slug/verify` | Super-admin DNS check with audit entry `domain.verify`. A miss returns `200` with `verified:false` and a `failed` record. |
| `POST` | `/api/super/domains/:slug/activate` | `{force?,reason?,provider?}`. A `verified` record becomes `active` with SSL metadata and the parent is emailed. `force:true` is the production override for apex/proxied DNS; it records `activationMode:'forced'` and requires/saves a reason in the audit entry. |
| `POST` | `/api/super/domains/:slug/revoke` | Sets `removed`, frees the hostname, clears the host cache and emails the parent. |

`domainView()` exposes the lifecycle fields. Super Admin responses also include
`source` (`parent` or `super_admin`), `requestedBy`, `activatedBy`,
`activationMode`, `forceReason` and `notes`; the parent-facing
`/api/dashboard/domain*` payload deliberately omits those internal fields. The
parent request path is plan-gated; the Super Admin path intentionally is not,
because sales/support may set up a domain over the phone.

`DOMAIN_CNAME_TARGET` defaults to `littlemunchkins.in`. An active hostname is
resolved on every request (`Host` / trusted `X-Forwarded-Host` → tenant) and
serves that tenant at `/`; a bare domain also answers on `www.<domain>` without
a second tenant record (its DNS still needs a CNAME or a redirect). An exact
`www` claim wins over the implicit alias. Unknown platform hosts continue to the
marketing site. Behind Firebase Hosting → Cloud Run set `TRUST_PROXY=2` so
`req.hostname` reads the customer hostname from `X-Forwarded-Host`.
`customDomain` is part of the plan document and is editable in **Plans &
pricing**. Production DNS checks use `dns.promises.resolveCname`;
`DOMAIN_VERIFY_MOCK=ok|fail` is honoured only when `NODE_ENV !== 'production'`
for deterministic tests.



- `POST /api/checkout/create-order` accepts `referralCode` and
  `referralClickId`. A valid code creates/upgrades one `referrals` row with
  `status:'signed_up'` and stores `referralId` on the payment document.
- Task 14E: `POST /api/checkout/create-order` also accepts
  `kids: [{name, turningAge?}]` (1-6 entries). `childName` stays required and is
  mirrored from the first child; the order stores `kids` and the provisioner
  writes `tenant.kids = [{id,name,age,turningAge,dateOfBirth,partyDate}]` with
  `singleChild` derived from the count.
- When the payment webhook provisions the tenant, the referral becomes
  `converted`, a `partnerCommissions` row is written with a `holdUntil` of now
  + `holdDays`, and the partner receives a commission email. The hook is
  idempotent per `orderId`, so a retried webhook cannot pay twice.
- A refund/cancellation webhook reverses the commission (`status:'reversed'`)
  and marks the referral `expired`.
- Anti-fraud: a partner cannot refer their own email/phone; one phone number is
  credited once; an unknown or suspended code is silently ignored.
