# Deployment guide

Companion to `DEPLOY.md` (the existing single-tenant Firebase runbook). This document covers
the **target** deployment — environments, configuration, release procedure, migration,
rollback and tenant onboarding — and says clearly which steps are valid today and which
arrive with a later phase.

---

## 1. Environments

| Environment | Purpose | Data | Access |
| --- | --- | --- | --- |
| Local | Development | `.data/store.json` (never Firestore) | developer only |
| Staging | Rehearsal; every migration and phase runs here first | separate Firebase project, synthetic tenants | team |
| Production | Live tenants | Firebase project, real data | on-call + owner |

**Rule:** a schema change is always applied to staging and observed for 24 hours before
production. A migration is never the first thing a new build does.

Production today: Firebase Hosting (static) + Cloud Run `birthday-invite` in `asia-south1`
+ Firestore + Firebase Phone Auth, wired by `firebase.json` rewrites for `/api/**` and
`/health`. After P2 the same shape holds; only routing and collections change.

---

## 2. Configuration inventory

All runtime configuration is environment variables (never `.env` in an image).

| Variable | Required in production | Purpose | Notes |
| --- | --- | --- | --- |
| `NODE_ENV` | yes (`production`) | cache headers, safety checks | P1 refuses to boot with `DEV_OTP` here |
| `PORT` | no (default 4000) | listen port | Cloud Run injects `PORT` |
| `JWT_SECRET` | yes | signs guest/admin/share tokens | 48 random bytes; generator in `.env.example` |
| `ADMIN_PASSWORD` | yes until P3 | first-run reference-tenant password | `change_me` must fail boot (P1) |
| `FIREBASE_SERVICE_ACCOUNT` | yes | Firestore + Auth admin | path or inline JSON; secret manager |
| `FAST2SMS_API_KEY` | only for Fast2SMS mode | OTP SMS | prefer Firebase Phone Auth |
| `PUBLIC_URL` | recommended fallback | absolute share/email links when `x-forwarded-host` is stripped | e.g. `https://littlemunchkins.in` |
| `ALLOWED_ORIGIN` | yes | CORS allowlist | comma-separated; empty means open today (S-14) |
| `TRUST_PROXY` | yes behind Hosting | rate-limit keying | `2` for Hosting → Cloud Run |
| `MEDIA_BASE_URL` | recommended | bypass the 60 s Hosting cap | the Cloud Run URL |
| `LOCAL_STORE_FILE` | never in production | local JSON store path | production uses Firestore |
| `DEV_OTP` | **never** | dev bypass | P1 makes this a boot failure |
| `SEED` | staging only | seeds demo data on boot | must be off in production |
| `DEMO_MODE` | never | legacy flag, ignored by the code | demo mode is a dashboard toggle now |

Test-harness only (read by `scripts/smoke.js`, never by the server):
`SMOKE_BASE` (target URL, default `http://127.0.0.1:4000`) and `SMOKE_FALLBACK_PORT`
(second port used to prove the boot guards). They are safe to leave unset in production but
should not be set there either.

New in later phases: `TENANCY_ENABLED`, `AUTH_V2`, `BUILDER_V2`, `MEDIA_SIGNED`,
`COMMERCE_ENABLED`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`,
`OTP_PEPPER`, `MEDIA_SIGNING_KEY`, `SENTRY_DSN`, `SUPPORT_EMAIL`.

**Secret handling:** store in Google Secret Manager and mount as env vars, or use Cloud Run
`--set-secrets`. Rotate `JWT_SECRET` with a `kid` header and a 24-hour overlap; rotate the
service account key by creating a second key, deploying, then disabling the old one.

---

## 3. Release procedure (every phase)

1. **Freeze:** note the current Cloud Run revision and confirm `/health` is green.
2. **Backup:** `scripts/backup.js` (added in P1) exports Firestore to
   `gs://<project>-backups/<date>/` and records the row counts in the release note.
3. **Migrate (if any):** `node scripts/migrate-v2.js --dry-run` → review the report →
   `--apply` → `--verify`. Verify compares document counts and a checksum of a sample.
4. **Build and deploy the container** to staging, run `npm run check`, `npm test`,
   `npm run smoke`, then the isolation matrix (`npm run test:isolation` from P2).
5. **Promote:** deploy the same image digest to production (no rebuild), shift 100 % traffic.
6. **Post-deploy checks** (§5). Post the result in `docs/CHANGELOG.md`.
7. **Observe** for 30 minutes; keep the previous revision warm for one day.

Hosting-only changes: `npm run deploy` (`firebase deploy --only hosting,…`). Remember the
PowerShell shim issue — use `npm.cmd run deploy` on this machine.

---

## 4. Migration runbook (reference tenant)

Prerequisites: a verified backup, `TENANCY_ENABLED=0`, and a staging dry run that reproduced
the production counts.

1. Create `tenants/reference` and `sites/<ref>` with `siteId`, slug, plan and owner.
2. Copy `config/main` → `sites/<ref>/config/main` (keep the original untouched).
3. Copy guests (`allowedUsers` + `guestPhones`) → `sites/<ref>/guests/*` and build
   `guestIndex/*` keyed by phone.
4. Copy `rsvps`, `giftClaims`, `gifts`, `media`, `shareLinks`, `otpSessions`, `otpSends`
   (short-lived ones may be skipped and allowed to expire).
5. Re-key `shareLinks` to hashed ids with `legacyToken` retained (S-09).
6. Run `--verify`: every guest has an RSVP link, every claim references an existing gift,
   counts match the report.
7. Enable `TENANCY_ENABLED=1` for 1 % of traffic (cookie/header), then 100 %.
8. Keep the legacy documents for one phase; delete only with owner sign-off and a fresh
   backup. Deletion is a separate, logged operation.

---

## 5. Post-deploy checklist

| # | Check | Command / expected |
| --- | --- | --- |
| 1 | Health | `GET /health` → `200 {ok:true}` |
| 2 | Guest page renders | `GET /<slug>` → 200, payload has the site's theme |
| 3 | Guest page of another tenant | not reachable from this session (matrix row 1) |
| 4 | Admin login | dashboard loads, saves a harmless edit |
| 5 | Media | one photo, one clip, one song play (range requests return 206) |
| 6 | OTP | a test number receives a code; wrong code is rejected |
| 7 | Share | create → open in a private window → revoke → 401 on reload |
| 8 | Data | `store` mode is `firestore`, not `local` |
| 9 | Logs | no `[error]` lines in the first five minutes |
| 10 | Flags | every feature flag has the intended value in the revision |

A failure at 1–4 or 8 is a rollback, not a fix-forward: shift traffic back to the previous
revision and investigate with production untouched.

---

## 6. Tenant provisioning (from P6)

Automatic path: paid order → `POST /api/payments/webhook` → provisioning job →
`tenants/{tenantId}`, `sites/{siteId}`, membership for the buyer, default config from the
package's theme → `site.status='active'` → welcome email with the dashboard link. The job is
idempotent on `orderId` and retries five times with backoff before alerting.

Manual path (first customers, comps, migrations): `scripts/new-tenant.js --name … --slug …
--plan … --email …` creates the same documents and prints the invite link. Every manual
provisioning writes an audit entry naming the operator.

Slug rules: 3–40 characters, lowercase letters/digits/hyphen, no reserved words
(`admin`, `api`, `platform`, `login`, `signup`, `pricing`, `help`, `www`, `mail`, `static`),
cannot start or end with a hyphen, unique across `slugs` including history.

---

## 7. Backup, restore and DR

| Topic | Target (P10) | Today |
| --- | --- | --- |
| Firestore backup | daily scheduled export to a versioned bucket, 35-day retention | manual `gcloud firestore export` |
| Media | object storage lifecycle rules; Drive files are the tenant's own | tenant-owned |
| RPO | 24 hours (daily export) | best effort |
| RTO | 4 hours (import into a fresh project, redeploy, repoint) | untested |
| Drill | quarterly restore into staging, timed and recorded | none |

Restore procedure: create a target project → `gcloud firestore import` → deploy the matching
image digest → verify counts with `scripts/verify-store.js` → repoint DNS or traffic. Never
import into a live database that already holds newer writes; restore forward instead.

---

## 8. Monitoring and alerts (P7/P10)

Five alerts, each with an owner and a runbook link: 5xx rate > 2 % for 5 min; OTP sends/hour
> 3× baseline; payment webhook failures > 0 for 10 min; provisioning failures > 0; admin or
guest auth failures > 50/min. Plus a budget alert on the Firebase/GCP project at 50/90/100 %
of the monthly ceiling.

Logs: structured JSON with `requestId`, `siteId`, `actorHash`, masked phone. Never log OTP
codes, full phone numbers or tokens.

---

## 9. What changes for production when multi-tenancy ships

| Concern | Now | After P2/P3 | Action required |
| --- | --- | --- | --- |
| Routing | Hosting serves `public/**`; `/api/**` → Cloud Run | `/<slug>` and `/<slug>/admin` must reach Express | Add Hosting rewrites (or a single catch-all rewrite to Cloud Run) and keep static assets first |
| Cookies/auth | Bearer tokens in storage | unchanged | none |
| CORS | `ALLOWED_ORIGIN` optional | required, same-origin | set the exact origins |
| Custom domains | one domain | per-tenant hostnames (P9) | Firebase Hosting custom domains or a proxy that maps host → slug |
| SEO | one site | each site indexable, platform pages `noindex` | add per-site meta and `robots.txt` |
| TLS | Hosting-managed | unchanged until custom domains | certificate per domain at P9 |

**Hosting rewrite sketch (P2):**

```json
"rewrites": [
  { "source": "/api/**", "run": { "serviceId": "birthday-invite", "region": "asia-south1" } },
  { "source": "/health", "run": { "serviceId": "birthday-invite", "region": "asia-south1" } },
  { "source": "**", "run": { "serviceId": "birthday-invite", "region": "asia-south1" } }
]
```

With a catch-all rewrite, Express becomes the single origin for pages and API, which is what
the `/<slug>` plan assumes and what makes `Cache-Control` and ETags behave predictably. The
cost is that static assets no longer come straight from the CDN, so put `public/**` in a
bucket behind the CDN before enabling it, or keep explicit rewrites for `/js/**`,
`/assets/**` and `/styles/**`.

### 9.1 Connecting a customer domain from `/super/dashboard.html#domains`

The **Domains → Connect a domain** modal can attach any hosted event
(`/<slug>`) to a hostname without changing the event's plan. The request is
stored on the tenant as `customDomain` with `source:'super_admin'` and starts as
`pending`; the event keeps working at `/<slug>` during setup.

1. Add the DNS record. The modal shows the exact target from
   `DOMAIN_CNAME_TARGET` (default `littlemunchkins.in`):

   | Host | Type | Value |
   | --- | --- | --- |
   | `test-birthday-5-birthday.com` | `CNAME` | `littlemunchkins.in` |
   | `www.test-birthday-5-birthday.com` | `CNAME` | `littlemunchkins.in` (or a redirect to the bare host) |

   An apex domain cannot hold a CNAME. Use the A/ALIAS records Firebase gives
   you, or keep the domain at a DNS provider that supports CNAME flattening.
   **Cloudflare proxying (orange cloud) hides the CNAME**; switch it to DNS-only
   until the certificate is live, or plan to use **Activate anyway**.

2. Attach the hostname to the front door so it serves the app and gets a
   certificate:
   * **Firebase Hosting (current production):** Console → Hosting → *Add custom
     domain*, enter both the bare and `www` host, then create the records
     Firebase shows. Wait for the domain state to become **Connected**. The
     existing catch-all rewrite to Cloud Run already preserves `Host`.
   * **Cloud Run mapping:** only when Cloud Run serves every route
     (`gcloud beta run domain-mappings create --service birthday-invite
     --region asia-south1 --domain <host>`). With the current Firebase Hosting
     static layer, prefer the Hosting custom domain so `/js/**`, `/themes/**`
     and `/api/**` keep their current routing.
   * **Caddy/nginx:** reverse proxy the host to the Node app, keep the original
     `Host` header (`proxy_set_header Host $host`) and let the proxy issue TLS.

3. In **Super Admin → Domains**, press **Check DNS**. A verified row can be
   marked active. If DNS cannot expose a CNAME (apex/proxied), first confirm the
   hostname serves `https://<host>/health`, then use **Activate anyway** and
   record why; the action is audited with `activationMode:'forced'` and
   `forceReason`.

4. **`www` is implicit in the app**: once the bare host is active,
   `www.<domain>` serves the same tenant without a second domain record. Its DNS
   still needs the CNAME/redirect above; an explicitly claimed `www` hostname
   takes precedence.

Hostname lookups use Express `req.hostname`, so the proxy chain must be trusted.
Set `TRUST_PROXY=2` for Firebase Hosting → Cloud Run (as described in
`.env.example`); otherwise the app sees the Cloud Run service host instead of
the customer domain in `X-Forwarded-Host`. Lookups are cached for 60 seconds and
invalidated when a domain is activated or revoked, so no restart or redeploy is
needed after a change.

---

## 10. Current deployment facts worth re-checking before every release

* `service-account.json` exists at the repo root. It is git-ignored, but confirm it is not in
  the image (`.dockerignore`) and not in any backup or shared folder.
* `firebase.json` pins `serviceId: birthday-invite` and `asia-south1`; a rename in Cloud Run
  silently breaks `/api/**` with a 404 from Hosting.
* `MEDIA_BASE_URL` must be the **Cloud Run** URL, not the Hosting domain, or long clips are
  cut at 60 seconds.
* `TRUST_PROXY` must match the real hop count or every guest shares one rate-limit bucket.
* Cloud Run's disk is ephemeral: `store: local` in production means data loss on the next
  cold start.
* `npm.cmd run deploy` (not `npm run deploy`) on Windows PowerShell with a restricted
  execution policy.