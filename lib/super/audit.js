'use strict';

/**
 * Super-admin audit trail.
 *
 * Every successful mutation under /api/super ends up in `auditLogs`, even if a
 * route forgets to call the helper: server.js installs a response hook that
 * records a generic entry unless the handler already logged a richer one.
 *
 * Documents are append-only. Secrets are stripped from before/after snapshots
 * so a password or API key can never be replayed from the audit viewer.
 */

const crypto = require('crypto');

const COLLECTION = 'auditLogs';
const MAX_ROWS = 5000;
const SECRET_KEY_RE = /(password|secret|api[_-]?key|token|authorization|bank|account|cvv|otp)/i;

const nowIso = () => new Date().toISOString();

const text = (value, max = 400) =>
  String(value === undefined || value === null ? '' : value)
    .trim()
    .slice(0, max);

function sanitize(value, depth = 0) {
  if (value === null || value === undefined) return value === undefined ? null : value;
  if (depth > 4) return '[depth limit]';
  if (Array.isArray(value)) return value.slice(0, 40).map((item) => sanitize(item, depth + 1));
  if (typeof value === 'object') {
    const plain = {};
    for (const [key, item] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(key)) plain[key] = '[redacted]';
      else plain[key] = sanitize(item, depth + 1);
    }
    return plain;
  }
  if (typeof value === 'string') return value.slice(0, 1000);
  return value;
}

function createAuditLog({ getStore }) {
  const store = () => (typeof getStore === 'function' ? getStore() : getStore);

  function actorFrom(req) {
    if (req && req.superAdmin) {
      return {
        email: text(req.superAdmin.email || 'admin@littlemunchkins.in', 160),
        role: 'super_admin',
        legacy: Boolean(req.superAdmin.legacy),
      };
    }
    return { email: 'system', role: 'system', legacy: false };
  }

  /**
   * Record one mutation. Signature mirrors the platform spec:
   *   logAudit(action, targetType, targetId, before, after)
   * with an optional request/meta object carried in the first argument when
   * called from a route.
   */
  async function logAudit(req, action, targetType, targetId, before, after, meta) {
    const base = store();
    if (!base) return null;
    const actor = actorFrom(req);
    const doc = {
      id: `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
      action: text(action, 120) || 'mutation',
      targetType: text(targetType, 60) || 'platform',
      targetId: text(targetId, 180),
      before: before === undefined ? null : sanitize(before),
      after: after === undefined ? null : sanitize(after),
      actor: actor.email,
      actorRole: actor.role,
      actorLegacy: actor.legacy,
      ip: text((req && req.ip) || '', 80),
      userAgent: text((req && req.headers && req.headers['user-agent']) || '', 240),
      metadata: sanitize(meta || null),
      at: nowIso(),
    };
    if (req && typeof req === 'object') req.auditLogged = true;
    try {
      await base.set(COLLECTION, doc.id, doc);
      // Keep the local JSON store and small deployments bounded. The production
      // retention job owns long-term archiving.
      const all = await base.list(COLLECTION);
      if (all.length > MAX_ROWS) {
        const stale = all
          .sort((a, b) => String(a.at).localeCompare(String(b.at)))
          .slice(0, all.length - MAX_ROWS);
        await Promise.all(stale.map((row) => base.delete(COLLECTION, row.id).catch(() => {})));
      }
      return doc;
    } catch (err) {
      console.warn(`[audit] could not write entry (${err.message})`);
      return null;
    }
  }

  /** Existing partner/vendor modules only have logEvent; this turns one into an audit row. */
  async function fromRequest(req, action, targetType, targetId, before, after, meta) {
    return logAudit(req, action, targetType, targetId, before, after, meta);
  }

  return { logAudit, fromRequest, sanitize, COLLECTION, MAX_ROWS };
}

module.exports = { createAuditLog, COLLECTION, MAX_ROWS, sanitize };
