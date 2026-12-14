# 🎂 Three Little Stars — private birthday invitation

A small, self-contained invitation site for **Shivani, Shivangi and Shivanshi**. Guests open a link,
verify their mobile number with an OTP, and then get the invitation, the party details, a gift registry
they can claim from, and an RSVP form with veg / non-veg head counting.

Everything runs from one Express server: API + static pages. No build step, no framework, no bundler.

```
public/index.html      guest invitation (gate -> invite -> gifts -> RSVP)
public/admin.html      password-protected dashboard
public/js/             config.js (kids, formatting), api.js (fetch + demo mode), app.js, admin.js,
                       spreadsheet.js (dependency-free CSV / TSV / .xlsx reader for guest import)
public/assets/         placeholder photos + clips (see public/assets/README.md)
server.js              Express API (auth, OTP, gifts, RSVP, admin, static files)
lib/store.js           Firestore OR local JSON store behind one API
scripts/seed.js        seeds config, guest list, gifts and media
scripts/smoke.js       end-to-end check of every route against a running server
scripts/make-assets.ps1  optional: redraws the placeholder photos/clips (needs ffmpeg)
firebase.json          Hosting (public/) + rewrites /api/** to the Cloud Run API + Firestore rules
Dockerfile             Cloud Run image for the API (see DEPLOY.md)
DEPLOY.md              step-by-step production runbook: Hosting + Cloud Run + Firestore + Firebase OTP
.data/                 local JSON database + generated JWT secret (git-ignored)
```

## Quick start (zero config)

```bash
npm install
npm run seed          # config + 6 demo guests + 11 gift ideas + 6 media rows
npm start             # http://localhost:4000
```

With no Firebase credentials the server uses the local JSON store at `.data/store.json`, so you can
click around immediately.

| URL | What it is |
| --- | --- |
| `http://localhost:4000/` | the marketing site (the reference invitation lives at `/default`) |
| `http://localhost:4000/default?demo=1` | front-end demo mode — skips the server, any 6-digit OTP works |
| `http://localhost:4000/start` | birthday-site wizard (phone sign-in, build, preview, pay) |
| `http://localhost:4000/admin` | **parent console** — resolves your one site from the sign-in, no slug |
| `http://localhost:4000/admin/party` | Party HQ (RSVPs, gifts, SMS) for the same site |
| `http://localhost:4000/admin.html` | legacy reference-site admin (password: `change_me`) |
| `http://localhost:4000/health` | JSON health + store mode |

### Demo guest numbers

`npm run seed` adds these numbers so you can log in without SMS:

| Number | Name | Invited by |
| --- | --- | --- |
| 9999999999 | Rahul | Shivani |
| 8888888888 | Priya | Shivangi |
| 7777777777 | Aman | Shivanshi |
| 6666666666 | Neha | Shivani |
| 5555555555 | Karan | Shivangi |
| 4444444444 | Aditi | all three |

Numbers are normalised server-side, so `9999999999`, `09999999999`, `+919999999999` and the country
dropdown + local number all resolve to the same guest. Add `DEV_OTP=123456` to `.env` and the code `123456`
always works (no SMS sent, no credits burned).

## Environment

Copy `.env.example` to `.env` and edit:

```bash
FAST2SMS_API_KEY=...            # SMS provider key (omit + set DEV_OTP for local testing)
FIREBASE_SERVICE_ACCOUNT=...    # path to service-account.json, or the JSON string itself
JWT_SECRET=...                  # long random string; auto-generated and cached in .data/jwt-secret if empty
ADMIN_PASSWORD=change_me        # initial dashboard password (change it in the dashboard)
PORT=4000
ALLOWED_ORIGIN=http://localhost:4000,https://yourdomain.com
PUBLIC_URL=                     # optional fallback for share/email links when a proxy strips forwarded headers
TRUST_PROXY=                    # proxies in front of the app: 2 behind Hosting -> Cloud Run
MEDIA_BASE_URL=                 # Cloud Run service URL; keeps songs/clips off Hosting's 60s cap
DEV_OTP=123456                  # dev only — remove in production
SEED=false                      # true = seed demo data on boot
PLATFORM_DRIVE_SA_JSON=         # Task 15: service-account key path or JSON; empty = local uploads
PLATFORM_DRIVE_ROOT_FOLDER_ID=  # the Super Admin Drive folder parent photos are filed under
```

Everything else lives in the dashboard (**Settings**): demo mode on/off, SMS provider (Fast2SMS or
Firebase phone sign-in) and the Firebase web config + service account. Dashboard values win over `.env`,
and `DEV_OTP` (dev only) wins over both. `DEMO_MODE` in `.env` is a legacy flag and is ignored.

Generate a secret with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

## How the guest flow works

1. **Gate** — the guest picks a country code (India 🇮🇳 +91 is preselected and remembered) and types their
   number. `POST /api/check-guest` looks it up in the allow-list and returns their name plus which birthday
   girl invited them (this decides which kid cards and gift ideas they see). Numbers that are not on the list
   get a warm "we could not find this number 🌸" card instead — and **no OTP is spent**. One invite can hold
   several numbers (see *Several numbers, one invite* below): any of them signs in as the same person.
2. **OTP** — with the Fast2SMS provider, `POST /api/send-otp` creates a 6-digit code (hashed, 10-minute
   expiry, resend cooldown) and texts it. With the Firebase provider, the browser itself calls Firebase
   phone sign-in (SMS is sent by your Firebase project) and the server only verifies the ID token at
   `POST /api/firebase-session`. With `DEV_OTP` set, no SMS goes out and that fixed code is accepted.
   Either way the send is **charged against the SMS budget** first (see *SMS budget* below); when the
   bucket is empty the guest gets a 📵 card with an *Ask the hosts for more* button instead of a dead end.
   If a text genuinely cannot go out, the gate offers a **one-time code on the guest's own screen** instead
   (see *When a text cannot be delivered* below). That code is checked by `POST /api/verify-otp`, not by
   Firebase, so it keeps working when the Firebase project never sent the text.
3. **Session** — `POST /api/verify-otp` (or `/api/firebase-session`) returns a 7-day JWT. The page stores it
   in `localStorage`, so a returning guest skips straight in. "Use a different number" clears the session.
4. **Invitation** — countdown to the party, the three kid cards (photos, clips, wishes), venue with a
   maps link, dress code, parking, an optional intro video, an optional Drive photo/GIF slideshow behind
   the page, the video carousel, the photo album, any extra sections the host added, and a music toggle
   that plays the host's Drive track or, with no track set, a Web Audio rendition of *Happy Birthday*.
5. **Gifts** — `GET /api/gifts` returns only the gift ideas relevant to that guest's invite, with
   `claimed / totalWanted`. Claiming is transactional (no two guests can take the last slot) and can be
   undone.
6. **RSVP** — yes / no, then whatever the host switched on in **RSVPs → RSVP form & menu**: party size,
   veg / non-veg plate counts, a non-veg preference list, a multi-select menu (each item can be veg or
   non-veg), and a free-text note. The form reconciles the numbers so veg + non-veg always equals the party
   size, and everything is clamped to the host's maximum. Answers can be updated until the party.
   If the host put a head count on that guest's row in **Guests**, the form arrives pre-filled with it
   (and the plate split) — a *"Filled in from the guest list"* line says so, and every number can still be
   changed before sending. A saved answer always wins over the suggestion.
7. **Sharing with family** — the **Share** button next to the guest's name mints one private link
   (`…/?share=<32 hex>`) that anybody can open without a code. It always opens *as that invitee* and is
   **read-only**: a relative can read the invitation, the schedule and the wishlist, but cannot RSVP or
   claim a gift for somebody else. The relative may pass the link on, at most as many hops as the host
   allows (2 by default), and a signed-out relative lands on a gate that is locked to the invitee's number.
   See *Sharing an invitation* below.

## Sharing an invitation

The guest page has a **Share** button (WhatsApp, the phone's own share sheet, or copy the link). One link
per invite, and it is a bearer secret — treat it like a password.

- **What a relative sees** — the invitation, the countdown, the schedule, dress code, parking, the photo /
  clip galleries and the gift wishlist, all "as" the invitee (their name in the chip, `· view only`), plus
  an explicit "replying is *Name*'s job" note where the RSVP form would be. Nothing a relative does can
  change the invitee's RSVP or claims; the server refuses those writes with a 403 rather than relying on
  the hidden buttons.
- **Only the invitee can sign in from that link** — sign out of a shared session and the gate comes back
  with the invitee's number filled in and locked, plus a button to re-open the shared view (no code
  needed). To reply for themselves a relative needs their *own* invitation.
- **Pass-on limit** — every link has a **hop count**. A link the guest created is hop 0; each time a
  relative taps *Create a link to pass on* the child link is one hop deeper. The host sets the ceiling
  (**Guests → Shared invites → Re-shares allowed**, 0–5, default **2**), so *"reshare twice"* really is
  twice: at the ceiling the share button disappears and the server answers `429`.
- **Revoking** — the guest can tap *New link* (the old link and everything below it stop working) or
  *Switch sharing off*. The dashboard lists every link with its invitee, hop, opens, expiry and status, and
  can revoke a single link (with its descendants), revoke everything, or switch guest sharing off entirely.
  Removing a guest revokes their links too.
- **Expiry** — links live for **Link lifetime** days (default 14, max 30), and a link's session dies with
  it. Revocation and expiry are checked on *every* request, so a revoked link stops working immediately,
  even in a browser that is already signed in.
- **Privacy** — the link exposes the invitee's number to whoever holds it (the signed-out gate shows it
  masked-style, `+91 99999 99999`), so send it to family, not in a public group. Links use the live
  request origin (or `x-forwarded-host` behind a proxy); `PUBLIC_URL` is only the fallback when those
  headers are unavailable.

## Admin dashboard

Platform users sign in once and open **`/admin`**: the console resolves their one website from
the phone (stored in the single `__session` identity cookie), so there is no slug in the URL and no way to open
somebody else's site. **`/admin/party`** is Party HQ for that same site; the phone session is the
credential there too.

The legacy reference site still has its own password page at `/admin.html` — sign in with
`ADMIN_PASSWORD` (default `change_me`).

| Tab | What you can do |
| --- | --- |
| **Overview** | invited, RSVPs in, coming, head count, veg / non-veg plates, gifts claimed |
| **Guests** | add one guest by hand (**country code** and **phone number** are separate fields, the table and the CSV give each its own column), plus the invite's expected **People / Veg / Non-veg** numbers, or upload an **Excel / CSV / TSV** file — or paste the rows copied straight out of Excel. The import shows a preview per row (*New* / *Updates X* / what needs a fix) before anything is saved, accepts any column order (Name, Country code, Phone number, Invited by, People, Veg, Non-veg), has a downloadable template, and reports the rows it skipped. Also: search by name, code or number, edit, remove, export CSV (which imports straight back). Super Admin → Plans can turn **Multiple phone numbers per guest** on or off for each subscription; Party HQ hides the extra-number control and the API enforces the same limit. |
| **RSVPs** | **RSVP form & menu** card (which questions to ask, max guests per reply, plate labels, preference list, menu items with emoji + veg/non-veg, note length, thank-you copy), every answer with menu picks + notes, food summary, and exports as **Excel (.xlsx)**, **PDF** (print-ready view) or CSV |
| **Gifts** | add / edit / delete gift ideas, set how many of each, choose which girls it is for; the emoji box has a grouped drop-down (~100 gift emojis) and suggests one from the gift name as you type. The marketplace card adds a real published vendor product (photo, price and buy link) straight to the same gift registry |
| **Invitation** | every heading and note on the page (brand, hero, the three birthday-girl cards, notes bullets, section headings, RSVP hint, sign-in gate intro + "not on the list" note), party date/time (drives the countdown), venue, map text, dress code, parking, intro video URL, intro note; **✨ Fill page copy** asks the configured AI provider to draft all of that wording for review; switch whole sections on/off (the section *and* its header-menu link disappear — nothing is deleted); add / edit / reorder / delete your own extra sections |
| **Photos** | per-kid photos and videos (file path or full URL), captions and ordering, or a whole shared Drive folder per girl |
| **Background** | Google Drive **folder or file** links for the slideshow, the background music, the video carousel and the photo gallery (or any public image/clip URL) |
| **Fonts & colours** | heading + body font (14 Google families), text size, heading / body weight, line spacing, letter spacing, and the palette: text, muted text, headings (optional), three accents and the page background — with a live preview and **Reset to party defaults** |
| **SMS budget** | how many OTP codes were sent (total / today / last hour), the ceiling and the per-guest / per-device limits, `+25 codes`, reset counters, guests asking for more, and the registry of recent codes |
| **Settings** | demo mode toggle, SMS provider + Firebase project (web config and service account), change the admin password, storage mode, guest link, activity log |

The session key lives in `sessionStorage`, so closing the tab signs you out.

### Adding guests from a spreadsheet

The **Guests** tab has two cards: *Add one guest* (name, country code, phone number, invited by, plus the
optional people / veg / non-veg numbers) and *Upload a spreadsheet*. For a big family list, keep a sheet with
these columns — order does not matter, the last three are optional and the headings are optional too:

| Name | Country code | Phone number | Invited by | People | Veg | Non-veg | Other numbers |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Aunty Kavita | +91 | 9876543210 | All three | 4 | 3 | 1 | |
| Uncle Ramesh | +91 | 9876500000 | Shivani | 1 | 0 | 1 | +91 9876500009 |

Then either **pick the file** (`.xlsx` straight out of Excel, or `.csv` / `.tsv`) or **copy the cells in Excel
and paste them** into the box — that is the quickest route and needs no export step. Press *Read rows* to see
exactly what will be saved: every line is marked *New*, *Updates Aunty Kavita* (that number is already on the
list) or with what needs fixing, and *Import* sends only the good rows. Anything the server still rejects is
listed in the status line, so nothing is saved silently.

Notes:

- The country code is its own column (`+91`, `91`, `IN` and `India` all work); leave it empty and the number
  keeps its own code, and a plain 10-digit number is treated as India.
- `Invited by` accepts `All three`, a name (`Shivani`), several names (`Shivani, Shivangi`) or a kid id —
  anything unrecognised means all three.
- `People`, `Veg` and `Non-veg` are the invite's expected numbers. They are *defaults*: the guest's RSVP form
  opens with them filled in and the guest can change every one of them (their own saved answer always wins).
  Type the head count and the non-veg plates and veg is worked out as the rest, so `4` + `1` becomes
  `4 people (3 veg / 1 non-veg)`; leave them blank and the party defaults apply. The names `Guests`,
  `Head count`, `Pax`, `Plates`, `Veg plates` and `Non-veg plates` are all recognised too.
- `Other numbers` is optional: more numbers for the same invite, separated by `|` (or `,` / `;`). A number
  written with its own `+code` keeps it; a bare number takes the row's country code. See
  *Several numbers, one invite* above.
- Up to **500 rows** per import, 8 MB per file. `.xlsx` is read in the browser (the first sheet), so the file
  never leaves your browser; only the parsed rows are posted to `/api/admin/guests/import`.
- *⬇ Template* downloads `guests-template.csv` with the headers already in place, and *⬇ Export CSV* produces
  a file in the same shape, so a downloaded list can be edited in Excel and imported back.

### Several numbers, one invite

One person often has more than one number (their own, a partner's, a parent's, a work phone). Instead of
adding them as separate guests — which would split the RSVP, the gift claims and the share links — put the
extra numbers on the **same** row:

- **Add one guest** has *+ Add another number* under the main number. Each extra row gets its own country
  code, and a guest can hold up to **5 numbers** in total.
- The guest table lists the extra numbers under the main one, and the search box matches any of them.
- In a spreadsheet, use the optional **`Other numbers`** column and separate several numbers with `|`
  (`+91 9876500009 | +44 7700900123`). The export writes the same column, so a round-trip keeps them.
- **One number belongs to one invite.** Adding a number that is already on the list (as somebody's main
  number *or* as one of their extras) is refused with a 409 and a message naming the guest who has it.
- Dropping a number from the form closes that door immediately: the next look-up with it gets the warm
  "not on the list" card. Removing the guest closes every number at once.

Technically the first number stays the document id in `allowedUsers` (the RSVP, gift claims and share links
all hang off it) and the extras live in `phones` on that row plus a small `guestPhones` index
(`number → main number`). Signing in with an extra number therefore returns the *same* guest and the *same*
7-day session — the guest page shows the invite once, not twice.

### Demo mode

`?demo=1` opens the invitation with a fake guest and no OTP — handy for showing relatives the page before
the party. It is a server-side switch now: **Settings → Demo mode**. When it is off, `?demo=1` is ignored
(showing a small "demo mode is switched off" toast) and the demo link is hidden from the sign-in card.
Turn it off before sending the real invitation.

### RSVP form & menu

The **RSVPs** tab edits what guests are asked, and the answers land in that same tab:

- **Section copy** — eyebrow, heading and the reply-by hint (the same fields also live in the
  **Invitation** tab; both stay in sync).
- **Questions** — party size (with a maximum), the veg / non-veg plate split, a non-veg preference and a
  free-text note can each be switched on or off; labels and hints are editable.
- **Menu items** — one per line as `🥗 Veg thali | veg` or `🍗 Chicken biryani | nonveg`. Guests tick as
  many as they like. The emoji is split out, the id is derived from the label (so existing answers keep
  matching), and the per-item totals show up in the summary and in the CSV export.
- **Copy** — the thank-you and "can't come" cards accept `{name}` and `{summary}` placeholders.
- Everything saves as its own slice of the config document, so editing the menu never touches the hero text.

### SMS budget (protecting your credits)

Every OTP costs money, so the server keeps a bucket of credits and refuses to text once it is empty —
that is the safety net if someone finds the page and starts hammering it.

| Knob | Default | What it does |
| --- | --- | --- |
| Send codes at all | on | master switch; untick to pause every OTP without touching the provider |
| Total codes allowed | 100 | hard ceiling since the last counter reset (`0` = no cap) |
| Codes per day | 20 | the most that can go out in one day (`0` = no cap); the day rolls over at midnight IST |
| Per number, per day | 3 | one guest cannot ask for ten codes in an afternoon |
| Per device, per hour | 6 | one browser / network cannot drain the bucket |
| Resend cooldown | 60s | wait time before the same number can ask again |
| Count `DEV_OTP` test codes | off | tick it if you want to rehearse the limit locally |
| How guests sign in | both | `both` = text first, screen code when a text cannot be sent; `screen` = nothing but the code on the guest's screen (no SMS, no Firebase, no credits); `sms` = texts only, never a screen code |
| Screen code fallback | on | if a text cannot be sent, print a one-time code on the guest's screen (only used while the mode is `both`) |
| …after failed texts | 1 | how many texts must fail for that number first (1–5) |

- **Counting** — each code is charged inside a transaction *before* the SMS is sent, so two guests racing
  for the last credit cannot both win. If the provider rejects the message the credit is refunded.
- **Registry** — the tab lists the last 50 codes (number, guest, provider, whether it was counted). The
  store keeps 200 rows; *Clear log* wipes them without touching the counters.
- **Guests asking for more** — when the bucket is empty (or codes are paused) the sign-in card turns into a
  📵 notice with *Ask the hosts for more*. That drops a request in this tab (max one per number per 30
  minutes). *Allow +5* adds five credits to the ceiling, resets the daily cap if it was the blocker and
  lets that number through again; *Dismiss* just closes the request.
- **Firebase note** — the browser triggers the Firebase SMS, so the server asks for a reservation first
  (`POST /api/otp/start` → `sendId`, which `/api/firebase-session` then insists on). A number that was
  never approved cannot get a session. Someone who copies your public web config into their own page can
  still cause Firebase to send itself an SMS: enable **App Check**, set a **quota** on phone sign-in and
  add a billing alert in the Firebase console for that case. `DEV_OTP` bypasses the whole budget (free
  test codes) unless you tick *Count DEV_OTP test codes*.

#### When a text cannot be delivered (the code on the screen)

Texts fail for reasons nobody at the party can fix: the Fast2SMS key is missing or rejected, the credits are
gone, a number has already had today's three codes, or Firebase refuses the send. Instead of leaving that
guest at a dead end, the sign-in card offers **“Text not arriving? Show a one-time code on this screen”**.
`POST /api/otp/fallback` then returns a 6-digit code which the page prints — and types in — for the guest.

**How guests sign in** (*Settings → SMS budget*) decides which of the two channels the gate uses:

| Mode | What the guest sees |
| --- | --- |
| `both` (default) | *Send my code* texts them; when no text can go out the “Text not arriving?” button appears and prints a code instead |
| `screen` | *Show my code* — every guest on the list gets the code on their own screen straight away. No text is sent, no credit is spent and Firebase is never called, so a broken SMS provider cannot lock anybody out |
| `sms` | *Send my code* only. The screen code is hidden and `POST /api/otp/fallback` answers 403, so a text is the only way in |

The mode is saved with the budget, published in `GET /api/config` (`sms.otp.login`, plus `sms.otp.fallback`
for “may a code appear on the screen?”) and takes effect on the next page load. In `screen` mode the paused
switch (*Send codes at all*) does not block the code — it is about texts, and nothing is texted.

- **Numbers on the guest list only.** The fallback never widens the party: an unknown number still gets the
  🌸 card.
- **Only after a text really failed.** The server counts the failures *it* observed: a provider error, an
  empty budget, or that number reaching its own daily cap. A resend cooldown, a busy device or paused codes
  never count — otherwise knowing somebody's number would be enough to sign in as them.
- **Single use, 10 minutes.** The code is stored hashed and burned on the first successful sign-in. It is
  written as an ordinary OTP session (`mode: "screen"`), so the token, RSVP, gift claims and share links
  behave exactly like a texted code.
- **Checked by this server, not Firebase.** The gate posts the printed code to `POST /api/verify-otp` even
  when the invitation sends texts through Firebase — a Firebase `confirmation` only exists when Firebase
  itself delivered the SMS. When a Firebase send fails, the browser reports its `auth/...` code back to
  `POST /api/otp/cancel`, so **Settings → Logs** shows *“No text went out to +91… (auth/too-many-requests)”*
  and friends — that line is where to look when guests say no text arrives.
- **Free.** No credit is spent and no counter moves.
- **Visible.** The activity log gets *“Screen code issued for …”* and *“Guest … verified with a screen
  code”*, so you can tell when the texts stopped working.
- **Switchable.** Set **How guests sign in** to `sms` (or untick *print a one-time code on the guest's
  screen*) and a text becomes the only way in again; *…after this many failed texts* (1–5, default 1)
  decides how much evidence is needed first in `both`. In `both` and `sms`, pausing *Send codes at all*
  also disables the screen code; `screen` keeps working, because nothing is texted.

The honest trade-off: while your texts are broken, knowing a guest's number is enough to open that guest's
invitation — the code is displayed, not delivered. For a family birthday that is usually the right trade
(nobody can be locked out by an empty SMS wallet), but switch the mode to `sms` — or pause codes — after the
party if you would rather not.

### Replacing the placeholder media

`public/assets/photos/*.jpg` and `public/assets/videos/*.mp4` are generated placeholders. Swap in real
files with the same names, or paste full URLs in **Photos**. See `public/assets/README.md`.

### Background slides, music and the video carousel

Everything here is driven by Google Drive links you paste in **Background** — either one file at a time or
a whole **folder**. No server upload and no Google API key is involved, so anything you link must be
shared as **Anyone with the link** (Viewer).

1. **Background slides** — paste one or more links (one per line) and press *Save & add slides*.
   Every link becomes a full-screen slide that cross-fades every few seconds behind the page. Drive
   files, plain photo/GIF URLs (query strings such as `?v=2` are fine) and direct `.mp4` / `.webm`
   clips all work; clips play muted on a loop and pause as soon as they rotate away. Pick
   **GIF / animated** or **Video clip** when the file name does not give it away, tune seconds per
   slide, the dimming veil and how the image fits (`cover` fills the screen, `contain` shows the whole
   picture). Reorder with ↑ / ↓, delete a slide, or switch the slideshow off without losing the list.
2. **Background music** — paste tracks the same way, optionally as `Title | link`. With no tracks the
   built-in "Happy Birthday" melody still plays from the 🎵 button. The guest page starts the music when
   someone opens the invitation (browsers only allow sound after a tap), and the button mutes it. The
   server streams the Drive file for the browser (`/api/music/<id>`), because Google marks downloads as
   attachments that a browser refuses to play straight from `drive.google.com`.
3. **Video carousel** — add clips one at a time with a title and caption. The guest page shows a
   swipeable carousel of Drive posters; tapping one plays it in a native `<video>` player (through
   this server's `/api/media/<id>` stream, so it works inline on phones — see below). The section
   stays hidden until at least one clip exists.
4. **Photo gallery** — the album that sits right under the clips. Paste a Drive photo link per line
   (`Title | link` is fine) or one folder link, and every photo and GIF inside it joins the mosaic.
   Tapping a tile opens a lightbox with a counter, ← / → (and swipe on a phone) to move through the
   album. The section stays hidden until at least one photo exists.

#### Why clips no longer use Drive's own player

`drive.google.com/file/d/<ID>/preview` in an iframe is what breaks on phones: iOS refuses the
third-party cookies it needs, nothing plays inline, and the controls end up too small to tap. Every
clip therefore plays in a real `<video>` element fed by this server (`GET /api/media/<id>`, ranged
and `Content-Disposition: inline`), with `playsinline`, a Drive poster, native fullscreen and a
"Play it in Google Drive's player instead" fallback if Google refuses to hand the file over.

#### Pasting a whole Drive folder

Paste a folder link (`https://drive.google.com/drive/folders/<ID>`) in **any** of the four lists,
on the **Photos** tab (choose *Drive folder* as the type), and it becomes the source for that section:

* the slideshow takes every photo, GIF and clip in the folder, the playlist every audio file, the
  carousel every clip, the gallery every photo and GIF;
* sub-folders are followed one level down, and one request stops after 120 files;
* the folder is read **when a browser loads the page**, not when you save it (results are cached for
  5 minutes), so a photo you drop into the folder later appears by itself — no dashboard visit needed;
* a file you delete (or move out of the folder) in Drive disappears the next time the page is loaded:
  folder rows are never copied into the saved settings, they are re-read from Drive every time (saving
  anything in the dashboard also drops the 5-minute cache, and **Re-read** forces it for one folder);
* files that came out of a folder show up as *📁 from folder* rows. They cannot be reordered or deleted
  one by one: remove the folder (or its file) instead. Files you pasted by hand are untouched;
* the dashboard lists each folder with a **Re-read** button (clears the cache and reports what it found)
  and **Remove**, and each of the four lists takes up to 5 folders (`LIMITS.folders`);
* guests only ever receive the files: `/api/config` drops the folder lists, the folder links and
  `folderErrors`, so the public payload has no trace of where the media came from.

Google publishes no anonymous API for this, so the server reads the folder's plain
`embeddedfolderview` HTML. That only works while the folder is shared as **Anyone with the link**;
a private folder gives "Google Drive could not open that folder" in the dashboard while the rest of
the page keeps working.

#### Accepted link shapes

Accepted file link shapes (all normalise to the Drive file id):

```
https://drive.google.com/file/d/<ID>/view?usp=sharing
https://drive.google.com/open?id=<ID>
https://drive.google.com/uc?export=download&id=<ID>
https://lh3.googleusercontent.com/d/<ID>=w1920
<ID>                                  (the raw file id)
```

Folder link shapes:

```
https://drive.google.com/drive/folders/<ID>
https://drive.google.com/drive/u/1/folders/<ID>?usp=sharing
<ID>                                  (the raw folder id)
```

Slides render through `lh3.googleusercontent.com` with a `drive.google.com/thumbnail` fallback (the
gallery uses the same pair); clips play in a native `<video>` fed by this server through
`GET /api/media/<id>`, and audio is streamed the same way through `GET /api/music/<id>` (both inline,
ranged and cacheable), because Drive answers downloads with `Content-Disposition: attachment` and
`Cross-Origin-Resource-Policy: same-site`, which browsers refuse to play inside an `<audio>` or
`<video>` element. Keep music files small — every guest streams them from your own host.

Anything that is not a Drive link is stored as pasted, so an ordinary `https://…/photo.jpg`,
`https://…/party.gif?token=…` or `https://…/clip.mp4` becomes a slide on its own. If a slide shows
nothing, the URL is either private or points at a page rather than a file — open it in a new tab to
check. A Drive link never shows its file name, so put a Drive **clip** on **Video clip** in the *Type*
list; the server then streams it through `/api/media/<id>`.

The same Drive links work for the **Intro video** field on the **Invitation** tab (it opens in the
Drive player), and every list is stored in the same `config` document as the rest of the page content.

### Fonts, sizes and colours

The **Fonts & colours** tab changes the *look* of the guest page without touching a stylesheet. Everything
is stored as `config.theme` and becomes a CSS custom property on the page, so a saved choice applies to
every heading, note, button and card at once:

| Control | What it does | Value |
| --- | --- | --- |
| **Heading font** / **Body font** | swap the display and text families | one of 14 Google fonts: Fredoka, Nunito, Baloo 2, Poppins, Quicksand, Inter, Work Sans, Lato, Merriweather, Lora, Playfair Display, Caveat, Dancing Script, Pacifico |
| **Text size** | scales the whole page (root `font-size`) | `85%` – `130%` |
| **Heading weight** / **Body weight** | how heavy the type looks | 400–700 / 300–600 |
| **Line spacing** | space between lines of text | `1.2` – `2.0` |
| **Letter spacing** | loose or tight tracking | `-0.02em` – `0.12em` |
| **Colours** | text, muted text, headings, three accents and the page background | any `#rrggbb` (a swatch picker and a hex box, either works) |

* **The preview is the real thing.** It paints itself with the same variables the invitation uses, so what
  you see in the card is what guests get — no separate CSS to keep in step.
* **Headings can follow the text colour.** Untick *Same as the text colour* to give them their own colour.
* **Fonts come from Google Fonts.** The page requests just the two chosen families (`display=swap`), and a
  guest on a slow connection sees a similar system font until the file arrives. Nothing else is downloaded.
* **Nothing here can break the page.** The server re-checks every value: an unknown font falls back to
  Fredoka/Nunito, out-of-range numbers are clamped, and a colour that is not hex falls back to the default.
* **Saving is per card.** The tab writes only `theme`, so it never touches the wording or the media.
  **Reset to party defaults** loads the original palette into the form — press *Save* to apply it.

## Firebase (Firestore) setup

The app works without Firebase, but for a real party you want a database that survives redeploys.

1. Create a project at <https://console.firebase.google.com> and enable **Firestore** (production mode).
2. Project settings → Service accounts → **Generate new private key**. Save the JSON as
   `service-account.json` in the project root (it is git-ignored), or paste the JSON into the
   `FIREBASE_SERVICE_ACCOUNT` env var.
3. Restart the server. The startup banner should say `store : firestore (...)`, and `/health` reports
   `"store":"firestore"`.
4. Deploy the security rules (all access is server-side, so the rules simply deny everything):

   ```bash
   npx firebase deploy --only firestore:rules  --project your-project-id
   npx firebase deploy --only firestore:indexes --project your-project-id
   ```

5. Seed it once: `npm run seed` (with the credentials in place).

Collections used: `config` (documents `main` and `security`), `settings` (document `app` — demo mode,
SMS provider, Firebase credentials), `allowedUsers`, `otps`, `gifts`, `claims`, `rsvps`, `media`, `logs`.

> With the **local JSON store** you can skip step 2 entirely: paste the service account into
> **Settings → Firebase project** and the next boot picks it up from `.data/store.json`. That cannot work
> once the store *is* Firestore (chicken and egg), so set the env var once when you migrate.

## Sending the OTP: Fast2SMS or Firebase

**Settings → Sign-in & SMS** picks the provider. `DEV_OTP` always wins while it is set (dev only).

### How guests sign in: text, screen code, or both

**Settings → SMS budget → How guests sign in** is independent of the provider below and decides which
channel the gate uses: `both` (text first, the code on the screen when a text cannot be sent), `screen`
(every guest gets the code on their own screen — no text, no credits, no Firebase) or `sms` (texts only,
the screen code is hidden and refused). It is the switch to flip when the provider is broken on the night;
see [When a text cannot be delivered](#when-a-text-cannot-be-delivered-the-code-on-the-screen).

### Fast2SMS (default)

1. Sign up at <https://www.fast2sms.com>, complete KYC, and copy the API key.
2. Put it in `.env` as `FAST2SMS_API_KEY` (Settings shows whether the key was found).
3. Make sure your sender / DLT template is approved for OTP messages; the server posts to
   `https://www.fast2sms.com/dev/bulkV2` on the Quick (`route=q`) route with the 6-digit code in
   `variables_values`.
4. Prefer another provider? Swap it inside `sendOtpSms()` in `server.js` — it is a single function.

### Firebase phone sign-in (hosting on Firebase)

Firebase sends the SMS itself and the server only trusts a signed-in number, so nothing extra is
texted from your machine.

1. Firebase console → **Authentication → Sign-in method → Phone → Enable**.
2. Add a billing/quota plan if you expect more than the free daily SMS allowance (Identity Platform).
3. **Authentication → Settings → Authorized domains** must list the domain the page is served from
   (`localhost` is there by default; add `<project>.web.app` and your custom domain).
4. Project settings → **Your apps → Web app** → copy the `firebaseConfig` values into
   **Settings → Firebase project** (API key, auth domain, project id, storage bucket, messaging sender id,
   app id). These are public by design — they ship in every Firebase web page.
5. Project settings → **Service accounts → Generate new private key** → paste the whole JSON into
   **Settings → Firebase project → Service account JSON** and press *Save Firebase settings*, then
   *Test Firebase*. The key is stored server-side and is never sent back to the browser.
6. Set **Settings → Sign-in & SMS → SMS provider** to *Firebase phone sign-in*.

The guest page then calls `signInWithPhoneNumber()` from the Firebase web SDK (loaded from
`https://www.gstatic.com/firebasejs/10.12.5/…`, with an invisible reCAPTCHA in the gate card), and posts the
resulting ID token to `POST /api/firebase-session`. The server verifies it with the Admin SDK, checks the
phone number is on the guest list, and issues the same 7-day invitation token as the manual OTP flow. A
number that is **not** on the list is rejected before any SMS is sent.

If sending fails the API returns a clear error and the guest sees "We could not send the code" instead
of a silent dead end. Use `DEV_OTP` while testing.


## API reference

Guest routes (no login, rate limited per IP):

| Method | Route | Body / notes |
| --- | --- | --- |
| GET | `/health` | `{ ok, store, uptimeSeconds, time }` |
| POST | `/api/check-guest` | `{ phone }` → `{ name, invitedBy, kids, phone, guestPhone }`; 404 + `details.notFound` when the number is not on the list. Any number of an invite works — `guestPhone` is the invite's main number |
| POST | `/api/send-otp` | `{ phone }` → sends the code (or echoes a dev hint when `DEV_OTP` is set), `{ sendId, guestPhone, budget }`; 409 while Firebase is the provider or when the hosts chose `screen`-only sign-in; 429 + `details.budget` when the SMS budget says no. When no text could go out, `details.fallback` says whether a screen code is available |
| POST | `/api/otp/start` | `{ phone }` → `{ sendId, budget }` — reserves a credit *before* the browser triggers the Firebase SMS (409 with the server provider, or when the hosts chose `screen`-only sign-in) |
| POST | `/api/otp/cancel` | `{ phone, sendId, failed }` → refunds a reservation the browser never used; `failed: true` (the browser saw Firebase refuse) also counts towards the screen code and comes back as `{ fallback }` |
| POST | `/api/otp/fallback` | `{ phone }` → `{ code, expiresIn, guestPhone, fallback }` — the one-time code shown on the guest's own screen. 404 for a number that is not on the list, 409 until a text has actually failed (never in `screen` mode, where it is always ready), 403 in `sms` mode or when the hosts switched it off |
| POST | `/api/otp/request` | `{ phone, message }` → asks the hosts for a top-up (1 per number / 30 min); 404 when the number is not on the list |
| POST | `/api/verify-otp` | `{ phone, code }` → `{ token, name, invitedBy, kids, phone, matchedPhone }`. `phone` is the invite's main number (so RSVPs / gifts stay in one place), `matchedPhone` is the number used to sign in |
| POST | `/api/firebase-session` | `{ idToken, sendId }` → `{ token, name, invitedBy, kids, phone, matchedPhone }` (Firebase phone sign-in; `sendId` must match a reservation) |
| GET | `/api/config` | event config + media + kid names + `theme` (fonts + colours) + `demo.enabled` + `sms.mode` + `sms.otp` (`paused` / `exhausted` / `requestable` / `login` / `fallback`, no counts). Drive folders are expanded here (5-minute cache, dropped on every dashboard save, `Cache-Control: no-store` so a phone never replays an old gallery) and the folder lists, the folder links and `folderErrors` are stripped, so a guest only ever receives the individual files |
| GET | `/api/music/:id` | streams a public Drive track inline (same-origin, `Accept-Ranges`, cached for a day) — powers the 🎵 button, its dashboard previews, and 400/502 with a readable message when the file is private |
| GET | `/api/media/:id` | same streamer for Drive-hosted background clips (`<video>` needs the same inline headers) |
| GET | `/api/gifts` | gifts for this guest + claim counts (Bearer token) |
| POST | `/api/gifts/claim` | `{ giftId, qty }` (Bearer token) |
| POST | `/api/gifts/unclaim` | `{ giftId }` (Bearer token) |
| GET | `/api/rsvp/me` | current RSVP (Bearer token) + `guest.defaults` (`{ seats, veg, nonVeg }` or absent) — the numbers the host put on that guest's row, which pre-fill the form. Also `readOnly` / `share` so a shared-invite session knows it is view-only |
| POST | `/api/rsvp` | `{ attending, guests, veg, nonVeg, nonVegPreference, menuChoices, note }` — plate counts are normalised against `config.rsvp` (Bearer token). A count the guest leaves out falls back to `guest.defaults`; anything they send wins. A share-link session gets 403 (view-only) |
| GET / POST / DELETE | `/api/share`, `/api/share/mine` | guest-only: read / mint / revoke the invitee's own share link(s) → `{ settings, share, links, active, totalViews, hops }`. `POST` retires the previous link tree |
| POST | `/api/share/open` | public: `{ token }` → `{ token (share session JWT), readOnly: true, guest, share: { token, depth, maxReshares, canReshare, views, expiresAt } }`. Counts the view; 404/410 for revoked or expired links, 403 when the host switched sharing off |
| POST | `/api/share/reshare` | share session only: `{ }` → `{ shared, settings }` — a child link one hop deeper, `429 + details.shareLimit` once the host's limit is reached |

Admin routes — send `x-admin-key: <key>` from `POST /api/admin/login`:

| Method | Route | Notes |
| --- | --- | --- |
| POST | `/api/admin/login` | `{ password }` → `{ key, expiresIn, store }` |
| GET / POST | `/api/admin/config` | read / update event content — any key you leave out keeps its stored value, so the dashboard cards save independently (`theme`, `rsvp`, `background`, `music`, `videos`, `photos`, `folders`/`videoFolders`/`photoFolders`, `customSections`, `kids`, `copy`, …). `theme` takes `{ headingFont, bodyFont, scale, headingWeight, bodyWeight, lineHeight, letterSpacing, textColor, mutedColor, headingColor, accentColor, accentAltColor, accentThirdColor, paperColor }`: unknown fonts fall back to the defaults, numbers are clamped (`scale` 0.85–1.3, `lineHeight` 1.2–2, `letterSpacing` -0.02–0.12em), colours must be hex, and an empty `headingColor` means "same as the text colour". The response also carries `folderErrors` for any Drive folder that could not be read |
| POST | `/api/admin/drive/folder` | `{ url, refresh }` → `{ folder: { id, name, url }, files, counts }` — reads a shared Drive folder so the dashboard can preview it; 400 for a link that is not a folder, 502 when Google will not open it |
| GET / POST / DELETE | `/api/admin/media`, `/api/admin/media/:id` | photos and clips; `type: "folder"` stores a Drive folder as the source and it is expanded on read |
| GET / POST | `/api/admin/settings` | demo mode, SMS provider and Firebase web config / service account (the private key is write-only) |
| POST | `/api/admin/firebase-test` | checks the saved service account against Firebase Auth |
| GET / POST | `/api/admin/otp` | SMS budget: `{ enabled, login, maxSends, dailyMax, perPhoneDaily, perIpHourly, cooldownSeconds, countDev, fallbackEnabled, fallbackAfter }` (`login` is `both` \| `sms` \| `screen`) plus actions `{ addSends: 25 }`, `{ reset: "today" \| "all" }`, `{ clearRequests: true }`, `{ clearLog: true }` → counters, `otp.failedToday`, pending requests and the last 50 sends |
| POST | `/api/admin/otp/requests/:id` | `{ action: "approve" \| "dismiss", extra: 5 }` — top up the bucket for a guest who asked |
| GET / POST / DELETE | `/api/admin/guests`, `/api/admin/guests/:phone` | allow-list management. Rows carry `phone` (E.164, the id), plus `countryCode` and `national` so the dashboard can show the code and the number in separate columns, `numbers` / `phones` (every number the invite answers to), plus `seats` / `veg` / `nonVeg` (the invite's expected numbers, `null` when unset); POST accepts `{ name, countryCode, phone, phones: [{ countryCode, phone }], invitedBy, seats, veg, nonVeg }` and the same main number again updates that guest (409 when a number belongs to another invite). DELETE also revokes that guest's share links (`shareLinksRevoked`) and closes every one of their numbers |
| POST | `/api/admin/guests/import` | `{ rows: [{ line, name, countryCode, phone, phones, invitedBy, seats, veg, nonVeg }] }` → `{ added, updated, total, skipped: [{ line, name, phone, reason }], guests }`. Up to 500 rows per call; a bad row is reported instead of failing the batch, and a number that already exists is updated (not duplicated) |
| GET | `/api/admin/rsvps` | all RSVPs |
| GET / DELETE / POST | `/api/admin/shares`, `/api/admin/shares/:token`, `/api/admin/shares/revoke-all` | every share link with its invitee, hop, opens, expiry and `status` (`active` / `revoked` / `expired`); DELETE revokes one link *and everything passed on from it* |
| POST | `/api/admin/shares/settings` | `{ enabled, maxReshares (0–5), ttlDays (1–30) }` — written straight onto the config document as `config.share` |
| GET / POST / DELETE | `/api/admin/gifts`, `/api/admin/gifts/:id` | registry management |
| GET / POST / DELETE | `/api/admin/media`, `/api/admin/media/:id` | photos and clips |
| POST | `/api/admin/password` | `{ newPassword }` (min 6 chars) |
| GET | `/api/admin/logs` | recent activity |
| GET | `/api/admin/overview` | dashboard counters |

The admin key is a 12-hour token kept in `sessionStorage`; guest tokens are 7-day JWTs in
`localStorage`. OTP codes are stored hashed, expire after 10 minutes, allow 5 wrong attempts and can be
re-requested after 60 seconds.

## Deploying

**Firebase, the short version:** [DEPLOY.md](DEPLOY.md) walks through Firebase Hosting
(static pages) + Cloud Run (this Express API) + Firestore + Firebase phone sign-in, with
every command, the Secret Manager setup and a day-of checklist. `npm run deploy` publishes
Hosting plus the Firestore rules once that is done.

**Any other Node host** works too (Render, Railway, Fly.io, a VPS behind nginx).

1. Push the repo (do **not** commit `.env` or `service-account.json` — `.gitignore` already excludes them).
   No git repo yet? `git init`, then commit; the ignore file is already in place.
2. Build command: `npm install`. Start command: `npm start`.
3. Set the env vars from `.env.example` in the host's dashboard. Put the service-account JSON straight
   into `FIREBASE_SERVICE_ACCOUNT` if the host has no persistent disk.
4. Set `ALLOWED_ORIGIN` to your real domain, and remove `DEV_OTP` so nobody can log in with `123456`.
5. Change the admin password in **Settings** right after the first login.
6. Open `/health` — it must say `"store":"firestore"`; otherwise you are on the ephemeral JSON store and
   data disappears on the next deploy.

### Hosting notes

- The JSON store (`SEED=true` / no Firebase) is meant for local use. On Render's free tier the disk is
  wiped on every deploy, so use Firebase for the real party.
- RSVP and gift claims are transactional; Firestore guarantees no double claiming even with two guests
  tapping at the same moment.
- Rate limits: OTP send, OTP verify and admin login are capped per IP inside `server.js`.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `no guest found` on a number you added | numbers normalise to E.164 (`+91XXXXXXXXXX`); a 10-digit, `0`-prefixed or `+91` number all work — remember the country dropdown on the sign-in card. In the dashboard the **country code** and the **number** are separate fields (and separate columns in the import sheet), so `+91` belongs in the code box, not in front of the number |
| OTP never arrives | check ***Settings → Sign-in & SMS***: Fast2SMS needs `FAST2SMS_API_KEY` plus an approved DLT template; Firebase needs phone sign-in enabled and the sending domain in *Authorized domains*. The guest can still get in: the sign-in card offers *Text not arriving? Show a one-time code on this screen* once the server has seen that number's texts fail (see *When a text cannot be delivered*) |
| Firebase sign-in says "not authorised" | add the domain (custom domain / `<project>.web.app`) under **Authentication → Settings → Authorized domains**, then reload |
| Firebase sign-in says "server key" missing | paste the service account JSON in **Settings → Firebase project**, save, then press *Test Firebase* |
| "Firebase could not verify that sign-in (…)" | the browser signed in to a different Firebase project than the service account belongs to — the web config and the key must come from the same project |
| Everyone can log in with `123456` | `DEV_OTP` is still set — clear it before sharing the link (it also overrides the dashboard SMS provider) |
| Guests can open the demo page | **Settings → Demo mode** is on; switch it off before sending the real invitation |
| "The text codes are used up" card | the SMS budget is empty or paused — open **SMS budget**, press *+25 codes* (or approve the guest's request) and check the counters |
| SMS budget says 0 sent but codes arrived | `DEV_OTP` is active, so test codes are free; tick *Count DEV_OTP test codes* to rehearse the limit |
| Dashboard says "admin API unavailable" | the page is in demo mode (`?demo=1`) or the server is not running |
| Photos or videos 404 | the file is missing from `public/assets/...`, or the URL in **Photos** is wrong |
| Drive slides / clips stay blank | the file is private or the URL points at a page instead of a file. Open it in a new tab: it must show the picture or play the clip. Drive files need → Share → **Anyone with the link** (Viewer), then Save again |
| A pasted photo / GIF / mp4 link does nothing | it was saved but the host is not a direct file (a Drive folder, a page, or a login wall). Photo and clip URLs with query strings are fine — check the *Preview* column in **Background** |
| Drive link rejected | folder links cannot be read — paste the individual file links from inside the folder |
| A photo I deleted in Drive still shows | the file is still in the folder (or in Drive's trash, which keeps a shareable copy): empty the trash, then reload the page. Folder rows are never stored, so a reload after a save clears it; **Re-read** in the folder row forces a fresh listing |
| Background music is silent | browsers block autoplay; it starts when a guest opens the invite, and the 🎵 button toggles it. “That track would not play” means the Drive file is not shared with **Anyone with the link**, is not an audio file, or (for files over ~100 MB) hits Drive's virus-scan page — test the link in the dashboard's *Preview* column, or use a short mp3 |
| Menu items vanished from the dashboard | each line needs a label (`🥗 Veg thali | veg`); blank lines and duplicates are dropped, and ids are derived from the label so re-typing a label keeps old answers |
| Data vanished after a deploy | you were on the local JSON store — configure Firebase |
| `EADDRINUSE` | another process owns the port: `PORT=4001 npm start` |

## Try-before-you-buy onboarding (Task 12)

Parents no longer pay before building. The flow is:

1. **`/start`** - phone sign-in (DEV_OTP locally, Fast2SMS/Firebase in production).
2. **Parent + children** - creates a real draft tenant (`temp-<random>`, status `draft`) with every child's name, age and birthday.
3. **Media** - link a shared Google Drive folder **or** upload photos to this platform (`POST /api/dashboard/upload`, quota from the plan).
4. **Theme & address** - pick a preset/AI theme and the public slug (validated against reserved words and existing sites).
5. **Preview & pay** - the preview iframe is the real site (`/temp-…?preview=<signed>`), then Cashfree checkout.
6. **Post-payment** - the webhook publishes the draft under the chosen slug and the parent lands on **`/admin`**, the console for the one site their number owns.

Guards and rules:

- A `draft` site answers **404 "coming soon"** to everyone except its owner (phone session cookie or a signed `?preview=` link). The owner sees the page with a sticky "Publish Now" banner.
- Payment publishes the draft in place: `lib/provisioning.publishDraftTenant()` writes the tenant's collections under the final slug, keeps uploaded files in their original folder, and deletes the `temp-…` document. Paying twice is idempotent.
- `/api/auth/session` powers the auth-aware landing page: signed-in parents see "Welcome back", a dashboard button, and their subscription/draft state instead of pricing.
- Vendor (`/vendor/start`) and partner (`/partner/start`) have their own onboarding pages, separate from the birthday-site wizard at `/start`; all three share the wizard markup but never show another service's form. They run business-specific steps (business details, profile, payout, one test product for vendors, storefront preview). Applications land in the existing `vendorApplications` / `partnerApplications` queues; an optional activation fee is read from `config/platform.onboarding` (`vendorFee`, `partnerFee`, both 0 by default).
- Super Admin -> Plans & Pricing has a **Photo quota** (`mediaQuota`) per plan. Drafts may upload up to the most generous live plan; the chosen plan's quota is enforced again at checkout and on every later upload.

## Vendor & partner access, phone verification and multi-child sites (Task 14)

**14A - vendor login.** The vendor portal was answering every sign-in with *"This invitation does not exist."* because the browser sends its own URL as the `Referer`; the tenant middleware read `/vendor/dashboard` as the slug `vendor`. Platform APIs (`/api/vendor/*`, `/api/marketplace/*`, `/api/onboarding/*`) are now resolved before any tenant and a `Referer` from a platform page never produces a tenant slug. Approval also writes an explicit `loginEmail` and `phoneVerified`; sign-in matches `loginEmail` (falling back to `email`) and accepts both `active` and legacy `approved` statuses. `/vendor` and `/partner` now open the portal (sign-in), while `/vendor/signup` and `/partner/signup` redirect to the wizard.

**14B - OTP-gated applications.** `POST /api/onboarding/send-otp` and `POST /api/onboarding/verify-otp` (`DEV_OTP` in development, Fast2SMS in production) issue a signed, one-hour ticket. Vendor/partner applications (`POST /api/vendor/apply`, `POST /api/partner/apply`, the wizard's submit) are refused without a ticket or a verified parent session, and the queued row records `phoneVerified: true` — visible in Super Admin. The wizard's business step has the "Send OTP" → 6-digit code → **✅ Phone verified** flow and keeps *Save & continue* disabled until the number answers.

**14C - secure referral codes.** Super Admin → Partners → **+ Add partner** (and the approval dialog) offers a **🎲 Generate** button backed by `GET /api/super/partners/referral-code`, which returns a cryptographic 5-4 code (e.g. `M4G1C-X9F2`) checked against partners *and* pending applications. Codes are 6-12 characters of `A-Z`, `0-9` and `-`, and reserved words (`ADMIN`, `TEST`, `VENDORS`, …) are refused. `POST /api/super/partners` creates an approved partner directly; the partner dashboard shows the code and `/?ref=<CODE>` link as before.

**14D - Email | Phone sign-in.** `/vendor/dashboard`, `/vendor/login`, `/partner/dashboard` and `/partner/login` share a tabbed login. The phone tab sends an OTP through the same endpoints and exchanges it for the normal session cookie at `POST /api/vendor/auth/phone` / `POST /api/partner/auth/phone`. Google Sign-In remains optional and is not wired up in this pass (no OAuth client is configured).

**14E - multi-child sites.** The wizard asks *"How many children are you celebrating?"* (1-5+, still capped at 6) and builds one form per child; the landing-page quick checkout has the same count + extra name/age fields. The data is stored as `tenant.kids = [{ id, name, age, turningAge, dateOfBirth, partyDate }]`, published by both the draft publisher and the direct checkout, exposed to the invitation as `window.__TENANT__.kids`, and rendered as one persona card per child (up to the three the design supports; extra names still appear in the hero line). The parent dashboard lists every child, and the guest's RSVP/invitation copies name them all.

## Platform-managed photo storage (Task 15)

Parents who do not link their own Drive still upload photos from the wizard. With a
service account configured, those files land in the **platform's** Drive instead of the
server disk (Cloud Run wipes `/public` on every restart). Set:

```bash
PLATFORM_DRIVE_SA_JSON=./platform-drive-sa.json     # key file path, or the JSON itself
PLATFORM_DRIVE_ROOT_FOLDER_ID=<folder id or link>   # shared with the service account as Editor
PLATFORM_DRIVE_SUBJECT=                             # only for a My Drive root + domain-wide delegation
```

* `lib/platform-drive.js` creates `Tenant_<slug>` under the root folder on the first
  upload (concurrent uploads share one in-flight create, and the id is cached for ten
  minutes), puts the file inside, shares both as *Anyone with the link*, and returns
  `https://drive.google.com/uc?id=<id>`.
* `POST /api/dashboard/upload` stores that URL plus `driveId` and
  `storage: 'platform-drive'` on the tenant's `media.uploads[]`, and
  `DELETE /api/dashboard/upload/:id` deletes the Drive copy too.
* `GET /api/config` exposes `driveId`/`storage` per photo, and `public/js/start.js`
  previews them through `lh3.googleusercontent.com/d/<id>=w<width>`.
* Super Admin can confirm the wiring with `GET /api/super/storage` (never echoes the
  key). Without credentials the server logs *"Platform Drive not configured, using
  local fallback."* and writes to `public/uploads/<slug>/` as before.
* `PLATFORM_DRIVE_MOCK=1` swaps in an in-memory Drive for offline tests; `DEPLOY.md`
  §6b has the Cloud Run/Secret Manager recipe.

## Checking that it still works

With the server running (and `DEV_OTP` set so the test can sign in):

```bash
npm run smoke                                   # defaults to http://127.0.0.1:4000
npm run smoke -- http://127.0.0.1:5055          # another port
# changed the admin password? pass it in:
#   bash:       ADMIN_PASSWORD=my-new-pass npm run smoke
#   PowerShell: $env:ADMIN_PASSWORD='my-new-pass'; npm run smoke
```

It walks the whole app: health + both pages + every referenced script/asset, the public config (including
the RSVP settings and the demo / sms switches), all seeded media files, the guest flow (number lookup,
unknown-number message, country-code normalisation, OTP, token enforcement, gift claim / unclaim, RSVP yes,
no, menu picks + note and the max-guests clamp), and the admin flow (login, wrong password, overview, every
list endpoint, demo-mode toggle round-trip, SMS-provider validation, Firebase guards, the whole SMS budget
(bucket ceiling, empty-bucket refusal, pause switch, a guest top-up request, approving it, the registry),
add + delete a guest, the country-code / number split, the invite head count + plate split, a spreadsheet import
(good rows, skipped rows, empty batch), the guest-list numbers pre-filling an RSVP while an explicit answer still
wins, several numbers on one invite (extra numbers saved, any of them recognised as the same guest, one number
refused on two invites, a dropped number closing the door, the guest removed closing all of them), add + delete a
gift, config round-trip, RSVP menu settings round-trip, activity log).
It restores the RSVP, the guest rows and the SMS budget it found and removes the rows it creates, so a seeded
dev server is unchanged afterwards. The last section starts a second throwaway server with no provider key on
port 4099 (`SMOKE_FALLBACK_PORT` to change it), so the screen-code fallback can be tested against a real failed
send: refusal → code on the screen → single use → the hosts' off switch. Expected output ends with
`PASSED - 171 checks passed, 3 skipped, 0 failed` (the number grows with the invitation's settings, and a menu-pick check
is skipped while `askMenu` is off).

> The OTP step honours the 60-second resend cooldown, so re-running the smoke test twice in quick
> succession can fail on `POST /api/send-otp` — the script waits for the cooldown once, and gives up
> after that, so wait a minute and run it again (or use a fresh `LOCAL_STORE_FILE`).

Checkout, webhook idempotency, welcome-email fallback and one-time dashboard
auto-login have their own isolated suite:

```bash
npm run test:checkout
```

No Cashfree or Resend credentials are needed for it. See
`docs/PAYMENTS_EMAIL_SETUP.md` for the real sandbox/live setup.

The Task 12 onboarding suite needs no running server either - it spawns its own
throwaway one (mock payments, DEV_OTP, local store):

```bash
npm run test:onboarding
```

It covers the landing session, phone sign-in, draft build, uploads + quota,
theme/slug, the draft guard (public 404 vs owner banner), mock payment →
published site → dashboard, and the vendor/partner application journeys.

The Task 14 checklist is also self-contained (own port, store, DEV_OTP and mock
payments):

```bash
npm run test:task14
```

It covers vendor approval → email and phone sign-in (including a browser
`Referer`), the OTP gate on vendor/partner applications, generated/custom/
duplicate/reserved referral codes plus referral attribution, and a three-child
site from the wizard to the live invitation, RSVP names and parent dashboard.

Task 15's platform Drive also has its own offline suite - it runs against an
in-memory Drive, so no Google account is needed:

```bash
npm run test:task15
```

It checks the folder naming/safe file names/URL shapes, one `Tenant_<slug>`
folder for parallel uploads, anyone-with-the-link sharing, delete, the upload →
`/api/config` → wizard flow through the mock, the Super Admin status route, and
the local fallback when no credentials are set.

## Housekeeping

```bash
npm run check         # syntax check server, store, email and payment modules
npm run test:checkout # mock Cashfree + email + auto-login, isolated server/store
npm run test:onboarding # Task 12 wizard journey, isolated server/store
npm run test:task14   # Task 14 auth, OTP, referrals and multi-kid, isolated
npm run seed          # idempotent: reseeds config + demo guests + gifts
npm run smoke         # end-to-end route test against a running server
npm start             # production start
npm run dev           # restart on file change
```

Reset the local database by deleting `.data/store.json` and running `npm run seed` again.

Built for three sisters who share a birthday week. Have fun, and save me a slice. 🎈

