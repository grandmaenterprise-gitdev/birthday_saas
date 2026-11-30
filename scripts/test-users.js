#!/usr/bin/env node
'use strict';

/**
 * Super Admin user directory + groups end-to-end checklist.
 *
 *   npm run test:users
 *
 * Boots a throwaway server (local JSON store) with one tenant owner, one vendor
 * and one partner, then walks the directory: listing and filters, notes, status
 * changes, password resets that are verified against the real portal sign-in
 * routes, and group create/rename/membership/delete.
 */

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.USERS_TEST_PORT) || 4037;
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, '..');
const TMP_DIR = path.join(ROOT, '.data', `users-${process.pid}`);
const STORE_FILE = path.join(TMP_DIR, 'store.json');
const LOG_FILE = path.join(TMP_DIR, 'server.log');
const JWT_SECRET = 'users-test-jwt-secret';

const SUPER_EMAIL = 'users-super@example.com';
const SUPER_PASSWORD = 'Users-Super-Pass!';

const SLUG = `users-test-${process.pid}`;
const ADMIN_PHONE = '+919876500011';
const ADMIN_PASSWORD = 'SeedAdminPass!';
const NEW_ADMIN_PASSWORD = 'NewAdminPass!';
const VENDOR_ID = `vend_users_${process.pid}`;
const VENDOR_EMAIL = `vendor-users-${process.pid}@example.com`;
const VENDOR_PASSWORD = 'VendorSeed123!';
const VENDOR_NEW_PASSWORD = 'VendorNew123!';
const PARTNER_ID = `partner_users_${process.pid}`;
const PARTNER_EMAIL = `partner-users-${process.pid}@example.com`;
const PARTNER_PASSWORD = 'PartnerSeed123!';
const PARTNER_NEW_PASSWORD = 'PartnerNew123!';

let passed = 0;
const failures = [];

function check(label, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`ok   ${label}${detail ? ` - ${detail}` : ''}`);
  } else {
    failures.push(label);
    console.log(`FAIL ${label}${detail ? ` - ${detail}` : ''}`);
  }
}

function cookieFrom(response) {
  const raw = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
  const header = raw.length ? raw : [response.headers.get('set-cookie') || ''].filter(Boolean);
  return header
    .map((row) => String(row).split(';')[0])
    .filter(Boolean)
    .join('; ');
}

async function call(urlPath, { method = 'GET', body, cookie, headers = {}, redirect = 'follow' } = {}) {
  const requestHeaders = { accept: 'application/json', ...headers };
  if (cookie) requestHeaders.cookie = cookie;
  let payload;
  if (body !== undefined) {
    requestHeaders['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const response = await fetch(`${BASE}${urlPath}`, {
    method,
    headers: requestHeaders,
    body: payload,
    redirect,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json, text, headers: response.headers, cookie: cookieFrom(response) };
}

async function waitForServer(child) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null) {
      const log = fs.existsSync(LOG_FILE) ? fs.readFileSync(LOG_FILE, 'utf8').slice(-1200) : '';
      throw new Error(`server exited with code ${child.exitCode} - ${log}`);
    }
    try {
      const response = await fetch(`${BASE}/health`);
      if (response.ok) return;
    } catch {
      /* not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('server did not become healthy');
}

/* --------------------------------- seeding -------------------------------- */

function scryptHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function adminHash(password) {
  return crypto.createHash('sha256').update(`${password}:${JWT_SECRET}:admin`).digest('hex');
}

function seedStore() {
  const at = new Date().toISOString();
  const expiry = new Date(Date.now() + 30 * 86400000).toISOString();
  const store = {
    collections: {
      tenants: {
        [SLUG]: {
          id: SLUG,
          slug: SLUG,
          ownerId: ADMIN_PHONE,
          status: 'active',
          published: true,
          expiryDate: expiry,
          planId: 'starter',
          planName: 'Starter',
          parent: { name: 'Users Test Parent', phone: ADMIN_PHONE, email: 'parent-users@example.com' },
          child: { name: 'Users Test Child' },
          createdAt: at,
          updatedAt: at,
        },
      },
      [`config__${SLUG}`]: {
        security: {
          id: 'security',
          passwordHash: adminHash(ADMIN_PASSWORD),
          createdAt: at,
          updatedAt: at,
          tenantId: SLUG,
        },
      },
      vendors: {
        [VENDOR_ID]: {
          id: VENDOR_ID,
          businessName: 'Directory Vendor',
          contactName: 'Asha Vendor',
          email: VENDOR_EMAIL,
          loginEmail: VENDOR_EMAIL,
          phone: '+919876500012',
          status: 'active',
          passwordHash: scryptHash(VENDOR_PASSWORD),
          approvedAt: at,
          createdAt: at,
          updatedAt: at,
        },
      },
      partners: {
        [PARTNER_ID]: {
          id: PARTNER_ID,
          businessName: 'Directory Partner',
          contactName: 'Karan Partner',
          email: PARTNER_EMAIL,
          loginEmail: PARTNER_EMAIL,
          phone: '+919876500013',
          status: 'approved',
          referralCode: 'DIRPART',
          passwordHash: scryptHash(PARTNER_PASSWORD),
          approvedAt: at,
          createdAt: at,
          updatedAt: at,
        },
      },
    },
  };
  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2));
}

async function main() {
  seedStore();
  fs.rmSync(LOG_FILE, { force: true });
  const log = fs.openSync(LOG_FILE, 'w');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      PUBLIC_URL: BASE,
      NODE_ENV: 'test',
      SEED: 'false',
      LOCAL_STORE_FILE: STORE_FILE,
      JWT_SECRET,
      ADMIN_PASSWORD: 'change_me',
      CASHFREE_MOCK: 'true',
      SUPER_ADMIN_EMAIL: SUPER_EMAIL,
      SUPER_ADMIN_PASSWORD: SUPER_PASSWORD,
      DOMAIN_SWEEP_MS: '3600000',
      RESEND_API_KEY: '',
    },
    stdio: ['ignore', log, log],
  });

  try {
    await waitForServer(child);

    const guard = await call('/api/super/users');
    check('directory is closed without a Super Admin session', guard.status === 401, `${guard.status}`);

    const login = await call('/api/super/auth/login', {
      method: 'POST',
      body: { email: SUPER_EMAIL, password: SUPER_PASSWORD },
    });
    check('Super Admin signs in', login.status === 200 && Boolean(login.cookie), `${login.status}`);
    const superCookie = login.cookie;

    /* ------------------------------ directory ----------------------------- */
    const list = await call('/api/super/users', { cookie: superCookie });
    const users = list.json?.users || [];
    const baselineKeys = users.map((row) => row.key);
    const expectedKeys = [`admin:${SLUG}`, `vendor:${VENDOR_ID}`, `partner:${PARTNER_ID}`];
    check(
      'directory lists the admin, vendor and partner',
      list.status === 200 && expectedKeys.every((key) => baselineKeys.includes(key)),
      `${list.status} ${users.map((row) => row.type).join(',')}`
    );
    check(
      'every row carries its group and status fields',
      users.every((row) => row.key.includes(':') && typeof row.status === 'string' && Array.isArray(row.groupIds))
    );
    check(
      'admin row is derived from the tenant',
      users.some((row) => row.type === 'admin' && row.id === SLUG && row.email === 'parent-users@example.com' && row.status === 'active')
    );

    const vendorFilter = await call('/api/super/users?type=vendor', { cookie: superCookie });
    check(
      'type filter narrows to vendors',
      vendorFilter.status === 200 &&
        vendorFilter.json.users.length === 1 &&
        vendorFilter.json.users[0].key === `vendor:${VENDOR_ID}`,
      `${vendorFilter.status}`
    );

    const search = await call(`/api/super/users?q=${encodeURIComponent('Directory Partner')}`, {
      cookie: superCookie,
    });
    check(
      'search matches the partner by business name',
      search.status === 200 &&
        search.json.users.length === 1 &&
        search.json.users[0].type === 'partner',
      `${search.status}`
    );

    const options = await call('/api/super/users/options', { cookie: superCookie });
    const optionKeys = (options.json?.users || []).map((row) => row.key);
    check(
      'compact options list is available for the member picker',
      options.status === 200 && expectedKeys.every((key) => optionKeys.includes(key)),
      `${options.status}`
    );

    const adminDetailPath = `/api/super/users/admin/${encodeURIComponent(SLUG)}`;
    const adminDetail = await call(adminDetailPath, { cookie: superCookie });
    check(
      'admin detail opens with suspend permission',
      adminDetail.status === 200 && adminDetail.json.user.tenantSlug === SLUG && adminDetail.json.canSuspend === true,
      `${adminDetail.status}`
    );

    const notes = await call(adminDetailPath, {
      method: 'PATCH',
      cookie: superCookie,
      body: { notes: 'Called the parent about the invitation link.' },
    });
    check('notes can be saved', notes.status === 200 && notes.json.user.notes.includes('Called the parent'), `${notes.status}`);
    const notesBack = await call(adminDetailPath, { cookie: superCookie });
    check('notes persist on the account', (notesBack.json?.user?.notes || '').includes('invitation link'));

    const badType = await call('/api/super/users/customer/anything', { cookie: superCookie });
    check('unknown user types are rejected', badType.status === 400, `${badType.status}`);

    /* ------------------------------- status ------------------------------- */
    const adminStatusPath = `${adminDetailPath}/status`;
    const suspendAdmin = await call(adminStatusPath, {
      method: 'POST',
      cookie: superCookie,
      body: { status: 'suspended', reason: 'Test suspension' },
    });
    check('admin (tenant owner) can be suspended', suspendAdmin.status === 200 && suspendAdmin.json.user.status === 'suspended', `${suspendAdmin.status}`);
    const adminSuspendedDetail = await call(adminDetailPath, { cookie: superCookie });
    check(
      'suspended admin exposes the activate action',
      adminSuspendedDetail.json?.user?.status === 'suspended' && adminSuspendedDetail.json.canActivate === true
    );
    const restoreAdmin = await call(adminStatusPath, {
      method: 'POST',
      cookie: superCookie,
      body: { status: 'active' },
    });
    check('admin can be reactivated', restoreAdmin.status === 200 && restoreAdmin.json.user.status === 'active', `${restoreAdmin.status}`);

    const vendorPath = `/api/super/users/vendor/${encodeURIComponent(VENDOR_ID)}`;
    const suspendVendor = await call(`${vendorPath}/status`, {
      method: 'POST',
      cookie: superCookie,
      body: { status: 'suspended' },
    });
    check('vendor can be suspended', suspendVendor.status === 200 && suspendVendor.json.user.status === 'suspended', `${suspendVendor.status}`);

    const blockedVendorLogin = await call('/api/vendor/auth/login', {
      method: 'POST',
      body: { email: VENDOR_EMAIL, password: VENDOR_PASSWORD },
    });
    check('suspended vendor cannot sign in', blockedVendorLogin.status === 403, `${blockedVendorLogin.status}`);

    const activateVendor = await call(`${vendorPath}/status`, {
      method: 'POST',
      cookie: superCookie,
      body: { status: 'active' },
    });
    check('vendor can be reactivated', activateVendor.status === 200 && activateVendor.json.user.status === 'active', `${activateVendor.status}`);

    const vendorLogin = await call('/api/vendor/auth/login', {
      method: 'POST',
      body: { email: VENDOR_EMAIL, password: VENDOR_PASSWORD },
    });
    check('reactivated vendor signs in again', vendorLogin.status === 200 && Boolean(vendorLogin.json?.token), `${vendorLogin.status}`);

    const vendorReset = await call(`${vendorPath}/reset-password`, {
      method: 'POST',
      cookie: superCookie,
      body: {},
    });
    check(
      'vendor reset returns a one-time password',
      vendorReset.status === 200 && String(vendorReset.json?.temporaryPassword || '').length >= 8,
      `${vendorReset.status}`
    );
    const vendorNewLogin = await call('/api/vendor/auth/login', {
      method: 'POST',
      body: { email: VENDOR_EMAIL, password: vendorReset.json?.temporaryPassword },
    });
    check('vendor signs in with the issued password', vendorNewLogin.status === 200, `${vendorNewLogin.status}`);
    const vendorOldLogin = await call('/api/vendor/auth/login', {
      method: 'POST',
      body: { email: VENDOR_EMAIL, password: VENDOR_PASSWORD },
    });
    check('the previous vendor password stops working', vendorOldLogin.status === 401, `${vendorOldLogin.status}`);

    const partnerPath = `/api/super/users/partner/${encodeURIComponent(PARTNER_ID)}`;
    const suspendPartner = await call(`${partnerPath}/status`, {
      method: 'POST',
      cookie: superCookie,
      body: { status: 'suspended' },
    });
    check('partner can be suspended', suspendPartner.status === 200 && suspendPartner.json.user.status === 'suspended', `${suspendPartner.status}`);
    const blockedPartnerLogin = await call('/api/partner/auth/login', {
      method: 'POST',
      body: { email: PARTNER_EMAIL, password: PARTNER_PASSWORD },
    });
    check('suspended partner cannot sign in', blockedPartnerLogin.status === 403, `${blockedPartnerLogin.status}`);

    const activatePartner = await call(`${partnerPath}/status`, {
      method: 'POST',
      cookie: superCookie,
      body: { status: 'approved' },
    });
    check(
      'partner reactivation writes the approved status back',
      activatePartner.status === 200 && activatePartner.json.user.status === 'active',
      `${activatePartner.status}`
    );

    const partnerReset = await call(`${partnerPath}/reset-password`, {
      method: 'POST',
      cookie: superCookie,
      body: { password: PARTNER_NEW_PASSWORD },
    });
    check('partner reset accepts an explicit password', partnerReset.status === 200, `${partnerReset.status}`);
    const partnerNewLogin = await call('/api/partner/auth/login', {
      method: 'POST',
      body: { email: PARTNER_EMAIL, password: PARTNER_NEW_PASSWORD },
    });
    check('partner signs in with the new password', partnerNewLogin.status === 200, `${partnerNewLogin.status}`);

    const adminReset = await call(`${adminDetailPath}/reset-password`, {
      method: 'POST',
      cookie: superCookie,
      body: { password: NEW_ADMIN_PASSWORD },
    });
    check('admin password can be reset', adminReset.status === 200, `${adminReset.status}`);
    const adminOldLogin = await call(`/api/admin/login?site=${encodeURIComponent(SLUG)}`, {
      method: 'POST',
      body: { password: ADMIN_PASSWORD },
    });
    check('the old Party HQ password stops working', adminOldLogin.status === 401, `${adminOldLogin.status}`);
    const adminNewLogin = await call(`/api/admin/login?site=${encodeURIComponent(SLUG)}`, {
      method: 'POST',
      body: { password: NEW_ADMIN_PASSWORD },
    });
    check('Party HQ opens with the new password', adminNewLogin.status === 200 && Boolean(adminNewLogin.json?.key), `${adminNewLogin.status}`);

    const shortPassword = await call(`${vendorPath}/reset-password`, {
      method: 'POST',
      cookie: superCookie,
      body: { password: 'short' },
    });
    check('short passwords are rejected', shortPassword.status === 400, `${shortPassword.status}`);

    /* -------------------------------- groups ------------------------------ */
    const created = await call('/api/super/groups', {
      method: 'POST',
      cookie: superCookie,
      body: { name: 'Support crew', description: 'Escalation contacts', color: 'teal', scope: 'mixed' },
    });
    const groupId = created.json?.group?.id || '';
    check(
      'a group can be created',
      created.status === 201 && /^ug_/.test(groupId) && created.json.group.memberCount === 0,
      `${created.status} ${groupId}`
    );

    const duplicate = await call('/api/super/groups', {
      method: 'POST',
      cookie: superCookie,
      body: { name: 'support CREW' },
    });
    check('group names are unique ignoring case', duplicate.status === 409, `${duplicate.status}`);

    const blank = await call('/api/super/groups', {
      method: 'POST',
      cookie: superCookie,
      body: { name: '' },
    });
    check('a group needs a name', blank.status === 400, `${blank.status}`);

    const groupMembersPath = `/api/super/groups/${encodeURIComponent(groupId)}/members`;
    const addMembers = await call(groupMembersPath, {
      method: 'POST',
      cookie: superCookie,
      body: { add: [`admin:${SLUG}`, `vendor:${VENDOR_ID}`] },
    });
    check(
      'admins and vendors can be added to a group',
      addMembers.status === 200 &&
        addMembers.json.group.memberCount === 2 &&
        addMembers.json.group.counts.admin === 1 &&
        addMembers.json.group.counts.vendor === 1,
      `${addMembers.status} ${addMembers.json?.group?.memberCount}`
    );

    const filteredByGroup = await call(`/api/super/users?group=${encodeURIComponent(groupId)}`, {
      cookie: superCookie,
    });
    check(
      'the directory can be filtered by group',
      filteredByGroup.status === 200 && filteredByGroup.json.users.length === 2,
      `${filteredByGroup.status} ${filteredByGroup.json?.users?.length}`
    );

    const renamed = await call(`/api/super/groups/${encodeURIComponent(groupId)}`, {
      method: 'PATCH',
      cookie: superCookie,
      body: { name: 'Support crew v2', color: 'blue', description: 'Escalations and refunds' },
    });
    check(
      'a group can be renamed and recoloured',
      renamed.status === 200 && renamed.json.group.name === 'Support crew v2' && renamed.json.group.color === 'blue',
      `${renamed.status}`
    );

    const partnerKeyPath = `/api/super/users/partner/${encodeURIComponent(PARTNER_ID)}`;
    const assignViaUser = await call(partnerKeyPath, {
      method: 'PATCH',
      cookie: superCookie,
      body: { groupIds: [groupId] },
    });
    check(
      'group membership can be assigned from the user drawer',
      assignViaUser.status === 200 && assignViaUser.json.user.groupIds.includes(groupId),
      `${assignViaUser.status}`
    );

    const groupsPayload = await call('/api/super/groups', { cookie: superCookie });
    const groupAfterAssign = (groupsPayload.json?.groups || []).find((row) => row.id === groupId);
    check(
      'the group now holds all three account types',
      groupsPayload.status === 200 && groupAfterAssign?.memberCount === 3 && groupAfterAssign?.counts.partner === 1,
      `${groupsPayload.status} ${groupAfterAssign?.memberCount}`
    );

    const removeVendor = await call(groupMembersPath, {
      method: 'POST',
      cookie: superCookie,
      body: { remove: [`vendor:${VENDOR_ID}`] },
    });
    check(
      'a member can be removed',
      removeVendor.status === 200 && removeVendor.json.group.memberCount === 2,
      `${removeVendor.status}`
    );

    const unknownMember = await call(groupMembersPath, {
      method: 'POST',
      cookie: superCookie,
      body: { add: ['vendor:does_not_exist'] },
    });
    check('unknown accounts cannot join a group', unknownMember.status === 404, `${unknownMember.status}`);

    const scoped = await call('/api/super/groups', {
      method: 'POST',
      cookie: superCookie,
      body: { name: 'Vendor circle', scope: 'vendor', color: 'gold' },
    });
    const scopedId = scoped.json?.group?.id || '';
    check('a vendor-scoped group can be created', scoped.status === 201 && Boolean(scopedId), `${scoped.status}`);
    const wrongScope = await call(`/api/super/groups/${encodeURIComponent(scopedId)}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: { add: [`admin:${SLUG}`] },
    });
    check('scope keeps an admin out of a vendor group', wrongScope.status === 400, `${wrongScope.status}`);
    const scopedAdd = await call(`/api/super/groups/${encodeURIComponent(scopedId)}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: { add: [`vendor:${VENDOR_ID}`] },
    });
    check('a vendor can join the vendor group', scopedAdd.status === 200, `${scopedAdd.status}`);
    const narrowBlocked = await call(`/api/super/groups/${encodeURIComponent(scopedId)}`, {
      method: 'PATCH',
      cookie: superCookie,
      body: { scope: 'partner' },
    });
    check(
      'narrowing the scope while members disagree is refused',
      narrowBlocked.status === 409 || narrowBlocked.status === 400,
      `${narrowBlocked.status}`
    );
    await call(`/api/super/groups/${encodeURIComponent(scopedId)}`, { method: 'DELETE', cookie: superCookie });

    const ungrouped = await call('/api/super/users?group=none', { cookie: superCookie });
    const ungroupedKeys = (ungrouped.json?.users || []).map((row) => row.key);
    check(
      'the not-in-a-group filter excludes assigned accounts',
      ungrouped.status === 200 &&
        ungroupedKeys.includes(`vendor:${VENDOR_ID}`) &&
        !ungroupedKeys.includes(`admin:${SLUG}`) &&
        !ungroupedKeys.includes(`partner:${PARTNER_ID}`),
      `${ungrouped.status} ${ungroupedKeys.length}`
    );

    const deleted = await call(`/api/super/groups/${encodeURIComponent(groupId)}`, {
      method: 'DELETE',
      cookie: superCookie,
    });
    check('a group can be deleted', deleted.status === 200, `${deleted.status}`);

    const afterDelete = await call('/api/super/groups', { cookie: superCookie });
    check(
      'deleting a group leaves every account intact',
      afterDelete.status === 200 &&
        afterDelete.json.groups.length === 0 &&
        afterDelete.json.users.length === baselineKeys.length &&
        afterDelete.json.users.every((row) => row.groupIds.length === 0),
      `${afterDelete.status} ${afterDelete.json?.users?.length}/${baselineKeys.length}`
    );

    const missingGroup = await call('/api/super/groups/ug_missing', {
      method: 'PATCH',
      cookie: superCookie,
      body: { name: 'Nope' },
    });
    check('editing a missing group returns 404', missingGroup.status === 404, `${missingGroup.status}`);


  } finally {
    child.kill();
    await new Promise((resolve) => setTimeout(resolve, 300));
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log(`Failures: ${failures.join(' | ')}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

