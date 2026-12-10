'use strict';

/**
 * Firebase Hosting strips every cookie except `__session` before it forwards a
 * request to Cloud Run. The Super Admin console is served through that rewrite,
 * so the cookie name is part of the deployment contract: any other name reaches
 * the API blank and every follow-up request answers 401.
 */
const SUPER_COOKIE = '__session';

module.exports = { SUPER_COOKIE };
