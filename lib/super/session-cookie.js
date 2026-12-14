'use strict';

/**
 * Firebase Hosting strips every cookie except `__session` before it forwards a
 * request to Cloud Run. The Super Admin console is served through that rewrite,
 * so the cookie name is part of the deployment contract: any other name reaches
 * the API blank and every follow-up request answers 401.
 *
 * The canonical constant lives in `lib/session-cookie.js` because parent,
 * vendor, partner and tenant sessions use the same browser cookie too.
 */
const { SESSION_COOKIE } = require('../session-cookie');

const SUPER_COOKIE = SESSION_COOKIE;

module.exports = { SUPER_COOKIE, SESSION_COOKIE };
