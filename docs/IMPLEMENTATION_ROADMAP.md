# Implementation roadmap

**Rules of engagement:** each phase ends with a working, deployable product and a green
`npm run smoke` + `npm test`. Nothing is deployed, no DNS is touched and no production data
is migrated without explicit owner approval. Phases are ordered so the platform is safe
before it is multi-tenant, and multi-tenant before it charges money.

**Effort figures** are engineering days for one experienced full-stack developer, including
tests and review but excluding design/content work and third-party approvals.

---

## 1. Overview

| Phase | Theme | Effort | Gate to pass |
| --- | --- | --- | --- |
| P1 | Safety hardening (no schema change) | 3–5 d | S-01/02/03/10/11/13/14/20/21/24 closed; reference site still works |
| P2 | Tenancy core + auth/RBAC | 10–14 d | Isolation matrix §7 green; reference tenant migrated in a scratch project |
| P3 | Builder, section registry, public site | 12–16 d | A new tenant can build and publish a site at `/<slug>` |
| P4 | Guest experience parity (OTP, RSVP, gifts, share) | 10–12 d | Every existing guest flow works against `siteId` |
| P5 | Entitlements, lifecycle, retention | 6–8 d | Expiry/grace/archive/delete proven with a time-travel test |
| P6 | Commerce and provisioning | 10–14 d | Pay → site live, idempotent under duplicate webhooks |
| P7 | Notifications, analytics, platform console | 8–10 d | Support can resolve a tenant issue without database access |
| P8 | Media platform (uploads, Drive Picker, quotas) | 8–10 d | Private gallery provable; EXIF stripped; quota enforced |
| P9 | Marketplace, partners, custom domains | 12–18 d | Vendor order and partner payout reconciled end-to-end |
| P10 | Scale, DR, compliance, GA | 8–10 d | Load test at target, restore drill passed, DPDP checklist signed |

**Total:** ~87–117 engineering days. One developer ≈ 4.5–6 months; two developers in
parallel (P3/P4 and P6/P7 can overlap after P2) ≈ 3 months.

---

## 2. Phase detail

### P1 — Safety hardening · 3–5 days

No schema change, so the reference site keeps working exactly as it does today.

* Refuse to boot with `DEV_OTP` in production; delete `devHint`; scope dev mode to local.
* `/api/check-guest` returns no PII; add the missing rate limiter; stop returning
  name/kids before verification.
* Move the Firebase service account out of the store into the environment/secret manager,
  with a boot assertion and a key rotation.
* Remove the raw-password branch from `requireAdmin`; fail boot on `change_me`.
* Add `helmet` (CSP, HSTS, frame-ancestors), default-deny CORS in production.
* Durable rate-limit counters (or at minimum a Redis/Firestore-backed store) and a
  `TRUST_PROXY` production guard.
* Map errors to codes; stop echoing upstream text; trim `/health`.
* Add `esc()` to `app.js` and a `sanitize()` pass on stored copy.

**Acceptance:** every item above has a test; `npm run smoke` passes; the reference site's
guest journey is unchanged for a real phone.

### P2 — Tenancy core + auth/RBAC · 10–14 days

* Collections and repositories: `tenants`, `sites`, `siteConfigs`, `memberships`, `slugs`,
  `entitlements` skeleton (`lib/store.js` gains `query({where, orderBy, limit, cursor})`).
* `siteResolver` middleware for `/<slug>` and `/api/sites/:siteId/*`; reserved slugs.
* Firebase Auth (email/password + magic link) for hosts; `requireSiteRole(siteId, action)`;
  `tokenVersion`; short access tokens with refresh.
* Argon2id for host passwords (with the one-time rehash path) and a dedicated `OTP_PEPPER`
  for codes; `POST /api/admin/password` requires the current password and bumps
  `tokenVersion` (S-12, S-17).
* Structured logs with a `requestId` and masked phone numbers; PII is removed from `logs`
  (S-15).
* Dashboard moves to `/<slug>/admin`, reads only through repositories.
* Migration tooling (`scripts/migrate-v2.js`, dry-run + verify) and the isolation test suite.
* Legacy admin path stays behind a flag for the reference tenant only (removed in P4).

**Acceptance:** the §7 isolation matrix in `SECURITY_REVIEW.md` is green in CI; a second
synthetic tenant cannot see the reference tenant; the dry-run migration report matches the
expected counts.

### P3 — Builder, section registry and public site · 12–16 days

* `src/sections/*` registry with schema, defaults, renderer and save validator; the current
  hard-coded sections become the first sixteen entries.
* Theme engine (tokens, font pairs, contrast check) and the three or four launch themes.
* Draft/live `configVersion`, atomic publish, preview URL, optimistic concurrency.
* Public renderer: `/<slug>` server-injected payload, cached site payload + ETag, archived
  and expired states, 404 for unknown slugs.
* Marketing page decision (D2): either `/` stays as-is with the reference site linked, or a
  new landing page ships here.

**Acceptance:** a brand-new tenant (created by a script) builds a site with the new builder
and publishes it; the rendered page scores ≥ 90 Lighthouse performance on mobile.

### P4 — Guest experience parity · 10–12 days

* Site-scoped OTP sessions, guest index, RSVP, gifts/claims, share links — port the current
  logic, not a rewrite, so behaviour (screen-code fallback, extra numbers, reshare depth)
  is preserved.
* Re-key RSVPs and claims by `guestId`; keep phone lookup O(1) via `guestIndex`.
* Hashed share tokens; revocation; per-guest live-link cap.
* Guest session tokens with `tokenVersion`; delete-guest invalidates immediately.
* Regression suite: the eight existing guest journeys (invite, OTP, RSVP, food preference,
  gift claim/unclaim, share, reshare, revoked link) run against two tenants.

**Acceptance:** both tenants pass the same guest journey suite; no cross-tenant read is
possible even with a hand-crafted token.

### P5 — Entitlements, lifecycle and retention · 6–8 days

* Plan → entitlement → enforcement (guest limit on add/import, features on save/publish,
  storage on media add).
* Status machine `draft → provisioning → active → expired → archived → deleted`, driven by
  `expiryJob`, with grace days and reminder hooks.
* Retention policy per plan, erasure endpoint, export endpoint, consent record.
* Read-only archive page so an expired site is not a 404 for guests who bookmarked it.

**Acceptance:** a time-travel test (clock injection) walks a site from active to archived to
deleted; every transition emits the expected notification and audit entry; a guest attempting
to write to an expired site gets a clear 403 and no partial write.

### P6 — Commerce and provisioning · 10–14 days

* Catalogue admin (packages, addons, coupons), quote endpoint, order doc, Razorpay checkout.
* Webhook with raw-body signature verification and `paymentEvents` idempotency; `verify`
  never provisions.
* Provisioning transaction, retries, alerting; comp/manual provisioning for support.
* Invoices with GST split and numbering; refunds with finance approval.
* Partner attribution field captured now (programme at P9).

**Acceptance:** duplicate/replayed/out-of-order webhooks produce exactly one site; a failed
provisioning is retried and never creates a second site; refund reverses the entitlement at
period end only.

### P7 — Notifications, analytics, platform console · 8–10 days

* Outbox worker (email + SMS/WhatsApp), versioned templates, retry/backoff, suppression.
* Site analytics from aggregate counters (no third-party pixels on guest pages).
* `/platform` console: tenant search, impersonation **without** PII-by-default, audited
  entitlement override, package/theme authoring, audit search, health.
* Alerting on the five signals named in `SECURITY_REVIEW.md` S-22.

**Acceptance:** support can resolve "my OTP is not arriving" from the console alone; every
console action writes an audit entry with actor and reason.

### P8 — Media platform · 8–10 days

* Object storage (D6), signed direct uploads, MIME/size limits, re-encode + EXIF strip,
  virus-scan hook, quota accounting.
* Drive OAuth + Picker: connect once, store a refresh token, enumerate through the API
  instead of scraping HTML; keep the proxy for range playback.
* Three privacy modes enforced server-side; Drive folders labelled "anyone with the link".
* Signed media URLs with expiry and per-site throttling.

**Acceptance:** a `guests-only` gallery returns 403 without a guest session and 200 with
one, even when the URL is copied; uploads over quota are rejected before bytes are stored;
GPS EXIF is absent from every stored image.

### P9 — Marketplace, partners and custom domains · 12–18 days

* Vendor onboarding, products, cart integration, vendor-visible `orderItems`, commission
  ledger, payout batches with dual approval.
* Partner applications, referral attribution (first-party cookie + order field), partner
  dashboard, self-referral detection, clawbacks.
* Custom domains (D8): hostname claim, verification, TLS, per-domain routing, removal.

**Acceptance:** one purchase containing a plan and a vendor product splits correctly in the
ledger; a partner's payout matches the ledger to the paisa; a custom domain serves the site
over HTTPS and the old slug 301s.

### P10 — Scale, DR, compliance and GA · 8–10 days

* Load test at the §12 NFR targets (1,000 sites × 250 guests, 20 req/s) and tune caching.
* Firestore export/restore drill, documented RTO/RPO, on-call runbook.
* DPDP checklist, privacy policy, terms, grievance officer, processor agreements.
* Accessibility pass (WCAG 2.1 AA on the launch themes), SEO/noindex rules.
* Pricing page, help centre, and the first three paying tenants onboarded manually to prove
  the funnel before any marketing spend.

**Acceptance:** the restore drill succeeds from a cold bucket; the NFR table is met with
headroom; three tenants have paid and published without engineering intervention.

---

## 3. Critical path and parallelisation

```
P1 ──► P2 ──┬─► P3 ──► P4 ──► P5 ──► P6 ──► P7 ──► P8 ──► P9 ──► P10
            └─► (P6 catalogue/webhook scaffolding can start once P2 lands)
```

* P6 (commerce) and P3/P4 (product) can run in parallel with two developers because they
  touch different routes; both depend on P2's repositories.
* P8 (media) must precede P9 (marketplace) only for product images — vendor images can use
  the same storage client.
* P7 (console) benefits from P6 data existing; do not start it before the first paid order
  exists in staging, or the UI will encode guesses.

---

## 4. Infrastructure and running cost

| Item | Choice | At 10 sites | At 100 sites | At 1,000 sites |
| --- | --- | --- | --- | --- |
| Compute | Cloud Run, asia-south1, min-instances 0 | ₹0–300 | ₹1,500–3,000 | ₹8,000–15,000 |
| Firestore | Native mode, asia-south1 | ₹0 (free tier) | ₹300–800 | ₹2,000–5,000 |
| Storage (media) | GCS or R2, 20 GB → 2 TB | ₹50 | ₹300 | ₹2,500 |
| Egress / CDN | public assets, cached | ₹100 | ₹800 | ₹6,000 |
| SMS | ₹0.15–0.25 per message | ₹300 | ₹3,000 | ₹30,000 (pass-through) |
| Email | Resend or SES | ₹0 | ₹500 | ₹3,000 |
| Firebase Auth | free to 10k phone verifications/mo | ₹0 | ₹0–1,500 | ₹5,000+ |
| Domain + DNS | Cloudflare free plan | ₹100 | ₹100 | ₹100 |
| Logs / errors | Cloud Logging + Error Reporting | ₹0 | ₹300 | ₹1,500 |
| **Infra subtotal / month** | | **≈ ₹550–1,000** | **≈ ₹6,800–10,300** | **≈ ₹58,000–68,000** |
| Payment fees | gateway ~2% + GST | variable | variable | variable |

At ₹999–₹2,499 per site, 100 active sites is roughly ₹1.0–2.5 lakh of revenue against about
₹10 k of infrastructure: the model works, but SMS and payment fees must be priced into the
plans rather than absorbed. Media storage grows with adoption and is the first cost that
scales with guests, so quotas from P5 are a margin control, not a technical nicety.

**Manual steps only the owner can do:** Firebase project + billing, Razorpay KYC and the
webhook secret, GST registration details, domain purchase, SMS sender ID / DLT registration
(India), and a Google Cloud OAuth consent screen for Drive access.

---

## 5. Risks and their early warnings

| Risk | Warning sign | Mitigation |
| --- | --- | --- |
| Scope creep in the builder | P3 exceeds 20 days | Ship the registry with the existing sections only; no new section types until a tenant asks. |
| Migration data loss | Dry-run counts differ from live | `scripts/migrate-v2.js` verifies checksums and never deletes the legacy documents until P4 sign-off. |
| Isolation regression | Any new route without a policy test | CI fails the build when a route lacks an annotation (matrix row 15). |
| SMS cost blowout | OTP sends per site rising | Per-site and per-phone budgets from P1/P5, alert at 3× baseline. |
| Gateway rejection / KYC delay | Razorpay onboarding stalls | Keep manual invoicing as a fallback for the first five tenants; decouple P6 from launch. |
| Drive API limits | Picker errors at scale | Migrate new uploads to object storage at P8; Drive stays a legacy import path. |
| Child-data compliance | A school or daycare asks for a DPA | P5 erasure/export + P10 paperwork must exist before outbound sales. |
| Single-developer bus factor | No second reviewer | Documentation in `docs/` is the handover; every phase ends with a runbook update. |

---

## 6. Decisions needed from the owner before each phase

| Decision | Needed before | Default if unanswered |
| --- | --- | --- |
| D1 production topology (single vs per-tenant deployment) and TLS termination | P1 | One deployment on Cloud Run behind Firebase Hosting, shared database, `tenantId` everywhere |
| D2 what `/` shows once sites live at `/<slug>` | P3 | Reference site until the marketing page ships (P10), then `/` 302s to the slug for 90 days |
| D3 guest capacity counting and the plan ladder | P5 | Invited guests only; plans 100 / 250 / 500 guests |
| D4 refunds and renewal | P6 | No auto-renew, 90-day term, full refund before provisioning only |
| D5 payment gateway and GST treatment | P6 | Razorpay; GST-inclusive with the tax split on the invoice |
| D6 media storage target and quota | P8 | GCS with a signed-URL edge cache, quota per plan |
| D7 vendor commission and payout cadence | P9 | 15 % platform / 85 % vendor, monthly payout, 15-day hold |
| D8 custom-domain policy and provisioning path | P9 | Firebase Hosting custom domains, top plan only |
| D9 retention after expiry and erasure SLA | P5 | 30 days read-only, then hard delete; erasure within 30 days |
| D10 vendor visibility of event addresses | P9 | Released only after the order is accepted |

Full decision text with rationale: `MULTITENANT_ARCHITECTURE.md` §13.