'use strict';

/**
 * Super-admin user directory and group management.
 *
 * The platform has three kinds of human account and none of them share a
 * collection:
 *
 *   admin    a tenant owner, derived from `tenants/<slug>` + `config__<slug>/security`
 *   vendor   an approved seller in `vendors`
 *   partner  an approved affiliate in `partners`
 *
 * This module reads those sources into one directory instead of copying them
 * into a new table, so a suspend/reset here can never drift from what the
 * vendor or partner portal actually checks at sign-in. Groups are the only new
 * documents (`userGroups`); they store member keys in the form `type:id`.
 *
 * Every route lives under /api/super and is therefore behind the single
 * requireSuperAdmin gate installed by server.js.
 */

const crypto = require('crypto');

const USER_TYPES = Object.freeze(['admin', 'vendor', 'partner']);
const TYPE_LABELS = Object.freeze({ admin: 'Admin', vendor: 'Vendor', partner: 'Partner' });
const GROUP_COLORS = Object.freeze(['pink', 'violet', 'blue', 'teal', 'gold']);
const GROUP_SCOPES = Object.freeze(['mixed', 'admin', 'vendor', 'partner']);
const GROUP_NAME_MAX = 60;
const NOTES_MAX = 2000;
const PASSWORD_MIN = 8;

const COLLECTIONS = Object.freeze({
  tenants: 'tenants',
  vendors: 'vendors',
  partners: 'partners',
  parentUsers: 'parentUsers',
  groups: 'userGroups',
  profiles: 'platformUserProfiles',
  audit: 'auditLogs',
});

const nowIso = () => new Date().toISOString();

const clean = (value, max = 200) =>
  String(value === undefined || value === null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

const lower = (value, max = 80) => clean(value, max).toLowerCase();

const asInt = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const dateValue = (value) => {
  const time = value ? new Date(value).getTime() : 0;
  return Number.isFinite(time) ? time : 0;
};

function tenantLiveStatus(tenant) {
  if (!tenant) return 'missing';
  const status = String(tenant.status || 'active').toLowerCase();
  if (status !== 'active') return status;
  if (tenant.expiryDate && new Date(tenant.expiryDate).getTime() < Date.now()) return 'expired';
  return 'active';
}

/* --------------------------------- passwords ------------------------------ */

/** Same scrypt envelope as lib/marketplace/model.js and lib/partners/model.js. */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password || ''), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const expected = Buffer.from(parts[2], 'hex');
    const actual = crypto.scryptSync(String(password || ''), parts[1], expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function generatePassword() {
  return `Lm${crypto.randomBytes(6).toString('base64url')}!${crypto.randomBytes(2).toString('hex')}`;
}

/* ---------------------------------- keys ---------------------------------- */

const userKey = (type, id) => `${type}:${id}`;

function parseUserKey(value) {
  const raw = clean(value, 200);
  const at = raw.indexOf(':');
  if (at < 0) return null;
  const type = raw.slice(0, at).toLowerCase();
  const id = raw.slice(at + 1);
  if (!USER_TYPES.includes(type) || !id) return null;
  return { type, id, key: userKey(type, id) };
}

const profileKey = (type, id) => `${type}__${id}`;

/* ------------------------------- registration ----------------------------- */

function registerSuperUserRoutes(ctx) {
  const {
    app,
    baseStore,
    HttpError,
    asyncHandler,
    audit,
    invalidateTenantCache,
    hashTenantAdminPassword,
  } = ctx;

  const router = require('express').Router();

  function requireType(value) {
    const type = lower(value, 20);
    if (!USER_TYPES.includes(type)) {
      throw new HttpError(400, 'User type must be admin, vendor or partner.');
    }
    return type;
  }

  /* ------------------------------ data loading ---------------------------- */

  async function loadSources() {
    const [tenants, vendors, partners, parentUsers, groups, profiles] = await Promise.all([
      baseStore.list(COLLECTIONS.tenants).catch(() => []),
      baseStore.list(COLLECTIONS.vendors).catch(() => []),
      baseStore.list(COLLECTIONS.partners).catch(() => []),
      baseStore.list(COLLECTIONS.parentUsers).catch(() => []),
      baseStore.list(COLLECTIONS.groups).catch(() => []),
      baseStore.list(COLLECTIONS.profiles).catch(() => []),
    ]);
    return { tenants, vendors, partners, parentUsers, groups, profiles };
  }

  function profileMap(profiles) {
    const map = new Map();
    for (const row of profiles) {
      const key = clean(row.id || row.key, 200);
      if (key) map.set(key, row);
    }
    return map;
  }

  function groupMembershipMap(groups) {
    const map = new Map();
    for (const group of groups) {
      const members = Array.isArray(group.memberIds) ? group.memberIds : [];
      for (const raw of members) {
        const parsed = parseUserKey(raw);
        if (!parsed) continue;
        if (!map.has(parsed.key)) map.set(parsed.key, []);
        map.get(parsed.key).push({
          id: group.id,
          name: group.name,
          color: group.color || 'violet',
          scope: group.scope || 'mixed',
        });
      }
    }
    return map;
  }

  function buildDirectory({ tenants, vendors, partners, parentUsers, groups, profiles }) {
    const profilesByKey = profileMap(profiles);
    const membership = groupMembershipMap(groups);
    const parentByPhone = new Map();
    for (const row of parentUsers) {
      const phone = String(row.phone || row.id || '').replace(/[^\d+]/g, '');
      if (phone) parentByPhone.set(phone, row);
    }

    const rows = [];

    for (const tenant of tenants) {
      const slug = tenant.slug || tenant.id;
      if (!slug) continue;
      const key = userKey('admin', slug);
      const parent = tenant.parent && typeof tenant.parent === 'object' ? tenant.parent : {};
      const phone = clean(parent.phone || tenant.ownerId, 40);
      const parentAccount = parentByPhone.get(String(phone).replace(/[^\d+]/g, '')) || null;
      const profile = profilesByKey.get(profileKey('admin', slug)) || {};
      const groupsForUser = membership.get(key) || [];
      rows.push({
        key,
        type: 'admin',
        id: slug,
        name: clean(parent.name || tenant.child?.name || slug, 120) || slug,
        email: clean(parent.email, 160),
        phone,
        role: 'owner',
        roleLabel: slug === 'default' ? 'Legacy site owner' : 'Site owner',
        organisation: clean(tenant.child?.name || slug, 120),
        tenantSlug: slug,
        status: tenantLiveStatus(tenant),
        sourceStatus: String(tenant.status || 'active').toLowerCase(),
        lastLoginAt: parentAccount?.lastLoginAt || tenant.lastLoginAt || null,
        createdAt: tenant.createdAt || null,
        groupIds: groupsForUser.map((group) => group.id),
        groups: groupsForUser,
        notes: String(profile.notes || ''),
      });
    }

    for (const vendor of vendors) {
      const id = vendor.id;
      if (!id) continue;
      const key = userKey('vendor', id);
      const profile = profilesByKey.get(profileKey('vendor', id)) || {};
      const groupsForUser = membership.get(key) || [];
      const sourceStatus = lower(vendor.status, 40) || 'pending';
      rows.push({
        key,
        type: 'vendor',
        id,
        name: clean(vendor.businessName || vendor.contactName || id, 120) || id,
        contactName: clean(vendor.contactName, 120),
        email: clean(vendor.loginEmail || vendor.email, 160),
        phone: clean(vendor.phone, 40),
        role: 'vendor',
        roleLabel: 'Vendor account',
        organisation: clean(vendor.businessName || id, 120),
        tenantSlug: '',
        status: sourceStatus === 'approved' ? 'active' : sourceStatus,
        sourceStatus,
        lastLoginAt: vendor.lastLoginAt || null,
        createdAt: vendor.approvedAt || vendor.createdAt || null,
        groupIds: groupsForUser.map((group) => group.id),
        groups: groupsForUser,
        notes: String(profile.notes || ''),
      });
    }

    for (const partner of partners) {
      const id = partner.id;
      if (!id) continue;
      const key = userKey('partner', id);
      const profile = profilesByKey.get(profileKey('partner', id)) || {};
      const groupsForUser = membership.get(key) || [];
      const sourceStatus = lower(partner.status, 40) || 'pending';
      rows.push({
        key,
        type: 'partner',
        id,
        name: clean(partner.businessName || partner.contactName || id, 120) || id,
        contactName: clean(partner.contactName, 120),
        email: clean(partner.loginEmail || partner.email, 160),
        phone: clean(partner.phone, 40),
        role: 'partner',
        roleLabel: partner.referralCode ? `Partner · ${partner.referralCode}` : 'Partner account',
        organisation: clean(partner.businessName || partner.referralCode || id, 120),
        tenantSlug: '',
        status: sourceStatus === 'approved' ? 'active' : sourceStatus,
        sourceStatus,
        lastLoginAt: partner.lastLoginAt || null,
        createdAt: partner.approvedAt || partner.createdAt || null,
        groupIds: groupsForUser.map((group) => group.id),
        groups: groupsForUser,
        notes: String(profile.notes || ''),
      });
    }

    const typeRank = { admin: 0, vendor: 1, partner: 2 };
    rows.sort(
      (a, b) =>
        (typeRank[a.type] ?? 9) - (typeRank[b.type] ?? 9) ||
        a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })
    );
    return rows;
  }

  function publicGroup(group, directory) {
    const byKey = new Map(directory.map((row) => [row.key, row]));
    const members = (Array.isArray(group.memberIds) ? group.memberIds : [])
      .map((raw) => parseUserKey(raw))
      .filter(Boolean)
      .map((parsed) => byKey.get(parsed.key))
      .filter(Boolean)
      .map((row) => ({
        key: row.key,
        type: row.type,
        id: row.id,
        name: row.name,
        email: row.email,
        status: row.status,
      }));
    return {
      id: group.id,
      name: group.name,
      description: group.description || '',
      color: GROUP_COLORS.includes(group.color) ? group.color : 'violet',
      scope: GROUP_SCOPES.includes(group.scope) ? group.scope : 'mixed',
      memberCount: members.length,
      memberIds: members.map((row) => row.key),
      members,
      counts: {
        admin: members.filter((row) => row.type === 'admin').length,
        vendor: members.filter((row) => row.type === 'vendor').length,
        partner: members.filter((row) => row.type === 'partner').length,
      },
      createdAt: group.createdAt || null,
      updatedAt: group.updatedAt || null,
      createdBy: group.createdBy || '',
    };
  }

  function filterRows(rows, query) {
    const type = lower(query.type, 20);
    const status = lower(query.status, 30);
    const groupId = clean(query.group, 80);
    const search = lower(query.q, 120);

    return rows.filter((row) => {
      if (USER_TYPES.includes(type) && row.type !== type) return false;
      if (status && status !== 'all' && row.status !== status) return false;
      if (groupId) {
        if (groupId === 'none') {
          if (row.groupIds.length) return false;
        } else if (!row.groupIds.includes(groupId)) {
          return false;
        }
      }
      if (search) {
        const haystack = [row.name, row.email, row.phone, row.id, row.organisation, row.roleLabel]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(search)) return false;
      }
      return true;
    });
  }

  function countRows(rows) {
    return {
      total: rows.length,
      admin: rows.filter((row) => row.type === 'admin').length,
      vendor: rows.filter((row) => row.type === 'vendor').length,
      partner: rows.filter((row) => row.type === 'partner').length,
      active: rows.filter((row) => row.status === 'active').length,
      suspended: rows.filter((row) => row.status === 'suspended').length,
      ungrouped: rows.filter((row) => !row.groupIds.length).length,
    };
  }

  function paginate(rows, query, defaultLimit = 25) {
    const page = Math.max(1, asInt(query.page, 1));
    const limit = clamp(asInt(query.limit, defaultLimit), 1, 100);
    const total = rows.length;
    const pages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, pages);
    const start = (safePage - 1) * limit;
    return {
      rows: rows.slice(start, start + limit),
      pagination: { page: safePage, limit, total, pages, hasNext: safePage < pages, hasPrev: safePage > 1 },
    };
  }

  async function directoryNow() {
    const sources = await loadSources();
    const directory = buildDirectory(sources);
    const groups = sources.groups
      .map((group) => publicGroup(group, directory))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'en', { sensitivity: 'base' }));
    return { directory, groups, sources };
  }

  async function findUser(type, id) {
    const sources = await loadSources();
    const directory = buildDirectory(sources);
    const key = userKey(type, id);
    const user = directory.find((row) => row.key === key);
    if (!user) throw new HttpError(404, `${TYPE_LABELS[type]} account not found.`);
    return { user, sources, directory };
  }

  async function activityFor(type, id, key) {
    const rows = await baseStore.list(COLLECTIONS.audit).catch(() => []);
    return rows
      .filter((row) => {
        if (row.targetType === type && String(row.targetId) === String(id)) return true;
        const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
        return meta.userKey === key;
      })
      .sort((a, b) => dateValue(b.at) - dateValue(a.at))
      .slice(0, 12)
      .map((row) => ({
        id: row.id,
        action: row.action,
        actor: row.actor,
        at: row.at,
        note: row.metadata?.reason || row.metadata?.message || '',
      }));
  }

  /* --------------------------------- routes -------------------------------- */

  router.get(
    '/super/users',
    asyncHandler(async (req, res) => {
      const { directory, groups } = await directoryNow();
      const filtered = filterRows(directory, req.query || {});
      const { rows, pagination } = paginate(filtered, req.query || {});
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        users: rows,
        groups: groups.map((group) => ({
          id: group.id,
          name: group.name,
          color: group.color,
          scope: group.scope,
          memberCount: group.memberCount,
        })),
        counts: countRows(directory),
        filtered: countRows(filtered),
        pagination,
        types: USER_TYPES.map((type) => ({ id: type, label: TYPE_LABELS[type] })),
      });
    })
  );

  /** Compact list for the group member picker. */
  router.get(
    '/super/users/options',
    asyncHandler(async (req, res) => {
      const { directory } = await directoryNow();
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        users: directory.map((row) => ({
          key: row.key,
          type: row.type,
          id: row.id,
          name: row.name,
          email: row.email,
          organisation: row.organisation,
          status: row.status,
        })),
      });
    })
  );

  router.get(
    '/super/users/:type/:id',
    asyncHandler(async (req, res) => {
      const type = requireType(req.params.type);
      const id = clean(req.params.id, 160);
      if (!id) throw new HttpError(400, 'Pick a user to open.');
      const { user } = await findUser(type, id);
      const activity = await activityFor(type, id, user.key);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        user,
        activity,
        canSuspend: user.status === 'active' && !(type === 'admin' && id === 'default'),
        canActivate: user.status === 'suspended',
      });
    })
  );

  router.patch(
    '/super/users/:type/:id',
    asyncHandler(async (req, res) => {
      const type = requireType(req.params.type);
      const id = clean(req.params.id, 160);
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { user, sources } = await findUser(type, id);

      let notes = null;
      if (body.notes !== undefined) {
        notes = String(body.notes === null ? '' : body.notes).slice(0, NOTES_MAX).trim();
        const existing = await baseStore.get(COLLECTIONS.profiles, profileKey(type, id)).catch(() => null);
        await baseStore.set(
          COLLECTIONS.profiles,
          profileKey(type, id),
          {
            ...(existing || {}),
            notes,
            updatedAt: nowIso(),
            updatedBy: req.superAdmin?.email || 'super-admin',
          },
          { merge: true }
        );
      }

      if (body.groupIds !== undefined) {
        if (!Array.isArray(body.groupIds)) throw new HttpError(400, 'groupIds must be an array.');
        const requested = body.groupIds.map((value) => clean(value, 80)).filter(Boolean);
        const mismatched = requested.filter((value) =>
          sources.groups.some(
            (group) => group.id === value && group.scope && group.scope !== 'mixed' && group.scope !== user.type
          )
        );
        if (mismatched.length) {
          throw new HttpError(400, `This account is a ${user.type} and cannot join a ${sources.groups.find((group) => group.id === mismatched[0])?.scope} group.`);
        }
        const wanted = new Set(requested.filter((value) => sources.groups.some((group) => group.id === value)));
        const before = sources.groups
          .filter((group) => (group.memberIds || []).includes(user.key))
          .map((group) => group.id);
        for (const group of sources.groups) {
          const members = Array.isArray(group.memberIds) ? group.memberIds.slice() : [];
          const has = members.includes(user.key);
          const should = wanted.has(group.id);
          if (has === should) continue;
          await baseStore.update(COLLECTIONS.groups, group.id, {
            memberIds: should ? [...members, user.key] : members.filter((key) => key !== user.key),
            updatedAt: nowIso(),
          });
        }
        await audit.logAudit(
          req,
          'user.groups_update',
          type,
          id,
          { groupIds: before },
          { groupIds: [...wanted] },
          { userKey: user.key }
        );
      }

      const { user: updated } = await findUser(type, id);
      if (notes !== null) {
        await audit.logAudit(req, 'user.notes_update', type, id, null, { notes }, { userKey: user.key });
      }
      res.json({
        ok: true,
        user: updated,
        message: notes !== null ? 'Notes saved.' : 'Groups updated.',
      });
    })
  );

  router.post(
    '/super/users/:type/:id/status',
    asyncHandler(async (req, res) => {
      const type = requireType(req.params.type);
      const id = clean(req.params.id, 160);
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const status = lower(body.status, 20);
      const reason = clean(body.reason, 300);
      const { user } = await findUser(type, id);

      if (type === 'admin') {
        if (status === 'suspended' && id === 'default') {
          throw new HttpError(400, 'The legacy /default site cannot be suspended from the directory.');
        }
        if (!['active', 'suspended'].includes(status)) {
          throw new HttpError(400, 'Admin status must be active or suspended.');
        }
        if (user.sourceStatus === 'deleted') {
          throw new HttpError(409, 'This tenant was deleted. Restore it from Tenants first.');
        }
        const before = user.status;
        if (before === status) return res.json({ ok: true, user, message: `Already ${status}.` });
        const patch =
          status === 'suspended'
            ? {
                status: 'suspended',
                suspendedAt: nowIso(),
                suspendedBy: req.superAdmin?.email || 'super-admin',
                updatedAt: nowIso(),
              }
            : { status: 'active', unsuspendedAt: nowIso(), updatedAt: nowIso() };
        await baseStore.update(COLLECTIONS.tenants, id, patch);
        if (typeof invalidateTenantCache === 'function') invalidateTenantCache(id);
        await audit.logAudit(req, 'user.status_update', type, id, before, status, {
          userKey: user.key,
          reason: reason || null,
        });
        const { user: updated } = await findUser(type, id);
        return res.json({
          ok: true,
          user: updated,
          message:
            status === 'suspended'
              ? 'Site owner suspended. Public traffic now receives 503.'
              : 'Site owner reactivated.',
        });
      }

      if (type === 'vendor') {
        if (!['active', 'suspended'].includes(status)) {
          throw new HttpError(400, 'Vendor status must be active or suspended.');
        }
        const before = user.status;
        await baseStore.update(COLLECTIONS.vendors, id, { status, updatedAt: nowIso() });
        await audit.logAudit(req, 'user.status_update', type, id, before, status, {
          userKey: user.key,
          reason: reason || null,
        });
        const { user: updated } = await findUser(type, id);
        return res.json({ ok: true, user: updated, message: `${user.name} marked ${status}.` });
      }

      if (!['approved', 'suspended'].includes(status)) {
        throw new HttpError(400, 'Partner status must be approved or suspended.');
      }
      const before = user.status;
      await baseStore.update(COLLECTIONS.partners, id, { status, updatedAt: nowIso() });
      await audit.logAudit(req, 'user.status_update', type, id, before, status, {
        userKey: user.key,
        reason: reason || null,
      });
      const { user: updated } = await findUser(type, id);
      res.json({
        ok: true,
        user: updated,
        message: `${user.name} ${status === 'suspended' ? 'suspended' : 'reactivated'}.`,
      });
    })
  );

  router.post(
    '/super/users/:type/:id/reset-password',
    asyncHandler(async (req, res) => {
      const type = requireType(req.params.type);
      const id = clean(req.params.id, 160);
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { user } = await findUser(type, id);

      const supplied = String(body.password || body.newPassword || '');
      if (supplied && supplied.length < PASSWORD_MIN) {
        throw new HttpError(400, `Use at least ${PASSWORD_MIN} characters for the new password.`);
      }
      const password = supplied || generatePassword();
      const at = nowIso();

      if (type === 'admin') {
        if (typeof hashTenantAdminPassword !== 'function') {
          throw new HttpError(503, 'Admin password hashing is not configured on this server.');
        }
        const collection = id === 'default' ? 'config' : `config__${id}`;
        const current = (await baseStore.get(collection, 'security').catch(() => null)) || {};
        const next = {
          ...current,
          passwordHash: hashTenantAdminPassword(password),
          passwordChangedAt: at,
          passwordChangedBy: req.superAdmin?.email || 'super-admin',
          updatedAt: at,
          tenantId: id,
        };
        delete next.password;
        await baseStore.set(collection, 'security', next);
        if (typeof invalidateTenantCache === 'function') invalidateTenantCache(id);
      } else if (type === 'vendor') {
        await baseStore.update(COLLECTIONS.vendors, id, {
          passwordHash: hashPassword(password),
          passwordChangedAt: at,
          updatedAt: at,
        });
      } else {
        await baseStore.update(COLLECTIONS.partners, id, {
          passwordHash: hashPassword(password),
          passwordChangedAt: at,
          updatedAt: at,
        });
      }

      await audit.logAudit(req, 'user.password_reset', type, id, null, null, {
        userKey: user.key,
        message: 'Temporary password issued from the Super Admin directory.',
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        temporaryPassword: password,
        user,
        message: `New password issued for ${user.name}. Share it securely - it is shown only once.`,
      });
    })
  );

  /* --------------------------------- groups -------------------------------- */

  function validateGroupName(value, groups, currentId = '') {
    const name = clean(value, GROUP_NAME_MAX);
    if (name.length < 2) throw new HttpError(400, 'Give the group a name of at least 2 characters.');
    const clash = groups.find(
      (group) => group.id !== currentId && lower(group.name, GROUP_NAME_MAX) === name.toLowerCase()
    );
    if (clash) throw new HttpError(409, `A group called "${clash.name}" already exists.`);
    return name;
  }

  function normalizeScope(value, fallback = 'mixed') {
    const scope = lower(value, 20);
    return GROUP_SCOPES.includes(scope) ? scope : fallback;
  }

  function normalizeColor(value, fallback = 'violet') {
    const color = lower(value, 20);
    return GROUP_COLORS.includes(color) ? color : fallback;
  }

  function validateMemberKeys(values, directory) {
    const known = new Set(directory.map((row) => row.key));
    const keys = [];
    for (const value of Array.isArray(values) ? values : []) {
      const parsed = parseUserKey(value);
      if (!parsed) throw new HttpError(400, `"${clean(value, 80)}" is not a valid user key.`);
      if (!known.has(parsed.key)) throw new HttpError(404, `No account matches ${parsed.key}.`);
      if (!keys.includes(parsed.key)) keys.push(parsed.key);
    }
    return keys;
  }

  router.get(
    '/super/groups',
    asyncHandler(async (req, res) => {
      const { directory, groups } = await directoryNow();
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        groups,
        counts: {
          groups: groups.length,
          members: groups.reduce((sum, group) => sum + group.memberCount, 0),
          ungrouped: directory.filter((row) => !row.groupIds.length).length,
          users: directory.length,
        },
        users: directory.map((row) => ({
          key: row.key,
          type: row.type,
          id: row.id,
          name: row.name,
          email: row.email,
          status: row.status,
          groupIds: row.groupIds,
        })),
      });
    })
  );

  router.post(
    '/super/groups',
    asyncHandler(async (req, res) => {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { directory, sources } = await directoryNow();
      const name = validateGroupName(body.name, sources.groups);
      const memberIds = validateMemberKeys(body.memberIds, directory);
      const scope = normalizeScope(body.scope);
      if (scope !== 'mixed') {
        const invalid = memberIds.filter((key) => parseUserKey(key)?.type !== scope);
        if (invalid.length) {
          throw new HttpError(400, `A ${scope} group can only contain ${scope} accounts.`);
        }
      }
      const at = nowIso();
      const group = {
        id: `ug_${crypto.randomBytes(5).toString('hex')}`,
        name,
        description: clean(body.description, 400),
        color: normalizeColor(body.color),
        scope,
        memberIds,
        status: 'active',
        createdAt: at,
        updatedAt: at,
        createdBy: req.superAdmin?.email || 'super-admin',
      };
      await baseStore.set(COLLECTIONS.groups, group.id, group);
      await audit.logAudit(req, 'group.create', 'group', group.id, null, {
        name,
        scope: group.scope,
        members: memberIds.length,
      });
      res
        .status(201)
        .json({ ok: true, group: publicGroup(group, directory), message: `Group "${name}" created.` });
    })
  );

  router.patch(
    '/super/groups/:id',
    asyncHandler(async (req, res) => {
      const id = clean(req.params.id, 80);
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { directory, sources } = await directoryNow();
      const group = sources.groups.find((row) => row.id === id);
      if (!group) throw new HttpError(404, 'Group not found.');
      const before = {
        name: group.name,
        description: group.description || '',
        color: group.color,
        scope: group.scope,
      };

      const patch = { updatedAt: nowIso() };
      if (body.name !== undefined) patch.name = validateGroupName(body.name, sources.groups, id);
      if (body.description !== undefined) patch.description = clean(body.description, 400);
      if (body.color !== undefined) patch.color = normalizeColor(body.color, group.color || 'violet');
      if (body.scope !== undefined) {
        const nextScope = normalizeScope(body.scope, group.scope || 'mixed');
        if (nextScope !== 'mixed') {
          const members = Array.isArray(group.memberIds) ? group.memberIds : [];
          const invalid = members.filter((key) => parseUserKey(key)?.type !== nextScope);
          if (invalid.length) {
            throw new HttpError(
              409,
              `Remove the ${invalid.length} non-${nextScope} member${invalid.length === 1 ? '' : 's'} before restricting this group to ${nextScope} accounts.`
            );
          }
        }
        patch.scope = nextScope;
      }

      await baseStore.update(COLLECTIONS.groups, id, patch);
      await audit.logAudit(req, 'group.update', 'group', id, before, patch, {
        name: patch.name || before.name,
      });
      res.json({
        ok: true,
        group: publicGroup({ ...group, ...patch }, directory),
        message: 'Group saved.',
      });
    })
  );

  router.post(
    '/super/groups/:id/members',
    asyncHandler(async (req, res) => {
      const id = clean(req.params.id, 80);
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { directory, sources } = await directoryNow();
      const group = sources.groups.find((row) => row.id === id);
      if (!group) throw new HttpError(404, 'Group not found.');

      const current = Array.isArray(group.memberIds) ? group.memberIds.slice() : [];
      let next = current;
      if (Array.isArray(body.replace)) {
        next = validateMemberKeys(body.replace, directory);
      } else {
        const add = validateMemberKeys(body.add, directory);
        const remove = new Set(validateMemberKeys(body.remove, directory));
        next = current.filter((key) => !remove.has(key));
        for (const key of add) if (!next.includes(key)) next.push(key);
      }

      if (group.scope !== 'mixed') {
        const invalid = next.filter((key) => parseUserKey(key)?.type !== group.scope);
        if (invalid.length) {
          throw new HttpError(400, `A ${group.scope} group can only contain ${group.scope} accounts.`);
        }
      }

      await baseStore.update(COLLECTIONS.groups, id, { memberIds: next, updatedAt: nowIso() });
      await audit.logAudit(
        req,
        'group.members_update',
        'group',
        id,
        { memberIds: current },
        { memberIds: next },
        {
          name: group.name,
          added: next.filter((key) => !current.includes(key)).length,
          removed: current.filter((key) => !next.includes(key)).length,
        }
      );
      res.json({
        ok: true,
        group: publicGroup({ ...group, memberIds: next }, directory),
        message: `${group.name} now has ${next.length} member${next.length === 1 ? '' : 's'}.`,
      });
    })
  );

  router.delete(
    '/super/groups/:id',
    asyncHandler(async (req, res) => {
      const id = clean(req.params.id, 80);
      const group = await baseStore.get(COLLECTIONS.groups, id).catch(() => null);
      if (!group) throw new HttpError(404, 'Group not found.');
      await baseStore.delete(COLLECTIONS.groups, id);
      await audit.logAudit(
        req,
        'group.delete',
        'group',
        id,
        { name: group.name, members: (group.memberIds || []).length },
        null
      );
      res.json({ ok: true, message: `Group "${group.name}" deleted. Users were not touched.` });
    })
  );

  app.use('/api', router);

  return {
    router,
    // Exported for tests and any future reporting job.
    buildDirectory,
    parseUserKey,
    userKey,
    verifyPassword,
    hashPassword,
    generatePassword,
    COLLECTIONS,
    USER_TYPES,
  };
}

module.exports = { registerSuperUserRoutes };
module.exports.registerSuperUserRoutes = registerSuperUserRoutes;
module.exports.COLLECTIONS = COLLECTIONS;
module.exports.USER_TYPES = USER_TYPES;








