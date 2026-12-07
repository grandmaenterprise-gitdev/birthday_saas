# AI Elements

> New in this build: the catalogue has **11 built-in elements**. `image` (AI
> Image Card) and `video` (AI Party Reel) sit beside the original text elements.
> Super Admin can add, edit or disable elements, set per-plan token/request/image
> budgets, sell top-ups, and attach a locked backdrop video to a theme.


AI Elements is the parent-facing AI suite. It replaces the single “AI Themes”
feature with eleven plan-aware capabilities that share one provider, one price
model and one safety layer.

## Catalogue and plan defaults

| Element | ID | Starter | Classic | Premium | Grand |
| --- | --- | :---: | :---: | :---: | :---: |
| Invitation Pack | `invitation` | ✅ | ✅ | ✅ | ✅ |
| Cutout Studio | `cutout` | — | — | ✅ | ✅ |
| Intro Video | `introVideo` | — | — | — | ✅ |
| Menu Planner | `menu` | ✅ | ✅ | ✅ | ✅ |
| Special Touch | `special` | — | ✅ | ✅ | ✅ |
| AI Themes | `theme` | — | — | ✅ | ✅ |
| AI Background | `background` | — | ✅ | ✅ | ✅ |
| Website Song | `song` | — | ✅ | ✅ | ✅ |
| WhatsApp Status | `status` | ✅ | ✅ | ✅ | ✅ |

The defaults live in `lib/platform.js` (`DEFAULT_PLANS[].aiElements`) and
`lib/ai-elements.js` (`PLAN_DEFAULT_ELEMENTS`). A Super Admin can override every
flag in **Plans & pricing**. A plan document stores:

```json
"aiElements": {
  "invitation": true,
  "cutout": true,
  "introVideo": false,
  "menu": true,
  "special": true,
  "theme": true,
  "background": true,
  "song": true,
  "status": true
}
```

`aiTheme` is derived from `aiElements.theme`, so the old theme studio and its
review queue continue to work. Existing plan documents without `aiElements`
fall back to the default pack for their known plan id; custom/legacy plans fall
back to the old `aiTheme` / `premiumThemes` ladder.

## Parent experience

The dashboard tab formerly labelled **Theme** is now **AI Elements**.

- Cards show whether each element is included, how many remain today, or
  which plan unlocks it. Locked cards stay visible as upgrade prompts.
- Selecting an included card opens an inline workspace with a prompt and
  element-specific fields from the server catalogue.
- Results can be copied block-by-block, copied in full, or downloaded as a
  `.txt` pack. Invitation and status results also get a WhatsApp share link.
- The existing theme catalogue and AI Theme studio remain below the hub.

## What each element does

| Element | Current implementation |
| --- | --- |
| Invitation Pack | WhatsApp message, Instagram/Facebook captions, hashtags, visual direction, colour pair and a downloadable 1080×1350 PNG invitation card rendered from the party details. |
| Cutout Studio | Local canvas background removal (edge-colour sample + tolerance/feather), transparent PNG download, plus an AI pose/backdrop/export brief. **The photo never leaves the browser.** |
| Intro Video | Scene-by-scene storyboard, shot visuals, voiceover lines, music mood, aspect ratio and post caption. The storyboard is production-ready; rendering it to MP4 needs a video provider. |
| Menu Planner | Snacks, mains, desserts, drinks, serving/allergy notes and a budget tip, based on guest count, diet and party time. |
| Special Touch | One signature party idea with run-sheet, timing, budget and “wow” moment. |
| AI Themes | Existing validated, moderated theme generator. Locked unless `aiElements.theme` is true. |
| AI Background | Allow-listed palette + CSS pattern (`aurora`, `confetti`, `bubbles`, `waves`, `stars`, `stripes`, `clouds`) with live preview and copyable CSS. |
| Website Song | Lyrics, style, tempo, a simple playable Web Audio melody, a downloadable `.wav` melody and a sing-along hook. |
| WhatsApp Status | Status text, story caption, hashtags, visual idea and best posting time. |

No AI output is trusted as HTML/CSS. `lib/ai-elements.js` trims text, limits
array lengths, allow-lists hex colours, patterns, aspect ratios and note names,
and retries once when validation fails. With no provider key the generator
returns deterministic demo content (`mock: true`) so every card is testable.

## Invitation page copy

Party HQ → **Invitation** includes an AI fill card powered by the existing
`invitation` entitlement and AI budget. `POST /api/dashboard/content/generate`
writes the editable page copy only — brand, hero, intro notes, notes bullets,
section headings, RSVP/gate copy and child taglines/wishes. It never receives or
returns dates, venue addresses, phone numbers, prices or URLs, and the host must
still press **Save invitation** after reviewing the generated fields.

## API and storage

- `GET /api/dashboard/ai-elements` — catalogue, plan flags, usage, lock owner.
- `POST /api/dashboard/ai-elements/:elementId/generate` — `{prompt?, options?}`.
- Generated records use the `aiElements` collection and include the tenant,
  element id, normalized content, provider/model, mock flag and timestamps.
- Limits are plan-driven: `plans[].aiTokens`, `plans[].aiDailyRequests` and
  `plans[].aiImageCredits`, plus each element's own `dailyLimit`. A tenant with a
  zero token cap is uncapped on tokens; requests and image credits still apply.
- The master switch is `config/platform.ai.enabled`; providers and keys are the
  same settings used by AI Themes. `activeProvider` is text, while
  `activeImageProvider` powers images (OpenAI, Google Imagen or Stability AI).
- `generated/ai/*` stores image outputs under the public runtime folder. It is
  ignored by git.

## Files

| File | Responsibility |
| --- | --- |
| `lib/ai-elements.js` | Catalogue, plan defaults, prompt/schema, validation, mock outputs, CSS/background and song safety. |
| `lib/ai-element-routes.js` | Authenticated catalogue + generation endpoints, quotas, persistence and logging. |
| `lib/ai-themes.js` | Shared provider transport (`completeJson`) and the existing theme generator. |
| `lib/platform.js` | Normalizes `aiElements` into the plan model and default catalogue. |
| `lib/super/commercial.js` | Plan CRUD accepts `aiElements`; plan views expose flags. |
| `public/dashboard.html` / `public/js/dashboard.js` | AI Elements hub, workspace, cutout canvas, previews and actions. |
| `public/super/dashboard.js` | Per-plan AI Element toggles and AI count badge. |
| `scripts/test-ai-elements.js` | In-process route smoke (catalogue, image asset, entitlement locks, mock generation, background CSS, 404). Run with `npm run test:ai-elements`. |
| `scripts/test-addons.js` | Throwaway-server end-to-end smoke for add-on purchases, plan budgets, plan-level Party HQ access and locked theme video/appearance. Run with `npm run test:addons`. |

## Super Admin controls added in this build

- `GET/POST/PUT/DELETE /api/super/ai-elements` — view usage and add, edit,
  disable, restore or delete AI Elements. Definitions live in
  `config/platform.aiElements.definitions`; deleted built-ins are listed in
  `deleted` so they can be restored.
- `GET /api/super/ai-elements` also returns requests, token estimates, image
  counts and per-site usage.
- Plans carry `aiTokens`, `aiDailyRequests`, `aiImageCredits` and the Party HQ
  access map `adminPanels`. The map uses the same section/element keys as
  **Admin panels**; resolution is platform default → plan → site override.
- `GET/POST/PUT/DELETE /api/super/addons` — top-up products. Kinds are `days`,
  `ai_tokens`, `ai_requests`, `ai_images` and `ai_element`.
- Parent endpoints: `GET /api/dashboard/addons`,
  `POST /api/dashboard/addons/:id/purchase` and
  `POST /api/dashboard/addon-purchases/:orderId/confirm`. Mock payments grant
  credits immediately; Cashfree orders grant on confirmation.
- Theme metadata now stores `backgroundVideo`, `backgroundVideoEnabled`,
  `backgroundVideoOverlay`, `backgroundVideoFit`, `lockAppearance` and an
  `appearance` object. `POST /api/super/themes/:slug/video` accepts a raw
  mp4/webm upload (25 MB) and returns a `/generated/theme-video/...` URL for the
  editor. A locked theme rejects parent writes to `theme`, `background` and
  `music` while content, photos, guests and wording stay editable.
