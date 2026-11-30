# Implementation status

**Programme:** convert the single-tenant Little Munchkins birthday site into a secure
multi-tenant celebration-site SaaS.
**Current phase:** Phase 0 — audit and architecture. **Status: complete, awaiting approval.**
**Shipped since the audit:** the host portal and multi-site accounts (see §3) and the Party HQ
access controls with per-site platform settings (see §4) — one deployment, one store, one record
per site, and a phone number that may own several sites. Everything in those sections is live in
the code and covered by the automated suites; nothing here has been deployed.

---

## 1. Deliverables

| # | Deliverable | Status | Verified by |
| --- | --- | --- | --- |
| 1 | Code and behaviour audit | ✅ Complete | `CURRENT_ARCHITECTURE.md`; baseline `/health`, `/api/config`, `/` all 200 on the scratch port 4123 (default is 4000) |
| 2 | Target multi-tenant architecture | ✅ Complete | `MULTITENANT_ARCHITECTURE.md` §1–13, including decisions D1–D10 |
| 3 | Database design | ✅ Complete | `DATABASE_DESIGN.md` §1–11, access matrix, migration mapping, invariants |
| 4 | Security review | ✅ Complete | `SECURITY_REVIEW.md` — 24 findings, threat model, isolation matrix, fix order |
| 5 | Phased roadmap with costs | ✅ Complete | `IMPLEMENTATION_ROADMAP.md` — P1–P10, effort, infra cost, risks |
| 6 | Backward-compatibility contract | ✅ Complete | `BACKWARD_COMPATIBILITY.md` — guarantees, URL/API/data rules, rollback |
| 7 | API documentation | ✅ Complete | `API_DOCUMENTATION.md` — all v1 endpoints plus the v2 delta |
| 8 | Deployment runbook | ✅ Complete | `DEPLOYMENT.md` — env inventory, release, migration, DR |
| 9 | Status and index | ✅ Complete | This file and `README.md` |

---

## 2. Phase board

| Phase | Scope | Status | Blocked by |
| --- | --- | --- | --- |
| P0 | Audit and architecture | ✅ Complete | — |
| P1 | Safety hardening (no schema change) | ⏳ Not started | Owner approval; D1 |
| P2 | Tenancy core, auth/RBAC, isolation gate | ⏳ Not started | P1 |
| P3 | Builder, section registry, public site | ⏳ Not started | P2; D2 |
| P4 | Guest experience parity | ⏳ Not started | P3 |
| P5 | Entitlements, lifecycle, retention | ⏳ Not started | P4; D3, D9 |
| P6 | Commerce and provisioning | ⏳ Not started | P2; D4, D5 |
| P7 | Notifications, analytics, console | ⏳ Not started | P6 |
| P8 | Media platform | ⏳ Not started | P3; D6 |
| P9 | Marketplace, partners, custom domains | ⏳ Not started | P6–P8; D7, D8, D10 |
| P10 | Scale, DR, compliance, GA | ⏳ Not started | P9 |

No phase starts without explicit approval; each phase ends deployable and reversible.

---

## 3. Shipped: host portal and multi-site accounts

A phone number is an account, and an account may own any number of sites, each bought with
its own subscription. The console follows the site, not the number.

| Surface | Behaviour |
| --- | --- |
| `/host`, `/host/login` | Host sign-in page (`public/host/`): the same phone-code flow the wizard uses, with a signed-in card and *Use another number*. No site → `/start`; draft only → `/start?draft=<slug>`; sites → `?next=` (default `/admin`). |
| `/host/start` | Signed out → `/host`; signed in → the console or the wizard, chosen by the same rules as `/admin`. |
| `/admin` | One live site → that site's console (one-site hosts never see a picker). Two or more → the server-rendered site hub. No site → `/start`. Draft only → `/start?draft=<slug>`. Signed out → `/host?next=/admin`. |
| `/admin?site=<slug>`, `/admin/party?site=<slug>` | Open that site. The slug must be one the signed-in number owns; anything else is `403` *Not your site*. |
| `/<slug>/admin`, `/<slug>/dashboard` | `302` to `/admin/party?site=<slug>` and `/admin?site=<slug>`, so old bookmarks keep working. |
| `/start` | The wizard. A signed-in host with a site resumes at the details step, so *+ New site* builds another; publishing lands on `/admin?site=<slug>`. |

Model and invariants:

- `ownedSitesForPhone(phone)` is the single source of truth for "which sites does this number own";
  `tenantsOwnedBy()` returns `{ slug, status, dashboardUrl, siteCount }` per site.
- One subscription per site. No `SITE_LIMIT` refusal anywhere: a second purchase for the same
  number provisions a second tenant, and the welcome email links to `/admin?site=<slug>`.
- `?site=` is a request, never an authorisation — ownership is re-checked on every request.
- `host` is a reserved slug, so the portal can never be shadowed by a tenant.
- Adding a site cannot ping-pong: the console's *+ New site* and the hub's *Start the assistant*
  open plain `/start`, `/admin` sends a site-less number to `/start` without `?next=/admin`, and
  `start.js` ignores a console `?next=` while the number owns no live site (`resumeDestination()`).
- One-time links keep their existing query string (`withQueryParam()` in `lib/email.js`), which
  is what previously mangled the welcome-email console link into `/admin?site=<slug>?token=…`.

Verified by `npm run test:task14` (hub, `?site=` ownership and 403, second draft and second
purchase for one number, legacy redirects, host page and landing *Log in* link, no-bounce
wizard) and `npm run test:checkout` (welcome-email console link signs the host in). The full
`node --check` sweep covers the static pages and the host scripts.

Details and the running log: `CHANGELOG.md`.

---

## 4. Shipped: Party HQ access controls and per-site platform settings

The Super Admin now decides what a site's Party HQ shows, and the settings that were never
really the parent's — demo mode, the SMS provider, the Firebase project — live in the control
centre instead of the parent dashboard.

| Surface | Behaviour |
| --- | --- |
| `#admin-panels` (`/api/super/admin-panels`) | One default per Party HQ **section** and, inside it, per **element** (each card, form and table), plus a per-site override (inherit / on / off) for both. `PUT …/defaults`, `PUT` / `DELETE …/overrides/:tenant`; every change is audited. |
| Party HQ (`/admin/party`) | `sendConsolePage()` stamps `window.__ADMIN_PANELS__` and `window.__ADMIN_PANEL_ITEMS__`; `admin.js` hides the tab, its panel, its quick-action links and every card tagged `data-panel-item`. `GET /api/admin/panels` returns `{ panels, items }` and `GET /api/admin/config` returns `panels` + `panelItems` for the legacy `/admin.html` page. |
| `#site-settings` (`/api/super/site-settings`) | Demo mode, SMS provider and Firebase web config per site, read and written inside `tenancy.withTenant()`. `POST /api/super/firebase-test` probes the service account. |
| Party HQ settings tab | Keeps the password, storage mode, guest link and activity log; the platform cards are gone, with a note that support manages sign-in and demo. |

Model and invariants:

- `config/adminPanels` is a platform document (`baseStore`, like `config/flags`): it holds
  `sections[<tab>].enabled` defaults, `sections[<tab>].items[<item>]` element defaults, plus
  `overrides[<slug>][<tab>]` and `overrides[<slug>].items['<tab>.<item>']` exceptions. A missing
  row means *visible*, so upgrading never hides a section or an element by accident.
- Element ids are `section.item` (`guests.share`, `content.extra`, `otp.log`, …) and match the
  `data-panel-item` attributes in `public/admin.html`. The catalogue in `server.js`
  (`ADMIN_PANEL_SECTIONS[].items`) is the single list the control centre, the resolver and the
  markup are checked against. A hidden element stays in the DOM only so its form can still be
  submitted; it is removed from the screen and its tab keeps working.
- Party HQ can only hide a section or element, never widen access: every admin API still authenticates the
  owner (or a delegated partner) itself, and the map is resolved for the site the request names.
  `POST /api/admin/settings` also answers `403` for a real site, so the parent cannot change
  demo/SMS through the old API either (the legacy `/default` site keeps it for smoke tests).
- A site's children drive every "which child?" control (`siteKidSlots()` in `public/js/config.js`):
  the gift form, the invited-by and media selects, the gift table label and the child-profile
  cards. `aarav-birthday` offers Aarav only — never the legacy Shivani/Shivangi/Shivanshi.
- Platform settings are per site: the super routes re-enter the tenant store, so
  `config/settings` for one site cannot be changed from another site's page. The service
  account stays environment-only.

Verified by `npm run test:task14` (118/0): fifteen 14I checks cover the gift chooser, the removed
platform cards, panel defaults/override/injection/reset, `/api/admin/panels`, `config.panels`,
the per-site demo switch, the owner write refusal and the two new control-centre sections; ten
14J checks cover the wizard's Back/Continue navigation and the invitee session policy (see §4b);
ten 14K checks cover the element catalogue, the `data-panel-item` markup, `admin.js`'s element
filter, a platform element default, the resolved `items` map, the pre-render stamp, a site element
override winning, and the restore path.
`test:task15` 33/0, `test:checkout` 48/0, `test:task9` 30/0 and `test:onboarding` 51/0 still pass.
`npm run check` now parses the 14 browser modules for real (`scripts/check-modules.js`); plain
`node --check` silently accepts ESM syntax errors on Node 22.

---

## 4b. Shipped: wizard back navigation and invitee session lifetime

Two gaps from the manual smoke test: a visitor could not step back to fix an answer, and the
invitee sign-in length was a fixed 7 days that only a deployment could change.

| Surface | Behaviour |
| --- | --- |
| `/start`, `/vendor/start`, `/partner/start` | Every step's action row carries *← Back* (`data-back`); the stepper reopens any step already reached. `stepBack()`, `stepTo()` and `advance()` only toggle panels — no reload, no cleared form. A signed-in host sees a *Continue* card on step 1 instead of the phone form. |
| `#sessions` (`/api/super/session-policy`) | Platform default days + “remember the device”, a per-site override, and a per-partner override. `PUT /api/super/session-policy/default`, `PUT` / `DELETE …/tenants/:tenant`, `PUT` / `DELETE …/partners/:partnerId`; every change is audited. `?site=` returns the resolved `effective` rule. |
| Guest sign-in | `/api/verify-otp` and `/api/firebase-session` mint the JWT through `mintGuestSession()` with the resolved lifetime and return `expiresIn`, `sessionDays`, `remember`, `sessionSource`. `/api/config` publishes `session: { days, remember }`. |
| Guest storage | `public/js/api.js` writes the token to `localStorage` when remembered, `sessionStorage` when not, and reads/clears both. |

Invariants:

- Precedence is **site override > partner override > platform default**. The partner is the
  active `delegatedTenants` row for that slug; a partner rule applies to every site it manages
  today, and a per-site row still wins.
- `config/sessionPolicy` is a platform document (`baseStore`), not a tenant document, so one
  save can cover all sites. Only the resolved days/remember reach a tenant's `/api/config`.
- Open sessions are never shortened: the JWT is minted once with its expiry. A new rule applies
  to the next OTP sign-in.
- `remember:false` is the “session cookie” behaviour for the guest token — stored per tab, so
  closing the tab signs the invitee out even inside the day window.
- The wizard's forward gate is unchanged: a step unlocks in the stepper only after its save
  succeeds (`advance()`), so Back can never be used to skip validation.

Verified by `npm run test:task14` 14J (118/0 overall), including a real guest OTP sign-in that
receives a 30-day token with `remember:false` from a per-site rule, and the effective rule
falling back to the 14-day platform default when that override is deleted.

---

## 5. Findings at a glance

| Severity | Count | IDs | Must be closed before |
| --- | --- | --- | --- |
| Critical | 1 | S-01 | P1 ships |
| High | 7 | S-02 … S-08 | S-02/S-03 in P1; S-04–S-06 in P2; S-07 media in P8; S-08 retention in P5 |
| Medium | 11 | S-09 … S-19 (S-09–S-11 are Medium-High) | P1: S-10, S-11, S-13, S-14 · P2: S-12, S-15, S-17 · P3: S-16 · P4: S-09 · P5: S-18, S-19 |
| Low | 5 | S-20 … S-24 (S-20–S-22 are Low-Med) | P1: S-20, S-21, S-24 · P7: S-22 · S-23 continuous |

The two that turn a bug into an incident the moment a second tenant exists are **S-06**
(repositories without tenant scoping) and **S-05** (no token revocation). Both are addressed
in P2 and enforced by the isolation matrix in `SECURITY_REVIEW.md` §7.

---

## 6. Readiness verdict

**Technically ready to start P1.** The existing app is small, dependency-light, already on
Firestore with a local fallback, and its domain model (guests, RSVP, gifts, media, shares)
translates cleanly into per-site subcollections. The migration is additive, so the live site
keeps working while the platform is built underneath it.

**Three things are genuinely not ready:**

1. **Child-data compliance** (S-08) — no consent, retention or erasure. This is a product and
   legal gap, not just code, and it caps how fast tenants can be sold.
2. **Auth** (S-04, S-05, S-17) — one shared password, no revocation, no roles. Acceptable for
   one family; unacceptable for a marketplace.
3. **Media** (S-07) — public-by-construction galleries and an HTML scrape of Drive folders.
   Fine for a private party, fragile and exposing for paying customers.

**Estimated effort to a sellable platform:** 87–117 engineering days (~4.5–6 months solo,
~3 months with two developers), plus owner-side tasks: Firebase billing, payment-gateway KYC,
GST details, domain, SMS/DLT registration.

---

## 7. Decisions needed before the next phase starts

| ID | Decision | Blocks | Default if unanswered |
| --- | --- | --- | --- |
| D1 | Single deployment + shared DB, or one deployment per tenant; where TLS terminates | P1 | One Cloud Run deployment behind Firebase Hosting, `tenantId` everywhere |
| D2 | What `/` shows once sites live at `/<slug>` | P3 | Reference site until P10, then `/` 302s to the slug for 90 days |
| D3 | Guest capacity counting and the plan ladder | P5 | Invited guests only; 100 / 250 / 500 guests |
| D4 | Refunds and renewal | P6 | No auto-renew; fixed 90-day term; refund before provisioning only |
| D5 | Payment gateway and GST treatment | P6 | Razorpay; GST-inclusive with a visible tax split |
| D6 | Media storage target and quota | P8 | Google Cloud Storage + signed URLs |
| D7 | Vendor commission and payout cadence | P9 | 15 % platform; monthly payout, 15-day hold |
| D8 | Custom-domain policy and provisioning path | P9 | Firebase Hosting custom domains, top plan only |
| D9 | Retention after expiry and erasure SLA | P5 | 30 days read-only, then hard delete; erasure within 30 days |
| D10 | Vendor visibility of event addresses | P9 | Released only after the order is accepted |

Full detail and rationale: `MULTITENANT_ARCHITECTURE.md` §13.

---

## 8. Immediate next actions (in order)

1. Owner reads `SECURITY_REVIEW.md` §2 (summary) and §9 (fix order) and approves P1 scope.
2. Decide D1 — it changes nothing in the code for P1, but it changes how P2 is reviewed.
3. Run P1 on a branch: dev-bypass removal, enumeration fix, secret relocation, headers,
   CORS, rate-limit durability, error mapping. Ship to staging first.
4. Re-run `npm run check`, `npm run smoke`, and the existing guest journey manually on
   staging; then promote.
5. Start P2 planning with the isolation matrix as the definition of done.
6. Smoke-test the host portal on staging with two real numbers: a brand-new one (`/start` →
   pay → `/admin` opens the site), and one that already owns a site (`/host` sign-in → *+ New
   site* → pay → `/admin` shows the hub → `?site=` opens each console), including a foreign
   `?site=` (`403`) and an old `/<slug>/admin` bookmark.
7. Before selling several sites per number publicly: check the `.site-switch` picker on a phone
   and decide the per-number view when one of a host's sites expires (D4/D9 cover the term,
   not what the hub shows for an expired site).
8. Exercise the new controls on staging with two sites: switch *Gifts* off for one site from
   **Admin panels**, then open that section and hide a single element (e.g. *Shared invites* in
   *Guests*, or *Photo gallery* in *Background*) for the same site; confirm `/admin/party` drops
   that card while the tab and the other cards stay, and the other site keeps both. Open
   `/admin/party` for a one-child site and confirm the gift form offers only that child; flip
   **Sign-in & demo** for one site and confirm the other site's demo/SMS behaviour is unchanged.
9. On staging, walk `/start` with a fresh number: fill steps 2 and 3, press *← Back* from photos,
   confirm the child/venue fields are still filled, then jump forward with the stepper. Then set
   **Sessions & cookies** for one site only (e.g. 30 days, do not remember) and confirm that site's
   guest stays signed in after a reload but is signed out in a new tab, while another site keeps the
   platform default. A partner override needs a site with an active `delegatedTenants` row.

**No deployment, DNS change, Firebase project change or data migration happens until the
owner approves the phase that contains it.**

---

## 9. Documentation hygiene

`README.md` and `DEPLOY.md` at the repository root describe the app as it is today and remain
accurate. This folder describes the platform it is becoming. Where they disagree, the code
wins; fix the document rather than the reader. Every phase updates: this status file, the
changelog, `API_DOCUMENTATION.md` (endpoint deltas) and `DEPLOYMENT.md` (new env vars,
migration steps).