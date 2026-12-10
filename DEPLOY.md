# Deploying to Firebase (Hosting + Cloud Run + Firestore + Firebase OTP)

This is the production path: the invitation on **Firebase Hosting**, the Express API on
**Cloud Run**, the data in **Firestore**, and the OTPs sent by **Firebase Authentication**
(phone sign-in) instead of Fast2SMS.

Everything below is PowerShell (this repo lives on Windows) and assumes the folder
`c:\Projects\Birthday`. Replace `birthday-2026` with your own project id, and keep the
Cloud Run service name `birthday-invite` in sync with `firebase.json`.

## What runs where

| Piece | Runs on | Notes |
| --- | --- | --- |
| `public/**` (HTML, CSS, JS, photos, clips) | Firebase Hosting CDN | `/`, `/admin.html`, `/assets/**`, `/js/**` |
| `/api/**`, `/health` (`server.js`) | Cloud Run container | rewrites in `firebase.json` |
| Guests, RSVPs, gifts, settings, logs | Firestore | the app switches to it as soon as `FIREBASE_SERVICE_ACCOUNT` is set |
| OTP SMS | Firebase Authentication → Phone | browser talks to Firebase, the server verifies the ID token |

Why not Cloud Functions? This app streams Drive audio/video through `/api/media/:id`
and holds connections open; Cloud Run has no 60-second cap and no cold-start package
limits. Firebase **App Hosting** is for framework apps (Next.js/Angular), not Express.

Firebase Hosting only serves files and proxies to Cloud Run/Functions, so an Express
process needs Cloud Run behind it — that is the one extra moving part.

## 1. Tools

```powershell
node --version                 # 18+ (Cloud Run image uses Node 20)
firebase --version             # already installed: 15.20.0
gcloud --version               # NOT installed yet -> https://cloud.google.com/sdk/docs/install
```

- **Google Cloud SDK** (gcloud) is needed once, to build and ship the container.
  After installing, reopen the terminal.
- On this machine PowerShell blocks the `.ps1` shims: call `firebase.cmd …` and
  `npm.cmd run …` instead of `firebase …` / `npm …` (inside an npm script, plain
  `firebase` resolves fine, so `npm.cmd run deploy` works).

## 2. Create the project

```powershell
firebase login
firebase projects:create birthday-2026 --display-name "Birthday 2026"
cd c:\Projects\Birthday
firebase use --add          # pick birthday-2026, alias "default"
```

Then upgrade the project to **Blaze** (pay as you go) — required by Cloud Run and by
SMS phone authentication beyond the small daily free quota:

Firebase console → ⚙ **Usage and billing** → *Modify plan* → Blaze. Set a budget alert
(see §12).

## 3. Add a Web app and keep its config

Firebase console → **Project settings** → *General* → *Your apps* → **Web** (`</>`),
nickname e.g. `invitation`. Copy the `firebaseConfig` object — it goes into the
dashboard in §10.

CLI alternative:

```powershell
firebase apps:create web invitation
firebase apps:list
firebase apps:sdkconfig web <APP_ID_FROM_LIST>
```

## 4. Turn on phone sign-in (this *is* the OTP switch)

Firebase console → **Authentication** → *Get started*, then:

1. **Sign-in method** → **Phone** → *Enable* → Save.
2. **Settings** → **Authorized domains**: `localhost` and the two
   `PROJECT.web.app` / `PROJECT.firebaseapp.com` domains are already allowed. Add your
   custom domain (and, if you want to test straight on the Cloud Run URL, that
   `*.run.app` hostname) here — otherwise the browser fails with
   `auth/unauthorized-domain`.
3. **Sign-in method → Phone → Phone numbers for testing** (optional, free):
   add `+91 90000 00001` with code `123456`. No SMS is sent and nothing is billed. The
   number still has to be on the guest list, because the gate checks that first.

Real numbers send real SMS: Identity Platform bills per verification, so check the
price for your region before the party and see §12.

## 5. Create Firestore

Firebase console → **Build → Firestore Database → Create database**:

- mode **Native**
- location **asia-south1** (Mumbai) — *this cannot be changed later*
- rules: production

Then deploy the rules and indexes from this repo:

```powershell
firebase deploy --only firestore:rules,firestore:indexes
```

`firestore.rules` is deny-all on purpose: the browser never opens Firestore, every
read/write goes through `server.js` using the Admin SDK, which bypasses rules.

## 6. Make a service account key

Firebase console → **Project settings → Service accounts → Generate new private key**,
save the file as `service-account.json` in `c:\Projects\Birthday`.

It is already in `.gitignore` and `.dockerignore` — never commit it. The app uses it
for two things: Firestore (the store mode) and verifying Firebase ID tokens.

## 6b. Platform Drive for photo uploads (optional, Task 15)

Parents who do not link their own Drive upload photos to the platform. Those files go
to a Super Admin Google Drive folder (the 4 TB Workspace quota) instead of the
container disk — Cloud Run's filesystem is wiped on every restart.

1. **Service account.** Google Cloud console → *IAM & Admin → Service accounts →
   Create*, then *Keys → Add key → JSON*. Save it as `platform-drive-sa.json`
   (already ignored by git and Docker).
2. **Root folder.** Create a folder in the Super Admin Drive (a **Shared Drive**
   folder is best) and share it with the service-account email as **Editor**. Copy the
   folder link.
3. **Environment.** Two values are enough:

   ```powershell
   PLATFORM_DRIVE_SA_JSON=./platform-drive-sa.json     # or the JSON itself
   PLATFORM_DRIVE_ROOT_FOLDER_ID=<folder link or id>
   ```

   The service account has **no storage quota of its own**. If the root folder lives
   in a person's *My Drive*, Google rejects the create with `storageQuotaExceeded`; in
   that case set `PLATFORM_DRIVE_SUBJECT=owner@your-domain` and turn on domain-wide
   delegation for the Drive scope. A **Shared Drive** folder needs no impersonation.
4. **No uploads yet?** Without those values the server keeps using
   `public/uploads/<tenant>/` and logs *"Platform Drive not configured, using local
   fallback."* Nothing breaks — the disk is just temporary.
5. **Check it.** `GET /api/super/storage` (Super Admin session) returns
   `{ platformDrive: { enabled, mock, rootFolderId, clientEmail, reason } }`. A parent
   upload then creates `Tenant_<slug>` under the root folder with the photo inside,
   both shared as *Anyone with the link*.
6. **Offline check.** `npm run test:task15` runs the whole flow against an in-memory
   Drive (`PLATFORM_DRIVE_MOCK=1`); it never calls Google.

On Cloud Run, put the key in Secret Manager and pass the JSON as the env value:

```powershell
gcloud secrets create platform-drive-sa --data-file=platform-drive-sa.json --replication-policy=automatic
gcloud run services update birthday-invite --region=asia-south1 `
  --update-secrets=PLATFORM_DRIVE_SA_JSON=platform-drive-sa:latest `
  --update-env-vars=PLATFORM_DRIVE_ROOT_FOLDER_ID=<folder-id>
```

## 7. Deploy the API to Cloud Run

```powershell
gcloud auth login
gcloud config set project birthday-2026
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com
```

Put the secrets in Secret Manager (never in `firebase.json` or the repo):

```powershell
gcloud secrets create birthday-firebase-sa --data-file=service-account.json --replication-policy=automatic

# Random session secret + initial dashboard password. They are written to files
# without a trailing newline: a stray \n would become part of the value.
node -e "const fs=require('fs');const c=require('crypto');fs.writeFileSync('.data/jwt-secret.txt',c.randomBytes(48).toString('hex'));fs.writeFileSync('.data/admin-pass.txt','change-me-after-first-login')"
gcloud secrets create birthday-jwt-secret --data-file=.data\jwt-secret.txt --replication-policy=automatic
gcloud secrets create birthday-admin-password --data-file=.data\admin-pass.txt --replication-policy=automatic
Remove-Item .data\jwt-secret.txt,.data\admin-pass.txt

# Cloud Run's runtime identity must be allowed to read them
$num = gcloud projects describe birthday-2026 --format="value(projectNumber)"
foreach ($s in 'birthday-firebase-sa','birthday-jwt-secret','birthday-admin-password') {
  gcloud secrets add-iam-policy-binding $s --member="serviceAccount:$num-compute@developer.gserviceaccount.com" --role="roles/secretmanager.secretAccessor"
}
```

Skipping `birthday-admin-password` is fine too: without it the dashboard starts with
`change_me`, which you change in **Settings** straight after the first login.

Deploy the container (the `Dockerfile` in this repo is used automatically):

```powershell
gcloud run deploy birthday-invite `
  --source . `
  --region asia-south1 `
  --allow-unauthenticated `
  --memory 512Mi --cpu 1 `
  --min-instances 0 --max-instances 10 `
  --timeout 900 `
  --set-env-vars "NODE_ENV=production,PUBLIC_URL=https://birthday-2026.web.app,ALLOWED_ORIGIN=https://birthday-2026.web.app,TRUST_PROXY=2" `
  --set-secrets "FIREBASE_SERVICE_ACCOUNT=birthday-firebase-sa:latest,JWT_SECRET=birthday-jwt-secret:latest,ADMIN_PASSWORD=birthday-admin-password:latest"
```

- `TRUST_PROXY=2` = Hosting + Cloud Run are two proxies; without it every guest looks
  like the same IP and the per-IP rate limits fire early.
- The Super Admin session cookie is named **`__session`** because Hosting forwards
  only that reserved cookie to Cloud Run. If it is renamed, login still returns
  `200` but every `/api/super/*` request arrives without the cookie and answers
  `401`.
- `--timeout 900` keeps a paused video/song alive; Hosting itself cuts proxied
  requests at 60s, which `MEDIA_BASE_URL` (next step) works around.
- `--allow-unauthenticated` is required: Hosting fetches the rewrite without a token.
- The image also contains `public/` so the Cloud Run URL works on its own. If
  `public/assets/uploads/` holds large personal videos, either leave them out of
  `public/` (Hosting uploads whatever is there) or drop the `COPY public` line — the
  API does not read those files.

Check it before Hosting exists (the container also serves `public/`, so the Cloud Run
URL is a complete site):

```powershell
$svc = gcloud run services describe birthday-invite --region asia-south1 --format="value(status.url)"
Invoke-RestMethod "$svc/health"      # must say store: firestore
```

If it says `store: local`, stop and read §15 — a local store on Cloud Run loses data on
the next deploy.

Now tell the app its own public address, so songs and clips asked for through Hosting
are streamed straight from Cloud Run instead of dying at Hosting's 60-second cap:

```powershell
gcloud run services update birthday-invite --region asia-south1 --update-env-vars "MEDIA_BASE_URL=$svc"
```

## 8. Publish the site on Hosting

```powershell
firebase deploy --only hosting
# hosting + Firestore rules/indexes in one go:
npm run deploy
```

`firebase.json` uploads `public/`, serves `/`, `/admin.html`, `/js/**`, `/assets/**`
from the CDN, and rewrites `/api/**` and `/health` to the Cloud Run service above. The
deploy fails if that service name/region does not exist yet — do §7 first.

Visit `https://birthday-2026.web.app` and `https://birthday-2026.web.app/health`.

## 9. Put real content in Firestore

**Option A — dashboard (recommended):** open `/admin.html`, sign in with the
`ADMIN_PASSWORD` from §7, and fill in the party details, guests, gifts and photos.
Everything is saved to Firestore immediately.

**Option B — seeder + edits:** run the seeder from this machine against the live
database, then fix the demo rows in the dashboard:

```powershell
$env:FIREBASE_SERVICE_ACCOUNT = Get-Content service-account.json -Raw
npm run seed          # config/main + 6 demo guests + gifts + media
Remove-Item Env:FIREBASE_SERVICE_ACCOUNT
```

Delete the six demo guests (`+91 99999 99999`, `+91 88888 88888`, …) afterwards and add
the real ones. `npm run seed` only fills what is missing; `npm run seed -- --force`
overwrites your edits.

Never set `SEED=true` on Cloud Run: a new instance would put the demo guests back.

## 10. Switch the invitation to Firebase OTP

In `/admin.html` → **Settings**:

1. **Sign-in & SMS** → provider **Firebase phone sign-in** → paste `apiKey`,
   `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId` from §3 →
   Save.
2. **Firebase project** → press **Test Firebase**; the panel shows the credential
   source as `env` (the Secret Manager key) and confirms the project id.
3. **Guests** → add your own number (with country code, e.g. `+91 98765 43210`).

Then test from a phone on `https://birthday-2026.web.app`: enter a guest number →
Firebase sends the SMS → type the 6 digits → the invitation opens. If the invisible
reCAPTCHA is blocked by a privacy extension, the page says so and the host can still
use the on-screen fallback code.

`DEV_OTP` must be empty in production — it overrides the dashboard and skips SMS
entirely (`server.js` `smsMode()`).

## 11. Custom domain (optional but nicer for invitations)

Hosting → **Add custom domain** → e.g. `party.example.com` → add the DNS records the
console shows → wait for the certificate (minutes to a day). Then all three of:

1. Authentication → Settings → **Authorized domains** → add `party.example.com`.
2. Point the app at it:

```powershell
gcloud run services update birthday-invite --region asia-south1 `
  --update-env-vars "PUBLIC_URL=https://party.example.com,ALLOWED_ORIGIN=https://birthday-2026.web.app,https://party.example.com"
```

3. Re-deploy Hosting if you changed `firebase.json` (`npm run deploy`).

Share and email links prefer the live request/forwarded host, so they follow the domain
guests actually see. `PUBLIC_URL` is the fallback when the proxy strips
`x-forwarded-host`; keep it set to the canonical public domain.

## 12. Costs and guardrails

- **Cloud Run** scales to zero: a party site costs cents. Use `--min-instances 1` on
  the day if you want no cold start, back to `0` afterwards.
- **Firestore** free tier is far more than this app needs (a few hundred documents).
- **Phone OTP** is billed per SMS by Identity Platform. Two layers protect you: the
  provider quota in Firebase, and the app's own budget (`Settings → SMS budget`), which
  counts every `/api/otp/start` before Firebase is called. Set `maxSends` to
  (guests + a margin) so a leaked link cannot run up a bill.
- Set a **budget alert** once: Cloud console → Billing → Budgets & alerts → e.g. ₹500.

## 13. Day-of checklist

- [ ] `/health` says `store: firestore` and a recent `time`.
- [ ] Provider is **Firebase phone sign-in**; **Test Firebase** is green.
- [ ] One real SMS received on your own phone, and one guest number added.
- [ ] `DEV_OTP` is unset (the boot log has no `DEV_OTP` line).
- [ ] SMS budget above zero, with `maxSends` covering the guest list.
- [ ] Party date, venue, RSVP deadline correct on the page (guest view, not dashboard).
- [ ] A song and a clip actually play on a phone over mobile data for > 1 minute.
- [ ] Share link opens from another device and lands on the invitation.
- [ ] Admin password changed from the one in §7 (**Settings → Password**).

## 14. Updating, logs, rollback

```powershell
# ship new code (API first, then the static files)
gcloud run deploy birthday-invite --source . --region asia-south1
firebase deploy --only hosting

# logs
gcloud run services logs read birthday-invite --region asia-south1 --limit 100

# roll back the API
gcloud run revisions list --service birthday-invite --region asia-south1
gcloud run services update-traffic birthday-invite --region asia-south1 --to-revisions birthday-invite-00003-abc=100
```

**Never change `JWT_SECRET` on a live site.** Sessions are signed with it and the stored
admin password hash is salted with it (`hashPassword` in `server.js`); rotating it logs
everybody out and invalidates the saved dashboard password. If you ever do rotate it,
delete the `config/security` document in the Firestore console so the app falls back to
`ADMIN_PASSWORD`, then set a new password in the dashboard.

Settings you change in the dashboard (provider, web config, budget, guests, theme) live
in Firestore, so they survive every redeploy.

## 15. Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `/health` says `store: local` | The container cannot read `FIREBASE_SERVICE_ACCOUNT`. Check the secret ref (`gcloud run services describe birthday-invite --region asia-south1 --format="value(spec.template.spec.containers[0].env)"`) and that the runtime service account has `roles/secretmanager.secretAccessor` (§7). |
| Logs show `[store] service account unreadable` | The secret does not hold valid JSON — recreate it with `--data-file=service-account.json`. |
| Logs show `[store] Firestore unavailable (…)` | Firestore is not created yet, in another project, or the API is disabled (§5). |
| Boot log says `JWT_SECRET not set` | The secret is not mounted; sessions and the admin password will not survive a restart. |
| `403 Origin … is not allowed` | Add that origin to `ALLOWED_ORIGIN` (comma separated, scheme included). |
| Browser: `auth/unauthorized-domain` | Add the hostname in Authentication → Settings → Authorized domains (custom domains and `*.run.app` are not automatic). |
| Browser: `auth/invalid-api-key` | Wrong web config, or the key is restricted to other APIs in Google Cloud → Credentials. |
| `Firebase ID token has incorrect "aud"` | The web config project and the service-account project differ. |
| `auth/captcha-check-failed`, reCAPTCHA never finishes | Third-party cookies or an extension blocked it. Try a normal window; the host can still read the guest a fallback code. |
| Guests say **no SMS arrives** (the gate offers the code on the screen instead) | The browser reports Firebase's own error code to the API, so **Settings → Logs** shows `No text went out to +91… (auth/…)`. `auth/operation-not-allowed` = Phone provider never enabled (§5); `auth/billing-not-enabled` = project still on Spark; `auth/unauthorized-domain` = this hostname is not in Authorized domains; `auth/quota-exceeded` / `auth/too-many-requests` = Firebase's own limit for that number/device — wait, or use a test number. |
| Log says `auth/invalid-app-credential` | Firebase rejected the browser check behind that one attempt. Send to a **different** number from the same browser: if that text arrives, the web config, API key and Authorized domains are all fine and the refusal is about the number and how often it was tried — wait 30–60 minutes, try it once from a phone on mobile data, or hand that guest the code on the screen / a test number (§11). If *every* number fails this way, then check Authorized domains (`localhost` plus the live host), the browser key's referrer restrictions (Google Cloud → Credentials → API key) and any extension blocking reCAPTCHA. |
| Testing the gate without spending SMS | Authentication → Sign-in method → Phone → *Phone numbers for testing* (e.g. `+919999999999` / `123456`): no text is sent and the test code signs in. Delete the entry before the party. |
| On-screen code answers `Please request a new code.` | The page is running a build from before the fix: it tried to confirm the printed code with Firebase. Ship both pieces again (§14) — the screen code is verified by `POST /api/verify-otp` even when the provider is Firebase. |
| 7th guest from the same wifi is refused `Too many codes were asked for from this device` | `perIpHourly` in **Settings → SMS budget** — everyone at the party shares one public IP. Raise it (e.g. 60) before the party; the guest's own screen code still works. |
| Want the party to run without any SMS at all (or with texts only) | **Settings → SMS budget → How guests sign in**: `both` (default), `screen` (every guest gets the code on their own screen — no text, no credits, no Firebase) or `sms` (texts only, the screen code is hidden and refused). Guests see the change on their next page load; in `screen` mode *Send codes at all* no longer blocks sign-in, because nothing is texted. |
| Every guest looks like one IP in **Settings → Logs** | `TRUST_PROXY` is wrong for the chain (`2` behind Hosting → Cloud Run, `true` when unsure). |
| Music stops at ~60 seconds | `MEDIA_BASE_URL` is unset or points at the Hosting domain instead of the `*.run.app` URL (§7). |
| `502 … Google Drive would not hand over that file` | The Drive file is not shared *Anyone with the link*, or it is a folder or a Doc instead of an audio/video file. |
| Hosting deploy: `Cloud Run service … does not exist` | Deploy the service first (§7), same project, and keep `serviceId`/`region` in `firebase.json` in sync with `gcloud run deploy`. |
| `firebase : running scripts is disabled on this system` | PowerShell blocks the `.ps1` shim — use `firebase.cmd …` or `npm.cmd run deploy`. |
| Dashboard password stops working after a deploy | `JWT_SECRET` changed. Delete the `config/security` doc in Firestore, sign in with `ADMIN_PASSWORD`, set a new one. |
| Data looks empty after a deploy | You are on the local store (`store: local`) — fix that first; Cloud Run's disk is ephemeral. |

## 16. Not the Firebase route?

Any Node host still works (Render, Railway, Fly.io, a VPS): `npm install && npm start`,
env vars from `.env.example`, Firestore through `FIREBASE_SERVICE_ACCOUNT`, and Firebase
phone sign-in from the dashboard. The only difference is that `PUBLIC_URL` /
`ALLOWED_ORIGIN` / `TRUST_PROXY` must match *that* host and its proxy chain, and
`MEDIA_BASE_URL` stays empty. See the *Deploying* section of `README.md`.



