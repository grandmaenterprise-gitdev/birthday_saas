# Changelog

All notable changes to this repository are recorded here. Format loosely follows
[Keep a Changelog](https://keepachangelog.com/); versions refer to the SaaS programme
unless stated otherwise.

## [Unreleased] — Global site defaults, platform notices and a support-ticket hand-off

### Added
- **Global sign-in & demo defaults with per-site overrides.** Super Admin → **Sign-in & demo** now stores one `config/siteSettings` document with `defaults` and `overrides`. The global form controls demo mode, the SMS provider and the Firebase web config for every site that has no override; a single site can still save its own values (`POST /api/super/site-settings`) and return to the global default with **Use global default** (`DELETE /api/super/site-settings/overrides/:tenant`). Global saves resolve each site's effective values and copy them into that tenant's `settings/app`, so every existing request path reads the same document; sites with an override keep it, and new sites provisioned by `lib/provisioning.js` inherit the global defaults. `GET /api/super/site-settings?site=<slug>` reports `source` as `global`, `site` or `legacy-site`. All writes are audited (`site_settings.defaults.update`, `site_settings.update`, `site_settings.override.delete`).
- **Firebase phone sign-in details on Providers.** The Providers section shows the service-account status, project ID, auth domain and app ID from the global web config, links to `#site-settings`, and tests the environment service account through `POST /api/super/firebase-test`. The private service account remains read only from `FIREBASE_SERVICE_ACCOUNT`; the dashboard never stores it.
- **Per-site security limits.** `PUT /api/super/security/overrides/:tenant` saves numeric limits for one site (send `null` for a limit to inherit it again), and `DELETE /api/super/security/overrides/:tenant` clears the site override. The rate limiter resolves the site override first, then the global limits. Both actions are audited and invalidate the platform cache immediately.
- **Global and per-site announcements.** Super Admin → **Banners & notices** manages `banner`, `ticker`, `popup` and `notification` items in `config/announcements`. An item is either global or targeted at one site, with `style` (`info`, `success`, `warning`, `promo`), sort `order`, optional `startsAt`/`endsAt`, dismissibility and a safe CTA link (`https://`, `http://`, `/`, `mailto:` or `tel:`). `public/announcements.js` renders active notices on the landing page, legal pages and every invitation; dismissal keys include `updatedAt`, so editing a notice shows it again. Public `GET /api/announcements?tenant=<slug>` returns only global items plus that site's items, never disabled, expired or future copies. Super CRUD lives behind the Super Admin gate at `/api/super/announcements`.
- **Support-ticket hand-off.** The landing footer's **Open a support ticket** link now points to `/support`, which redirects to `/contact#contact-form` so the visitor lands directly on the existing ticket form.

### Changed
- **The Cashfree connection probe explains environment mismatches.** The test still calls `GET /orders/lm-connection-probe-000001` (404 or 2xx means the keys authenticated, 401/403 means they were rejected). On 401/403 it now probes the opposite Cashfree environment: if that succeeds, the message names the mismatch and tells the admin to change Environment. Failed responses include an excerpt of Cashfree's reply and structured `details` on `lastTest`. When no keys are saved, the test uses `CASHFREE_CLIENT_ID`/`CASHFREE_CLIENT_SECRET` as the same fallback checkout uses.

## [Unreleased] — Policy pages, global email providers and screen-only host sign-in

### Added
- **Theme hide and delete controls.** Super Admin → Themes now has one-click **Hide /
  Publish** and **Delete** actions beside **Configure** and **CSS**. Hidden themes
  disappear from `/start` and Party HQ for new selections while existing sites keep
  their current look. Deleting a theme removes its stylesheet/catalogue entry and
  moves every tenant using it to the site-wide default (`happy-cloud`). The default
  theme cannot be hidden or deleted.
- **Plan suspend and resume controls.** Super Admin → Plans now has a one-click
  **Suspend / Resume** action on every plan. A suspended plan is hidden from the
  public pricing APIs, `/start`, new registrations and new checkouts, while existing
  tenants keep the same plan, limits and entitlements until Super Admin changes them.
  Both actions are audited (`plan.suspend` / `plan.resume`).
- **Sign-out on the public landing page.** A signed-in host now gets a **Sign out**
  button in the landing header and in the account card. It clears the shared
  `__session` identity through `/api/start/logout` and reloads the public page.
- **Plan-controlled extra guest numbers.** Super Admin → Plans & pricing now has
  a **Multiple phone numbers per guest** switch (`multipleGuestPhones`, default
  on for existing plans). Party HQ hides **+ Add another number** and explains
  the limit when the plan disables it; `/api/admin/guests` and the spreadsheet
  import enforce the same rule on write. Editing an existing invite can retain
  its saved extra numbers.
- **RSVP exports in Excel and PDF.** Party HQ → RSVPs now offers a real `.xlsx`
  workbook (written in the browser with no dependency), a print-ready PDF view
  (`Save as PDF` in the browser dialog) and the existing CSV.
- **Marketplace gifts in Party HQ.** The Gifts tab lists published marketplace
  products beside the manual gift form and adds a chosen product to the same
  invitation wishlist, keeping the product photo, price and vendor link.
- **AI copy for the invitation page.** Party HQ → Invitation has an **AI fill**
  card that writes the branding, hero, notes, section headings, RSVP copy and
  child taglines/wishes into the form for review. It uses the existing AI
  Elements provider, budgets and `invitation` entitlement; dates, venue,
  phone numbers, prices and child names are never invented or overwritten.
- **Editable policy pages.** Super Admin → Content can now create pages (for
  example refund, cookie or vendor policies), edit their sections, choose
  `Hidden`, `Footer`, `Header` or `Header + footer` placement, set the sort
  order, publish/unpublish and delete custom pages. The public header/footer
  links are generated from that published navigation, and custom pages are served
  at `/p/<slug>`. Shipped Vendor policy and Shipping policy pages are included
  and editable; built-in legal pages are hidden rather than deleted.
- **Draft-aware legal routes.** `/privacy`, `/terms`, `/contact`,
  `/vendor-policy`, `/shipping-policy` and `/p/<slug>` return the 404 page while
  their content page is a draft.
- **More email providers.** The provider catalogue now includes Brevo,
  SendGrid, Mailgun, Postmark, Zoho Mail, Microsoft 365/Outlook, Google
  Workspace/Gmail, Amazon SES (SMTP) and custom SMTP, alongside Resend. HTTP
  providers use their APIs and SMTP providers use a dependency-free SMTP client
  with STARTTLS/TLS and AUTH LOGIN/PLAIN. The selected provider is used by
  `lib/email.js`; `RESEND_API_KEY` remains the fallback when none is active.
- **Screen-only host and business verification.** The existing `screen` login
  mode now also applies to `/api/start/otp/send` and
  `/api/onboarding/send-otp`; the returned one-time code is shown and filled on
  `/host`, `/start` and the vendor/partner application form. Guest screen codes
  continue to work as before, with the same single-use 10-minute session.
- **Host-only return gifts.** Invitee invitations now link only to the normal
  marketplace; return-gift bundles and the return-gift tab are host-only. The
  host console's shop tab is named **Return gift shop** and opens the gift shop
  with `delivery=host&purpose=return-gift`.
- **Separate photo and video folders.** The host dashboard accepts different
  Google Drive links for photos and videos, previews both, and keeps the legacy
  single-folder link working as a fallback. A visual Google Drive sharing guide
  and a friendly error shadowbox replace technical error text.
- **Automatic guest country code.** The guest form offers a country picker and
  fills `+91` automatically for a 10-digit number; pasted international numbers
  keep their dial code.
- **Plan/expiry requests.** Hosts can ask Super Admin to change plan or extend
  the site for one or more plan periods. The request creates a support ticket
  with the requested plan, current expiry and tenant context.
- **Granular commission tools.** Super Admin → Partners can set commission per
  partner or apply one policy to a selected group. A new **Vendor commission**
  section supports percentage, flat-per-order, flat-per-unit, minimum order
  value/MOQ and subscription terms, globally or per vendor.
- **Plan sale pricing.** Plans can now carry an optional `compareAtPrice` and
  `offerLabel`, edited in Super Admin → Plans & pricing. The regular price is
  shown struck through with a save/discount badge on the landing pricing cards,
  the `/start` plan picker, the checkout summary and Party HQ → Plan, while
  `price` remains the amount checkout charges. A compare price that is not
  strictly higher than the sale price is rejected on save and ignored when
  reading stored data, so coupons, payments and entitlements are unchanged.
- **Site mode + interactive holding pages.** Super Admin → Platform → **Site mode**
  switches the public platform between **Live**, **Maintenance** (HTTP 503) and
  **Coming soon** (HTTP 200 + noindex). Maintenance and Coming soon each have a
  full-screen, animated page with editable eyebrow, badge, headline, highlight,
  message, countdown, two buttons, footer note, progress label and accent colour,
  plus confetti, floating balloons and sparkle layers. Content → **Holding page
  studio** exposes the same designer. Drafts save privately, preview only through
  the authenticated `/api/super/maintenance/preview` route, and publish separately
  from switching the mode on. Existing `{enabled,message}` maintenance documents
  are read without migration.
- **Configurable Buy me a coffee link.** Site mode stores the label, emoji, URL,
  note and two visibility switches. When enabled it appears in the Super Admin
  top bar (and can also be shown on the holding pages). URLs are limited to
  `https://`, `http://`, `/`, `mailto:` or `tel:`; unsafe values are rejected.

### Fixed
- **Super Admin login now survives Firebase Hosting.** The session cookie was named
  `super_admin_session`, but Hosting forwards only the reserved `__session` cookie
  to Cloud Run and strips every other cookie. Login therefore set a cookie the
  browser kept but the API never received, so `/super` looked like a successful
  sign-in followed by 401s. Login, logout, the super-admin gate and the
  partner/marketplace Super Admin guards now share the `__session` name.
  Existing sessions sign in once more after the Cloud Run deploy.
- **Parent OTP sign-in now sticks behind Firebase Hosting.** The parent, vendor,
  partner and tenant-admin consoles each wrote their own cookie
  (`parent_session`, `account_session`, `vendor_session`, `partner_session`,
  `tenant_session_*`), all of which Hosting strips before Cloud Run. `/start`
  therefore verified the OTP successfully and immediately read
  `signedIn:false`, and draft creation answered 401. Every sign-in now writes one
  signed `__session` account token (`phone`/`email`/`vid`/`pid`/`adminTenant`),
  and every guard reads it. Legacy names are accepted read-only during migration;
  a one-time console link writes one token carrying both the owner phone and that
  site's admin scope, so it can open the wizard and Party HQ at once.
- **The Cashfree connection test uses the real order endpoint.** The probe called
  `GET /pg/orders?limit=1`, which Cashfree does not expose, and treated the
  resulting catch-all 404 as success even with wrong keys. It now calls
  `GET /pg/orders/{nonexistent-id}`: 401/403 fail, 404 means authentication
  succeeded and the order simply does not exist.
- **Checkout uses the gateway keys saved in Super Admin.** `paymentProviderFor()`
  read only `CASHFREE_*` environment variables, so a saved live/test gateway could
  disagree with what checkout actually used. It now reads
  `config/gateways` first and falls back to the environment for a fresh install or
  local mock tests; a saved gateway is never replaced by `CASHFREE_MOCK=true`.
- **Browser links use the live public origin.** `/api/auth/session` and
  `/api/start/session` now return same-origin paths (`/admin?site=…`), so an old
  `PUBLIC_URL` can no longer send a host from `birthday.example.com` to a
  `localhost` or `192.168.x.x` address. Server-built links prefer
  `x-forwarded-host`/`x-forwarded-proto`, then the request origin, and only fall
  back to `PUBLIC_URL` when the request itself is internal.
- **Party HQ shows the current site address.** The console builds *Site address*
  and *Copy link* from `window.location.origin` instead of a URL stored at
  checkout time, and the Drive share guide wraps each step in one grid cell so
  bold words no longer overlap the numbered circles.
- **The `/start` preview is preview-only.** A draft site or a valid signed
  `?preview=` link now renders the real invitation immediately instead of asking
  the owner for a guest phone number and OTP. The page marks RSVP/gift actions
  as disabled and keeps the public site's phone gate unchanged.

### Changed
- Provider cards show the transport (`API`, `SMTP` or `Server`) and SMTP config
  fields include host/port/TLS hints. Provider tests now probe SMTP credentials.
- Content API responses include `navigation.header` and `navigation.footer`, and
  the landing/legal page shells replace their static footer links with that
  published list.

### Notes
- `screen` mode deliberately removes possession proof for that site; use it only
  when the host wants no SMS at all. The mode is selected per site in Party HQ
  and is visible to guests/hosts before a code is issued.
- Microsoft 365 and Google Workspace may require an app password or SMTP relay
  credentials; normal account passwords are often blocked by those providers.
- The vendor **subscription** commission mode records the agreed fee and
  interval and sets per-order commission to zero. Recurring invoices are still
  issued by the finance workflow; no automatic subscription debit is scheduled.
- Split photo/video folders require each folder to be shared as “Anyone with the
  link → Viewer”. If only a photo folder is supplied, it is used for clips too,
  matching the previous single-folder behaviour.

---

## [Unreleased] — AI Elements, a subscription-aware AI suite

### Added
- **AI Elements hub.** The parent dashboard’s Theme tab is now **AI Elements**:
  invitation packs, cutout studio, intro-video storyboards, menu planner,
  special-touch ideas, AI themes, backgrounds, website songs and WhatsApp
  statuses. Locked cards stay visible with the plan that unlocks them.
- **Plan entitlements.** Plans now carry an `aiElements` object (nine flags).
  `aiTheme` stays in sync with `aiElements.theme` for the existing theme studio.
  The Super Admin plan editor exposes every toggle and the plan table shows an
  `AI n/9` badge.
- **`GET /api/dashboard/ai-elements`** and
  **`POST /api/dashboard/ai-elements/:elementId/generate`**. Responses include
  plan/lock metadata, daily usage and per-element limits; generated packs are
  stored in the `aiElements` collection.
- **Browser cutout studio.** Samples the photo’s edge colour, removes the
  background with adjustable tolerance/feather and downloads a transparent
  PNG. The image never leaves the device.
- **Invitation card export.** An AI invitation pack can be rendered into a
  1080×1350 PNG using the generated headline, palette and the site’s party
  details, ready to share on WhatsApp or social media.
- **Playable song sketch.** AI lyrics and a safe note-name melody can be
  previewed with the Web Audio API or rendered to a downloadable `.wav`;
  background packs render a live CSS preview.
- **Docs:** `docs/AI_ELEMENTS.md` and the API documentation describe the
  catalogue, plan defaults, safety rules and current media limitations.

### Changed
- `lib/ai-themes.js` now exposes a shared `completeJson` provider transport;
  themes and AI Elements use the same DeepSeek/OpenAI/Anthropic settings.
- Public plan payloads and the dashboard tenant payload include `aiElements` so
  the UI can show the correct lock state before opening the AI tab.
- `npm run check` parses the two new backend modules.

### Notes
- Intro Video produces a production-ready storyboard and voiceover script;
  MP4 rendering still requires a video-generation provider.
- AI Background and Website Song produce safe CSS/audio previews rather than
  uploading generated binary media into a tenant’s Drive folder.

---

## [Unreleased] — Product-photo destinations, regional availability and return-gift bundles

### Added
- **Super Admin product-photo storage** (`/super/dashboard.html#product-storage`).
  Every new vendor photo can go to local disk, a shared Google Drive folder,
  FTP/FTPS or a generic HTTPS upload endpoint. Credentials are AES-256-GCM
  encrypted (`STORAGE_ENCRYPTION_KEY`, falling back to
  `BANK_ENCRYPTION_KEY`), write-only and masked in the console; *Test
  connection* works before uploads are switched back on. A failed provider
  returns the real error instead of silently falling back to local disk.
- **Region/PIN availability everywhere.** Vendors and the Super Admin master
  product editor set `sellAllIndia`, `sellStates[]` and `sellPincodes[]`
  (exact six-digit PINs or `560*` prefixes). `/api/marketplace/products` and
  `/api/marketplace/vendors/:id` filter published products by `state` and
  `pincode`; checkout re-checks the delivery address and rejects an
  out-of-region line with the product name.
- **Invitee Marketplace and Return gifts menus.** Verified guests get both
  links in the invitation header and hero, scoped to the tenant and invitee
  delivery. The host console's gift-shop tab also accepts `state`/`pincode`,
  infers the venue location, shows `wishlistProductIds` and can add a published
  marketplace product to the invitation wishlist via
  `POST /api/dashboard/marketplace/gifts`.
- **Return-gift bundle pricing.** Products can enable `returnGift` with an
  optional unit price, minimum pieces, bundle size and bundle price. The
  storefront, coupon preview and checkout calculate complete bundles at the
  bundle price and the remainder at the unit price, so the bag, coupon and
  payment total always agree. The gift shop keeps a product cache and refuses
  a return-gift line below the vendor's minimum or available stock.
- **Vendor product suspend / resume.** A live product can be hidden from the
  gift shop without archiving it. Suspended products keep their approval and
  return with **Resume**; the vendor product filter and stats count them
  separately.

### Changed
- **Vendor product form controls resolve by name.** `form.elements.length` was
  the form's numeric control count, not the `length` dimension input, so
  opening *Add a product* or *Edit* threw before the modal appeared. The
  dashboard now uses `form.elements.namedItem(...)`; create, edit and archive
  were verified in a headless Chrome pass.
- Product photos are provider-neutral (`{id,url,remoteId,provider}`); the
  public image endpoint redirects HTTPS URLs and streams local files, so old
  images keep working after the destination changes.
- `npm run check` now parses `lib/marketplace/storage.js` and
  `lib/super/product-storage.js`.

### Docs
- `docs/API_DOCUMENTATION.md` documents the storage endpoints, `purpose` /
  `state` / `pincode` filters, the vendor-detail filter, `sell*` / `returnGift`
  product fields and the wishlist endpoint.
- `.env.example` adds `STORAGE_ENCRYPTION_KEY`.

---

## [Unreleased] — Vendor catalogue control, shipping gateway and host delivery

### Added
- **Super Admin catalogue & master product editor.** `#vendors` now has a
  filterable *Catalogue &amp; moderation* tab across every vendor. Each row opens a
  master editor for copy, images, price, sale price, stock, low-stock alert,
  HSN, tags, dimensions, delivery rules, status and vendor assignment. Saves are
  audited as `marketplace.product.master-update`.
- **Shipping control centre** (`#shipping`). One `config/shipping` document
  controls flat/free/live rates, zones, the pickup address, handling fees and
  carrier priority. Adapters: manual, Shiprocket, Shippo, EasyPost, Delhivery
  and a generic HTTPS carrier. Every provider has a safe test action; secrets
  are masked after saving.
- **Live checkout quotes.** `GET /api/marketplace/shipping/quote` runs the same
  calculation as checkout. Shiprocket live serviceability is implemented with an
  automatic fallback to the platform rate table; the order records the provider,
  rate source and any fallback reason.
- **Two delivery targets.** Checkout accepts `deliveryType:'invitee'` or
  `'host'` (birthday host premises). Orders, vendor fulfilment and the Super
  Admin order drawer show the delivery target, shipping provider and ETA.
- **Gift-shop tab in the parent console**, after Partners. It shows the event's
  vendor catalogue and opens `/gift-shop?site=<slug>&delivery=host`, preselecting
  delivery to the birthday host.
- **Vendor product workspace upgrades.** Search, stock filters, six sort modes,
  live/pending/low/out-of-stock KPIs, units sold, low-stock alerts, tags, HSN,
  delivery zones, inline stock updates, storefront preview and draft duplicate.

### Changed
- Product counts are calculated from the whole vendor catalogue, not the current
  filtered page, so badges stay accurate while filters are applied.
- Gift-shop checkout shows a live shipping estimate for a six-digit PIN and the
  selected delivery target before payment.
- `npm run check` now parses the shipping modules and the Phase 4 Super Admin
  module.

---

## [Unreleased] — Sales-assisted custom domains from the Super Admin

### Added
- **Connect a domain to any hosted event** from `/super/dashboard.html#domains`.
  The modal lists every tenant, accepts a bare hostname or URL, shows the CNAME
  record with a copy button, and keeps the event online at `/<slug>` while DNS
  and TLS are prepared. The event picker marks live domains and warns about
  non-active events.
- **`GET /api/super/domains/options`** returns every tenant plus the current
  `DOMAIN_CNAME_TARGET`; **`POST /api/super/domains`** assigns a domain with
  `source:'super_admin'`, `requestedBy`, optional internal notes, global
  cross-tenant conflict checks and same-domain idempotency. Assignment is not
  gated by the plan's `customDomain` entitlement, which is what makes
  sales-assisted launches possible.
- **Forced activation** for apex and proxied DNS that cannot expose a CNAME.
  `POST /api/super/domains/:slug/activate` accepts `{force:true, reason}`, stores
  `activationMode:'forced'` and `forceReason`, and audits both. The dashboard
  asks for confirmation before using it.
- **`www` alias** — an active bare domain also serves `www.<domain>` without a
  second claim; an exact `www` claim still takes precedence.
- **`npm run test:task9`** now covers domain options, invalid input, assignment
  to a plan without the entitlement, idempotency, cross-tenant conflict, DNS
  verification, normal activation, host serving, `www` serving, Firebase
  Hosting's `X-Forwarded-Host` chain, forced activation with a reason, and
  revocation (46 checks).

### Changed
- Domain rows in the Super Admin table show the claim source, requester,
  internal notes, DNS records, SSL provider, last check and a *manual
  activation* badge. Actions are *Check DNS*, *Mark active* / *Activate anyway*
  and *Revoke*.
- `domainView()` exposes `source`, `requestedBy`, `activatedBy`,
  `activationMode`, `forceReason` and `notes` to Super Admin responses;
  parent-initiated requests record `source:'parent'`, and the parent-facing
  `/api/dashboard/domain*` payload omits the internal actor/note fields.

### Docs
- `docs/API_DOCUMENTATION.md` documents the new endpoints, forced activation and
  the `www` alias.
- `docs/DEPLOYMENT.md` adds the Firebase Hosting / Cloud Run / Caddy DNS and TLS
  checklist for connecting a customer domain.

## [Unreleased] — Users and groups in the Super Admin control centre

### Added
- **`Users` section (`/super#users`)** — one directory of every human account on the platform:
  tenant owners/admins (derived from `tenants/<slug>`), marketplace vendors (`vendors`) and
  referral partners (`partners`). Rows are read from the systems that actually authenticate the
  person, so the directory cannot drift from what `/host`, `/vendor` and `/partner` check. The
  table filters by type, status, group and free text, and every row links to a drawer with
  organisation, phone, account id, last sign-in, internal notes, group membership, recent audit
  activity and the useful actions: suspend/reactivate and issue a new password.
- **`Groups` section (`/super#groups`)** — named groups with a description, colour and scope
  (`mixed`, `admin`, `vendor`, `partner`). A group stores its members as `type:id` keys in the
  `userGroups` collection; the user drawer and the group drawer can both add and remove members.
  Deleting a group never deletes an account.
- **`lib/super/users.js`** with eleven routes under the existing `/api/super` RBAC gate:
  `GET /super/users`, `GET /super/users/options`, `GET|PATCH /super/users/:type/:id`,
  `POST /super/users/:type/:id/status`, `POST /super/users/:type/:id/reset-password`,
  `GET|POST /super/groups`, `PATCH|DELETE /super/groups/:id` and
  `POST /super/groups/:id/members`. Notes live in `platformUserProfiles`; every mutation writes
  an `auditLogs` row (`user.status_update`, `user.password_reset`, `user.notes_update`,
  `user.groups_update`, `group.*`) and reset responses carry the new password once, never in the
  audit trail.
- **`scripts/test-users.js`** (`npm run test:users`, 49 checks) — boots a throwaway store with one
  admin, one vendor and one partner, then proves that suspend blocks the real portal sign-in,
  reactivate restores it, password resets work against `/api/admin/login`, `/api/vendor/auth/login`
  and `/api/partner/auth/login`, and group create/rename/membership/delete behave.

### Changed
- Admin rows reuse the existing tenant suspend/unsuspend behaviour (the legacy `/default` site is
  protected); vendor rows write `active|suspended` and partner rows write `approved|suspended`,
  which are the exact values their sign-in guards read.
- Resetting a tenant owner's password writes `config__<slug>/security.passwordHash` with the same
  `sha256(password:JWT_SECRET:admin)` scheme as Party HQ, so the next `/api/admin/login` uses it.

### Fixed
- `public/js/admin.js` assigned through optional chaining in `loadOverview()`
  (`$('ov-attending')?.textContent = …`), an invalid assignment target that stopped the whole
  Party HQ module from parsing. The two nodes are now guarded with an `if` before writing.

## [Unreleased] — A new site's first password is never lost when email is off

### Added
- **Dev-only rescue line for a site with no emailed password.** Provisioning shows a site's
  first password on the checkout success page, and that copy expires (`PAYMENT_RETURN_TTL`,
  7 days). `lib/email.js` already prints `[email] password: …` when it skips a send because
  `RESEND_API_KEY` is unset, but that fallback cannot help when the order carried no email
  address (`missing`) or Resend rejected the send (`failed`). `deliverOrderEmails()` now logs
  `[provision] <slug> has no emailed password (missing|failed). Dev-only first password for
  /admin?site=<slug>: <password>` in exactly those two cases, and only while
  `NODE_ENV !== 'production'`.

### Changed
- Recovering a paid site's Party HQ sign-in is documented as: owner phone → `/host` →
  *Settings → Admin password*, or the `change_me`/`ADMIN_PASSWORD` fallback that applies to the
  legacy `/default` site only.

## [Unreleased] — A site password opens its own Party HQ, and `?site=` survives sign-in

### Fixed
- **Party HQ no longer bounces a password sign-in back to `/host`.** `/admin/party` (and
  `/admin`) were gated on the owner's phone session only, so the site password minted by the
  login card worked for API calls but a reload sent the host to `/host`. `adminCookieTenant()`
  now accepts the site's admin cookie for the page named by `?site=`, and never for another
  site; the owner session still works exactly as before.
- **`?site=` is kept through the host sign-in bounce.** A signed-out `/admin/party?site=<slug>`
  or `/admin?site=<slug>` now redirects to
  `/host?next=%2Fadmin%2Fparty%3Fsite%3D<slug>` instead of dropping the site, so a multi-site
  host lands on the console they asked for rather than the site picker.
- **The Party HQ login card no longer promises `change_me` on paid sites.** Only the legacy
  `/default` site falls back to `ADMIN_PASSWORD`; a paid site has its own generated password.
  The card now shows that explanation plus a *Sign in with the mobile number that owns this
  site* link (`/host?next=…`) for hosts who never received or forgot it, and the *Not your
  site* page offers the same escape hatch to switch accounts.

## [Unreleased] — One click between the dashboard and Party HQ

### Added
- **Two-way jump between the site dashboard and Party HQ.** The dashboard's tab strip carries a
  *🎛 Party HQ ↗* shortcut beside the ⚙️ Admin tab (opens
  `/admin/party?site=<slug>#overview`), and Party HQ's sidebar foot has *🏠 Dashboard*, which
  returns to `/admin?site=<slug>`. Both links carry the current site, so a multi-site host lands on
  the console they were editing instead of the site picker.
- The dashboard shortcut sits in its own `.tab-row`, outside the `role="tablist"`, so keyboard and
  screen-reader users still hear exactly seven tabs.

## [Unreleased] — Every Party HQ element is switchable, not just the section

### Added
- **Element-level control in Super Admin → Admin panels.** `#admin-panels` now opens each Party HQ
  section into a tree of its individual elements — every card, form and table — and each one gets
  its own switch. The catalogue lives in `ADMIN_PANEL_SECTIONS[].items` (`server.js`) with ids like
  `guests.share`, `content.extra`, `ambience.music`, `otp.log` and `settings.activity`, and the same
  ids are stamped on the markup in `public/admin.html` as `data-panel-item`.
- **Element defaults and element overrides.** `PUT /api/super/admin-panels/defaults` accepts
  `{ sections: { guests: { items: { share: false } } } }` (and the flat `{ items: { "guests.share": false } }`
  form); `PUT /api/super/admin-panels/overrides/:tenant` accepts
  `{ panels: { guests: { enabled: "inherit", items: { list: false } } } }`. The site row stores
  `overrides[slug].items["guests.list"]`, so a site can hide one element without touching its
  section, and vice versa. The old bare-boolean payloads still work.
- The control centre's *Site override* card mirrors the tree with inherit / show / hide selects for
  the section and every element, and *Active overrides* lists the element ids it changed.

### Changed
- **The element map travels with the section map.** `GET /api/admin/panels` now answers
  `{ panels, items }`, `GET /api/admin/config` adds `panelItems`, and `sendConsolePage()` stamps a
  second inline script `window.__ADMIN_PANEL_ITEMS__` before `admin.js` runs. `admin.js` gained
  `normalisePanelItems()` and hides every `[data-panel-item]` whose key resolves to `false`; an
  element with no rule stays visible, so existing sites look exactly as they did.
- The `#admin-panels` section header now reads *sections and elements*, the KPI strip counts visible
  elements next to visible sections, and the Party HQ `Settings`/`Invitation` markup wraps its
  earlier loose headings in `panel-item` containers so they can be controlled individually.

### Tests
- `npm run test:task14` grew a 14K block (108 → 118 checks): the element catalogue in the payload,
  the `data-panel-item` markup, `admin.js`'s element filter, hiding one element for every site,
  the resolved `items` map and the pre-render `__ADMIN_PANEL_ITEMS__` stamp, a site element override
  winning without changing the section, and the restore path after the override is deleted.
  `test:task15` 33/0, `test:checkout` 48/0, `test:task9` 30/0 and `test:onboarding` 51/0 still pass.


## [Unreleased] — Back to the previous step; Super Admin sets how long invitees stay signed in

### Added
- **A Back button on every wizard step.** `/start` (and `/vendor/start`, `/partner/start`) now carries a *← Back* control in each step's action row, and the progress stepper is clickable for every step already reached. Navigation never reloads the page: the panels stay in the DOM and only hide, so parent details, children, venue, business fields, Drive links, uploaded photos, theme and plan are still there when the visitor returns. Forward moves are still gated on saving (`advance()` unlocks a step only after it succeeds), and a host who loads `/start` already signed in sees a *Continue* card on step 1 instead of the phone form, so no second OTP is needed to pick up a draft. The helpers are `stepBack()`, `stepTo()` and `advance()` in `public/js/start.js`.
- **Super Admin → Sessions & cookies** (`#sessions`, `GET /api/super/session-policy`). One platform default (`PUT /api/super/session-policy/default`) decides how many days an invitee's sign-in lasts and whether the device remembers it; a single site (`PUT` / `DELETE /api/super/session-policy/tenants/:tenant`) or a partner's whole portfolio (`PUT` / `DELETE /api/super/session-policy/partners/:partnerId`) can override it. Precedence is **site > partner > platform**, the partner is resolved from the active `delegatedTenants` row, and every change is audited. The section also shows the effective rule for any chosen site, and **Sign-in & demo** links to it.
- `GET /api/super/session-policy?site=<slug>` returns the resolved `effective` rule (`days`, `remember`, `source`, `partnerId`) next to the stored defaults and overrides; `/api/config` publishes `session: { days, remember }` so the gate can tell the invitee what to expect.

### Changed
- **Guest tokens are minted with the resolved lifetime.** `/api/verify-otp` and `/api/firebase-session` now go through `mintGuestSession()` and return `expiresIn`, `sessionDays`, `remember` and `sessionSource`; a 30-day site rule produces a 30-day JWT instead of the fixed 7 days. Sessions already issued keep the expiry they were given, so tightening a rule never logs people out mid-party.
- **“Remember the device” is a real cookie-behaviour switch.** With `remember:false` the invitee token is written to `sessionStorage` instead of `localStorage` (`setToken(token, { remember })` in `public/js/api.js`), so closing the tab signs the guest out even inside the day window; `getToken()` reads both stores and `clearToken()` clears both. The guest gate states the resolved rule before the OTP is typed (`#gate-session-note` → `applySessionRule()`), and the page shows a short toast naming the lifetime after sign-in.

### Tests
- `npm run test:task14` grew a 14J block (96 → 108 checks): the Back/Continue markup and helpers, the gate's pre-OTP session note, reading and changing the platform default, a site override winning, the effective resolution after the override is removed, a partner id that does not exist being refused, and a real guest OTP sign-in whose `expiresIn`/`sessionDays`/`remember` match the 30-day, tab-only site rule. The default is restored to 7 days/remembered at the end of the block.

## [Unreleased] — Party HQ shows the real child; platform settings move to Super Admin

### Added
- **Super Admin → Admin panels.** A new control-centre section (`#admin-panels`, `GET /api/super/admin-panels`) sets one default visibility for every Party HQ section — Overview, Guests, RSVPs, Gifts, Invitation, Photos, Background, Fonts & colours, SMS budget, Settings — and lets any single site override it (inherit / on / off). Defaults (`PUT /api/super/admin-panels/defaults`), one site's overrides (`PUT` / `DELETE /api/super/admin-panels/overrides/:tenant`) and every change are recorded in the audit log. The resolved map is stamped into Party HQ as `window.__ADMIN_PANELS__`, returned by `GET /api/admin/panels` and included in `GET /api/admin/config`, and `public/js/admin.js` hides the tab, its panel and its quick-action buttons so a switched-off section can never become the active tab. One parent account owns each site, so a site's map applies to every admin who signs into it.
- **Super Admin → Sign-in & demo.** Demo mode, the SMS provider and the Firebase web config are now edited per site from the control centre (`#site-settings`, `GET` / `POST /api/super/site-settings`, `POST /api/super/firebase-test`). The reads and writes run inside the site's own store scope (`tenancy.withTenant`), so changing one site cannot touch another's `config/settings`. The service account stays environment-only, exactly as before.
- `public/js/config.js` exports `siteKidSlots()` / `siteKidIds()`: this site's children mapped onto the three persona slots (the same mapping `app.js` uses for the invitation), falling back to the three built-in profiles for the legacy site.
- **`npm run check` now really parses the browser modules.** `scripts/check-modules.js` pipes each ESM source through `node --input-type=module --check`; plain `node --check public/super/dashboard.js` exits 0 even on a syntax error in Node 22 (it detects module syntax and stops before reporting), which is how a broken renderer block was able to slip past the old script. The checker covers `admin.js`, `config.js` and `spreadsheet.js` too, which the old list skipped.

### Changed
- **The gift form asks about this site's children, not the demo sisters.** `#gift-kids` is now an empty container filled by `renderGiftKidChoices()` from `siteKidSlots()`: `aarav-birthday` offers *Aarav* (pre-ticked when it is the only child), a three-child site offers its three names. The same helper now drives the guest "invited by" select, the media child select, the offer label in the gifts table and the child-profile cards in the Invitation tab, so no dashboard control can offer a child the site never had. Copy that assumed girls ("For which birthday girl", "Birthday girls", "The girls — heading") is neutral, and the server's gift/`invitedBy` validation messages follow suit.
- **Demo mode, Sign-in & SMS and Firebase project are no longer in the parent's Party HQ.** `public/admin.html` and `public/js/admin.js` drop those cards and their save/test handlers; the settings tab keeps the admin password, the storage mode, the guest link and the activity log, with a short note that the platform settings are managed by Little Munchkins. `POST /api/admin/settings` now answers `403` for a real site (the legacy `/default` site keeps the old API), so a parent cannot change sign-in behaviour through the API either. New sites already ship with demo mode off (`lib/provisioning.js`), so the parent never needed that switch.
- The Invitation tab renders only this site's child profiles and preserves stored profiles for slots that are not on screen, so a one-child save cannot wipe another child's card.
- Party HQ's *Open invite* link and Settings → **Guest link** now name the site (`/aarav-birthday`) instead of the marketing home (`/`), so a multi-site host copies the right address.

### Verification
`npm run test:task14` grew fifteen 14I checks (gift chooser, removed platform cards, panel defaults/override/injection/reset, `/api/admin/panels`, `config.panels`, per-site demo settings, the owner write refusal, new control-centre sections): **96 passed, 0 failed**. `test:task15` 33/0, `test:checkout` 48/0, `test:task9` 30/0 and `test:onboarding` 51/0 all still pass; `npm run check` parses all 14 browser modules for real.

## [Unreleased] — One phone number, several websites

### Added
- **`/host` is the host sign-in page.** `public/host/login.html` (+ `login.js`, `host.css`) is the same phone-code flow the wizard uses (`POST /api/start/otp/send`, `/api/start/otp/verify`), but as a page of its own, with a "you are signed in already" card and a *Use another number* escape. After the code it hands the host to the page that fits the account the server reports: **no site** → `/start` (sign up, build, pay, console), **only an unpaid draft** → `/start?draft=<slug>`, **one or more sites** → `?next=` (default `/admin`, which is a site or the hub). Only same-origin targets are accepted, and `/host` is never one of them.
- **`/admin` is a site picker for a multi-site host.** When the signed-in number owns more than one site, `consoleSitesPage()` renders the hub on the server: one card per site with its name, `/<slug>`, plan, status pill, renewal/expiry (or *Not paid yet*) and its actions — *Open dashboard*, *Party HQ*, *View site*, or *Finish setup* for a draft — plus *+ New site* → `/start`. It is plain HTML, so the hub works with JavaScript off or still loading; `public/js/admin-sites.js` only adds the convenience of submitting the picker on change.
- **A site switcher inside a site's console.** `public/dashboard.html` carries a `.site-switch` picker that `renderSiteSwitcher()` fills from `dashboard.getSites()` (the existing `/api/start/session` list) and hides while the number owns one site; choosing a site navigates to that site's `/admin?site=…`. Its *+ New site* link opens `/start`, and *Sign out* now ends at `/host`.
- **Every emitted console URL names its site.** `tenantsOwnedBy()` returns `dashboardUrl` (`/admin?site=<slug>`) and `siteCount`, so the provisioning emails and `/api/checkout/status` (the success page's *Open my dashboard* link) point at the exact console instead of a hub that would ask the host to pick again.
- `host` is claimed as a platform address: it joins `STATIC_PREFIXES` (`/host/`), `PLATFORM_PAGE_SEGMENTS`, `RESERVED_SLUGS` and the wizard's reserved list in `public/js/config.js`, so nobody can sell `host` as a site slug and `/host/...` is never read as a tenant path.

### Changed
- **A phone number may now own any number of sites, each on its own subscription.** `ownedSitesForPhone()` (active + draft rows for the number) replaces the single-site lookups, and the `409 SITE_LIMIT` refusals are gone from draft creation and from the checkout order flow — a host with a live site can start another one. `/start` no longer blocks such a host: the old gate became a reminder card (*You already host a site*, with *Open my sites* and *pay for this one too*), and `finishParent()` lands the new site on `/admin?site=<slug>`.
- **`?site=` is a request, not an authorisation.** `/admin?site=…` and `/admin/party?site=…` must name one of the signed-in number's own slugs; anything else answers `403` *Not your site*. Without a slug, exactly one live site opens straight into its console (the old behaviour, so a one-site host never meets a picker), two or more open the hub, no site at all redirects to `/start`, and a draft-only account to `/start?draft=<slug>`.
- **Adding a site never bounces back out of the wizard.** The console's *+ New site* and the hub's *Start the assistant* link open plain `/start`, and `/admin` sends a number with no site to `/start` without carrying `?next=/admin` (that combination ping-ponged: `/start` hands a signed-in host to `/admin`, `/admin` hands a host without a site back to `/start`). `start.js` also refuses a console `?next=` while the number owns no live site — `resumeDestination()` — so an old bookmark or email link cannot trap a brand-new host, while a host who already has a site still resumes `/admin` after signing in.
- The legacy addresses keep the site they already named: `/<slug>/dashboard` → `/admin?site=<slug>` and `/<slug>/admin` → `/admin/party?site=<slug>`, and a one-time `?token=` link (`/slug/dashboard?token=…`, `/admin?token=…`) now lands on the console of the site the token belongs to instead of the bare hub.
- The landing header, mobile menu and footer *Log in* / *Parent log in* links open `/host` rather than `/admin`, so a signed-out visitor gets a sign-in page instead of a redirect chain.

### Fixed
- **The welcome email's one-time link was malformed.** `lib/email.js` built it as `${dashboardUrl}?token=…`, which turned `/admin?site=<slug>` into `/admin?site=<slug>?token=…`: the token became part of the `site` value, so the link neither signed the host in nor opened their console. `withQueryParam()` now picks `&` when the URL already has a query.

### Tests
- `npm run test:task14`'s 14H block (81 checks in the suite) now covers the `/host` page and its *Build your first site* link, the `/host?next=` bounce, `/host/start` opening `/start` without a console target, both legacy redirects keeping `?site=`, the second draft and second checkout for one number, the hub (`id="site-select"`) and its plain `/start` assistant link, the console's *+ New site* link, `?site=` opening one site, a foreign `?site=` answering `403`, and `resumeDestination()` refusing to bounce a host without a live site out of the wizard.
- `npm run test:checkout` grew four checks (44 → 48): the fallback log carries `/admin?site=…&token=…`, that link exchanges to its site's console, and the parent session it mints opens the console without a second sign-in.

## [Unreleased] — A Log in button for returning parents

### Added
- **Log in links on the marketing site.** The landing header (next to *Create your site*), the mobile menu and the footer (*Parent log in*) open `/host`, the host sign-in page (they opened `/admin` when this entry was written; see *One phone number, several websites*). There is nothing new to fill in: the phone-code screen signs the host in and hands them their console. The header and menu links hide once the page detects a session (the main CTA already reads *Go to dashboard* by then); the header button also steps aside under 860 px, where the menu carries its own entry.

### Fixed
- **The wizard ignored `?next=`.** `/admin` has answered signed-out visitors with `/start?next=%2Fadmin` since *One number, one website, one sign-in*, but `public/js/start.js` only read `?journey=`, `?plan=` and `?draft=` and then guessed a step. `nextDestination()` now resumes the requested page after a verified code — and on load when the session is already live. It accepts same-origin paths only and refuses the page it is already on, so it can neither be used as an open redirect nor loop back onto itself.
- `npm run test:task14` grew two 14H checks: the landing page carries the `/admin` links, and `start.js` ships the `?next=` handling (70 → 72).

## [Unreleased] — Task 17: guests can add the party to their calendar

### Added
- **"Add to calendar" on the guest page.** The venue card now carries *Google Calendar* (a template link, opens in a new tab) and *Apple / Outlook (.ics)* (a calendar file built in the browser from the party date, venue, description and page link — no server round trip). A site without a party date hides both buttons, so an unfinished invite never offers an empty entry.
- **The buttons are a plan entitlement.** `plans[].addToCalendar` lives in `config/platform` and is editable in the Super Admin **Plans & pricing** editor: an *Add to calendar* checkbox in the plan form, and a `calendar` badge in the plan table. The server resolves the tenant's plan and stamps the flag into `window.__TENANT__.features.addToCalendar`; the guest page only reveals the buttons when it is on.
- `Add to Calendar` is also one of the standard feature bullets, so a plan card can advertise it without typing it by hand.

### Changed
- `lib/platform.js` normalises `addToCalendar` (a stored plan that predates the setting keeps it, so an existing catalogue only has to untick the plans that should not sell it); `DEFAULT_PLANS` ships it on Premium and Grand and off Starter and Classic.
- A site with no plan at all — the legacy demo at `/default`, or a draft opened through the wizard preview — keeps the buttons on, because there is no entitlement to check yet.
- `npm run test:onboarding` grew five 17 checks: the plans API exposes the switch and the bullet choice, the editor flips it both ways, and the guest page's `__TENANT__` payload follows the plan.

## [Unreleased] — One number, one website, one sign-in

### Added
- **`/admin` is the parent console.** It resolves the website from the signed-in phone (or the shared `account_session`) instead of a slug in the URL, renders `dashboard.html` for that site and refuses to open anybody else's. A visitor without a session is sent to `/start?next=/admin`; a parent with only a draft is sent back to `/start?draft=…` to finish and pay for it.
- **`/admin/party`** serves Party HQ (`admin.html`) for the same site. The phone session is the credential: `requireAdmin()` now accepts the owning parent, so no admin password is needed. The legacy password flow is unchanged for `/admin.html` (the reference site) and for API clients.
- **`GET /api/account/session`** returns `{signedIn, name, phoneLast4, email, areas, site}` where `areas` lists every console the identity may open (`/admin`, `/vendor/dashboard`, `/partner/dashboard`).
- **`lib/account-session.js`** mints a shared `account_session` JWT (30 days, `{phone,email,name,vid,pid}`) from every sign-in: parent OTP, vendor email/phone, partner email/phone. Sign-ins that share a phone or email merge; a different person replaces the cookie.

### Changed
- **One number = one website.** `POST /api/start/draft` answers `409` (`details.code: 'SITE_LIMIT'`, `details.adminUrl: '/admin'`) when the phone already owns a live site, and `POST /api/checkout/create-order` / the partner consent checkout refuse a second purchase for the same number. The wizard shows an “You already have a website → open your admin panel” card instead of the steps, and `newDraft` no longer creates an orphaned second draft.
- **One sign-in for every surface.** `parentSession()` also accepts the shared cookie, and `requireVendor()` / `requirePartner()` resolve the vendor/partner row from it (`vid`/`pid`, else phone/email). A person who signs in at `/partner` can therefore open `/admin` and `/vendor/dashboard` without another code — and the reverse.
- `<slug>/dashboard` now `302`s to `/admin` and `/<slug>/admin` to `/admin/party` (owners only; one-time `?token=` links are still exchanged and now also start the parent session). `/dashboard` redirects to `/admin`. The default tenant keeps its legacy pages.
- Every dashboard URL the platform emits points at the console: the welcome email, `/api/checkout/status` (`dashboardUrl`), partner “site live” emails, the Super Admin impersonation link and the AI-theme return URL. `checkout-success.html` opens `/admin?token=…`.
- Signing out of any portal clears the shared identity as well, so one *Sign out* ends the session on every surface. `/api/admin/logout` clears the tenant, parent and account cookies.
- `npm run test:task14` grew a 14H block (55 → 70 checks): owner-only `/admin`, slug → console redirects, Party HQ from the session, the second-site `409`s, and the vendor/partner `/me` calls answering from the shared cookie alone.

## [Unreleased] — Fix: each onboarding journey is its own page

### Changed
- `/start` is now **only** the birthday-site wizard. The vendor store and partner programme moved to their own pages, `/vendor/start` and `/partner/start`, reached by ordinary links (the landing-page footer, the gift shop's *Sell with us* / *Become a vendor*, and each portal's *application* link). The birthday-site / vendor / partner pill buttons that used to sit inside the wizard are **gone**: the wizard no longer advertises the other two services at all, because they are separate services with separate signup flows.
- `public/js/start.js` reads the journey from `location.pathname` (`JOURNEY_PATHS`, `journeyFromLocation()`) instead of a `?journey=` flag or a clicked tab; `switchJourney()` and the tab wiring are gone. The markup is still one file (`public/start.html`), served by all three routes, and the `<body data-journey>` attribute is set from the path before anything renders.
- `/start?journey=vendor` and `/start?journey=partner` (links in older emails, bookmarks and the paid-application `dashboardUrl`) answer `302` to `/vendor/start` / `/partner/start`, keeping any other query string (`?plan=`, `?draft=`). `/vendor/signup` and `/partner/signup` also redirect to the new pages.
- *Sign out* reloads the page you are on, so a vendor or partner stays in their own wizard instead of being sent to `/start`.
- `npm run test:task14` grew five checks (14B/14D/14G, 50 → 55): the three wizard pages answer `200`, the wizard carries no cross-service menu (`journey-tabs` / `/vendor/start` links are absent), the legacy `?journey=` redirect keeps `?plan=`, both signup redirects point at the new pages, and `start.js` has no tab switching left.

## [Unreleased] — Fix: the business step asked for two address forms at once

### Fixed
- `/start` → *Your business details* rendered the vendor block (`Address line 1`, city, state, PIN) **and** the partner block (`Business address`, city, website) simultaneously: `data-vendor-only` / `data-partner-only` had no CSS behind them. On the vendor journey the visible "Business address" box was the partner field, so `line1` stayed empty and the API answered `Enter the street address.` even though an address had been typed. `public/start.html` now hides the inactive block per `body[data-journey]`, and the `<body>` markup carries `data-journey="parent"` as the default.
- The wizard validates the business step before posting (`businessProblems()` mirrors `normalizeBusinessDetails()`), shows the first message and focuses/scrolls to that input, instead of only surfacing the server's toast far from the field.
- `npm run test:task14` grew three 14G checks that guard the journey-scoped hiding rules and the client-side validation.

## [Unreleased] — Task 15: platform-managed Drive uploads

### Added
- `lib/platform-drive.js`: a Google Drive client for the platform's own storage. A service account (`PLATFORM_DRIVE_SA_JSON`, a key path or the JSON itself) uploads into `PLATFORM_DRIVE_ROOT_FOLDER_ID`, creating `Tenant_<slug>` on first use, sharing the folder and every file as *Anyone with the link*, and returning `https://drive.google.com/uc?id=<id>`. Folder ids are cached for 10 minutes and concurrent first uploads share one in-flight `files.create` (no duplicate folders). `deleteFile()` removes the Drive copy; `status()`/`isConfigured()` report why the Drive is off.
- `PLATFORM_DRIVE_SUBJECT` for domain-wide delegation. Service accounts have no storage quota, so a root folder inside a person's *My Drive* needs impersonation; a **Shared Drive** folder works without it.
- `PLATFORM_DRIVE_MOCK=1` (`PLATFORM_DRIVE_MOCK_LOG=…`) — an in-memory Drive with the same API, so `npm run test:task15` runs the whole flow offline.
- `GET /api/super/storage` (Super Admin): `{ ok, storage: { platformDrive: { enabled, mock, rootFolderId, subject, folderPrefix, clientEmail, reason } } }`.
- `npm run test:task15` — 33 checks: unit tests for naming/URLs/locks, the mock-mode upload/delete/config/draft flow, and the local fallback.

### Changed
- `POST /api/dashboard/upload` stores parent photos in the platform Drive when configured and falls back to `public/uploads/<tenant>/` (with a warning) when it is not. The response and the tenant `media[]` row now carry `storage: 'platform-drive' | 'local'` and the Drive `driveId`.
- `DELETE /api/dashboard/upload/:id` also deletes the Drive file (by `driveId`, or parsed from the stored URL) before freeing the plan quota.
- `onboarding.uploadView()` and the config mapping pass `driveId`/`storage` through to `/api/config`, so pages know which photos live on Drive.
- `public/js/start.js` renders Drive photos from `https://lh3.googleusercontent.com/d/<id>=w<width>` (and Drive clips from `/api/media/<id>`) in the upload previews; `renderUploads()` shows the live image instead of a filename chip.
- `.env.example`, `DEPLOY.md` §6b and `.gitignore`/`.dockerignore` cover the new key file (`platform-drive-sa.json`).

### Notes
- Validating against a real Drive needs a service account and root folder; the suite only covers the mock and the fallback.

## [Unreleased] — Task 14: auth fixes, SMS onboarding, secure referrals, multi-kid sites

### Fixed
- Vendor/partner sign-in answered `404 This invitation does not exist.` in the browser. The tenant middleware resolved the request `Referer` (`/vendor/dashboard`) as the tenant slug `vendor`. `/api/vendor/*`, `/api/marketplace/*` and `/api/onboarding/*` are now platform-scoped in `isPlatformApiPath()`, and `tenantSlugFromPath()` ignores platform page segments (this also fixed the gift-shop catalogue when loaded from `/gift-shop`).
- `/vendor` and `/partner` served the legacy signup form (so an approved vendor clicking the login link in the approval email could not sign in). They now open the portal; `/vendor/signup` and `/partner/signup` redirect to the wizard.

### Added
- `lib/application-otp.js` + `POST /api/onboarding/send-otp` / `POST /api/onboarding/verify-otp`: hashed, single-use, rate-limited phone codes in their own platform collection, exchanged for a signed one-hour ticket (works with `DEV_OTP` or Fast2SMS).
- Vendor and partner applications are refused without a verified phone (`phoneTicket`), and the queued row stores `phoneVerified`/`phoneVerifiedAt`. The wizard's business step has the Send OTP → 6-digit code → "✅ Phone verified" flow, and *Save & continue* stays disabled until verified.
- Vendor approval writes `loginEmail`, `emailVerified` and `phoneVerified`; vendor/partner login matches `loginEmail` (falling back to `email`), accepts `active`/`approved` and backfills the field on first sign-in.
- `POST /api/vendor/auth/phone` and `POST /api/partner/auth/phone`: phone + OTP sign-in that mints the same session cookie as email sign-in. The portals have an Email | Phone tab switcher.
- Secure referral codes: `GET /api/super/partners/referral-code` (generate or check a code), `POST /api/super/partners` (create an approved partner directly), and `referralCode` support in partner approval. Codes are 6-12 characters of `A-Z`, `0-9` and `-`, restricted to a reserved-word deny list, and unique across partners and applications. Super Admin → Partners has **+ Add partner** with a 🎲 Generate button.
- Multi-child sites: the wizard asks "How many children are you celebrating?" (1-5+), the landing quick checkout asks the same and reveals one name/age row per extra child. `tenant.kids = [{ id, name, age, turningAge, dateOfBirth, partyDate }]` is stored by both the draft publisher and the direct checkout (`order.kids`), exposed as `window.__TENANT__.kids`, and rendered as one persona card per child (extra children still appear in the hero line). The parent dashboard lists every child and `invitedKids()` resolves to all of them for the RSVP/welcome copy.
- `npm run test:task14` — 50-check isolated suite for the whole 14F checklist.

### Changed
- `package.json` `check` also syntax-checks `lib/application-otp.js`, `scripts/test-task14.js`, `public/js/app.js` and `public/vendor/dashboard.js`.
- `applicationView()` (vendor + partner) exposes `phoneVerified` so Super Admin can see it.
- `provisionTenant()` accepts `parentData.kids` and sets `singleChild` from the count; `publishDraftTenant()` stores both `age` and `turningAge` per child.

### Not done (deferred)
- Google Sign-In for vendors/partners (optional in the brief): no OAuth client is configured, so the tab is intentionally absent.

## [Unreleased] — Task 12: try-before-you-buy onboarding

### Added
- `GET /start` — the unified onboarding wizard (`public/start.html`, `public/js/start.js`) with three journeys: birthday site, vendor store and partner programme.
- Phone sign-in for parents: `POST /api/start/otp/send`, `POST /api/start/otp/verify`, `POST /api/start/logout`, `GET /api/start/session`. Uses `DEV_OTP` locally and Fast2SMS in production; creates a `parentUsers` record with `role: 'parent'` and an httpOnly `parent_session` cookie (30 days).
- Draft sites: parent details create a real `temp-…` tenant with `status: 'draft'`, `tenant.draftDetails`, children, theme and slug preference (`POST /api/start/draft`, `/theme`, `/slug`, `/media`, `GET /api/start/draft`).
- Platform media uploader: `POST /api/dashboard/upload` (raw body, magic-byte sniffing, 12 MB cap) saving to `public/uploads/<tenantId>/`, plus `DELETE /api/dashboard/upload/:id`. Uploads appear on the site gallery and in `/api/config`.
- Draft publishing: `POST /api/start/checkout` creates a `draft-publish` Cashfree order; the existing webhook (`completePaidOrder`) publishes the draft in place via `provisioning.publishDraftTenant()` and redirects the parent to the dashboard.
- Draft guard (12E): a `draft` tenant answers 404 "coming soon" to the public; the owner (phone session or signed `?preview=`) sees the real site with a sticky Publish Now banner. Draft photos are owner-only too.
- Auth-aware landing page (12A): `/api/auth/session` plus a small client script that swaps the hero CTA for a welcome banner + dashboard button and replaces pricing with the subscription/draft state. Pricing CTAs now start `/start`.
- Vendor/partner wizard (12C): `/vendor/signup` and `/partner/signup` open the same wizard; business details, profile, payout, one test product (vendor) and a storefront preview are stored in `onboardingDrafts` and submitted to the existing application queues. Optional activation fees come from `config/platform.onboarding`.
- Plan photo quota (12D): `mediaQuota` on plans (20/50/100/250 defaults), editable in Super Admin → Plans & Pricing and enforced by the upload endpoint and at checkout.
- `npm run test:onboarding` — 46-check isolated suite covering the whole journey, the guard and the vendor/partner applications.

### Changed
- `requireTenantOwnership` also accepts the parent phone session for tenants it owns.
- `/api/plans` and `/api/start/options` expose `mediaQuota`; `/api/config` merges platform uploads into the guest media list and renders draft answers on the fly.
- `tenant` slug reservations now also protect `start`, `uploads`, `preview`, `dashboard`, `super`, `partner`, `vendor`, `consent` and `gift-shop`.

## [Unreleased] — Phase 0: audit & architecture (documentation only)

### Added
- `docs/CURRENT_ARCHITECTURE.md` — verified inventory of the existing single-tenant app.
- `docs/MULTITENANT_ARCHITECTURE.md` — target tenant model, URL strategy, renderer, RBAC, billing, marketplace.
- `docs/DATABASE_DESIGN.md` — Firestore schema, indexes, migration mapping, retention.
- `docs/SECURITY_REVIEW.md` — findings register (S-01…S-24) with evidence and tests, threat model, per-route isolation matrix, compliance notes, fix order.
- `docs/IMPLEMENTATION_ROADMAP.md` — Phase 1–10 plan with acceptance criteria, effort, infra cost, risks and decision gates.
- `docs/BACKWARD_COMPATIBILITY.md` — compatibility and rollback contract (URLs, API, storage keys, data, invariants).
- `docs/API_DOCUMENTATION.md` — every v1 endpoint with auth and error contract, plus the v2 delta.
- `docs/DEPLOYMENT.md` — environments, env inventory, release/migration/rollback runbooks, backup/DR, tenant provisioning.
- `docs/IMPLEMENTATION_STATUS.md` — deliverable tracker, phase board, findings summary, readiness verdict, next actions.
- `docs/README.md`, this changelog.

### Changed
- Nothing in the runtime. No application code, configuration, DNS, Firebase project or data
  was modified. Within the documentation set: API endpoints and payloads were re-verified
  against `server.js` (guest config projection, OTP start/cancel/fallback, gift and share
  shapes, admin routes), the local port in examples corrected to 4000, security findings
  re-mapped to phases (S-16→P3, S-18→P5, S-21→P1, S-22→P7, S-23→continuous, S-24→P1), the
  stored collection field lists re-checked against the writers (`allowedUsers`, `rsvps`,
  `gifts`, `giftClaims`, `shareLinks`, `otpSends`, `settings`), one decision
  list (D1–D10) shared by §13 of the architecture, the roadmap and the status board, and
  effort/cost arithmetic reconciled across documents.

### Security
- No production change. Findings recorded for remediation in later phases.

## [1.0.0] — current production site
- Single-tenant private birthday invitation: guest sign-in (Firebase phone auth or SMS OTP),
  RSVP, gift registry with claims, shared read-only invites, photo/video/audio media,
  Google-Drive-backed galleries, and an admin dashboard (guests, RSVP, gifts, content,
  media, ambience, fonts, OTP, settings). See `README.md`.
