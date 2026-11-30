# Multi-tenant architecture (target state)

**Status:** Phase 0 design proposal. Nothing here is implemented. Each phase in
`IMPLEMENTATION_ROADMAP.md` must keep the current site working
(`BACKWARD_COMPATIBILITY.md`).

---

## 1. Goals, non-goals and principles

### Goals

1. One deployment serves many customers ("tenants"), each with isolated data, its own
   slug/domain, its own theme, content and guests.
2. Customers buy a **package** (duration + guest capacity + features), pay, and receive a
   working celebration website without human intervention.
3. A visitor opens a beautiful, fast site at **`littlemunchkins.in/<slug>`** and can RSVP
   from a phone.
4. An admin can build a site (sections, themes, fonts, colours, gallery) and manage guests.
5. The platform sells platform-owned packages, marketplace products (vendors) and partner
   offerings, each with its own visibility and business rules.
6. The current Little Munchkins site keeps working unchanged as the first tenant.

### Non-goals for the first SaaS release

* Arbitrary HTML/CSS uploads or customer-authored code.
* Per-tenant databases, per-tenant containers or per-tenant Firebase projects.
* Full accounting suite (GST returns, credit notes, multi-currency). Invoices and a ledger
  are in scope; statutory filing is not.
* White-label resale of the whole platform.

### Principles

| Principle | Consequence |
| --- | --- |
| **Modular monolith first** | Extend the existing Express app into `src/` modules; no microservices, no queue infrastructure until a measured need appears. |
| **Every record is tenant-scoped** | `tenantId`/`siteId` on all business documents; no global guest/gift/RSVP collections after migration. |
| **Server is the authority** | Plan limits, prices, theme access, media privacy and permissions are enforced server-side on every write and on render. |
| **Additive, reversible changes** | New code paths behind server-side flags; the legacy renderer stays until the new one passes the same smoke suite. |
| **No trust in client identifiers** | `siteId`/`tenantId` comes from the resolved route or the stored resource, never from the request body. |
| **Deny by default** | Unknown routes, unknown slugs, unverified domains and unentitled features fail closed. |
| **PII minimalism** | Collect a phone number and a display name; no birth dates, no addresses, no photos of guests without explicit need. |

---

## 2. Vocabulary (used consistently in all documents)

| Term | Meaning | Example |
| --- | --- | --- |
| **Platform** | The SaaS itself, operated by Little Munchkins. Owns packages, themes, marketplace, partners. | `littlemunchkins.in` |
| **Tenant** | A paying customer workspace: one owner account plus optional members. Billing, invoices and contacts hang off the tenant. | "The Sharma family" |
| **Site** | One celebration website created by a purchase: one slug, one theme, one guest list, one entitlement record. A tenant may own several over time. | `littlemunchkins.in/shivani-turns-six` |
| **Member** | A user with access to a tenant (owner, editor, viewer). | `members/{uid}` |
| **Guest** | An invitee of one site, identified by phone. | `sites/{siteId}/guests/{guestId}` |
| **Visitor** | Anyone opening a site URL; unauthenticated until they pass the gate. | — |
| **Vendor** | A marketplace seller of physical/digital products (cakes, decorators, photographers). | `vendors/{vendorId}` |
| **Partner** | An individual/agency that refers customers for commission, with a dashboard. | `partners/{partnerId}` |
| **Entitlement** | The server-enforced capabilities of a site (guest limit, duration, gallery privacy, custom domain, analytics). | `entitlements/{siteId}` |
| **Package** | A sellable bundle of duration + capacity + features. | "Celebration 30 days, 250 guests" |
| **Plan snapshot** | The immutable copy of the package/pricing at purchase time, stored on the order and entitlement. | `orders/{id}.planSnapshot` |

**Relationship:** Platform → many Tenants → many Sites → many Guests; Tenants → Members;
Platform → Packages/Themes/Products; Sites → Orders → Payments; Partners → Referrals →
Orders.

---

## 3. Isolation model

**Chosen:** single application deployment, single Firestore database, **logical isolation
by tenant key**, enforced in one place (an authorisation service) and verified by tests.

Why not the alternatives:

| Option | Verdict |
| --- | --- |
| Database/project per tenant | Rejected for MVP: operational cost, per-tenant deploys, credential sprawl, slow onboarding. Revisit only for enterprise/white-label. |
| Collection per tenant (`t_<id>_guests`) | Rejected: unbounded collections, per-tenant index management, awkward cross-tenant reporting. |
| `tenantId` field on shared collections + subcollections for high-volume child data | **Chosen.** Direct queries are cheap, indexes are shared, per-tenant export is still possible. |
| Row-level security in the database | Not available: Firestore rules deny all client access and the Admin SDK bypasses rules. Authorisation must live in the application layer. |

Controls that make the chosen model safe:

1. **One data-access choke point.** All reads/writes go through tenant-aware repositories
   (`repos.guests.forSite(siteId)`, …) that inject and require `siteId`. Raw `store.*` calls
   are confined to `src/data/**` (a code-review and lint rule).
2. **Authorisation middleware** resolves `req.actor` (guest/share/user/admin/anonymous) and
   `req.scope` (tenant, site, role), then `requireSiteRole(role)` gates the handler.
   Handlers use `req.scope.siteId`; ids in a request body are ignored for scoping.
3. **Denormalised `tenantId` on every site-scoped document** so platform reports, cleanup
   jobs and exports can query without walking the tree, and a mistaken cross-site query is
   detectable.
4. **Ownership assertions on every resource fetch**: load the document, compare its
   `siteId` with `req.scope.siteId`, and return 404 on mismatch (not 403 — do not confirm
   existence).
5. **Automated isolation tests**: for each tenant-scoped route, a test proving tenant B's
   credentials cannot read or mutate tenant A's ids. This becomes a release gate in Phase 2.
6. **Cache key discipline**: every cache key is `tenant/site + resource + version`. Slug and
   host lookups cache only tenant metadata, never another tenant's rendered config.
7. **Per-tenant export and deletion** exist from Phase 2 (data portability and child-data
   erasure requests).

---

## 4. URL and tenant resolution

### URL shapes

| URL | Serves | Notes |
| --- | --- | --- |
| `/` | Marketing portal | New static page(s); the current invitation moves (see compatibility plan). |
| `/pricing`, `/themes`, `/marketplace`, `/partners`, `/login`, `/signup`, `/dashboard/**`, `/platform/**` | Platform pages | Reserved paths. |
| `/<slug>` | A tenant site (guest-facing) | Root-level slug, as in the brief. |
| `/<slug>/admin` | That site's host dashboard | Replaces `admin.html` for tenants after Phase 3. |
| `/<slug>/preview?token=…` | Draft/expired preview | Signed, short-lived token; `noindex`. |
| `/<slug>/r/<shareToken>` | Share-link entry | Equivalent to today's `/?share=…`. |
| Custom domain root | That tenant's site | Domain mapping; platform paths still reserved. |
| `/api/**`, `/health` | JSON/health | Unchanged paths. |

### Resolution order (one middleware, `resolveSite`)

1. **Host match**: normalise `Host` (punycode, strip port) → look up `domains/{host}` with
   `status = active` → site. An unknown host that is not the platform domain gets a 404, not
   the marketing site.
2. **Path slug**: take the first segment, ignore reserved words → `sites` lookup by `slug`
   (or `slugHistory`) with status `active|expired|draft` → site.
3. **No match** → marketing routing (or JSON 404 for `/api`).

Reserved words (`platform, admin, api, app, assets, auth, blog, checkout, contact,
dashboard, docs, faq, health, help, invite, login, logout, marketplace, partners, pricing,
privacy, r, ref, refund, signup, sitemap, static, status, support, terms, themes, vendor,
vendors, …`) are enforced at slug creation, at rename and when adding aliases. A slug must
be 3–40 chars of `[a-z0-9-]`, may not start/end with `-`, may not begin with `api`, may not
be a reserved word and may not impersonate a brand.

### Slug lifecycle

* Created during provisioning from the customer's preferred value, auto-suffixed (`-2`,
  `-3`) when taken.
* `slugHistory` retains former slugs and 301-redirects them for the life of the site plus
  90 days.
* Renames are limited to one per 24 h and only from the dashboard.
* Deleted/expired sites keep their slug reserved for 90 days, then release it.

### Tenant context object

`req.scope` is built once per request:

```js
{
  tenantId, siteId, slug, host, siteStatus,        // active|draft|expired|suspended
  theme: { id, version, tokens },                  // resolved and sanitised
  configVersion,                                   // for ETag/caching
  entitlements: { guestLimit, validUntil, galleryPrivacy, customDomain, ... },
  actor: { type: 'guest'|'share'|'user'|'admin'|'anon', id, role, permissions }
}
```

`siteStatus` drives behaviour: `draft` renders only with a preview token; `expired` renders
a read-only archive page with a renewal call to action (data retained for the grace period);
`suspended` (policy or payment failure) renders a neutral notice and blocks guest writes.

---

## 5. Code structure (modular monolith)

The current 4,078-line `server.js` is split incrementally, **without changing behaviour**:

```
server.js                     bootstrap only: env, build app, listen, shutdown
src/app.js                    express app factory (middleware order, route mounting)
src/config/env.js             typed/env accessors + startup validation
src/data/store.js             existing adapter, extended with query/pagination/transactions
src/data/repos/{sites,guests,gifts,media,orders,members,...}.js
src/middleware/{securityHeaders,auth,resolveSite,rateLimit,requestId,errorHandler}.js
src/routes/{legacy,public,auth,guest,rsvp,gifts,share,admin,site,dashboard,platform,
            billing,marketplace,partner,media}.js
src/services/{siteService,themeService,entitlementService,pricingService,paymentService,
              provisioningService,mediaService,notificationService,auditService}.js
src/domain/{sections,plans,permissions,validation}.js
src/jobs/{expiryJob,reminderJob,reconcileJob}.js   in-process schedulers (no queue yet)
public/site/**                guest renderer (module per section type)
public/dashboard/**           tenant admin shell
public/platform/**            platform super-admin console
public/marketing/**           marketing portal
```

Rules:

* `server.js` becomes assembly only; **legacy route handlers move verbatim** into
  `src/routes/legacy.js` first (Phase 1) so diffs stay reviewable.
* A route module never touches `store` directly; it calls a service/repository.
* Services are pure-ish and unit-testable with the local JSON store.
* No new runtime dependency unless unavoidable (prefer `node:*`; keep the dependency surface
  at today's four packages plus payment/validation needs). Every addition is recorded in
  `IMPLEMENTATION_STATUS.md`.

Route groups mount in this order (first match wins):
`/health` → `/api/legacy` (today's 47) → `/api/site/*` → `/api/dashboard/*` →
`/api/platform/*` → `/api/billing/*` → `/api/marketplace/*` → `/api/partner/*` →
`/api/media/*` → static → marketing → `/:slug` renderer → 404.

---

## 6. Renderer, section registry and theme engine

### Section registry

The site stops being one opaque config blob and becomes a versioned document:

```js
site: {
  schemaVersion: 2,
  template: 'celebration',
  sections: [
    { id: 'hero-1',    type: 'hero',    enabled: true, order: 10, config: {...} },
    { id: 'story-1',   type: 'story',   enabled: true, order: 20, config: {...} },
    { id: 'gallery-1', type: 'gallery', enabled: true, order: 50, config: {...} },
    { id: 'rsvp-1',    type: 'rsvp',    enabled: true, order: 90, config: {...} }
  ],
  theme: { id: 'pastel-pop', version: 3, overrides: { accentColor: '#e9407b' } },
  seo: { title, description, ogImage },
  sharing: { mode: 'guests-only' | 'link' | 'public', ttlDays, maxReshares }
}
```

* **Registry** (`src/domain/sections.js`) declares, per type: allowed config keys, defaults,
  validation, entitlement requirement (`gallery`, `rsvp`, `gifts`, `video`, `music`),
  whether it needs media, and which renderer module implements it.
* **Validation** is server-side and authoritative; unknown keys are dropped (the same
  defensive posture as today's `sanitizeConfig`). Invalid sections are rejected with a
  field-level error, never silently coerced into something broken.
* **Limits** stay server-enforced per plan: photo/video/folder counts, custom sections,
  menu options, guest capacity.
* **Versioning**: `schemaVersion` on every site; migrations are forward-only functions in
  `src/domain/migrations/`, run lazily on read or by a batch job.

### Guest renderer

* `GET /api/site/:slug` returns **only** what the visitor is entitled to see:
  `{ site, status, theme, sections, media (signed), gifts (if enabled), rsvpSchema }`.
  Private data (guest list, RSVP results, other guests' claims) is never included.
* The renderer (`public/site/`) is a small shell plus one ES module per section type:
  `init(el, data, ctx)` / `destroy()`. It reuses the proven helpers from `config.js`
  (`themeVars`, `driveImageUrl`, `isSafeUrl`, `splitGuestPhone`) instead of duplicating them.
* Rendering stays client-side initially (no SSR infrastructure): a static shell fetches the
  payload. `configVersion` + `ETag` keep repeat visits cheap and the page still paints from
  defaults if the API is slow.
* `?preview=<signed token>` renders drafts; `noindex` plus `robots.txt` disallow previews.
* Accessibility and performance are acceptance criteria: LCP < 2.5 s on 4G, no layout shift
  from fonts (preconnect + `display=swap`), keyboard-operable gallery and forms.

### Theme engine

* `themes/{themeId}` holds design tokens (colour roles, allowlisted font pairings, radius,
  spacing scale, effect flags) and a `version`.
* A site references a theme and may override **tokens only**, from an allowlist, validated
  as colours/numbers/enum values. No CSS, no HTML, no JavaScript.
* Themes carry `tier` (`free|premium`) and `sectionsSupported`; the entitlement decides what
  a site may select. Saving a theme the site is not entitled to is rejected.
* Tokens compile to CSS custom properties at render time (`themeVars`), exactly as today, so
  the existing visual language survives.
* Preview: `/api/dashboard/sites/:id/theme/preview?theme=…` returns resolved tokens without
  saving; the dashboard applies them live to an iframe.

---

## 7. Identity, roles and access control

### Customer identity

* **Firebase Auth** for customers and staff (email+password, Google, optional phone). The
  server verifies ID tokens with the Admin SDK — the same primitive already used for guests.
* The dashboard uses a **server-set HttpOnly, Secure, SameSite=Lax session cookie**
  (Firebase session cookie, or a short-lived ID token exchanged server-side). This removes
  tokens from `localStorage` and shrinks the XSS blast radius. Cookie-authenticated writes
  require a CSRF double-submit token.
* Guest pages **keep the existing Bearer JWT** (no cookie) so today's flow and share links
  are untouched; guest tokens gain `siteId` and a 24-hour default TTL in Phase 2.
* Staff accounts never share credentials with tenants. Platform access is a separate role
  with MFA and an audit trail.

### Roles

| Role | Scope | Can do |
| --- | --- | --- |
| `platform_owner` | platform | Everything, including refunds, plan definition and staff roles. MFA mandatory. |
| `platform_admin` | platform | Tenants, sites, orders, support actions; cannot change owner/roles or pricing without a second approver. |
| `support` | platform | Read tenant data, resend OTP, reset guest access; writes are audited; no billing changes. |
| `finance` | platform | Payments, refunds, invoices, payouts, reconciliation. |
| `content_manager` | platform | Themes, templates, marketing content, marketplace catalogue copy. |
| `tenant_owner` | tenant | Members, billing, domains, site settings, delete/export. |
| `tenant_manager` | tenant | Guests, RSVP, gifts, media, content, publishing. No billing/domain/member changes. |
| `tenant_editor` | tenant | Content, theme and media only. |
| `tenant_viewer` | tenant | Read-only dashboard (e.g. a planner). |
| `vendor` | own products | Own catalogue, orders addressed to them, fulfilment status, payouts view. |
| `partner` | own referrals | Own referral links, attributed orders, commission statements. |
| `guest` | one site | View that site, RSVP, claim gifts, create/revoke own share links. |
| `share` | one site | Read-only view via a share link; may re-share if allowed. |

Permission keys (checked in handlers, not just the UI): `site.view`, `site.edit`,
`site.publish`, `guests.read`, `guests.write`, `rsvp.read`, `gifts.write`, `media.write`,
`members.manage`, `billing.view`, `billing.manage`, `domain.manage`, `site.export`,
`site.delete`, `platform.tenants.read`, `platform.tenants.manage`, `platform.refunds`,
`platform.payouts`, `platform.audit.read`.

### Rules

* **Least privilege**: the API returns only what the role may see; the dashboard hides what
  it cannot do, and the server independently rejects it.
* **Support access is explicit**: "view as tenant" issues a scoped, read-only, 60-minute
  token, shows a banner in the dashboard, and writes an audit entry with the reason.
* **Session revocation**: the membership document carries `tokenVersion`; bumping it
  invalidates existing sessions on the next request.
* **MFA** is required for `platform_owner`, `platform_admin` and `finance`; optional for
  tenants. TOTP (authenticator app) is preferred over SMS.
* **Guest identity stays phone-based** (as today), because that is what hosts know and what
  invited relatives already use. Email-only invites are a later option, not a replacement.

---

## 8. Media, galleries and privacy

Today's "public Drive link" model cannot meet the privacy requirements for children's data.

### Target model

* `media/{mediaId}` (site-scoped) records the source, type, caption, order, privacy and
  processing state. Sources: `drive` (MVP), `upload` (later object storage), `external`
  (validated https URL, explicit customer consent).
* **Three gallery privacy modes**, chosen per site and enforced server-side:
  * `public` — anyone with the link sees photos (still proxied through us for throttling).
  * `link` — unlisted: the site URL is required; images are served through signed,
    short-lived URLs bound to `siteId`.
  * `guests-only` — media requires a valid guest/share session for that site.
* **Signed media URLs**: `/api/media/:siteId/:mediaId?exp=…&sig=HMAC(siteId:mediaId:exp)`.
  The proxy validates the signature, checks entitlement/status, then streams from Drive or
  storage with Range support (the existing iOS-friendly behaviour is preserved).
* **Drive stays supported** for MVP because hosts already use it, but the platform must be
  honest about the "anyone with the link" setting: a Drive-hosted gallery cannot be
  guest-only at Google's edge. `guests-only` therefore requires platform-hosted uploads —
  uploads are a *privacy feature*, not just convenience.
* **Drive OAuth + Picker** (Phase 8) replaces folder scraping: the host connects Drive once,
  picks a folder in Google's UI, and we list children via the Drive API with a stored
  refresh token. This removes the brittle HTML scrape and the need to make folders public.
* Uploads: direct-to-storage signed upload URLs, MIME/size limits, image re-encoding to strip
  EXIF (GPS!), virus-scan hook, and a per-plan storage quota.
* **Child-safety controls**: no search indexing of guest-only sites, no tenant directory, no
  download convenience beyond what the host enabled, and a one-click "remove all media"
  action for erasure requests. Media access logs retained 30 days.

---

## 9. Commerce, provisioning and lifecycle

### Catalogue and pricing

* `packages`: duration (`7|15|30|60|90` days), guest capacity, features (gallery privacy,
  custom domain, analytics, music, video, custom sections), base price, tax code.
* `addons`: extra guests (+50), extra duration, premium theme, custom domain, video minutes,
  printed invites (fulfilled by a vendor).
* `pricingRules`: time-boxed discounts, coupon codes, partner rates. All amounts are integer
  paise; **the server recomputes the price on every order and ignores client totals**.
* `coupons`: code, type (percent/fixed), min spend, max redemptions, per-tenant limit,
  validity, stackability rules.

### Checkout

1. `POST /api/billing/quote` → line items + tax + total with a signed `quoteId` (10-minute
   validity) so the price cannot drift silently between quote and pay.
2. `POST /api/billing/orders` → `orders/{id}` in `pending` with `planSnapshot`, `quoteId`,
   `idempotencyKey`, tenant draft and preferred slug.
3. Payment via **Razorpay** (India: UPI, cards, netbanking, wallets; webhooks; signature
   verification). The order is created server-side; the browser receives only the checkout
   payload.
4. `POST /api/billing/webhook` (raw body, signature checked, replay-protected) records a
   `paymentEvents/{gatewayEventId}` document **first** (idempotency), then transitions the
   order.
5. `POST /api/billing/verify` is the browser's optimistic path; it may only confirm what the
   webhook already recorded and never provisions on its own.

### Provisioning state machine

`pending → paid → provisioning → active` (plus `failed`, `refunded`, `cancelled`).

* Triggered by a paid event, or manually by `platform_admin` (comp/offline payment).
* One Firestore transaction: create tenant (if new) → create site → reserve slug → create
  entitlement + subscription → seed default sections/theme → write an audit entry.
* Idempotent by `orderId`; retried by `reconcileJob`; never creates a second site for the
  same order.
* Failure leaves the order `paid` + `provisioning_failed` with an alert; the customer sees a
  "we're finishing your site" state, never a broken slug.

### Entitlements, expiry and renewal

* `entitlements/{siteId}`: `guestLimit`, `validUntil`, `features[]`, `storageBytes`,
  `graceDays` (default 7), `status`.
* Enforced on write (`guestLimit` on add/import, features on save/publish) and on render
  (expired → read-only archive).
* `expiryJob` runs hourly: `expiring-soon` reminders at 7/3/1 days, transition to `expired`
  at `validUntil`, archive 30 days later, then a retention job deletes media but keeps the
  minimal billing record.
* Renewal = a new order that extends `validUntil` (prorated or flat — product decision).
* Refunds: `finance` only; revoke the entitlement at period end (not instantly) unless abuse.

### Invoices and GST

* `invoices/{id}`: sequential numbering per financial year, seller/buyer details, HSN/SAC,
  taxable value, CGST/SGST/IGST split, PDF rendered server-side.
* Gateway fees are recorded separately; a daily reconciliation report compares gateway
  settlements with `payments`.
* The platform GSTIN and address live in `platformSettings`, never in code.

---

## 10. Marketplace and partner modules

### Marketplace (vendors)

* Vendor onboarding: application → KYC-lite (business name, GSTIN optional, bank/UPI) →
  approval → `vendors/{id}` with `status`, `commissionRate`, `categories[]`, `payoutCycle`.
* `products/{id}`: vendor-owned — category, price, stock, images, service area, lead time.
* Customer flow: browse for a site → add to the same cart as a package → one payment →
  `orders/{id}` splits into `orderItems` with `fulfilment: platform|vendor`.
* A vendor sees only their items and the delivery details they need (the *ordering
  customer's* name, phone, address — never the guest list).
* Commissions: `commissionLedger` entries per item (`gross`, `commission`, `net`, `status`);
  payouts batched weekly, approved by `platform_admin`/`finance`, payout reference recorded.
* Disputes and refunds are decided by the platform; the vendor ledger is reversed with a new
  entry, never edited.

### Partner module

* `partnerApplications` → approved `partners/{id}` with code, commission rate, tier.
* Referral capture: `?ref=CODE` sets a first-party 30-day attribution cookie **and** an order
  field; attribution is decided at order creation by the last non-expired touch and stored
  immutably on the order.
* Partner dashboard: clicks, signups, paid orders, commission earned/pending/paid, payout
  history, marketing assets. Customer PII is masked.
* The commission ledger is append-only; corrections are new entries.
* Anti-abuse: self-referral detection (same phone/email/UPI as the partner), refund clawback,
  and a maximum commission per order.

---

## 11. Notifications, analytics and the platform console

* **Transactional messaging** (email + SMS/WhatsApp): order confirmation, payment receipt,
  site live, host-initiated guest invites, RSVP reminders, expiry warnings, magic-link login
  for hosts. One `notifications` outbox document per message with provider id, status and
  retry count; templates are versioned and never render raw guest data into logs.
* **Analytics** (site-scoped, consent-aware): visits, RSVP conversion, gift claims, share
  clicks. Aggregates only; no third-party pixels on guest-only sites by default.
* **Platform console** (`/platform`): tenant search, site status, orders and payments,
  refunds, audited entitlement overrides, theme/package authoring, marketplace approvals,
  partner payouts, audit-log search and operational health. Destructive actions require a
  typed confirmation and are written to `auditLogs`.
* **Audit log**: append-only, tenant- and platform-scoped, with actor, IP, user agent and a
  before/after diff for sensitive changes; 24-month retention.

---

## 12. Non-functional requirements

| Area | Target |
| --- | --- |
| Guest page | p95 API < 300 ms (India region), LCP < 2.5 s on 4G, < 250 KB gzipped JS per page. |
| Dashboard | p95 < 500 ms for list views; **server-side pagination everywhere**. |
| Availability | 99.5% monthly for guest sites; announced maintenance windows. |
| Scale | 1,000 active sites × 250 guests, 20 req/s peak, without redesign; read caching for site payloads. |
| Rate limiting | Durable counters (Firestore/Redis) per IP, phone, site and tenant; in-memory only as a fast pre-check. |
| Caching | Site payload cached in-process + `ETag`, invalidated by `configVersion`; CDN only for public marketing assets. |
| Backups | Daily Firestore export to a separate bucket, 35-day retention, monthly restore drill. Local JSON is dev-only. |
| Observability | Structured JSON logs with `requestId`, `tenantId`, `siteId`; error tracking; `/health` plus `/ready`. |
| Jobs | In-process scheduler guarded by a Firestore lock (single runner) until volume justifies Cloud Tasks. |
| Testing | Unit tests for pricing, entitlements, authz and slug rules; per-route isolation tests; the existing smoke suite extended, not replaced. |
| Secrets | Secret Manager or the host's secret store; no credentials in Firestore, `.data` or the repo. |

---

## 13. Open decisions (need business input before the phase that depends on them)

| # | Decision | Needed by | Recommended default |
| --- | --- | --- | --- |
| D1 | Real production topology (Cloud Run vs CasaOS/Tunnel) and where TLS terminates — and whether that is one shared deployment or one per tenant. | Phase 1 | One deployment on Cloud Run (`asia-south1`) behind Firebase Hosting, shared Firestore, `tenantId`/`siteId` on every document; TLS terminates at Hosting. |
| D2 | Does `/` become marketing immediately, or only after the reference tenant's slug is verified? | Phase 3 | Keep `/` as the reference site until the marketing page ships (P10); then `/` 302s to `/<slug>` for 90 days. |
| D3 | Guest capacity counting (invited guests or RSVP head count) and the plan ladder that uses it. | Phase 5 | Count **invited** guests (`guestLimit`); RSVPs never raise capacity. Plans: 100 / 250 / 500 guests. |
| D4 | Refund policy and whether plans auto-renew. | Phase 6 | No auto-renew: a fixed 90-day term with a 7-day grace. Full refund before provisioning; no refund after provisioning. |
| D5 | Payment gateway account (Razorpay vs alternatives) and GST details. | Phase 6 | Razorpay; GST-inclusive prices with the tax split printed on the invoice. |
| D6 | Hosted media storage provider and per-plan quota/pricing. | Phase 8 | Google Cloud Storage with signed URLs behind the edge cache; quota per plan, Drive kept only as a legacy import path. |
| D7 | Marketplace commission defaults and payout cadence. | Phase 9 | 15 % platform / 85 % vendor; monthly payouts with a 15-day hold after the event date. |
| D8 | Custom-domain provisioning path (Firebase Hosting vs Cloudflare for SaaS). | Phase 9 | Firebase Hosting custom domains, available on the top plan only. |
| D9 | Data-retention period after expiry (30 vs 90 days) and erasure SLA for child data. | Phase 5 | 30 days read-only after expiry with an export offer, then hard delete by job; erasure request honoured within 30 days. |
| D10 | Whether vendors may see event addresses / delivery contacts. | Phase 9 | Released to the vendor only after the order is accepted; masked before that. |