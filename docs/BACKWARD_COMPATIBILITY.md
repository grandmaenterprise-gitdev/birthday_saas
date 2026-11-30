# Backward compatibility contract

The reference tenant — the live Little Munchkins site — is a production customer. Every
phase must leave it working, or ship behind a flag that can be switched back in under five
minutes. This document is the checklist reviewers use to decide whether a change is allowed.

---

## 1. What must never break for the reference tenant

| # | Guarantee | Verified by |
| --- | --- | --- |
| G1 | A guest can open the invitation, enter their number, receive a code and reach the RSVP page | Guest journey suite P4 |
| G2 | The screen-code fallback still appears when SMS fails, in `both` mode | Journey 2 |
| G3 | Extra numbers added by a host map to the original invite and see the same kids | `guestPhones` regression test |
| G4 | A share link opens read-only, never writes an RSVP, and can be revoked | Journey 7 + 8 |
| G5 | Gift claims respect each gift's limit and can be released | Journey 5 |
| G6 | Photos, clips and music still play (Drive-backed, ranged streaming) | Manual smoke + `npm run smoke` |
| G7 | The host can log in and edit config, guests, gifts, media, OTP settings | Dashboard smoke |
| G8 | Existing guests are not asked to re-register or re-enter data | Migration verify script |
| G9 | No guest sees a different site because a second tenant exists | Isolation matrix |
| G10 | Public pages keep their visual identity (themes are additive, not a redesign) | Visual diff at P3 |

---

## 2. URL compatibility

| Today | After P3 | Behaviour during the overlap |
| --- | --- | --- |
| `/` | `/little-munchkins` | `/` continues to render the reference site until the owner decides D2; when it changes, `/` 302s to the slug for 90 days. |
| `/admin` | `/little-munchkins/admin` | `/admin` 301s to the new path; the old path is removed only after the owner confirms the new dashboard is in daily use. |
| `/api/*` | `/api/sites/:siteId/*` | v1 endpoints remain mounted and internally resolve the reference site (see §4). |
| `/api/media/:id`, `/api/music/:id` | unchanged | The Drive proxy keeps its shape; only authorisation is added (signed `exp`/`sig` query once P8 lands). |
| Shared links `/s/:token` (if used) | `/<slug>/s/:token` | Both resolve; the old form redirects with the token intact. |

Reserved-word rules from `MULTITENANT_ARCHITECTURE.md` §5 mean the reference tenant's slug
must not collide (`admin`, `api`, `platform`, `login`, `pricing`, `help` are blocked).

---

## 3. Browser storage compatibility

Guests have `birthday_token`, `birthday_guest`, `birthday_share_token` and `birthday_share`
in `localStorage` (plus the `birthday_country` dial-code preference); hosts have `admin_key`
in `sessionStorage`. These must keep working for the reference tenant after deploy.

* Keep the existing key names; add `siteId` *inside* the stored JSON rather than renaming
  keys. A stored guest without `siteId` is treated as the reference tenant's site.
* `admin_key` is read once, exchanged for a Firebase-backed session, then cleared — so a
  host who reloads after the P2 deploy stays logged in.
* Never clear `localStorage` wholesale as part of a migration; a guest's saved RSVP prefill
  is their property.
* Guest tokens issued before P2 (7-day HS256) are accepted in *legacy verification mode*
  for one token lifetime (7 days) and then rejected. Announce this in the deploy notes so a
  guest who is mid-flow is not logged out by surprise.

---

## 4. API compatibility

**Rule:** v1 is never edited in place once a browser build ships. New behaviour goes to v2,
and v1 is a thin adapter that pins `siteId` to the reference tenant.

| v1 endpoint group | v2 equivalent | Sunset |
| --- | --- | --- |
| `POST /api/check-guest`, `/api/send-otp`, `/api/verify-otp`, `/api/otp/*` | `POST /api/sites/:siteId/...` | P4 |
| `GET /api/config`, `POST /api/rsvp`, `GET /api/rsvp/me` | `GET /api/sites/:siteId/config`, `.../rsvp` | P4 |
| `GET /api/gifts`, `POST /api/gifts/claim`, `/unclaim` | `.../sites/:siteId/gifts` | P4 |
| `POST/GET /api/share*` | `.../sites/:siteId/share*` | P4 |
| `POST /api/admin/*` | `/api/sites/:siteId/admin/*` + `/api/platform/*` | P4 |
| `GET /health` | unchanged (trimmed payload) | never |

**Response shape:** `{ok:true, ...}` on success, `{ok:false, error, details?}` on failure —
unchanged, because both the guest page and the dashboard branch on `ok`. New v2 errors add a
stable `code` field; clients that ignore it keep working.

**Status codes:** v1 keeps 404-with-friendly-message for "not on the guest list" (the UI
depends on `details.notFound`) and 403 for a revoked share. Do not "improve" these in v1.

**Token payload:** v1 guest tokens carry `phone`, `name`, `readOnly`. v2 adds `siteId` and
`tokenVersion`, and drops `name` (re-read from the store). Legacy verification accepts both
for one token lifetime.

**Deprecation process:** announce in `docs/CHANGELOG.md`, send a `Deprecation` header on the
v1 route for one release, then remove once the guest-journey suite runs green against v2.

---

## 5. Data compatibility

* **Additive only.** New tenant documents are added; existing collection names and phone-keyed
  document ids for the reference tenant stay valid (mapped to `sites/{ref}/guests/{phone}`),
  so no guest row has to be rewritten to keep working.
* **Dual-read shim.** Repositories read the new path first, then fall back to the legacy path
  inside a `legacy` adapter. The shim is deleted in P4, not P6 — one phase of grace, no more.
* **No destructive writes.** The migration script copies and verifies; it does not delete the
  source documents. Deletion is a separate, explicitly approved step after P4 sign-off and
  after a verified backup.
* **Ids are stable.** `shareLinks` is the one deliberate re-key (plaintext token → hash,
  S-09). Old tokens keep working through a `legacyToken` field until revoke-all or expiry.
* **Timestamps** move to Firestore `Timestamp`; the shim converts ISO strings on read so
  existing rows do not need rewriting.
* **Sign-in compatibility:** the reference host's existing password keeps working through a
  one-time upgrade path — first successful login rehashes to Argon2id and creates the
  Firebase account mapping. If Firebase Auth is not enabled yet, the hardened password path
  remains behind `ALLOW_LEGACY_ADMIN=1` and is removed at P4.

---

## 6. Media compatibility

* Existing `media` rows keep their `driveId` and continue to stream through the proxy; no
  re-upload is required from the host.
* Thumbnails keep their current URL shape so browser caches stay valid.
* When signed URLs arrive (P8) the proxy accepts unsigned requests **only** for the
  reference tenant during one release, then requires a signature. This is the one place a
  guest-visible URL changes; the page mints the signed URL at render time so nothing stored
  in `localStorage` breaks.
* Nothing may assume the folder-scrape path works forever — the legacy HTML scrape stays as
  a fallback until Drive OAuth is live.

---

## 7. Behavioural invariants a refactor must preserve

These are product decisions, not implementation details. The journey suite asserts each one.

1. A number not on the guest list gets a friendly refusal and **no OTP is spent**.
2. `otp.login` has three modes and the screen-code fallback never appears in `sms` mode.
3. A relative's share session is read-only: no RSVP write, no claim, no name change.
4. Reshare depth is limited, and a resharer cannot reshare deeper than the setting allows.
5. Gift claims are per-guest, limited by `gift.limit`, and releasing a claim frees the unit.
6. Admin "revoke all" invalidates every live link immediately.
7. Deleting a guest also invalidates their token and their live share links.
8. The daily SMS budget refuses sends with a friendly message rather than a silent failure.
9. The site renders with zero guests, zero gifts and no media (empty states, not crashes).
10. `partyMode` copy switches only when the first guest RSVPs — after S-20 the switch happens
    server-side, so the guest payload no longer leaks it.

---

## 8. Intentional breaks (with the phase and the announcement)

| Break | Phase | Why | Notice |
| --- | --- | --- | --- |
| `POST /api/check-guest` no longer returns name/kids before verification | P1 | Guest-list enumeration (S-02) | Deploy note; the UI already asks for OTP next |
| Guest tokens issued before P2 stop working after 7 days | P2 | `tokenVersion` and the `siteId` claim | Deploy note + friendly 401 copy |
| `/admin` moves to `/<slug>/admin` | P2–P3 | Tenancy | 301 redirect, 90 days |
| Share URLs change from `/s/:token` to `/<slug>/s/:token` | P2 | Tenant-scoped routing | Old form redirects |
| Storage-key secrets are no longer read | P3 | S-03 | Boot error names the env var to set |
| Media URLs require a signature | P8 | S-07 | One release of unsigned access for the reference tenant |
| Drive folder scrape replaced by the API | P8 | S-07 | No tenant-visible change if the API path is correct |

Each row is recorded in `docs/CHANGELOG.md` on the day it ships.

---

## 9. Rollback plan

* **Every phase ships behind a flag** (`TENANCY_ENABLED`, `AUTH_V2`, `BUILDER_V2`,
  `MEDIA_SIGNED`, `COMMERCE_ENABLED`) with the old path intact for one release.
* Cloud Run keeps the previous revision, so rollback is a traffic shift, not a redeploy.
* Schema additions are backward compatible: an older revision reading a newer database must
  still boot. If it meets a field it cannot handle, the boot self-check refuses to start
  rather than writing over it.
* Rollback after a data write means restoring the pre-deploy export taken automatically by
  `scripts/backup.js` before any migration run.
* A rollback is a decision, not an incident: record who decided, what was reverted, and what
  the next attempt will change.
