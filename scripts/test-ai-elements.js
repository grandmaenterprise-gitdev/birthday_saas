'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { registerAiElementRoutes } = require('../lib/ai-element-routes');
const { DEFAULT_PLANS } = require('../lib/platform');
const { DEFAULT_AI } = require('../lib/ai-themes');

const data = { aiElements: {} };
let planId = 'starter';
const tenant = {
  id: 'route-test',
  slug: 'route-test',
  planId,
  status: 'active',
  parent: { email: 'test@example.com' },
  details: { childName: 'Aarav', turningAge: 7, partyDate: '2026-12-20T16:00:00.000Z', venueName: 'Garden' },
};
const store = {
  async list(collection) {
    return Object.values(data[collection] || {});
  },
  async set(collection, id, doc) {
    data[collection] = data[collection] || {};
    data[collection][id] = { ...doc, id };
    return data[collection][id];
  },
};
const config = {
  plans: DEFAULT_PLANS.map((plan) => ({ ...plan, features: plan.features.slice() })),
  ai: DEFAULT_AI,
};
const platform = { async get() { return config; } };

const app = express();
app.use(express.json());
registerAiElementRoutes({
  app,
  baseStore: store,
  platform,
  HttpError: class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  },
  asyncHandler: (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next),
  requireTenantOwnership: (req, res, next) => { req.tenant = { ...tenant, planId }; next(); },
  logEvent: () => {},
});
app.use((err, req, res, next) => {
  res.status(err.status || 500).json({ ok: false, error: err.message });
});

(async () => {
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };

  const catalogue = await (await fetch(`${base}/api/dashboard/ai-elements`)).json();
  check(catalogue.elements.length === 11, 'expected eleven built-in elements');
  check(catalogue.elements.find((row) => row.id === 'invitation').included === true, 'starter invitation should be included');
  check(catalogue.elements.find((row) => row.id === 'image').included === true, 'starter image card should be included');
  check(catalogue.elements.find((row) => row.id === 'introVideo').included === false, 'starter intro video should be locked');
  check(catalogue.elements.find((row) => row.id === 'introVideo').includedIn.id === 'grand', 'intro video should name Grand');

  const invitationResponse = await fetch(`${base}/api/dashboard/ai-elements/invitation/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'A bright space party' }),
  });
  const invitation = await invitationResponse.json();
  check(invitationResponse.status === 201, `invitation status ${invitationResponse.status}`);
  check(invitation.content && invitation.content.whatsapp, 'invitation content missing');
  check(invitation.mock === true, 'expected mock output');

  const imageResponse = await fetch(`${base}/api/dashboard/ai-elements/image/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'space party invitation', options: { format: '4:5', style: 'storybook' } }),
  });
  const image = await imageResponse.json();
  check(imageResponse.status === 201, `image status ${imageResponse.status}`);
  check(String(image.content && image.content.imageUrl).startsWith('/generated/ai/'), 'image asset url missing');
  check(image.mock === true, 'expected mock image');

  const lockedResponse = await fetch(`${base}/api/dashboard/ai-elements/introVideo/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'A movie trailer' }),
  });
  check(lockedResponse.status === 403, `locked status ${lockedResponse.status}`);

  planId = 'grand';
  const videoResponse = await fetch(`${base}/api/dashboard/ai-elements/introVideo/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'A movie trailer', options: { duration: '30 seconds' } }),
  });
  const video = await videoResponse.json();
  check(videoResponse.status === 201, `video status ${videoResponse.status}`);
  check(Array.isArray(video.content.scenes) && video.content.scenes.length > 0, 'video scenes missing');

  const reelResponse = await fetch(`${base}/api/dashboard/ai-elements/video/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'A birthday reel', options: { format: '9:16', mood: 'magical' } }),
  });
  const reel = await reelResponse.json();
  check(reelResponse.status === 201, `reel status ${reelResponse.status}`);
  check(Array.isArray(reel.content && reel.content.scenes) && reel.content.scenes.length > 0, 'reel scenes missing');

  const backgroundResponse = await fetch(`${base}/api/dashboard/ai-elements/background/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'soft balloon backdrop', options: { pattern: 'confetti' } }),
  });
  const background = await backgroundResponse.json();
  check(backgroundResponse.status === 201, `background status ${backgroundResponse.status}`);
  check(String(background.content.css).includes('background:'), 'background css missing property');

  const unknown = await fetch(`${base}/api/dashboard/ai-elements/unknown/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  check(unknown.status === 404, `unknown status ${unknown.status}`);

  const generated = image.content && image.content.imageUrl ? image.content.imageUrl : '';
  if (generated) {
    try {
      fs.unlinkSync(path.join(__dirname, '..', 'public', generated.replace(/^\//, '')));
    } catch {
      /* the test never fails just because a generated preview is already gone */
    }
  }

  console.log('AI Elements route smoke: PASS');
  server.close();
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
