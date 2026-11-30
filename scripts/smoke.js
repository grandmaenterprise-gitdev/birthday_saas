#!/usr/bin/env node
/**
 * End-to-end smoke test against a running server.
 *
 *   npm start                  # in one terminal (DEV_OTP=123456 recommended)
 *   npm run smoke              # in another
 *   npm run smoke -- http://host:4000
 *
 * It signs in as the seeded demo guest 9999999999, restores the RSVP it finds and deletes every
 * guest / gift row it creates, so it is safe to run against a seeded dev server.
 * Admin steps use ADMIN_PASSWORD (default "change_me").
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const BASE = (process.argv[2] || process.env.SMOKE_BASE || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const DEMO_PHONE = '9999999999';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'change_me';
const FALLBACK_OTP = process.env.DEV_OTP || '123456';

let passed = 0;
let skipped = 0;
const failures = [];

function ok(label, detail) {
  passed += 1;
  console.log(`  ok   ${label}${detail ? ` - ${detail}` : ''}`);
}

/**
 * A skip is for a check the environment cannot answer (for example a Drive
 * folder the host has not linked yet). It is never a silent pass: the reason
 * is printed and counted in the summary.
 */
function skip(label, detail) {
  skipped += 1;
  console.log(`  skip ${label}${detail ? ` - ${detail}` : ''}`);
}

function bad(label, detail) {
  failures.push(`${label}: ${detail}`);
  console.log(`  FAIL ${label} - ${detail}`);
}

function check(label, condition, detail) {
  if (condition) ok(label, detail);
  else bad(label, detail || 'assertion failed');
  return Boolean(condition);
}

async function call(path, { method = 'GET', body, token, adminKey } = {}) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  if (adminKey) headers['x-admin-key'] = adminKey;

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text, type: res.headers.get('content-type') || '' };
}

async function section(name, fn) {
  console.log(`\n${name}`);
  try {
    await fn();
  } catch (err) {
    bad(name, err && err.message ? err.message : String(err));
  }
}

async function main() {
  console.log(`Smoke testing ${BASE}`);

  let config = null;
  let token = null;

  await section('server + static pages', async () => {
    const health = await call('/health');
    check('GET /health', health.status === 200 && health.json && health.json.ok === true, `store=${health.json && health.json.store}`);

    for (const page of ['/', '/index.html', '/admin.html']) {
      const res = await call(page);
      check(`GET ${page}`, res.status === 200 && /text\/html/.test(res.type), `${res.status}`);
    }

    const html = (await call('/index.html')).text + (await call('/admin.html')).text;
    const refs = [...html.matchAll(/(?:src|href)="(\/[^"#]+)"/g)].map((m) => m[1]);
    const targets = new Set(refs.filter((ref) => !ref.startsWith('/api/')));

    // follow relative ES module imports (js/app.js -> ./config.js, ./api.js ...)
    for (const file of [...targets].filter((ref) => ref.endsWith('.js'))) {
      const source = (await call(file)).text;
      const dir = file.slice(0, file.lastIndexOf('/') + 1);
      for (const match of source.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
        targets.add(new URL(match[1], `http://local${dir}`).pathname);
      }
    }

    const broken = [];
    for (const ref of targets) {
      const res = await call(ref);
      if (res.status !== 200) broken.push(`${ref} -> ${res.status}`);
    }
    check('every page asset resolves', broken.length === 0, broken.length ? broken.join(', ') : `${targets.size} files`);
  });

  await section('public config + media', async () => {
    const res = await call('/api/config');
    config = res.json && res.json.config;
    check('GET /api/config', res.status === 200 && Boolean(config), config ? config.heroTitle || 'config loaded' : `${res.status}`);

    check(
      'config has editable copy + section toggles',
      Boolean(config && config.copy && config.sections && Array.isArray(config.customSections) && config.kids),
      config ? `${Object.keys(config.sections || {}).length} toggles, ${config.customSections.length} extra sections` : ''
    );

    check(
      'config has slideshow / music / video / photo buckets',
      Boolean(
        config &&
          config.background &&
          Array.isArray(config.background.items) &&
          config.music &&
          Array.isArray(config.music.tracks) &&
          Array.isArray(config.videos) &&
          Array.isArray(config.photos)
      ),
      config
        ? `slides=${config.background.items.length} tracks=${config.music.tracks.length} clips=${config.videos.length} photos=${config.photos.length}`
        : ''
    );

    check(
      'config carries the photo gallery copy + toggle',
      Boolean(
        config &&
          config.sections &&
          config.sections.photos === true &&
          config.copy &&
          typeof config.copy.photosTitle === 'string' &&
          config.copy.photosTitle.length > 0
      ),
      config && config.copy ? `photos="${config.copy.photosTitle}"` : ''
    );

    check(
      'config carries the font & colour theme',
      Boolean(
        config &&
          config.theme &&
          typeof config.theme.headingFont === 'string' &&
          typeof config.theme.bodyFont === 'string' &&
          /^#[0-9a-f]{6}$/i.test(config.theme.textColor || '') &&
          /^#[0-9a-f]{6}$/i.test(config.theme.paperColor || '')
      ),
      config && config.theme ? `${config.theme.headingFont}/${config.theme.bodyFont} ink=${config.theme.textColor}` : ''
    );

    const media = (res.json && res.json.media) || [];
    check('seeded media present', media.length > 0, `${media.length} items`);

    // Folder links are a dashboard-only concept: the guest payload must not carry them.
    check(
      'guest config hides Drive folder bookkeeping',
      Boolean(config) &&
        !('folders' in (config.background || {})) &&
        !('folders' in (config.music || {})) &&
        !('videoFolders' in config) &&
        !('photoFolders' in config) &&
        !('folderErrors' in config),
      config ? Object.keys(config).filter((name) => /folder/i.test(name)).join(',') || 'clean' : ''
    );
    check('guest media has no folder rows', !media.some((item) => item && item.type === 'folder'), `${media.filter((item) => item && item.type === 'folder').length} folder rows`);

    const rsvp = config && config.rsvp;
    check(
      'config has the RSVP form settings',
      Boolean(
        rsvp &&
          typeof rsvp.maxGuests === 'number' &&
          Array.isArray(rsvp.menuOptions) &&
          Array.isArray(rsvp.preferenceOptions)
      ),
      rsvp ? `max=${rsvp.maxGuests} menu=${rsvp.menuOptions.length} prefs=${rsvp.preferenceOptions.length}` : ''
    );

    check(
      'config exposes demo + sms switches',
      Boolean(res.json && res.json.demo && typeof res.json.demo.enabled === 'boolean' && res.json.sms && res.json.sms.mode),
      res.json && res.json.demo ? `demo=${res.json.demo.enabled} sms=${res.json.sms.mode}` : ''
    );

    const junkMusic = await call('/api/music/short');
    check(
      'music proxy rejects links without a Drive id',
      junkMusic.status === 400 && Boolean(junkMusic.json && junkMusic.json.ok === false),
      `${junkMusic.status}`
    );

    const junkClip = await call('/api/media/short');
    check(
      'clip proxy rejects links without a Drive id',
      junkClip.status === 400 && Boolean(junkClip.json && junkClip.json.ok === false),
      `${junkClip.status}`
    );

    const urls = [...new Set(media.map((item) => item.url).filter(Boolean))];
    if (config && config.introVideoUrl) urls.push(config.introVideoUrl);

    const broken = [];
    let checkedFiles = 0;
    for (const url of urls) {
      const path = url.startsWith(BASE) ? url.slice(BASE.length) || '/' : url;
      // Third-party links (Drive, picsum, a CDN) are hosted elsewhere: checking them
      // needs internet access and is not this server's job.
      if (!path.startsWith('/')) continue;
      checkedFiles += 1;
      const asset = await call(path);
      if (asset.status !== 200) broken.push(`${url} -> ${asset.status}`);
    }
    check(
      'every media file resolves',
      broken.length === 0,
      broken.length ? broken.join(', ') : `${checkedFiles} of ${urls.length} files served by this server`
    );
  });

  await section(`guest flow (${DEMO_PHONE})`, async () => {
    const guest = await call('/api/check-guest', { method: 'POST', body: { phone: DEMO_PHONE } });
    if (
      !check(
        'POST /api/check-guest answers uniformly (no guest enumeration)',
        guest.status === 200 && Boolean(guest.json && guest.json.ok) && !guest.json.name && !guest.json.details,
        guest.json ? 'generic answer' : `${guest.status}`
      )
    ) {
      console.log('       (run `npm run seed` to create the demo guest list)');
      return;
    }

    const unknown = await call('/api/check-guest', { method: 'POST', body: { phone: '1234567890' } });
    check(
      'unknown numbers get the same generic answer',
      unknown.status === guest.status &&
        Boolean(unknown.json && unknown.json.ok) &&
        unknown.json.message === guest.json.message &&
        !unknown.json.details,
      `${unknown.status}`
    );

    const intl = await call('/api/check-guest', { method: 'POST', body: { phone: `+91${DEMO_PHONE}` } });
    check('country-code number normalised', intl.status === 200 && intl.json.phone === `+91${DEMO_PHONE}`, intl.json && intl.json.phone);

    let sent = await call('/api/send-otp', { method: 'POST', body: { phone: DEMO_PHONE } });
    if (sent.status === 429 && sent.json && sent.json.details && sent.json.details.retryAfter) {
      const wait = Math.min(70, Number(sent.json.details.retryAfter) || 0);
      console.log(`  ..   waiting ${wait}s for the OTP resend cooldown`);
      await new Promise((resolve) => setTimeout(resolve, (wait + 1) * 1000));
      sent = await call('/api/send-otp', { method: 'POST', body: { phone: DEMO_PHONE } });
    }
    if (!check('POST /api/send-otp', sent.status === 200, sent.json ? sent.json.delivered || 'sent' : `${sent.status}`)) return;

    const hint = (sent.json && sent.json.devHint) || '';
    const code = (hint.match(/\d{4,8}/) || [])[0] || FALLBACK_OTP;
    const verified = await call('/api/verify-otp', { method: 'POST', body: { phone: DEMO_PHONE, code } });
    token = verified.json && verified.json.token;

    if (!check('POST /api/verify-otp', verified.status === 200 && Boolean(token), verified.json ? verified.json.error || 'token issued' : `${verified.status}`)) {
      console.log('       (set DEV_OTP=123456 on the server to let the smoke test sign in)');
      return;
    }

    const denied = await call('/api/gifts');
    check('guest routes need a token', denied.status === 401, `${denied.status}`);

    const gifts = await call('/api/gifts', { token });
    const list = (gifts.json && gifts.json.gifts) || [];
    check('GET /api/gifts', gifts.status === 200 && list.length > 0, `${list.length} gifts`);

    const claimable = list.find((gift) => gift.remaining > 0);
    if (claimable) {
      const claimed = await call('/api/gifts/claim', { method: 'POST', token, body: { giftId: claimable.id, qty: 1 } });
      check(
        'POST /api/gifts/claim',
        claimed.status === 200 && claimed.json.gift.myQty >= 1,
        `${claimable.name} claimed=${claimed.json && claimed.json.gift ? claimed.json.gift.claimed : claimed.status}`
      );

      const released = await call('/api/gifts/unclaim', { method: 'POST', token, body: { giftId: claimable.id } });
      check('POST /api/gifts/unclaim', released.status === 200, `released=${released.json && released.json.released}`);
    } else {
      skip('gift claim', 'every gift is fully claimed');
    }

    const before = await call('/api/rsvp/me', { token });
    const originalRsvp = before.json && before.json.rsvp;

    const saved = await call('/api/rsvp', {
      method: 'POST',
      token,
      body: { attending: true, guests: 4, nonVeg: 1, nonVegPreference: 'chicken' },
    });
    check(
      'POST /api/rsvp (yes)',
      saved.status === 200 && saved.json.rsvp.attending === true && saved.json.rsvp.veg === 3 && saved.json.rsvp.nonVeg === 1,
      saved.json && saved.json.rsvp ? `veg=${saved.json.rsvp.veg} nonVeg=${saved.json.rsvp.nonVeg}` : `${saved.status}`
    );

    const declined = await call('/api/rsvp', { method: 'POST', token, body: { attending: false } });
    check('POST /api/rsvp (no)', declined.status === 200 && declined.json.rsvp.guests === 0, 'counts zeroed');

    const menuChoice = config && config.rsvp && config.rsvp.menuOptions && config.rsvp.menuOptions[0]
      ? config.rsvp.menuOptions[0].value
      : '';
    if (config && config.rsvp && config.rsvp.askMenu === false) {
      skip('menu picks', 'the host has switched the menu question off');
    } else {
      const withMenu = await call('/api/rsvp', {
        method: 'POST',
        token,
        body: {
          attending: true,
          guests: 2,
          nonVeg: 1,
          nonVegPreference: 'mutton',
          menuChoices: [menuChoice, 'not-on-the-menu'],
          note: '  One high chair please  ',
        },
      });
      const savedMenu = (withMenu.json && withMenu.json.rsvp && withMenu.json.rsvp.menuChoices) || [];
      check(
        'RSVP menu picks + note saved',
        withMenu.status === 200 &&
          savedMenu.length === 1 &&
          savedMenu[0] === menuChoice &&
          withMenu.json.rsvp.note === 'One high chair please',
        `menu=${savedMenu.join(',') || 'none'} note=${(withMenu.json && withMenu.json.rsvp && withMenu.json.rsvp.note) || 'none'}`
      );
    }

    const tooMany = await call('/api/rsvp', { method: 'POST', token, body: { attending: true, guests: 99, nonVeg: 0 } });
    check(
      'guest count clamps to the configured maximum',
      tooMany.status === 200 && tooMany.json.rsvp.guests === (config && config.rsvp ? config.rsvp.maxGuests : 20),
      `guests=${tooMany.json && tooMany.json.rsvp ? tooMany.json.rsvp.guests : tooMany.status}`
    );

    let restored = null;
    if (originalRsvp) {
      restored = await call('/api/rsvp', {
        method: 'POST',
        token,
        body: {
          attending: originalRsvp.attending,
          guests: originalRsvp.guests,
          nonVeg: originalRsvp.nonVeg,
          nonVegPreference: originalRsvp.nonVegPreference,
          menuChoices: originalRsvp.menuChoices,
          note: originalRsvp.note,
        },
      });
    }
    check('RSVP state restored', !originalRsvp || (restored && restored.status === 200), originalRsvp ? 'previous answer put back' : 'nothing to restore');
  });

  await section('admin flow', async () => {
    const denied = await call('/api/admin/overview');
    check('admin routes reject anonymous', denied.status === 401, `${denied.status}`);

    const login = await call('/api/admin/login', { method: 'POST', body: { password: ADMIN_PASSWORD } });
    const adminKey = login.json && login.json.key;
    if (!check('POST /api/admin/login', login.status === 200 && Boolean(adminKey), login.json ? login.json.error || `store=${login.json.store}` : `${login.status}`)) {
      console.log('       (pass ADMIN_PASSWORD=<current password> if you changed it)');
      return;
    }

    const wrong = await call('/api/admin/login', { method: 'POST', body: { password: 'definitely-not-it' } });
    check('wrong password rejected', wrong.status === 401, `${wrong.status}`);

    const overview = await call('/api/admin/overview', { adminKey });
    check(
      'GET /api/admin/overview',
      overview.status === 200 && overview.json.summary && typeof overview.json.summary.invited === 'number',
      overview.json && overview.json.summary
        ? `invited=${overview.json.summary.invited} responses=${overview.json.summary.responses} plates=${overview.json.summary.veg}+${overview.json.summary.nonVeg}`
        : `${overview.status}`
    );

    for (const path of ['/api/admin/guests', '/api/admin/rsvps', '/api/admin/gifts', '/api/admin/media', '/api/admin/config', '/api/admin/logs', '/api/admin/settings']) {
      const res = await call(path, { adminKey });
      check(`GET ${path}`, res.status === 200 && Boolean(res.json && res.json.ok), `${res.status}`);
    }

    const settingsRes = await call('/api/admin/settings', { adminKey });
    const settingsDoc = (settingsRes.json && settingsRes.json.settings) || {};
    check(
      'settings expose demo + sms without the private key',
      settingsRes.status === 200 &&
        typeof settingsDoc.demoEnabled === 'boolean' &&
        Boolean(settingsDoc.sms && settingsDoc.sms.provider) &&
        !(settingsDoc.firebase && settingsDoc.firebase.serviceAccount && settingsDoc.firebase.serviceAccount.private_key),
      `demo=${settingsDoc.demoEnabled} provider=${settingsDoc.sms && settingsDoc.sms.provider}`
    );

    const badProvider = await call('/api/admin/settings', { method: 'POST', adminKey, body: { sms: { provider: 'carrier-pigeon' } } });
    check('unknown SMS provider rejected', badProvider.status === 400, `${badProvider.status}`);

    const demoOff = await call('/api/admin/settings', { method: 'POST', adminKey, body: { demoEnabled: false } });
    const publicOff = await call('/api/config');
    check(
      'demo mode can be switched off',
      demoOff.status === 200 && publicOff.json.demo.enabled === false,
      `demo=${publicOff.json && publicOff.json.demo && publicOff.json.demo.enabled}`
    );

    const demoOn = await call('/api/admin/settings', {
      method: 'POST',
      adminKey,
      body: { demoEnabled: settingsDoc.demoEnabled !== false },
    });
    check('demo mode restored', demoOn.status === 200, `demo=${demoOn.json && demoOn.json.settings.demoEnabled}`);

    const firebaseGuard = await call('/api/firebase-session', { method: 'POST', body: { idToken: 'not-a-real-token' } });
    check(
      'firebase-session refuses when Firebase is off',
      firebaseGuard.status === 400 || firebaseGuard.status === 401 || firebaseGuard.status === 503,
      `${firebaseGuard.status}`
    );

    const firebaseAnonymous = await call('/api/admin/firebase-test', { method: 'POST', body: {} });
    check('firebase-test needs the admin key', firebaseAnonymous.status === 401, `${firebaseAnonymous.status}`);

    await section('sms budget', async () => {
      const before = await call('/api/admin/otp', { adminKey });
      const original = before.json && before.json.otp;
      if (
        !check(
          'GET /api/admin/otp',
          before.status === 200 && Boolean(original) && Boolean(before.json.budget),
          before.json && before.json.budget ? `used=${before.json.budget.used} max=${before.json.budget.maxSends}` : `${before.status}`
        )
      ) {
        return;
      }

      const publicCfg = await call('/api/config');
      check(
        'config advertises the OTP state',
        Boolean(publicCfg.json && publicCfg.json.sms && publicCfg.json.sms.otp && typeof publicCfg.json.sms.otp.paused === 'boolean'),
        publicCfg.json && publicCfg.json.sms ? `paused=${publicCfg.json.sms.otp.paused}` : `${publicCfg.status}`
      );

      const used = Number(before.json.budget.used) || 0;

      // Temporarily count DEV_OTP codes and leave exactly one credit, so the
      // wall being tested is the real one.
      const tight = await call('/api/admin/otp', {
        method: 'POST',
        adminKey,
        body: {
          enabled: true,
          countDev: true,
          cooldownSeconds: 0,
          perPhoneDaily: 20,
          perIpHourly: 60,
          dailyMax: 500,
          maxSends: used + 1,
        },
      });
      check(
        'budget can be tightened',
        tight.status === 200 && tight.json.budget.remaining === 1,
        tight.json && tight.json.budget ? `remaining=${tight.json.budget.remaining}` : `${tight.status}`
      );

      const first = await call('/api/send-otp', { method: 'POST', body: { phone: DEMO_PHONE } });
      check(
        'one code still goes out',
        first.status === 200 && Boolean(first.json && first.json.sendId),
        first.json && first.json.budget ? `remaining=${first.json.budget.remaining}` : `${first.status}`
      );

      // Use the code so the session is consumed (otherwise the 60s cooldown we
      // restore at the end would block a second smoke run).
      const firstHint = (first.json && first.json.devHint) || '';
      const firstCode = (firstHint.match(/\d{4,8}/) || [])[0] || FALLBACK_OTP;
      const verifiedFirst = await call('/api/verify-otp', { method: 'POST', body: { phone: DEMO_PHONE, code: firstCode } });
      check(
        'the code from the budgeted send still verifies',
        verifiedFirst.status === 200 && Boolean(verifiedFirst.json && verifiedFirst.json.token),
        `${verifiedFirst.status}`
      );

      const blocked = await call('/api/send-otp', { method: 'POST', body: { phone: DEMO_PHONE } });
      const blockedBudget = blocked.json && blocked.json.details && blocked.json.details.budget;
      check(
        'code refused once the bucket is empty',
        blocked.status === 429 && Boolean(blockedBudget) && blockedBudget.reason === 'exhausted' && blockedBudget.requestable === true,
        blockedBudget ? `reason=${blockedBudget.reason} requestable=${blockedBudget.requestable}` : `${blocked.status}`
      );

      const paused = await call('/api/admin/otp', { method: 'POST', adminKey, body: { enabled: false } });
      const pausedSend = await call('/api/send-otp', { method: 'POST', body: { phone: DEMO_PHONE } });
      check(
        'paused codes refuse every send',
        paused.status === 200 && pausedSend.status === 429 && pausedSend.json.details.budget.reason === 'paused',
        `${pausedSend.status} ${(pausedSend.json && pausedSend.json.details && pausedSend.json.details.budget.reason) || ''}`
      );

      const asked = await call('/api/otp/request', { method: 'POST', body: { phone: DEMO_PHONE, message: 'smoke test' } });
      check('POST /api/otp/request', asked.status === 200 && asked.json.ok === true, asked.json && asked.json.message);

      const inbox = await call('/api/admin/otp', { adminKey });
      const request = ((inbox.json && inbox.json.requests) || []).find((row) => String(row.phone).includes(DEMO_PHONE));
      check('request appears in the dashboard', Boolean(request), request ? `reason=${request.reason}` : 'missing');

      if (request) {
        const approved = await call(`/api/admin/otp/requests/${encodeURIComponent(request.id)}`, {
          method: 'POST',
          adminKey,
          body: { action: 'approve', extra: 5 },
        });
        check(
          'approving a request tops up the bucket',
          approved.status === 200 &&
            approved.json.otp.maxSends > tight.json.otp.maxSends &&
            approved.json.otp.enabled === true,
          approved.json && approved.json.otp ? `max=${approved.json.otp.maxSends} numbers boosted=${approved.json.otp.boosted}` : `${approved.status}`
        );
      }

      const after = await call('/api/admin/otp', { adminKey });
      check(
        'the registry records the code',
        ((after.json && after.json.sends) || []).some((row) => String(row.phone).includes(DEMO_PHONE)),
        `${((after.json && after.json.sends) || []).length} rows`
      );

      // Put the budget back exactly as we found it.
      const restored = await call('/api/admin/otp', {
        method: 'POST',
        adminKey,
        body: {
          enabled: original.enabled,
          countDev: original.countDev,
          maxSends: original.maxSends,
          dailyMax: original.dailyMax,
          perPhoneDaily: original.perPhoneDaily,
          perIpHourly: original.perIpHourly,
          cooldownSeconds: original.cooldownSeconds,
        },
      });
      const reset = await call('/api/admin/otp', { method: 'POST', adminKey, body: { reset: 'all' } });
      check(
        'budget restored',
        restored.status === 200 && reset.status === 200 && reset.json.budget.used === 0,
        reset.json && reset.json.otp ? `used=${reset.json.budget.used} max=${reset.json.otp.maxSends}` : `${reset.status}`
      );
    });

    await section('sign-in mode', async () => {
      const before = await call('/api/admin/otp', { adminKey });
      const original = (before.json && before.json.otp) || {};
      const setMode = (body) => call('/api/admin/otp', { method: 'POST', adminKey, body });

      // Screen only: no text is even attempted, the code is handed out at once.
      const toScreen = await setMode({ login: 'screen' });
      const cfg = await call('/api/config');
      check(
        'dashboard can switch the gate to the code on the screen',
        toScreen.status === 200 &&
          toScreen.json.otp.login === 'screen' &&
          cfg.json.sms.otp.login === 'screen' &&
          cfg.json.sms.otp.fallback === true,
        `login=${toScreen.json && toScreen.json.otp && toScreen.json.otp.login} fallback=${cfg.json && cfg.json.sms.otp.fallback}`
      );

      const noText = await call('/api/send-otp', { method: 'POST', body: { phone: DEMO_PHONE } });
      check(
        'screen only refuses every text',
        noText.status === 409 && noText.json.details.fallback.ready === true,
        `${noText.status} ${(noText.json && noText.json.message) || ''}`
      );

      const screen = await call('/api/otp/fallback', { method: 'POST', body: { phone: DEMO_PHONE } });
      check(
        'screen only hands out the code without a failed text',
        screen.status === 200 && /^\d{6}$/.test(String(screen.json.code || '')) && screen.json.fallback.after === 0,
        screen.status === 200 ? `after=${screen.json.fallback.after}` : `${screen.status}`
      );

      const signedIn = await call('/api/verify-otp', {
        method: 'POST',
        body: { phone: DEMO_PHONE, code: screen.json.code },
      });
      check('the screen-only code signs the guest in', signedIn.status === 200 && Boolean(signedIn.json.token), `${signedIn.status}`);

      // A paused SMS budget is about texts - the screen code must still work.
      const paused = await setMode({ enabled: false });
      const despitePause = await call('/api/otp/fallback', { method: 'POST', body: { phone: DEMO_PHONE } });
      check(
        'a paused SMS budget does not block the screen-only code',
        paused.status === 200 && despitePause.status === 200,
        `${despitePause.status}`
      );

      // Text only: the screen code is gone completely.
      const toSms = await setMode({ login: 'sms', enabled: original.enabled !== false });
      const noScreen = await call('/api/otp/fallback', { method: 'POST', body: { phone: DEMO_PHONE } });
      check('text only refuses the screen code', toSms.status === 200 && noScreen.status === 403, `${noScreen.status}`);

      const bad = await setMode({ login: 'telepathy' });
      check('unknown sign-in mode rejected', bad.status === 400, `${bad.status}`);

      const back = await setMode({ login: original.login || 'both', enabled: original.enabled !== false });
      check(
        'sign-in mode restored',
        back.status === 200 && back.json.otp.login === (original.login || 'both'),
        `login=${back.json && back.json.otp && back.json.otp.login}`
      );
    });

    const tempPhone = '9000000001';
    const added = await call('/api/admin/guests', {
      method: 'POST',
      adminKey,
      body: { phone: tempPhone, name: 'Smoke Test', invitedBy: ['shivani', 'shivangi'] },
    });
    check('POST /api/admin/guests', added.status === 200 || added.status === 201, `${added.status}`);

    const afterAdd = await call('/api/admin/guests', { adminKey });
    const guestRows = (afterAdd.json && afterAdd.json.guests) || [];
    const found = guestRows.some((row) => String(row.phone).includes(tempPhone));
    check('new guest appears in list', found, tempPhone);

    const addedRow = guestRows.find((row) => String(row.phone).includes(tempPhone)) || {};
    check(
      'country code and number are stored separately',
      addedRow.countryCode === '+91' && addedRow.national === tempPhone,
      `${addedRow.countryCode || '-'} ${addedRow.national || '-'}`
    );

    // Manual form: the code comes as its own field and the number is local.
    const splitSave = await call('/api/admin/guests', {
      method: 'POST',
      adminKey,
      body: { name: 'Smoke Split', countryCode: '91', phone: tempPhone, invitedBy: 'all', seats: 4, nonVeg: 1 },
    });
    check(
      'code + local number saves the same guest',
      splitSave.status === 200 && splitSave.json.created === false && splitSave.json.guest.phone === `+91${tempPhone}`,
      splitSave.json && splitSave.json.guest ? `${splitSave.json.guest.phone} created=${splitSave.json.created}` : `${splitSave.status}`
    );
    const counted = (splitSave.json && splitSave.json.guest) || {};
    check(
      'head count + non-veg plates are kept, veg fills the rest',
      counted.seats === 4 && counted.veg === 3 && counted.nonVeg === 1,
      `${counted.seats || '-'} people (${counted.veg ?? '-'} veg / ${counted.nonVeg ?? '-'} non-veg)`
    );

    const importTemp = ['9000000011', '9000000012'];
    const imported = await call('/api/admin/guests/import', {
      method: 'POST',
      adminKey,
      body: {
        rows: [
          { line: 2, name: 'Import One', countryCode: '+91', phone: importTemp[0], invitedBy: 'All three' },
          { line: 3, name: 'Import Two', countryCode: '91', phone: `+91${importTemp[1]}`, invitedBy: 'Shivani', seats: '2 pax', nonVeg: '1' },
          { line: 4, name: 'No Number', countryCode: '+91', phone: '', invitedBy: '' },
          { line: 5, name: 'Import One Again', countryCode: '+91', phone: importTemp[0], invitedBy: '' },
        ],
      },
    });
    check(
      'POST /api/admin/guests/import saves the good rows',
      imported.status === 200 && imported.json.added === 2 && imported.json.total === 2,
      imported.json ? `added=${imported.json.added} updated=${imported.json.updated}` : `${imported.status}`
    );
    check(
      'import reports the rows it skipped',
      Boolean(imported.json) && imported.json.skipped.length === 2 && imported.json.skipped.some((row) => row.line === 4),
      imported.json ? imported.json.skipped.map((row) => `line ${row.line}: ${row.reason}`).join('; ') : ''
    );

    const afterImport = await call('/api/admin/guests', { adminKey });
    const importedRows = ((afterImport.json && afterImport.json.guests) || []).filter((row) =>
      importTemp.some((digits) => String(row.phone).includes(digits))
    );
    check(
      'imported guests land on the list with their invite',
      importedRows.length === 2 &&
        importedRows.every((row) => row.countryCode === '+91' && row.national.length === 10) &&
        importedRows.some((row) => row.name === 'Import Two' && JSON.stringify(row.invitedBy).includes('shivani')),
      importedRows.map((row) => `${row.name}/${row.countryCode}${row.national}`).join(', ')
    );

    const badImport = await call('/api/admin/guests/import', { method: 'POST', adminKey, body: { rows: [] } });
    check('an empty import is refused', badImport.status === 400, `${badImport.status}`);

    const importedTwo = importedRows.find((row) => row.name === 'Import Two') || {};
    check(
      'a sheet row can carry the head count',
      importedTwo.seats === 2 && importedTwo.veg === 1 && importedTwo.nonVeg === 1,
      `${importedTwo.seats ?? '-'} people (${importedTwo.veg ?? '-'} veg / ${importedTwo.nonVeg ?? '-'} non-veg)`
    );

    // Guest-list numbers are only the RSVP form's starting values: the guest can
    // change every one of them. Uses the signed-in demo guest, then puts it back.
    const demoRow =
      ((await call('/api/admin/guests', { adminKey })).json.guests || []).find((row) =>
        String(row.phone).includes(DEMO_PHONE)
      ) || null;
    if (demoRow && token) {
      const maxRsvp = (((await call('/api/config')).json || {}).config || {}).rsvp || {};
      const seats = Math.min(5, Math.max(2, Number(maxRsvp.maxGuests) || 20));
      const vegPlates = Math.min(2, seats - 1);
      const beforeRsvp = ((await call('/api/rsvp/me', { token })).json || {}).rsvp || null;
      const blank = (value) => (value === null || value === undefined ? '' : value);

      await call('/api/admin/guests', {
        method: 'POST',
        adminKey,
        body: {
          name: demoRow.name,
          countryCode: demoRow.countryCode,
          phone: demoRow.national,
          invitedBy: demoRow.invitedBy,
          seats,
          nonVeg: vegPlates,
        },
      });

      const prefilled = ((await call('/api/rsvp/me', { token })).json || {}).guest || {};
      const defaults = prefilled.defaults || {};
      check(
        'GET /api/rsvp/me carries the invite defaults',
        defaults.seats === seats && defaults.nonVeg === vegPlates && defaults.veg === seats - vegPlates,
        `${defaults.seats ?? '-'} people (${defaults.veg ?? '-'} veg / ${defaults.nonVeg ?? '-'} non-veg)`
      );

      const noCounts = await call('/api/rsvp', { method: 'POST', token, body: { attending: true } });
      check(
        'an RSVP without counts uses the invite defaults',
        noCounts.status === 200 &&
          noCounts.json.rsvp.guests === seats &&
          noCounts.json.rsvp.nonVeg === vegPlates &&
          noCounts.json.rsvp.veg === seats - vegPlates,
        noCounts.json && noCounts.json.rsvp
          ? `${noCounts.json.rsvp.guests} people (${noCounts.json.rsvp.veg} veg / ${noCounts.json.rsvp.nonVeg} non-veg)`
          : `${noCounts.status}`
      );

      const override = await call('/api/rsvp', { method: 'POST', token, body: { attending: true, guests: 2, nonVeg: 0 } });
      check(
        'the guest can still override the defaults',
        override.status === 200 && override.json.rsvp.guests === 2 && override.json.rsvp.nonVeg === 0 && override.json.rsvp.veg === 2,
        override.json && override.json.rsvp
          ? `${override.json.rsvp.guests} people (${override.json.rsvp.veg} veg / ${override.json.rsvp.nonVeg} non-veg)`
          : `${override.status}`
      );

      // Put the guest row back exactly as it was (blank counts clear the fields).
      await call('/api/admin/guests', {
        method: 'POST',
        adminKey,
        body: {
          name: demoRow.name,
          countryCode: demoRow.countryCode,
          phone: demoRow.national,
          invitedBy: demoRow.invitedBy,
          seats: blank(demoRow.seats),
          veg: blank(demoRow.veg),
          nonVeg: blank(demoRow.nonVeg),
        },
      });

      if (beforeRsvp) {
        await call('/api/rsvp', {
          method: 'POST',
          token,
          body: {
            attending: beforeRsvp.attending,
            guests: beforeRsvp.guests,
            nonVeg: beforeRsvp.nonVeg,
            nonVegPreference: beforeRsvp.nonVegPreference,
            menuChoices: beforeRsvp.menuChoices,
            note: beforeRsvp.note,
          },
        });
      }

      const afterRestore = ((await call('/api/rsvp/me', { token })).json || {}).guest || {};
      const restoredDefaults = afterRestore.defaults || {};
      check(
        'the guest list is put back after the defaults test',
        restoredDefaults.seats === (demoRow.seats === null ? undefined : demoRow.seats),
        restoredDefaults.seats === undefined ? 'no defaults left behind' : `${restoredDefaults.seats} people`
      );
    }

    for (const digits of importTemp) {
      await call(`/api/admin/guests/${digits}`, { method: 'DELETE', adminKey });
    }

    const removed = await call(`/api/admin/guests/${tempPhone}`, { method: 'DELETE', adminKey });
    check('DELETE /api/admin/guests/:phone', removed.status === 200, `${removed.status}`);

    const giftRes = await call('/api/admin/gifts', {
      method: 'POST',
      adminKey,
      body: { name: `Smoke Gift ${Date.now()}`, emoji: '🧪', totalWanted: 1, forKids: ['shivani'], desc: 'temporary row' },
    });
    const tempGiftId = giftRes.json && (giftRes.json.gift ? giftRes.json.gift.id : giftRes.json.id);
    check('POST /api/admin/gifts', (giftRes.status === 200 || giftRes.status === 201) && Boolean(tempGiftId), tempGiftId || `${giftRes.status}`);

    if (tempGiftId) {
      const giftGone = await call(`/api/admin/gifts/${tempGiftId}`, { method: 'DELETE', adminKey });
      check('DELETE /api/admin/gifts/:id', giftGone.status === 200, `${giftGone.status}`);
    }

    const current = (await call('/api/admin/config', { adminKey })).json;
    if (current && current.config) {
      const savedAgain = await call('/api/admin/config', { method: 'POST', adminKey, body: current.config });
      check(
        'POST /api/admin/config round-trip',
        savedAgain.status === 200 && savedAgain.json.config.heroTitle === current.config.heroTitle,
        'content unchanged'
      );

      const slideshowId = '1AbCdEfGhIjKlMnOpQrStUvWxYz012345';
      const slice = await call('/api/admin/config', {
        method: 'POST',
        adminKey,
        body: {
          customSections: [{ title: 'Smoke section', body: 'temporary block', placement: 'end' }],
          background: {
            enabled: true,
            intervalMs: 6000,
            overlay: 0.4,
            fit: 'cover',
            items: [
              { url: `https://drive.google.com/file/d/${slideshowId}/view?usp=sharing`, kind: 'photo' },
              { url: `https://drive.google.com/drive/folders/${slideshowId}?usp=sharing` },
            ],
          },
        },
      });
      check(
        'POST /api/admin/config (Drive slides + extra section)',
        slice.status === 200 &&
          slice.json.config.background.items.length === 1 &&
          slice.json.config.background.items[0].driveId === slideshowId &&
          slice.json.config.customSections.length === 1,
        slice.json && slice.json.config
          ? `slides=${slice.json.config.background.items.length} sections=${slice.json.config.customSections.length}`
          : `${slice.status}`
      );
      check(
        'partial config save keeps the rest of the page',
        slice.json && slice.json.config.heroTitle === current.config.heroTitle,
        'hero untouched'
      );

      const restored = await call('/api/admin/config', {
        method: 'POST',
        adminKey,
        body: { background: current.config.background, customSections: current.config.customSections },
      });
      check(
        'background + extra sections restored',
        restored.status === 200 &&
          restored.json.config.background.items.length === current.config.background.items.length &&
          restored.json.config.customSections.length === current.config.customSections.length,
        'test data cleaned up'
      );

      // The photo gallery: one Drive photo by hand, one folder link that must not be
      // stored as if it were a picture.
      const photoId = '1PhotoGaLLeRyAbCdEfGhIjKlMnOpQr';
      const gallery = await call('/api/admin/config', {
        method: 'POST',
        adminKey,
        body: {
          photos: [
            { title: 'Cake time', url: `https://drive.google.com/file/d/${photoId}/view?usp=sharing` },
            { url: 'https://drive.google.com/drive/folders/1FolderAAAAAAAAAAAAAAAAAAAAAAAAA' },
            { url: 'https://picsum.photos/800/600', title: 'A plain URL' },
          ],
        },
      });
      const savedPhotos = (gallery.json && gallery.json.config && gallery.json.config.photos) || [];
      // Photos that came out of a linked Drive folder are appended after the manual
      // ones, so only the rows this test saved are interesting here.
      const manualPhotos = savedPhotos.filter((photo) => !photo.fromFolder);
      check(
        'POST /api/admin/config (photo gallery)',
        gallery.status === 200 && manualPhotos.length === 2 && manualPhotos[0].driveId === photoId,
        gallery.json && gallery.json.config ? `${manualPhotos.length} photos saved` : `${gallery.status}`
      );
      check(
        'a folder link never becomes a gallery photo',
        manualPhotos.every((photo) => !/drive\/folders/.test(photo.url || '')),
        manualPhotos.map((photo) => photo.url).join(', ')
      );
      // Expanding a folder needs a folder the host has actually linked. With none
      // linked there is nothing to expand, so the check is skipped rather than
      // reported as a failure of code that was never exercised.
      const linkedPhotoFolders = Array.isArray(current.config.photoFolders)
        ? current.config.photoFolders
        : [];
      if (linkedPhotoFolders.length) {
        check(
          'a Drive folder fills the gallery on its own',
          savedPhotos.length > manualPhotos.length &&
            savedPhotos.some((photo) => photo.fromFolder && photo.driveId && photo.kind === 'photo'),
          `${savedPhotos.length - manualPhotos.length} from folders`
        );
      } else {
        skip('a Drive folder fills the gallery on its own', 'no Drive folder is linked to the gallery');
      }

      const publicGallery = await call('/api/config');
      const guestPhotos = (publicGallery.json && publicGallery.json.config && publicGallery.json.config.photos) || [];
      check(
        'the guest page receives the gallery, without the folder lists',
        publicGallery.status === 200 &&
          guestPhotos.length === savedPhotos.length &&
          !('photoFolders' in publicGallery.json.config),
        `${guestPhotos.length} photos`
      );

      // A row a Drive folder produced is re-read from Drive on every visit, so saving
      // it must not stick. Stored copies are what used to keep a photo on the page
      // after the host deleted it in Drive: there is no file left to read, yet the
      // gallery still had it.
      const ghostId = '1DeletedInDriveAAAAAAAAAAAAA';
      const ghostSave = await call('/api/admin/config', {
        method: 'POST',
        adminKey,
        body: {
          photos: [
            { title: 'Cake time', url: `https://drive.google.com/file/d/${photoId}/view?usp=sharing` },
            {
              id: `fSmoke1-${ghostId}`,
              title: 'photo deleted in Drive',
              url: '',
              driveId: ghostId,
              kind: 'photo',
            },
          ],
        },
      });
      const ghostPhotos = (ghostSave.json && ghostSave.json.config && ghostSave.json.config.photos) || [];
      check(
        'a photo that came out of a folder is never stored',
        ghostSave.status === 200 && !ghostPhotos.some((photo) => photo.driveId === ghostId),
        ghostPhotos.length ? `${ghostPhotos.length} photos, none is the deleted one` : 'empty gallery'
      );
      check(
        'the hand-added photo is still saved',
        ghostPhotos.some((photo) => photo.driveId === photoId),
        ghostPhotos.map((photo) => photo.title).join(', ')
      );

      const ghostSlide = await call('/api/admin/config', {
        method: 'POST',
        adminKey,
        body: {
          background: {
            items: [
              {
                id: `fSmoke1-${ghostId}`,
                title: 'slide deleted in Drive',
                url: '',
                driveId: ghostId,
                kind: 'photo',
              },
            ],
          },
        },
      });
      const ghostSlides =
        (ghostSlide.json && ghostSlide.json.config && ghostSlide.json.config.background.items) || [];
      check(
        'a slide that came out of a folder is never stored either',
        ghostSlide.status === 200 && !ghostSlides.some((slide) => slide.driveId === ghostId),
        ghostSlides.map((slide) => slide.title).join(', ')
      );

      const galleryRestore = await call('/api/admin/config', {
        method: 'POST',
        adminKey,
        body: { photos: current.config.photos, photoFolders: current.config.photoFolders },
      });
      check(
        'gallery restored',
        galleryRestore.status === 200 &&
          galleryRestore.json.config.photos.length === current.config.photos.length,
        'test data cleaned up'
      );

      // Photo / GIF / clip links with query strings used to be dropped on save.
      const linkKinds = await call('/api/admin/config', {
        method: 'POST',
        adminKey,
        body: {
          background: {
            enabled: true,
            intervalMs: 6000,
            overlay: 0.4,
            fit: 'cover',
            items: [
              { url: 'https://picsum.photos/1600/900', kind: 'photo' },
              { url: 'https://media.example.com/party.gif?cid=abc', kind: 'gif' },
              { url: 'https://cdn.example.com/intro-clip.mp4', kind: 'photo' },
            ],
          },
        },
      });
      const keptItems = (linkKinds.json && linkKinds.json.config.background.items) || [];
      check(
        'photo, GIF and mp4 links all survive a save',
        linkKinds.status === 200 &&
          keptItems.length === 3 &&
          keptItems[1].kind === 'gif' &&
          keptItems[2].kind === 'video',
        keptItems.length ? keptItems.map((item) => `${item.kind}:${item.url}`).join(' ') : `${linkKinds.status}`
      );

      const restoredLinks = await call('/api/admin/config', {
        method: 'POST',
        adminKey,
        body: { background: current.config.background },
      });
      check(
        'slides restored after the link test',
        restoredLinks.status === 200 &&
          restoredLinks.json.config.background.items.length === current.config.background.items.length,
        'test data cleaned up'
      );

      const kidSave = await call('/api/admin/config', {
        method: 'POST',
        adminKey,
        body: { kids: { shivani: { name: 'Smoke Kid', turning: 9, wish: 'More cake' } } },
      });
      check(
        'kid card profile saved',
        kidSave.status === 200 &&
          kidSave.json.config.kids.shivani.name === 'Smoke Kid' &&
          kidSave.json.config.kids.shivani.turning === 9 &&
          kidSave.json.config.heroTitle === current.config.heroTitle,
        kidSave.json && kidSave.json.config.kids ? JSON.stringify(kidSave.json.config.kids.shivani) : `${kidSave.status}`
      );

      const kidRestore = await call('/api/admin/config', {
        method: 'POST',
        adminKey,
        body: { kids: current.config.kids },
      });
      check(
        'kid card profile restored',
        kidRestore.status === 200 && Object.keys(kidRestore.json.config.kids).length === Object.keys(current.config.kids).length,
        'defaults back'
      );

      const rsvpSave = await call('/api/admin/config', {
        method: 'POST',
        adminKey,
        body: {
          rsvp: {
            maxGuests: 12,
            askNote: false,
            menuOptions: [
              { value: 'veg-thali', label: 'Veg thali', emoji: '🥗', type: 'veg' },
              { value: 'smoke-special', label: 'Smoke special', type: 'nonveg' },
            ],
            preferenceOptions: ['🍗 Chicken Only'],
          },
        },
      });
      check(
        'RSVP settings saved (menu + limits)',
        rsvpSave.status === 200 &&
          rsvpSave.json.config.rsvp.maxGuests === 12 &&
          rsvpSave.json.config.rsvp.askNote === false &&
          rsvpSave.json.config.rsvp.menuOptions.length === 2 &&
          rsvpSave.json.config.rsvp.menuOptions[1].type === 'nonveg' &&
          rsvpSave.json.config.rsvp.preferenceOptions[0].value === 'chicken-only' &&
          rsvpSave.json.config.heroTitle === current.config.heroTitle,
        rsvpSave.json && rsvpSave.json.config.rsvp
          ? `max=${rsvpSave.json.config.rsvp.maxGuests} menu=${rsvpSave.json.config.rsvp.menuOptions.length} prefs=${rsvpSave.json.config.rsvp.preferenceOptions
              .map((option) => option.value)
              .join(',')}`
          : `${rsvpSave.status}`
      );

      const rsvpRestore = await call('/api/admin/config', {
        method: 'POST',
        adminKey,
        body: { rsvp: current.config.rsvp },
      });
      check(
        'RSVP settings restored',
        rsvpRestore.status === 200 &&
          rsvpRestore.json.config.rsvp.maxGuests === current.config.rsvp.maxGuests &&
          rsvpRestore.json.config.rsvp.menuOptions.length === current.config.rsvp.menuOptions.length,
        'defaults back'
      );

      const rsvpRows = await call('/api/admin/rsvps', { adminKey });
      const firstRow = (rsvpRows.json && rsvpRows.json.rows && rsvpRows.json.rows[0]) || null;
      check(
        'admin RSVP rows carry menu + note',
        rsvpRows.status === 200 &&
          Boolean(rsvpRows.json.rsvp) &&
          (!firstRow || (Array.isArray(firstRow.menuChoices) && typeof firstRow.note === 'string')),
        firstRow ? `menu=${firstRow.menuChoices.length} note=${firstRow.note ? 'yes' : 'no'}` : 'no rows yet'
      );
    }

    await section('fonts & colours', async () => {
      const before = await call('/api/admin/config', { adminKey });
      const originalTheme = before.json && before.json.config && before.json.config.theme;
      if (
        !check(
          'config carries a theme block (fonts + colours)',
          Boolean(
            originalTheme &&
              originalTheme.headingFont &&
              originalTheme.bodyFont &&
              originalTheme.textColor &&
              originalTheme.paperColor
          ),
          originalTheme ? `${originalTheme.headingFont}/${originalTheme.bodyFont} ${originalTheme.textColor}` : `${before.status}`
        )
      ) {
        return;
      }

      const saved = await call('/api/admin/config', {
        method: 'POST',
        adminKey,
        body: {
          theme: {
            headingFont: 'pacifico',
            bodyFont: 'lora',
            scale: 1.15,
            headingWeight: 600,
            bodyWeight: 500,
            lineHeight: 1.7,
            letterSpacing: 0.02,
            textColor: '#112233',
            mutedColor: '#445566',
            headingColor: '#778899',
            accentColor: '#aa3344',
            accentAltColor: '#5533aa',
            accentThirdColor: '#118866',
            paperColor: '#fefefe',
          },
        },
      });
      const stored = (saved.json && saved.json.config && saved.json.config.theme) || {};
      check(
        'POST /api/admin/config saves the fonts',
        saved.status === 200 && stored.headingFont === 'pacifico' && stored.bodyFont === 'lora' && stored.scale === 1.15,
        `${stored.headingFont}/${stored.bodyFont} scale=${stored.scale}`
      );
      check(
        'weights, spacing and colours survive the round trip',
        stored.headingWeight === 600 &&
          stored.bodyWeight === 500 &&
          stored.lineHeight === 1.7 &&
          stored.letterSpacing === 0.02 &&
          stored.textColor === '#112233' &&
          stored.headingColor === '#778899' &&
          stored.paperColor === '#fefefe',
        `w=${stored.headingWeight}/${stored.bodyWeight} lh=${stored.lineHeight} ls=${stored.letterSpacing} ink=${stored.textColor}`
      );
      check(
        'the rest of the invitation is untouched by a font save',
        saved.status === 200 && saved.json.config.sections.photos === before.json.config.sections.photos,
        `photos section=${saved.json && saved.json.config.sections.photos}`
      );

      // The dashboard saves one field at a time, so a partial theme has to keep the rest.
      const partial = await call('/api/admin/config', { method: 'POST', adminKey, body: { theme: { textColor: '#010203' } } });
      const partialTheme = (partial.json && partial.json.config && partial.json.config.theme) || {};
      check(
        'a one-field save keeps the other font choices',
        partial.status === 200 && partialTheme.textColor === '#010203' && partialTheme.headingFont === 'pacifico',
        `ink=${partialTheme.textColor} heading=${partialTheme.headingFont}`
      );

      // An empty heading colour means "use the text colour".
      const follow = await call('/api/admin/config', { method: 'POST', adminKey, body: { theme: { headingColor: '' } } });
      check(
        'the heading colour can be cleared',
        follow.status === 200 && follow.json.config.theme.headingColor === '',
        `heading=${JSON.stringify(follow.json && follow.json.config.theme.headingColor)}`
      );

      const cleaned = await call('/api/admin/config', {
        method: 'POST',
        adminKey,
        body: {
          theme: {
            headingFont: 'comic-sans-forever',
            bodyFont: '<script>alert(1)</script>',
            scale: 99,
            headingWeight: 950,
            lineHeight: -4,
            letterSpacing: 3,
            textColor: 'rgba(0,0,0,.5)',
            mutedColor: '#abc',
            paperColor: 'javascript:alert(1)',
          },
        },
      });
      const fixed = (cleaned.json && cleaned.json.config && cleaned.json.config.theme) || {};
      check(
        'unknown fonts fall back to the default pair',
        fixed.headingFont === 'fredoka' && fixed.bodyFont === 'nunito',
        `${fixed.headingFont}/${fixed.bodyFont}`
      );
      check(
        'out-of-range sizes are clamped',
        fixed.scale === 1.3 && fixed.lineHeight === 1.2 && fixed.letterSpacing === 0.12 && fixed.headingWeight === 700,
        `scale=${fixed.scale} lh=${fixed.lineHeight} ls=${fixed.letterSpacing} w=${fixed.headingWeight}`
      );
      check(
        'colours must be hex (short form is expanded)',
        fixed.textColor === '#2a1a30' && fixed.mutedColor === '#aabbcc' && fixed.paperColor === '#fff7fb',
        `ink=${fixed.textColor} muted=${fixed.mutedColor} paper=${fixed.paperColor}`
      );

      const guestPayload = await call('/api/config');
      const guestTheme = (guestPayload.json && guestPayload.json.config && guestPayload.json.config.theme) || {};
      check(
        'the guest payload carries the theme',
        guestPayload.status === 200 && typeof guestTheme.headingFont === 'string' && guestTheme.paperColor === '#fff7fb',
        `heading=${guestTheme.headingFont} paper=${guestTheme.paperColor}`
      );

      const restored = await call('/api/admin/config', { method: 'POST', adminKey, body: { theme: originalTheme } });
      const restoredTheme = (restored.json && restored.json.config && restored.json.config.theme) || {};
      check(
        'theme restored',
        restored.status === 200 &&
          restoredTheme.headingFont === originalTheme.headingFont &&
          restoredTheme.textColor === originalTheme.textColor,
        `${restoredTheme.headingFont}/${restoredTheme.bodyFont}`
      );
    });

    const logs = await call('/api/admin/logs', { adminKey });
    check('activity log has entries', logs.status === 200 && ((logs.json && logs.json.logs) || []).length > 0, `${((logs.json && logs.json.logs) || []).length} entries`);
  });

  await section('shared invites', async () => {
    const login = await call('/api/admin/login', { method: 'POST', body: { password: ADMIN_PASSWORD } });
    const adminKey = login.json && login.json.key;
    if (!check('admin login for the share checks', login.status === 200 && Boolean(adminKey), `${login.status}`)) return;

    const publicConfig = await call('/api/config');
    const shareConfig = publicConfig.json && publicConfig.json.config && publicConfig.json.config.share;
    check(
      'config advertises the share settings',
      Boolean(shareConfig) && typeof shareConfig.enabled === 'boolean' && Number.isFinite(Number(shareConfig.maxReshares)),
      shareConfig ? `enabled=${shareConfig.enabled} maxReshares=${shareConfig.maxReshares} ttl=${shareConfig.ttlDays}` : 'missing'
    );

    if (!token) {
      skip('share flow', 'no guest session (set DEV_OTP on the server)');
      return;
    }

    const created = await call('/api/share', { method: 'POST', token, body: {} });
    const rootLink = created.json && created.json.share;
    if (
      !check(
        'guest can create a share link',
        created.status === 200 && Boolean(rootLink) && /\?share=[a-f0-9]{16,64}/i.test(rootLink.url || '') && rootLink.depth === 0,
        rootLink ? rootLink.url.replace(/share=.*/, 'share=…') : `${created.status} ${created.json && created.json.error}`
      )
    ) {
      return;
    }

    const again = await call('/api/share', { token });
    check(
      'the guest link is reused, not rotated',
      again.status === 200 && again.json.share && again.json.share.token === rootLink.token,
      again.json && again.json.share ? `views=${again.json.share.views}` : `${again.status}`
    );

    const opened = await call('/api/share/open', { method: 'POST', body: { token: rootLink.token } });
    const shareSession = opened.json && opened.json.token;
    if (
      !check(
        'the share link opens without a code',
        opened.status === 200 &&
          Boolean(shareSession) &&
          opened.json.readOnly === true &&
          opened.json.guest &&
          opened.json.guest.phone === `+91${DEMO_PHONE}` &&
          opened.json.share.depth === 0 &&
          opened.json.share.canReshare === true,
        opened.json && opened.json.guest ? `as ${opened.json.guest.name}, hop ${opened.json.share.depth}` : `${opened.status}`
      )
    ) {
      return;
    }

    const viewerRsvp = await call('/api/rsvp/me', { token: shareSession });
    check(
      'shared session reads the invite read-only',
      viewerRsvp.status === 200 && viewerRsvp.json.readOnly === true && viewerRsvp.json.guest.phone === `+91${DEMO_PHONE}`,
      viewerRsvp.json && viewerRsvp.json.guest ? `${viewerRsvp.json.guest.name} readOnly=${viewerRsvp.json.readOnly}` : `${viewerRsvp.status}`
    );

    const viewerGifts = await call('/api/gifts', { token: shareSession });
    check(
      'shared session sees the wishlist without claims',
      viewerGifts.status === 200 &&
        viewerGifts.json.readOnly === true &&
        ((viewerGifts.json.gifts || []).every((gift) => !gift.myQty)),
      `${(viewerGifts.json && viewerGifts.json.gifts && viewerGifts.json.gifts.length) || 0} gifts`
    );

    const viewerWrite = await call('/api/rsvp', { method: 'POST', token: shareSession, body: { attending: true, guests: 2 } });
    check(
      'shared session cannot RSVP for the invitee',
      viewerWrite.status === 403,
      `${viewerWrite.status} ${viewerWrite.json && viewerWrite.json.error}`
    );

    const giftTarget = ((viewerGifts.json && viewerGifts.json.gifts) || []).find((gift) => gift.remaining > 0);
    if (giftTarget) {
      const viewerClaim = await call('/api/gifts/claim', {
        method: 'POST',
        token: shareSession,
        body: { giftId: giftTarget.id, qty: 1 },
      });
      check('shared session cannot claim gifts', viewerClaim.status === 403, `${viewerClaim.status}`);
    }

    // Hop limit: 0 -> 1 -> 2 (the seeded default of two passes), then refused.
    const hop1 = await call('/api/share/reshare', { method: 'POST', token: shareSession, body: {} });
    check(
      'a relative can pass the link on',
      hop1.status === 200 && hop1.json.shared && hop1.json.shared.depth === 1,
      hop1.json && hop1.json.shared ? `depth=${hop1.json.shared.depth}` : `${hop1.status} ${hop1.json && hop1.json.error}`
    );

    const openHop1 = await call('/api/share/open', { method: 'POST', body: { token: hop1.json.shared.token } });
    check(
      'the passed-on link opens too',
      openHop1.status === 200 && openHop1.json.share.depth === 1 && openHop1.json.share.canReshare === true,
      openHop1.json && openHop1.json.share ? `depth=${openHop1.json.share.depth}` : `${openHop1.status}`
    );

    const hop2 = await call('/api/share/reshare', { method: 'POST', token: openHop1.json.token, body: {} });
    check(
      'the second pass is allowed',
      hop2.status === 200 && hop2.json.shared && hop2.json.shared.depth === 2,
      hop2.json && hop2.json.shared ? `depth=${hop2.json.shared.depth}` : `${hop2.status}`
    );

    const openHop2 = await call('/api/share/open', { method: 'POST', body: { token: hop2.json.shared.token } });
    check(
      'the hop limit is reported to the recipient',
      openHop2.status === 200 && openHop2.json.share.depth === 2 && openHop2.json.share.canReshare === false,
      openHop2.json && openHop2.json.share ? `canReshare=${openHop2.json.share.canReshare}` : `${openHop2.status}`
    );

    const hop3 = await call('/api/share/reshare', { method: 'POST', token: openHop2.json.token, body: {} });
    check(
      'a third pass is refused',
      hop3.status === 429 && Boolean(hop3.json && hop3.json.details && hop3.json.details.shareLimit),
      `${hop3.status} ${hop3.json && hop3.json.error}`
    );

    const adminLinks = await call('/api/admin/shares', { adminKey });
    check(
      'the dashboard lists the link tree',
      adminLinks.status === 200 && (adminLinks.json.links || []).length >= 3 && adminLinks.json.active >= 3,
      adminLinks.json ? `${adminLinks.json.total} links, ${adminLinks.json.active} live, ${adminLinks.json.views} opens` : `${adminLinks.status}`
    );

    const revoked = await call(`/api/admin/shares/${rootLink.token}`, { method: 'DELETE', adminKey });
    check('the host can revoke a link', revoked.status === 200 && revoked.json.revoked >= 1, `revoked=${revoked.json && revoked.json.revoked}`);

    const afterRevoke = await call('/api/share/open', { method: 'POST', body: { token: hop2.json.shared.token } });
    check(
      'revoking a link also kills what was passed on from it',
      afterRevoke.status === 404 || afterRevoke.status === 410,
      `${afterRevoke.status} ${afterRevoke.json && afterRevoke.json.error}`
    );

    const staleSession = await call('/api/rsvp/me', { token: shareSession });
    check('a revoked link ends its live sessions', staleSession.status === 401, `${staleSession.status}`);

    const fresh = await call('/api/share', { method: 'POST', token, body: {} });
    const freshLink = fresh.json && fresh.json.share;
    check(
      'the guest can mint a fresh link afterwards',
      fresh.status === 200 && Boolean(freshLink) && freshLink.token !== rootLink.token,
      freshLink ? 'new token' : `${fresh.status}`
    );

    const guestOff = await call('/api/share/mine', { method: 'DELETE', token });
    const gone = await call('/api/share/open', { method: 'POST', body: { token: freshLink ? freshLink.token : rootLink.token } });
    check(
      'the guest can switch their own links off',
      guestOff.status === 200 && guestOff.json.revoked >= 1 && (gone.status === 404 || gone.status === 410),
      `revoked=${guestOff.json && guestOff.json.revoked} open=${gone.status}`
    );

    const badToken = await call('/api/share/open', { method: 'POST', body: { token: 'not-a-token' } });
    check('a malformed share token is refused', badToken.status === 400, `${badToken.status}`);

    const settingsSaved = await call('/api/admin/shares/settings', {
      method: 'POST',
      adminKey,
      body: { enabled: true, maxReshares: 3, ttlDays: 7 },
    });
    check(
      'the host can change the hop limit',
      settingsSaved.status === 200 && settingsSaved.json.settings.maxReshares === 3 && settingsSaved.json.settings.ttlDays === 7,
      settingsSaved.json && settingsSaved.json.settings ? `maxReshares=${settingsSaved.json.settings.maxReshares}` : `${settingsSaved.status}`
    );

    const limited = await call('/api/share', { method: 'POST', token, body: {} });
    check(
      'new links pick up the new limit',
      limited.status === 200 && limited.json.share && limited.json.share.maxReshares === 3,
      limited.json && limited.json.share ? `maxReshares=${limited.json.share.maxReshares}` : `${limited.status}`
    );

    const off = await call('/api/admin/shares/settings', { method: 'POST', adminKey, body: { enabled: false } });
    const blocked = await call('/api/share', { method: 'POST', token, body: {} });
    const blockedOpen = await call('/api/share/open', { method: 'POST', body: { token: limited.json.share.token } });
    check(
      'switching sharing off stops new and existing links',
      off.status === 200 && blocked.status === 403 && blockedOpen.status === 403,
      `create=${blocked.status} open=${blockedOpen.status}`
    );

    const restored = await call('/api/admin/shares/settings', {
      method: 'POST',
      adminKey,
      body: { enabled: true, maxReshares: 2, ttlDays: 14 },
    });
    const reopened = await call('/api/share/open', { method: 'POST', body: { token: limited.json.share.token } });
    check(
      'sharing can be switched back on',
      restored.status === 200 && restored.json.settings.enabled === true && reopened.status === 200,
      `open=${reopened.status}`
    );

    // Removing a guest has to take their links with them.
    const tempPhone = '9000000001';
    const tempGuest = `+91${tempPhone}`;
    const added = await call('/api/admin/guests', {
      method: 'POST',
      adminKey,
      body: { name: 'Share Test', phone: tempPhone, countryCode: '+91', invitedBy: 'all' },
    });
    const sent = await call('/api/send-otp', { method: 'POST', body: { phone: tempPhone } });
    const verified =
      sent.status === 200
        ? await call('/api/verify-otp', { method: 'POST', body: { phone: tempPhone, code: FALLBACK_OTP } })
        : { status: 0, json: null };

    if (added.status < 300 && verified.json && verified.json.token) {
      const tempShare = await call('/api/share', { method: 'POST', token: verified.json.token, body: {} });
      const tempToken = tempShare.json && tempShare.json.share && tempShare.json.share.token;
      const removed = await call(`/api/admin/guests/${encodeURIComponent(tempGuest)}`, { method: 'DELETE', adminKey });
      const tempOpen = await call('/api/share/open', { method: 'POST', body: { token: tempToken } });
      check(
        'removing a guest revokes their share links',
        removed.status === 200 && removed.json.shareLinksRevoked >= 1 && (tempOpen.status === 404 || tempOpen.status === 410),
        `revoked=${removed.json && removed.json.shareLinksRevoked} open=${tempOpen.status}`
      );
    } else {
      skip('guest-removal cleanup', 'the temp guest could not sign in');
      await call(`/api/admin/guests/${encodeURIComponent(tempGuest)}`, { method: 'DELETE', adminKey });
    }

    await call('/api/admin/shares/revoke-all', { method: 'POST', adminKey, body: {} });
    const wiped = await call('/api/admin/shares', { adminKey });
    check(
      'revoke-all leaves no live links',
      wiped.status === 200 && wiped.json.active === 0,
      `${wiped.json && wiped.json.active} live of ${wiped.json && wiped.json.total}`
    );
  });

  await section('several numbers, one invite', async () => {
    const login = await call('/api/admin/login', { method: 'POST', body: { password: ADMIN_PASSWORD } });
    const adminKey = login.json && login.json.key;
    if (!check('admin login for the multi-number checks', login.status === 200 && Boolean(adminKey), `${login.status}`)) {
      console.log('       (pass ADMIN_PASSWORD=<current password> if you changed it)');
      return;
    }

    const primary = '9000000101';
    const second = '9000000102';
    const third = '9000000103';

    const saved = await call('/api/admin/guests', {
      method: 'POST',
      adminKey,
      body: {
        name: 'Two Numbers',
        countryCode: '+91',
        phone: primary,
        invitedBy: 'all',
        phones: [
          { countryCode: '+91', phone: second },
          { countryCode: '+91', phone: third },
        ],
      },
    });
    check(
      'a guest can be saved with extra numbers',
      saved.status === 200 || saved.status === 201,
      saved.json && saved.json.guest ? (saved.json.guest.phones || []).join(', ') : `${saved.status}`
    );

    const list = await call('/api/admin/guests', { adminKey });
    const row = ((list.json && list.json.guests) || []).find((guest) => String(guest.phone).includes(primary)) || {};
    check(
      'the dashboard sees every number of the invite',
      Array.isArray(row.numbers) &&
        row.numbers.length === 3 &&
        (row.phones || []).some((entry) => String(entry.phone).includes(second)),
      (row.numbers || []).map((entry) => entry.phone).join(', ')
    );

    const known = await call('/api/check-guest', { method: 'POST', body: { phone: `+91${second}` } });
    check(
      'a second number is not disclosed before sign-in',
      known.status === 200 && !known.json.name && !known.json.guestPhone,
      known.json ? 'generic answer' : `${known.status}`
    );

    const sent = await call('/api/send-otp', { method: 'POST', body: { phone: `+91${third}` } });
    if (sent.status === 200) {
      const signedIn = await call('/api/verify-otp', { method: 'POST', body: { phone: `+91${third}`, code: FALLBACK_OTP } });
      check(
        'signing in with any of the numbers opens the same invite',
        signedIn.status === 200 && signedIn.json.phone === `+91${primary}` && signedIn.json.name === 'Two Numbers',
        signedIn.json ? `${signedIn.json.name} via ${signedIn.json.matchedPhone}` : `verify=${signedIn.status}`
      );
    } else {
      // The per-device / resend limits make a second run in the same minute
      // impossible; the throwaway server further down proves the same path.
      skip('signing in with an extra number', `send answered ${sent.status} (cooldown / device limit)`);
    }

    const clash = await call('/api/admin/guests', {
      method: 'POST',
      adminKey,
      body: {
        name: 'Number Thief',
        countryCode: '+91',
        phone: '9000000104',
        invitedBy: 'all',
        phones: [{ countryCode: '+91', phone: second }],
      },
    });
    check('a number cannot sit on two invites', clash.status === 409, clash.json ? clash.json.error : `${clash.status}`);

    const trimmed = await call('/api/admin/guests', {
      method: 'POST',
      adminKey,
      body: {
        name: 'Two Numbers',
        countryCode: '+91',
        phone: primary,
        invitedBy: 'all',
        phones: [{ countryCode: '+91', phone: second }],
      },
    });
    const afterTrim = await call('/api/admin/guests', { adminKey });
    const trimmedRow =
      ((afterTrim.json && afterTrim.json.guests) || []).find((row) => String(row.phone).includes(primary)) || {};
    const trimmedNumbers = (trimmedRow.numbers || []).map((entry) => String(entry.phone));
    check(
      'removing an extra number updates the invite',
      trimmed.status === 200 && trimmedNumbers.length === 2 && !trimmedNumbers.some((phone) => phone.includes(third)),
      `trim=${trimmed.status} numbers=${trimmedNumbers.join(', ')}`
    );

    const config = await call('/api/config');
    check(
      'the gate is told the screen fallback exists',
      Boolean(config.json && config.json.sms && config.json.sms.otp) && config.json.sms.otp.fallback === true,
      JSON.stringify(config.json && config.json.sms ? config.json.sms.otp : null)
    );

    const removed = await call(`/api/admin/guests/${encodeURIComponent(`+91${primary}`)}`, { method: 'DELETE', adminKey });
    const afterDelete = await call('/api/admin/guests', { adminKey });
    const stillThere = ((afterDelete.json && afterDelete.json.guests) || []).some(
      (row) =>
        String(row.phone).includes(primary) ||
        (row.numbers || []).some((entry) => String(entry.phone).includes(second))
    );
    check(
      'removing the guest closes every number at once',
      removed.status === 200 && afterDelete.status === 200 && !stillThere,
      `removed=${removed.status} stillThere=${stillThere}`
    );
  });

  await section('screen code when the texts cannot go out', async () => {
    // A second server with no dev code and no provider key: every send fails the
    // way a broken provider fails, which is exactly what the fallback is for.
    const port = Number(process.env.SMOKE_FALLBACK_PORT || 4099);
    const base = `http://127.0.0.1:${port}`;
    const storeFile = path.join('.data', 'smoke-fallback-store.json');
    const logFile = path.join('.data', 'smoke-fallback.log');
    let child = null;
    let out = null;

    const localCall = async (route, { method = 'GET', body, token, adminKey } = {}) => {
      const headers = { accept: 'application/json' };
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (token) headers.authorization = `Bearer ${token}`;
      if (adminKey) headers['x-admin-key'] = adminKey;
      const res = await fetch(`${base}${route}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      return { status: res.status, json };
    };

    try {
      fs.rmSync(storeFile, { force: true });
      out = fs.openSync(logFile, 'w');
      child = spawn(process.execPath, ['server.js'], {
        env: {
          ...process.env,
          PORT: String(port),
          DEV_OTP: '',
          FAST2SMS_API_KEY: '',
          FIREBASE_SERVICE_ACCOUNT: '',
          ADMIN_PASSWORD,
          LOCAL_STORE_FILE: storeFile,
          SEED: 'false',
        },
        stdio: ['ignore', out, out],
      });

      let up = false;
      for (let attempt = 0; attempt < 40 && !up; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        try {
          up = (await fetch(`${base}/health`)).ok;
        } catch {
          up = false;
        }
      }

      if (!check('a server with no SMS provider starts', up, `port ${port}`)) return;

      const adminKey = ADMIN_PASSWORD;
      const primary = '9000000201';
      const quiet = '9000000202';
      const stranger = '9000000203';

      for (const [name, digits] of [
        ['Fallback Guest', primary],
        ['Quiet Guest', quiet],
      ]) {
        await localCall('/api/admin/guests', {
          method: 'POST',
          adminKey,
          body: { name, countryCode: '+91', phone: digits, invitedBy: 'all' },
        });
      }

      const early = await localCall('/api/otp/fallback', { method: 'POST', body: { phone: `+91${quiet}` } });
      check(
        'with no failed text yet there is no code on the screen',
        early.status === 409,
        early.json ? early.json.error : `${early.status}`
      );

      const failedSend = await localCall('/api/send-otp', { method: 'POST', body: { phone: `+91${primary}` } });
      check(
        'a provider with no key refuses the text',
        failedSend.status === 503,
        failedSend.json ? failedSend.json.error : `${failedSend.status}`
      );
      check(
        'the refusal tells the gate a screen code is on offer',
        Boolean(
          failedSend.json &&
            failedSend.json.details &&
            failedSend.json.details.fallback &&
            failedSend.json.details.fallback.ready
        ),
        JSON.stringify(failedSend.json && failedSend.json.details ? failedSend.json.details.fallback : null)
      );

      const issued = await localCall('/api/otp/fallback', { method: 'POST', body: { phone: `+91${primary}` } });
      const code = issued.json && issued.json.code;
      check(
        'the fallback prints a six-digit code',
        issued.status === 200 && /^\d{6}$/.test(String(code)) && issued.json.expiresIn > 0,
        issued.json ? `${code} for ${issued.json.expiresIn}s` : `${issued.status}`
      );

      const verified = await localCall('/api/verify-otp', { method: 'POST', body: { phone: `+91${primary}`, code } });
      const token = verified.json && verified.json.token;
      check(
        'the screen code signs the guest in',
        verified.status === 200 && Boolean(token) && verified.json.name === 'Fallback Guest',
        verified.json ? `${verified.json.name} (${verified.status})` : `${verified.status}`
      );

      if (token) {
        const mine = await localCall('/api/rsvp/me', { token });
        check(
          'the screen-code session works like any other',
          mine.status === 200 && Boolean(mine.json && mine.json.guest),
          mine.json && mine.json.guest ? mine.json.guest.name : `${mine.status}`
        );
      }

      const reuse = await localCall('/api/verify-otp', { method: 'POST', body: { phone: `+91${primary}`, code } });
      check('the screen code works exactly once', reuse.status === 400, `${reuse.status}`);

      const notListed = await localCall('/api/otp/fallback', { method: 'POST', body: { phone: `+91${stranger}` } });
      check(
        'a number that is not on the guest list gets no code',
        notListed.status === 409 &&
          !notListed.json.code &&
          Boolean(notListed.json.details && notListed.json.details.fallback && notListed.json.details.fallback.ready === false),
        notListed.json ? notListed.json.error : `${notListed.status}`
      );

      // One invite, two lines: the second number signs in as the same guest and
      // the session is keyed to the invite's main number.
      const mainNumber = '9000000205';
      const secondNumber = '9000000204';
      const twoLines = await localCall('/api/admin/guests', {
        method: 'POST',
        adminKey,
        body: {
          name: 'Two Lines',
          countryCode: '+91',
          phone: mainNumber,
          invitedBy: 'all',
          phones: [{ countryCode: '+91', phone: secondNumber }],
        },
      });
      const secondFailed = await localCall('/api/send-otp', { method: 'POST', body: { phone: `+91${secondNumber}` } });
      const secondCode = await localCall('/api/otp/fallback', { method: 'POST', body: { phone: `+91${secondNumber}` } });
      const secondVerified =
        secondCode.status === 200
          ? await localCall('/api/verify-otp', {
              method: 'POST',
              body: { phone: `+91${secondNumber}`, code: secondCode.json.code },
            })
          : { status: 0, json: null };
      check(
        'a second number signs in as the same invite',
        (twoLines.status === 200 || twoLines.status === 201) &&
          secondFailed.status === 503 &&
          secondVerified.status === 200 &&
          secondVerified.json.phone === `+91${mainNumber}` &&
          secondVerified.json.matchedPhone === `+91${secondNumber}`,
        secondVerified.json
          ? `${secondVerified.json.name}: ${secondVerified.json.matchedPhone} -> ${secondVerified.json.phone}`
          : `save=${twoLines.status} send=${secondFailed.status} verify=${secondVerified.status}`
      );

      const offSwitch = await localCall('/api/admin/otp', { method: 'POST', adminKey, body: { fallbackEnabled: false } });
      const refused = await localCall('/api/otp/fallback', { method: 'POST', body: { phone: `+91${quiet}` } });
      check(
        'the hosts can switch the screen code off',
        offSwitch.status === 200 && refused.status === 403,
        `save=${offSwitch.status} request=${refused.status}`
      );
    } finally {
      if (child) {
        try {
          child.kill();
        } catch {
          /* already gone */
        }
      }
      if (out !== null) {
        try {
          fs.closeSync(out);
        } catch {
          /* nothing to close */
        }
      }
      fs.rmSync(storeFile, { force: true });
      fs.rmSync(logFile, { force: true });
    }
  });

  await section('partner portal (public surface)', async () => {
    for (const page of [
      '/partner/signup',
      '/partner/dashboard',
      '/partner/consent',
      '/partner/partner.css',
      '/partner/dashboard.js',
    ]) {
      const res = await call(page);
      check(`GET ${page}`, res.status === 200, `${res.status}`);
    }

    const config = await call('/api/partner/config');
    check(
      'partner commission terms load',
      config.status === 200 && config.json.commission && Number(config.json.commission.percentage) > 0,
      JSON.stringify(config.json && config.json.commission)
    );

    const types = await call('/api/partner/business-types');
    check(
      'partner business types load',
      types.status === 200 && Array.isArray(types.json.businessTypes) && types.json.businessTypes.length >= 4,
      `${types.json && types.json.businessTypes ? types.json.businessTypes.length : 0} types`
    );

    const unknown = await call('/api/referrals/track', {
      method: 'POST',
      body: { code: 'NOSUCHCODE' },
    });
    check(
      'an unknown referral code is ignored quietly',
      unknown.status === 200 && unknown.json.tracked === false,
      `${unknown.status}`
    );

    const partnerMe = await call('/api/partner/me');
    check('partner dashboard needs a session', partnerMe.status === 401, `${partnerMe.status}`);

    const partnerAdmin = await call('/api/super/partner-applications');
    check('partner approvals need the admin key', partnerAdmin.status === 401, `${partnerAdmin.status}`);
  });

  console.log(
    `\n${failures.length ? 'FAILED' : 'PASSED'} - ${passed} checks passed, ${skipped} skipped, ${failures.length} failed`
  );
  if (failures.length) {
    for (const failure of failures) console.log(`  - ${failure}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('\nSmoke test crashed:', err && err.message ? err.message : err);
  console.error(`Is the server running at ${BASE}? Try: npm start`);
  process.exitCode = 1;
});
