# Firestore collections and indexes

Little Munchkins stores everything through the Firebase **Admin SDK**. The
browser never talks to Firestore directly, so `firestore.rules` denies every
client read and write. This document lists the marketplace data model and the
indexes the queries actually need.

Deploy rules and indexes with:

```bash
npm run deploy:data
# or
firebase deploy --only firestore:rules,firestore:indexes
```

## Marketplace collections

| Collection | Document id | Purpose | Sensitive fields |
| --- | --- | --- | --- |
| `vendorApplications` | `vapp_*` | Vendor onboarding requests and review state. | `bankDetails` (AES-256-GCM), `panNumber` |
| `vendors` | `vend_*` | Approved vendor accounts, commission rate and bank summary. | `passwordHash`, `bankDetails` (AES-256-GCM) |
| `products` | `prod_*` | Catalogue listings; only `published` rows from `active` vendors are public. | – |
| `marketplaceImages` | `img_*` | Metadata for uploaded product photos. The bytes live in `.data/marketplace-images` locally or the mounted volume in production. | – |
| `marketplaceOrders` | `mord_*` | One document per vendor per checkout, including commission and payout split. | buyer name, email, phone, shipping address, gift note |
| `pendingCarts` | `mkt_*` | Gift-shop checkout before and after payment. Holds only the SHA-256 hash of the return token. | buyer contact, shipping address |
| `commissionLedger` | `cled_*` | Immutable platform commission rows written when an order is paid. | – |
| `payoutRequests` | `payout_*` | Vendor payout requests and super-admin decisions. | `bankSummary` |

Legacy single-tenant collections (`guests`, `gifts`, `media`, `rsvps`, ...)
are documented in `DATABASE_DESIGN.md`.

## Partner programme collections

| Collection | Document id | Purpose | Sensitive fields |
| --- | --- | --- | --- |
| `partnerApplications` | `papp_*` | Partner onboarding requests and review state. | `panNumber`, `gstNumber` |
| `partners` | `partner_*` | Approved partners, referral code and commission terms. | `passwordHash`, `payoutAccountCipher` (AES-256-GCM) |
| `referrals` | `ref_*` | One row per click/sign-up; the same row becomes `converted` when the subscription is paid. | referred phone and email |
| `partnerCommissions` | `pc_*` | Commission ledger with `holdUntil`; written once per paid order. | – |
| `partnerPayouts` | `pp_*` | Partner payout requests and finance decisions. | `accountSummary` (masked) |
| `delegatedTenants` | `dt_<partnerId>_<tenantId>` | Partner-on-behalf access, 90-day expiry and the parent's consent timestamp. | parent phone and email |
| `partnerConsents` | `con_<token>` | 6-digit consent requests; only the SHA-256 hash of the code is stored. | parent phone and email |

Partner collections are platform data: they are never namespaced by
`lib/tenancy.js` and every route uses the raw `baseStore`.

## Partner query patterns and indexes

Partner code follows the same "list then filter in Node" approach as the
marketplace, so a working deployment needs **no composite index**. The
indexes below are the ones to add when the lists grow (or if a Firestore
`where()` query is introduced later):

```
referrals: partnerId ASC, status ASC, createdAt DESC
referrals: referredPhone ASC
partnerCommissions: partnerId ASC, status ASC, createdAt DESC
partnerPayouts: partnerId ASC, status ASC, requestedAt DESC
partnerApplications: status ASC, submittedAt DESC
partnerConsents: partnerId ASC, createdAt DESC
```

`referrals` also benefits from a single-field index on `referredPhone` so the
"one conversion per phone" check can be a query instead of a full scan.
`delegatedTenants` is read by document id (`dt_<partnerId>_<tenantId>`), so it
needs no index at all.

## Query patterns

The marketplace code intentionally does **not** use Firestore `where()` or
`orderBy()`. Every handler calls `baseStore.list(collection)` and filters,
searches, sorts and paginates in Node. This keeps one code path for Firestore
and the local JSON store, and it avoids composite indexes while the catalogue
is small.

Consequences worth knowing:

- Listing a collection reads every document in it. Revisit this before the
  catalogue reaches the low thousands; a `where('status', '==', 'published')`
  query plus cursor pagination is the natural next step.
- Vendor, order and payout views are scoped in code by `vendorId`. The
  `requireVendor` middleware verifies the signed vendor JWT before any read.
- Super-admin routes require the `x-admin-key` header and are never public.

## Composite indexes

No marketplace query needs a composite index today, so
`firestore.indexes.json` only contains the pre-existing media and gift
indexes. If a filtered catalogue query is added later, this is the expected
shape:

```
products: status ASC, vendorId ASC, publishedAt DESC
marketplaceOrders: vendorId ASC, createdAt DESC
payoutRequests: vendorId ASC, requestedAt DESC
vendorApplications: status ASC, submittedAt DESC
```

Add them through the Firebase console or in `firestore.indexes.json` (with
`queryScope: "COLLECTION"`) and deploy with `npm run deploy:data`. Firestore
only creates indexes that a query actually requires; adding unused indexes
costs write latency and storage.

## Operational notes

- `BANK_ENCRYPTION_KEY` must be set in production. Without it the vendor
  application and payout routes return HTTP 503 rather than storing bank
  numbers in clear text. Rotating the key requires re-encrypting
  `bankDetails` in `vendorApplications`, `vendors` and
  `vendors.bankChangeRequest`.
- Product images are accepted only as JPG, PNG or WebP up to 2 MB and are
  validated by magic bytes, not just the `Content-Type` header.
- `pendingCarts` documents are safe to delete after 30 days; paid orders and
  commission ledger rows are financial records and should be retained.
- The platform commission is calculated in paise (`lib/marketplace/model.js`,
  `splitPayment`) so rounding never drifts. Shipping is excluded from the
  commission base.
- Partner commission terms live in `config/platform.commission.partner`
  (`percentage`, `fixedPerReferral`, `fixedPerConversion`, `holdDays`,
  `payoutMinAmount`, `attributionDays`). The defaults are 10%, ₹500, ₹1000,
  15 days, ₹1000 and 30 days.
- Partner payout account details are encrypted with the same
  `BANK_ENCRYPTION_KEY` as vendors. Without it the partner profile route
  returns HTTP 503 in production rather than storing an account number in
  clear text.
- Parent consent SMS uses the existing Fast2SMS OTP route
  (`FAST2SMS_API_KEY`). With `DEV_OTP` set locally, the consent code is
  returned to the partner dashboard instead of being texted; the server
  refuses to start with `DEV_OTP` when `NODE_ENV=production`.

