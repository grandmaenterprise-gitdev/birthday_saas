# Database design (target Firestore schema)

**Status:** Phase 0 proposal. Today's 12 global collections are described in
`CURRENT_ARCHITECTURE.md` §6; nothing is migrated yet. Access is Admin-SDK only —
`firestore.rules` denies all client reads/writes, so **every rule below is enforced by the
application**, not by the database.

---

## 1. Conventions

| Topic | Convention |
| --- | --- |
| Scope keys | `tenantId` and `siteId` on every business document. Site child data lives in subcollections under `sites/{siteId}`. |
| Document ids | Random (`crypto.randomUUID()` / 20-char base32) for entities; deterministic ids only for natural keys (`slugs/{slug}`, `domains/{host}`, `paymentEvents/{gatewayEventId}`, `guestIndex/{e164}`). Never expose sequential ids. |
| Phone as key | Guests keep a `guestIndex/{E.164}` lookup doc inside the site, but the guest document id is random, so a phone change is an update, not a delete/re-create. |
| Timestamps | All times are ISO-8601 UTC strings (`nowIso()`), consistent with today's code. `createdAt`/`updatedAt` on every document; `deletedAt` for soft delete. |
| Money | Integer **paise** (`amountPaise`), never floats. Currency ISO-4217, currently always `INR`. |
| Enums | Lowercase strings validated in `src/domain`, never ambiguous booleans. |
| Soft delete | `status: 'deleted'` + `deletedAt` + anonymised PII; hard delete only via the retention job after the grace period. |
| Schema version | `schemaVersion` on `sites` and `siteConfigs`; migrations are forward-only functions. |
| Denormalisation | Counters (`guestCount`, `claimed`, `rsvpCount`) and display names may be copied to save reads, but the child document is always the source of truth and counters are repaired by a job. |
| Idempotency | `idempotencyKey` on orders/provisioning; `paymentEvents` keyed by gateway event id. |
| Secrets | Never in Firestore. Service-account keys, gateway secrets and SMTP credentials live in the secret manager/env; documents hold only secret **references**. |

---

## 2. Ownership and access matrix

| Collection | Owner | Read | Write |
| --- | --- | --- | --- |
| `users` | platform | self, platform staff | self (profile), staff (status/roles) |
| `memberships` | tenant | member, tenant owner, staff | tenant owner; staff (audited) |
| `tenants` | platform | members, staff | owner (profile), staff (status/billing) |
| `sites` | tenant | members, staff; guests get a projection via `/api/site/:slug` | owner/manager, staff |
| `siteConfigs` | site | members; public projection for guests | owner/manager/editor |
| `entitlements`, `subscriptions` | platform | owner, finance, staff | payment/provisioning services, finance |
| `orders`, `payments`, `invoices`, `refunds` | tenant + platform | owner, finance | system only; refunds by finance |
| `packages`, `addons`, `pricingRules`, `coupons`, `themes` | platform | everyone (published), staff (drafts) | content/finance/owner |
| `sites/{id}/guests`, `guestIndex`, `rsvps`, `giftClaims`, `shareLinks`, `otpSends`, `activity` | site | members; a guest sees only their own row | members; a guest writes their own RSVP/claims |
| `sites/{id}/gifts`, `media` | site | members; guests see the enabled projection | members |
| `vendors`, `products`, `orderItems` | vendor/platform | vendor (own), customers (published), staff | vendor (own), staff |
| `partners`, `referrals`, `commissionLedger`, `payouts` | platform/partner | partner (own), finance, staff | system; payouts by finance |
| `notifications` | system | staff | system |
| `auditLogs` | platform | staff with `platform.audit.read` | append-only, system |
| `platformSettings` | platform | staff | platform owner |

---

## 3. Migration mapping: today → target

Reference tenant: `tenantId: 'tenant-lm'`, `siteId: 'site-lm'`, slug
`three-little-stars` (final slug is the owner's choice; the mapping is unaffected).

| Today (global) | Target | Transformation |
| --- | --- | --- |
| `config/main` | `siteConfigs/site-lm` (`schemaVersion: 1`, `legacyConfig: true`) | Copied under `legacy` plus a normalised `sections[]` generated from the current section flags and notes placements. The legacy shape stays readable so the current renderer keeps working. |
| `config/security` | **retired** | Replaced by `users` + `memberships` (owner account). The legacy hash is not migrated; the owner sets a password once. Until then the legacy admin path keeps working (Phase 1). |
| `settings/app.demoEnabled` | `siteConfigs/site-lm.demo.enabled` | Field move. |
| `config/main.share` | `siteConfigs/site-lm.sharing` | Field move plus new defaults (`mode`, `ttlDays`, `maxReshares`); the per-link hop limit stops being a global setting. |
| `settings/app.otp` | `platformSettings/otp` (policy) + `sites/site-lm/usage` (counters) | Split policy from per-site consumption; transient maps (`phones`, `ips`) are rebuilt, not migrated. |
| `settings/app.firebase.serviceAccount` | **secret store** | Never migrated into the new model; the credential moves to env/secret manager (S-03). |
| `allowedUsers/{phone}` | `sites/site-lm/guests/{guestId}` + `guestIndex/{phone}` | Random `guestId`; phone normalised; `invitedBy` → `invitedFor[]`; RSVP defaults preserved. |
| `guestPhones/{phone}` | `guestIndex/{phone}.extraOf` | Resolves extra numbers to a guest id. |
| `rsvps/{phone}` | `sites/site-lm/rsvps/{guestId}` | Re-keyed by guest id; `phone`/`name` copied for display; answers preserved. |
| `gifts/{id}` | `sites/site-lm/gifts/{id}` | Same id; `claimed` recomputed from claims, not trusted. |
| `giftClaims/{phone}` | `sites/site-lm/giftClaims/{guestId}` | Map keys are gift ids; `qty` preserved and validated against `totalWanted`. |
| `media/{id}` | `sites/site-lm/media/{id}` | Same id; `privacy` added (default `public` until the host chooses). |
| `shareLinks/{token}` | `sites/site-lm/shareLinks/{sha256(token)}` | Id becomes the token **hash**; the raw token stays only in the link the guest holds. `phone`, `name`, `depth`, `expiresAt`, `views`, `lastViewAt` and the revoke fields are preserved (the hop limit moves into `sharing`), so existing links keep working. |
| `logs/{id}` | `auditLogs/{id}` (host-visible subset) + `sites/site-lm/activity/{id}` | `type/message/meta/at` preserved; retention becomes 24 months instead of 300 rows. |
| `otpSessions`, `otpSends` | not migrated | Ephemeral (10-minute OTPs, 200-row ledger). Rebuilt on demand; migration starts with them empty. |

**Counts to verify after migration** (from the local snapshot; production may differ):
allowedUsers 8 → 8 guests, gifts 6, media 3, giftClaims 2, rsvps 2, shareLinks 53, logs 300.
Guests/RSVPs/claims must match 1:1; any mismatch aborts the run.

---

## 4. Platform-level collections

### 4.1 `users/{uid}` — identity

| Field | Type | Notes |
| --- | --- | --- |
| `uid` | string | Firebase Auth uid (the document id). |
| `email`, `emailVerified`, `phone` | string / bool | Source of truth is Firebase Auth; mirrored here for search. |
| `displayName` | string | Max 80 chars, sanitised. |
| `status` | enum | `active`, `suspended`, `deleted`. |
| `platformRole` | enum | `none` (default), `support`, `finance`, `content`, `platform_admin`, `platform_owner`. |
| `tenantIds` | string[] | Denormalised membership list for fast routing. |
| `mfa` | map | `{enabled, factors[], enrolledAt}`; required for `platform_admin`/`owner`. |
| `tokenVersion` | number | Bumped on password/role change; every JWT carries it and is rejected when stale. |
| `lastLoginAt`, `createdAt`, `updatedAt`, `deletedAt` | ISO string | |

### 4.2 `memberships/{tenantId}_{uid}` — tenant roles

`tenantId`, `uid`, `role` (`owner`, `manager`, `editor`, `contributor`, `viewer`,
`finance`), `siteRoles` (map `siteId → role`, optional narrower scope), `permissions`
(explicit grants/denials), `status` (`invited`, `active`, `revoked`), `invitedBy`,
`invitedAt`, `acceptedAt`, `ver` (permissions version, checked per request).

One user may hold different roles in different tenants; nothing is global except
`users.platformRole`. A tenant must always keep at least one active `owner`
(enforced on demotion/removal).

### 4.3 `tenants/{tenantId}` — customer account (billing entity)

`name`, `type` (`individual`/`business`), `ownerUid`, `primaryPhone`, `email`,
`billing {legalName, addressLines, city, state, pincode, gstin, placeOfSupply}`,
`status` (`active`/`suspended`/`closed`), `siteIds[]`, `partnerId` (attribution, immutable),
`createdAt`, `updatedAt`, `deletedAt`.

### 4.4 `sites/{siteId}` — a published celebration site

`schemaVersion`, `tenantId`, `slug`, `slugHistory[]`, `name` ("Three Little Stars"),
`kids[]` (`{kidId, name, dob, photoRef}`), `event {type, startsAt, endsAt, venue{line1,
line2, city, mapUrl, hideAddress}}`, `status` (`draft`, `provisioning`, `active`,
`expired`, `archived`, `suspended`, `deleted`), `published`, `theme {themeId, version,
tokensOverride}`, `configVersion` (integer, bumped on every config write — drives caching
and ETags), `plan {planId, startedAt, expiresAt}`, `seo {title, description, ogImageRef,
noindex}`, `privacy {galleryMode, guestListVisibility, searchable}`, `counters {guests,
rsvps, media, views}`, `createdBy`, `createdAt`, `updatedAt`, `deletedAt`.

`status` is the only field that decides whether a guest request is served, redirected to
an expiry page, or 404s — never inferred from dates at render time alone (the `expiryJob`
writes the status, the renderer trusts it).

### 4.5 `siteConfigs/{siteId}` — the editable document

| Field | Notes |
| --- | --- |
| `version` | Integer; optimistic concurrency — a save must send the version it read. |
| `sections[]` | `{id, type, order, enabled, props{}}` — validated against the section registry. Max 24. |
| `theme` | `{themeId, version, tokens{}}`. |
| `content` | Host copy: titles, notes, gift intro, thank-you message. |
| `rsvpForm` | `{fields[{key,label,type,required,options[]}], maxPax, deadline}`. |
| `gallery` | `{mode, allowDownload, captionsEnabled}`. |
| `sharing` | `{enabled, mode, ttlDays, maxReshares}`. |
| `demo` | `{enabled}` — replaces `settings/app.demoEnabled`. |
| `customCss` | Sanitised, size-capped; disabled for lower plans. |
| `legacy` | The untouched `config/main` snapshot (migration safety net). |
| `updatedBy`, `updatedAt` | ISO strings. |

Keeping the whole design in one document makes publish atomic and the guest payload a
single read. The document stays far below 1 MB (24 sections ≈ 20 KB).

### 4.6 `slugs/{slug}` — URL reservation

`siteId`, `tenantId`, `status` (`active`, `released`, `blocked`, `reserved`),
`reservedUntil`, `releasedAt`, `history[{siteId, from, to}]`. The **document id is the
slug**, so uniqueness is a transaction, not a query. Reserved words (`admin`, `api`,
`platform`, …) are seeded as `status: blocked` and can never be claimed.

### 4.7 `domains/{host}` — custom domains

`siteId`, `tenantId`, `host` (document id, lowercased), `status` (`pending`, `verifying`,
`active`, `failed`, `removed`), `verification {method, token, checkedAt, attempts}`,
`ssl {provider, issuedAt, expiresAt}`, `createdAt`, `activatedAt`. Only one site may own a
host; moves require releasing it first (audited).

### 4.8 `entitlements/{siteId}` — what the site is allowed to do

`tenantId`, `orderId`, `planId`, `guestLimit`, `storageBytes`, `features[]` (`gallery`,
`gallery-private`, `custom-domain`, `analytics`, `video`, `custom-sections`, `no-watermark`),
`validUntil`, `graceDays`, `status` (`active`, `grace`, `expired`, `revoked`), `source`
(`purchase`, `comp`, `partner`, `migration`), `overrides[]` (`{by, at, reason, changes}`),
`updatedAt`.

### 4.9 `subscriptions/{subscriptionId}` — billing periods

`tenantId`, `siteId`, `planId`, `status` (`trialing`, `active`, `past_due`, `cancelled`,
`expired`), `currentPeriodStart`, `currentPeriodEnd`, `cancelAtPeriodEnd`, `renewalOrderId`,
`gateway {provider, customerId, subscriptionId}`, `history[{from, to, orderId}]`.
Entitlements are derived from subscriptions by the `expiryJob`; a subscription is never
edited in place to change history.

### 4.10 Catalogue: `packages`, `addons`, `pricingRules`, `coupons`, `themes`

| Collection | Key fields |
| --- | --- |
| `packages/{planId}` | `code`, `name`, `durationDays`, `guestLimit`, `storageBytes`, `features[]`, `pricePaise`, `taxCode`, `status` (`draft`/`published`/`retired`), `version`, `effectiveFrom`, `effectiveTo`. |
| `addons/{addonId}` | `code`, `name`, `type` (`guests`, `duration`, `storage`, `feature`, `physical`), `delta`, `pricePaise`, `stackable`, `status`. |
| `pricingRules/{ruleId}` | `scope` (`global`/`plan`/`partner`), `targetId`, `adjustment` (`percent`/`fixed`), `value`, `window{from,to}`, `priority`, `status`. |
| `coupons/{code}` | Uppercased document id, `type`, `value`, `minSpendPaise`, `maxRedemptions`, `perTenantLimit`, `redeemedCount`, `validFrom`, `validTo`, `applicablePlans[]`, `stackable`, `status`. Codes are never enumerable: lookup is by exact id plus a rate limit. |
| `themes/{themeId}` | `name`, `version`, `tokens{}`, `assets{}`, `sectionsSupported[]`, `status`, `previewRef`. Published themes are immutable — a change creates a new version so live sites never shift under the host. |

### 4.11 `platformSettings/{doc}`

`otp` (policy: TTL, max attempts, global hourly/daily SMS budget, per-site budget,
kill-switch), `billing` (gateway refs, GST rate table, invoice prefix, seller details),
`notifications` (provider refs, template versions), `features` (flags), `maintenance`
(`{enabled, message, allowlist}`), `retention` (media/audit/order years), `security`
(session TTLs, password policy). Never contains secrets — only references.

### 4.12 `auditLogs/{logId}` — append-only

`at`, `actor {uid, type: user|system|guest, ip, userAgent}`, `tenantId?`, `siteId?`,
`action` (`site.publish`, `guest.delete`, `entitlement.override`, `payment.refund`, …),
`target {type, id}`, `diff {before, after}` (redacted for PII), `requestId`. Written by a
single `audit()` helper so no route can forget the actor or the request id. Staff read
access is itself audited.

---

## 5. Site-scoped subcollections (`sites/{siteId}/…`)

Subcollections give physical isolation, natural pagination and cheap per-site exports.
Counters that must be transactional live on the parent site document.

### 5.1 `guests/{guestId}`

`guestId`, `firstName`, `lastName`, `nameLower` (for prefix search), `phone` (E.164),
`email?`, `relationship`, `group`, `side`, `tags[]`, `invitedFor[]` (kid ids),
`paxAllowed`, `status` (`invited`, `opened`, `rsvped`, `declined`, `removed`),
`rsvp {attending, pax, answers{}, respondedAt}`, `firstOpenedAt`, `lastSeenAt`,
`invitedBy`, `createdAt`, `updatedAt`. Max `guestLimit` enforced inside the same
transaction that writes the guest and increments `sites/{siteId}.counters.guests`.

### 5.2 `guestIndex/{e164}` — phone lookup

`guestId`, `kind` (`primary`/`extra`), `addedAt`. This is the only document keyed by PII;
it holds no other fields, so a leak of one index document reveals one phone number and
nothing else. Deleting a guest deletes its index documents in the same batch.

### 5.3 `rsvps/{guestId}` — flattened RSVP view

`attending`, `pax`, `answers{}`, `message`, `updatedAt`, `source` (`guest`, `host`).
Kept beside `guests.rsvp` so dashboards can page RSVPs without loading every guest; both
are written in one transaction and the `rsvpCount` counter is incremented only on
attendance *transitions*, not on repeats.

### 5.4 `gifts/{giftId}` and `giftClaims/{guestId}`

`gifts`: `title`, `description`, `imageRef`, `url`, `pricePaise?`, `totalWanted`,
`claimed` (counter), `order`, `status`. `giftClaims`: `items {giftId: qty}`, `note`,
`claimedAt`, `updatedAt`. A claim runs in a transaction that (a) reads the current claim,
(b) recomputes per-gift totals, (c) refuses to exceed `totalWanted`, (d) updates the
counter. Two guests claiming the last unit is the classic race here and is covered by an
isolation/consistency test.

### 5.5 `media/{mediaId}`

`id`, `source` (`drive`/`upload`/`external`), `drive {fileId, mimeType, width, height}`,
`storage {path, bytes, sha256}`, `caption`, `alt`, `order`, `privacy`
(`public`/`link`/`guests-only`), `state` (`pending`/`ready`/`blocked`), `exifStripped`,
`uploadedBy`, `createdAt`. Storage quota is tracked on `entitlements.storageBytes` versus a
`usage.storageBytes` counter updated by the media service, never by a full-collection sum
per upload.

### 5.6 `shareLinks/{sha256(token)}`

`tokenHash`, `createdBy` (`guestId`/`uid`), `depth`, `maxReshares` (a snapshot of
`sharing.maxReshares` at creation), `reshares`, `expiresAt`,
`revokedAt`, `lastUsedAt`, `userAgentHash`. Store only the hash; the raw token is returned
once at creation and never re-readable. Revocation is a status flip, so a leaked link dies
without touching other guests.

### 5.7 `otpSessions/{phoneHash}` and `otpSends/{id}`

Both belong to a site: a code issued for one site cannot be replayed on another (the
current single-phone-keyed design cannot express this). `otpSessions`: `codeHash`,
`expiresAt`, `attempts`, `sentAt`, `ip`, `consumedAt`. `otpSends`: `phoneHash`, `ip`,
`channel`, `providerId`, `status`, `at` — capped per site and pruned after 7 days.
Rate-limit counters live in `sites/{siteId}/usage` and `platformSettings/otp`, never in a
shared hot document.

### 5.8 `activity/{activityId}` — host-facing feed

`at`, `actor`, `type` (`guest.added`, `rsvp.received`, `gift.claimed`, `share.created`,
`site.published`), `message`, `meta`. This is what the current `logs` collection shows in
the dashboard; the security-relevant twin goes to `auditLogs`. Capped at 5,000 rows per
site with a TTL sweep, replacing the "keep 300, delete the rest" loop.

---

## 6. Commerce collections

### 6.1 `orders/{orderId}`

`tenantId`, `siteId?` (null for first purchase), `orderNumber`, `status` (`pending`,
`paid`, `provisioning`, `active`, `failed`, `refunded`, `cancelled`, `expired`),
`customer {name, email, phone, billing{...}}`, `lineItems[]` (`{kind: plan|addon|product,
refId, name, qty, unitPaise, taxPaise, totalPaise, fulfilment: platform|vendor,
vendorId?}`), `planSnapshot` (immutable copy of the package at purchase time),
`quote {quoteId, issuedAt, expiresAt}`, `subtotalPaise`, `discountPaise`, `taxPaise`,
`totalPaise`, `currency`, `couponCode?`, `attribution {partnerId, code, at, landingPath}`,
`idempotencyKey` (unique), `paymentIds[]`, `provisioning {attempts, lastError, siteId}`,
`createdAt`, `paidAt`, `updatedAt`.

`planSnapshot` is why a later price change never rewrites history; `lineItems` are immutable
after payment (refunds create `refunds`, not edits).

### 6.2 `payments/{paymentId}`

`orderId`, `tenantId`, `gateway` (`razorpay`), `gatewayOrderId`, `gatewayPaymentId`,
`amountPaise`, `currency`, `status` (`created`, `authorized`, `captured`, `failed`,
`refunded`, `partially_refunded`), `method`, `feePaise`, `taxOnFeePaise`, `capturedAt`,
`failure {code, description}`, `raw` (trimmed, no card data). One order may have several
attempts; only one may be `captured`.

### 6.3 `paymentEvents/{gatewayEventId}`

`provider`, `eventType`, `receivedAt`, `processedAt`, `signatureOk`, `payloadHash`,
`orderId?`, `result` (`applied`, `duplicate`, `ignored`, `error`). Written **before**
processing so a duplicate webhook is a no-op even if the process crashes mid-way.

### 6.4 `invoices/{invoiceId}`, `refunds/{refundId}`

`invoices`: `number` (per FY sequence), `orderId`, `tenantId`, `seller{}`, `buyer{}`,
`lines[]`, `taxBreakup {cgst, sgst, igst}`, `totalPaise`, `issuedAt`, `pdfPath`,
`status` (`issued`/`void`). `refunds`: `orderId`, `paymentId`, `amountPaise`, `reason`,
`status` (`requested`/`approved`/`processed`/`failed`), `requestedBy`, `approvedBy`,
`gatewayRefundId`, `processedAt`. Refund approval requires `finance` and a second actor for
amounts above a configured threshold.

---

## 7. Vendors, partners and messaging

### 7.1 Marketplace

* `vendorApplications/{id}`: applicant contact, business name, GSTIN, category, city,
  status, reviewer, notes.
* `vendors/{vendorId}`: `ownerUid` (vendor user), `businessName`, `status`
  (`pending`/`approved`/`suspended`), `commissionRate`, `payoutCycle`, `bankRef` (secret
  reference, never the raw account number), `rating {avg, count}`, `serviceAreas[]`.
* `productCategories/{id}`: `name`, `slug`, `order`, `status`.
* `products/{productId}`: `vendorId`, `categoryId`, `title`, `description`, `pricePaise`,
  `stock`, `images[]`, `leadTimeDays`, `serviceAreas[]`, `status`
  (`draft`/`review`/`published`/`retired`), `createdAt`.
* `orderItems/{itemId}` (or embedded `lineItems` + a mirrored subcollection): mirrored
  vendor-visible view with `vendorId`, `orderId`, `delivery {contactName, phone, address}`,
  `fulfilmentStatus` (`new`/`accepted`/`shipped`/`delivered`/`cancelled`), `commissionPaise`,
  `netPaise`. Vendors query only by `vendorId` — the tenant's guest data is never visible.

### 7.2 Partner programme

* `partnerApplications/{id}` → `partners/{partnerId}`: `ownerUid`, `code`
  (unique, document id on `partnerCodes/{code}`), `name`, `status`, `commissionRate`,
  `tier`, `payoutCycle`, `bankRef`, `totals {clicks, signups, paidOrders, commissionPaise}`.
* `referrals/{id}`: `partnerId`, `code`, `visitorHash`, `landingPath`, `at`, `converted`,
  `tenantId?`. Visitor identity is a hash, never a raw IP or phone.
* `commissionLedger/{entryId}`: append-only `{partnerId?, vendorId?, orderId, type:
  earn|adjust|clawback, grossPaise, commissionPaise, netPaise, status: pending|approved|paid,
  payoutId?, createdAt}`.
* `payouts/{payoutId}`: `payeeType` (`partner`/`vendor`), `payeeId`, `periodFrom`,
  `periodTo`, `entryIds[]`, `amountPaise`, `status` (`draft`/`approved`/`paid`/`failed`),
  `reference`, `approvedBy`, `paidAt`.

### 7.3 `notifications/{notificationId}` — transactional outbox

`channel` (`email`/`sms`/`whatsapp`), `template` + `templateVersion`, `to` (masked in
logs), `siteId?`, `tenantId?`, `vars` (already rendered), `status` (`queued`/`sending`/
`sent`/`failed`/`suppressed`), `provider`, `providerId`, `attempts`, `nextAttemptAt`,
`lastError`, `createdAt`, `sentAt`. Workers claim a batch with a transaction, so a retry
can never double-send.

---

## 8. Query patterns, pagination and indexes

Every list endpoint is `?limit=≤100&cursor=<opaque>`; the cursor is the last document
snapshot encoded with an HMAC so clients cannot forge offsets. No endpoint loads a whole
collection — the current `store.getCollection()` pattern is retired.

| Query | Collection | Index |
| --- | --- | --- |
| Sites of a tenant | `sites` | `tenantId ASC, createdAt DESC` |
| Tenant's sites by status | `sites` | `tenantId ASC, status ASC, createdAt DESC` |
| Guest list | `sites/{id}/guests` | `createdAt ASC` (default order) |
| Guest by name prefix | `sites/{id}/guests` | `nameLower ASC` (range `>= prefix, < prefix+\uf8ff`) |
| Guest by group/side | `sites/{id}/guests` | `group ASC, createdAt ASC` |
| RSVP feed | `sites/{id}/rsvps` | `updatedAt DESC` |
| Attending guests | `sites/{id}/rsvps` | `attending ASC, updatedAt DESC` |
| Gallery order | `sites/{id}/media` | `order ASC` |
| Gift list | `sites/{id}/gifts` | `order ASC` |
| Site activity | `sites/{id}/activity` | `at DESC` |
| Tenant orders | `orders` | `tenantId ASC, createdAt DESC` |
| Order queue | `orders` | `status ASC, createdAt ASC` |
| Payments for order | `payments` | `orderId ASC, capturedAt DESC` |
| Partner ledger | `commissionLedger` | `partnerId ASC, createdAt DESC` |
| Pending ledger | `commissionLedger` | `status ASC, createdAt ASC` |
| Vendor items | `orderItems` | `vendorId ASC, createdAt DESC` |
| Audit trail | `auditLogs` | `tenantId ASC, at DESC` / `siteId ASC, at DESC` |
| Outbox worker | `notifications` | `status ASC, nextAttemptAt ASC` |
| Expiring entitlements | `entitlements` | `status ASC, validUntil ASC` |
| Domain verification poll | `domains` | `status ASC, createdAt ASC` |

Deliberately **no** index on guest phone or email across sites: cross-site PII search is
not a feature. Platform search finds a tenant by name/phone, then scopes into the site.

---

## 9. Integrity rules and invariants

1. A guest exists at most once per site per phone (`guestIndex` uniqueness).
2. `counters.guests` equals the number of guest documents with `status != 'removed'`; a
   nightly repair job reports drift instead of silently "fixing" it.
3. `gifts.claimed` never exceeds `totalWanted`; a claim that would exceed it fails with a
   user-visible message, not a silent clamp.
4. A published site always has an `entitlements` document with `status = active|grace`.
5. `orders.totalPaise` equals the sum of `lineItems.totalPaise` minus `discountPaise` plus
   `taxPaise`; a paid order always has at least one `captured` payment.
6. A slug is held by exactly one site; released slugs stay blocked for 90 days.
7. Deleting a guest removes index, RSVP and claim documents in one batch; the activity log
   keeps an anonymised record.
8. No document may contain another tenant's ids in a reference field — validated by the
   repository layer on write (`assertSameTenant()`).
9. `configVersion` increases monotonically; cache keys and ETags derive from it.
10. Secrets never appear in any collection; a CI check greps the migration output for
    `private_key`/`serviceAccount` before it is allowed to run against production.

---

## 10. Retention, backup and capacity

| Data | Retention | Mechanism |
| --- | --- | --- |
| Guest/RSVP/gift/media | Life of the site + plan `dataRetentionDays` after expiry (D9) | `retentionJob` soft-deletes, then hard-deletes after the grace period. |
| `otpSessions` | 24 hours | TTL sweep (hourly job; Firestore TTL policy once available). |
| `otpSends` | 7 days | Prune job. |
| `shareLinks` | Until `expiresAt` + 30 days | Purge job; revoked links are kept 30 days for abuse review. |
| `activity` | 5,000 rows per site | Ring-buffer prune. |
| `auditLogs` | 24 months | Export to cold storage, then delete. |
| `orders`/`invoices` | 8 financial years (Indian tax law) | Never deleted; PII minimised after 24 months. |
| `paymentEvents` | 24 months | Prune after reconciliation is signed off. |
| `notifications` | 90 days | Prune sent rows. |
| Backups | Daily export, 35 days | `gcloud firestore export` to a versioned bucket; restore rehearsed quarterly. |

**Capacity model** (per site, plan limit 250 guests): site 2 KB + `siteConfigs` 20 KB +
guests 250 × 400 B = 100 KB + RSVPs 250 × 600 B = 150 KB + gifts 30 × 500 B + media 60 ×
250 B + activity 5,000 × 300 B = 1.5 MB. **≈ 2 MB per site**, so 1,000 active sites ≈ 2 GB
— comfortably inside Firestore's free/entry tiers; the real cost driver is *reads*, which is
why the guest payload is cached and paginated.

Read budget for a guest page: 1 `siteConfigs` + 1 `sites` + 1 cached theme + 1 media page
(≤ 24 items) ≈ 4 reads, versus today's full-collection loads. Dashboard list views cost one
page (≤ 25) per collection view.

---

## 11. Migration runbook (reference tenant)

1. **Freeze** — announce a read-only window; set `maintenance.enabled` for the reference
   tenant only.
2. **Snapshot** — export the full store (Firestore export or a copy of `.data/store.json`);
   record document counts per collection.
3. **Transform** — `scripts/migrate-v2.js --source=<snapshot> --target=<project> --dry-run`
   writes a JSON report (per-collection counts, generated ids, hashed tokens, warnings).
4. **Review** — diff the report against §3 expectations; any mismatch aborts.
5. **Apply** — same script without `--dry-run`, in a transaction-per-document batch, with
   `migrationId` stamped on every written document.
6. **Verify** — `scripts/verify-migration.js` re-counts, re-hashes share tokens, checks
   guest↔RSVP↔claim 1:1, and confirms every `siteId` matches the tenant.
7. **Cut over** — flip `features.multiTenant` for the tenant; the legacy admin path stays
   enabled until the owner confirms the new dashboard, then is disabled.
8. **Observe** — 14 days of legacy collections kept read-only; the app never writes to them.
9. **Rollback** — delete documents stamped with `migrationId` (no legacy data is mutated),
   flip the flag back, restore from the snapshot if needed. Migration is additive by design,
   so rollback is deletion, not restoration.

The migration is only run against production **after** the Phase 2 isolation tests pass and
with an explicit owner approval — it is not part of Phases 1–2 code delivery.
