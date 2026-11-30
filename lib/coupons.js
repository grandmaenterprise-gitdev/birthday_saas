'use strict';

/**
 * Coupon validation and redemption.
 *
 * The same module is used by the public checkout and the Super Admin coupon
 * section, so a code that validates in the UI is calculated exactly once by the
 * server that creates the Cashfree order. Coupons live in the platform-level
 * `coupons` collection (never tenant-namespaced).
 */

const COLLECTION = 'coupons';
const TYPE_PERCENTAGE = 'percentage';
const TYPE_FLAT = 'flat';

const asText = (value, max = 120) =>
  String(value === undefined || value === null ? '' : value).trim().slice(0, max);

const money = (value) => {
  const number = Number(value);
  return Math.round((Number.isFinite(number) ? number : 0) * 100) / 100;
};

const asInt = (value, fallback = 0) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
};

const dateOnly = (value) => {
  const raw = asText(value, 40);
  return raw ? raw.slice(0, 10) : '';
};

function normalizeCode(value) {
  return asText(value, 20)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function normalizeType(value) {
  const raw = String(value || '').toLowerCase();
  return raw === TYPE_FLAT || raw === 'flat_amount' ? TYPE_FLAT : TYPE_PERCENTAGE;
}

/** Status stored by the admin, before expiry is considered. */
function configuredStatus(row) {
  const value = String((row && row.status) || 'active').toLowerCase();
  return value === 'disabled' ? 'disabled' : 'active';
}

/** Display status: disabled, expired, scheduled, active. */
function statusOf(row, now = new Date()) {
  if (!row) return 'expired';
  if (configuredStatus(row) === 'disabled') return 'disabled';
  const today = now.toISOString().slice(0, 10);
  const from = dateOnly(row.validFrom);
  const until = dateOnly(row.validUntil);
  if (until && until < today) return 'expired';
  if (from && from > today) return 'scheduled';
  return 'active';
}

function view(row) {
  if (!row) return null;
  const usedCount = Math.max(0, asInt(row.usedCount, 0));
  const maxUses = row.maxUses === null || row.maxUses === undefined ? null : Math.max(0, asInt(row.maxUses, 0));
  return {
    id: row.id,
    code: row.code || '',
    type: normalizeType(row.type),
    value: money(row.value),
    maxDiscount: row.maxDiscount === null || row.maxDiscount === undefined ? null : money(row.maxDiscount),
    minOrderValue: money(row.minOrderValue || 0),
    maxUses,
    usedCount,
    remainingUses: maxUses === null ? null : Math.max(0, maxUses - usedCount),
    validFrom: dateOnly(row.validFrom),
    validUntil: dateOnly(row.validUntil),
    applicablePlans: Array.isArray(row.applicablePlans) ? row.applicablePlans : [],
    status: statusOf(row),
    configuredStatus: configuredStatus(row),
    createdAt: row.createdAt || null,
    updatedAt: row.updatedAt || null,
  };
}

/** Validates an admin payload, merging an existing row when editing. */
function normalizeInput(raw, existing = null) {
  const body = raw && typeof raw === 'object' ? raw : {};
  const type = normalizeType(body.type !== undefined ? body.type : existing && existing.type);
  const value = money(body.value !== undefined ? body.value : existing && existing.value);
  if (!(value > 0)) throw Object.assign(new Error('Enter a discount value greater than zero.'), { status: 400 });
  if (type === TYPE_PERCENTAGE && value > 100) {
    throw Object.assign(new Error('A percentage discount cannot be more than 100%.'), { status: 400 });
  }

  const maxDiscountRaw =
    body.maxDiscount !== undefined
      ? body.maxDiscount
      : body.maxDiscountCap !== undefined
        ? body.maxDiscountCap
        : existing && existing.maxDiscount;
  const maxDiscount =
    maxDiscountRaw === '' || maxDiscountRaw === null || maxDiscountRaw === undefined ? null : money(maxDiscountRaw);
  if (maxDiscount !== null && maxDiscount < 0) {
    throw Object.assign(new Error('The discount cap cannot be negative.'), { status: 400 });
  }

  const minOrderValue = money(
    body.minOrderValue !== undefined ? body.minOrderValue : (existing && existing.minOrderValue) || 0
  );
  if (minOrderValue < 0) throw Object.assign(new Error('The minimum order value cannot be negative.'), { status: 400 });

  const maxUsesRaw = body.maxUses !== undefined ? body.maxUses : existing && existing.maxUses;
  const maxUses =
    maxUsesRaw === '' || maxUsesRaw === null || maxUsesRaw === undefined ? null : Math.max(0, asInt(maxUsesRaw, 0));

  const applicablePlans = Array.isArray(body.applicablePlans)
    ? body.applicablePlans.map((plan) => asText(plan, 60)).filter(Boolean)
    : existing && Array.isArray(existing.applicablePlans)
      ? existing.applicablePlans
      : [];

  const status = String(body.status || (existing && existing.status) || 'active').toLowerCase() === 'disabled'
    ? 'disabled'
    : 'active';

  return {
    code: normalizeCode(body.code !== undefined ? body.code : existing && existing.code),
    type,
    value,
    maxDiscount,
    minOrderValue,
    maxUses,
    validFrom: dateOnly(body.validFrom !== undefined ? body.validFrom : existing && existing.validFrom),
    validUntil: dateOnly(body.validUntil !== undefined ? body.validUntil : existing && existing.validUntil),
    applicablePlans,
    status,
  };
}

/** Pure calculation shared by the endpoint and the checkout writer. */
function calculate(row, { amount, planId, now = new Date() } = {}) {
  const base = money(amount);
  const status = statusOf(row, now);
  const fail = (reason) => ({ valid: false, reason, discount: 0, finalAmount: base, coupon: view(row) });

  if (!row) return fail('That coupon code does not exist.');
  if (status === 'disabled') return fail('This coupon has been disabled.');
  if (status === 'expired') return fail('This coupon has expired.');
  if (status === 'scheduled') return fail('This coupon is not active yet.');
  if (row.maxUses !== null && row.maxUses !== undefined && asInt(row.usedCount, 0) >= asInt(row.maxUses, 0)) {
    return fail('This coupon has reached its usage limit.');
  }
  if (money(row.minOrderValue || 0) > base) {
    return fail(`This coupon needs a minimum order of ₹${money(row.minOrderValue)}.`);
  }
  if (planId && Array.isArray(row.applicablePlans) && row.applicablePlans.length) {
    if (!row.applicablePlans.includes(String(planId))) {
      return fail('This coupon does not apply to the selected plan.');
    }
  }

  let discount = normalizeType(row.type) === TYPE_PERCENTAGE ? (base * money(row.value)) / 100 : money(row.value);
  if (row.maxDiscount !== null && row.maxDiscount !== undefined) {
    discount = Math.min(discount, money(row.maxDiscount));
  }
  discount = Math.max(0, Math.min(base, money(discount)));
  return {
    valid: true,
    reason: '',
    discount,
    finalAmount: money(base - discount),
    coupon: view(row),
  };
}

async function findCode(baseStore, code) {
  const wanted = normalizeCode(code);
  if (!wanted) return null;
  const rows = await baseStore.list(COLLECTION);
  return rows.find((row) => normalizeCode(row.code) === wanted) || null;
}

async function quote(baseStore, { code, planId, amount, now = new Date() } = {}) {
  const row = await findCode(baseStore, code);
  return calculate(row, { planId, amount, now });
}

/**
 * Reserves one use in a transaction. The checkout consumes at order creation so
 * two simultaneous checkouts cannot both take the last redemption.
 */
async function consume(baseStore, code, { planId, amount } = {}) {
  const wanted = normalizeCode(code);
  if (!wanted) throw Object.assign(new Error('Enter a coupon code.'), { status: 400 });
  const row = await findCode(baseStore, wanted);
  if (!row) throw Object.assign(new Error('That coupon code does not exist.'), { status: 400 });

  let result;
  await baseStore.transaction(async (tx) => {
    const fresh = await tx.get(COLLECTION, row.id);
    const quoteResult = calculate(fresh, { amount, planId });
    if (!quoteResult.valid) throw Object.assign(new Error(quoteResult.reason), { status: 400 });
    tx.update(COLLECTION, row.id, {
      usedCount: Math.max(0, asInt(fresh.usedCount, 0)) + 1,
      updatedAt: new Date().toISOString(),
    });
    result = quoteResult;
  });
  return result;
}

async function release(baseStore, couponId) {
  if (!couponId) return;
  try {
    const row = await baseStore.get(COLLECTION, String(couponId));
    if (!row) return;
    await baseStore.update(COLLECTION, row.id, {
      usedCount: Math.max(0, asInt(row.usedCount, 0) - 1),
      updatedAt: new Date().toISOString(),
    });
  } catch {
    /* a failed rollback must never mask the checkout error */
  }
}

module.exports = {
  COLLECTION,
  TYPE_PERCENTAGE,
  TYPE_FLAT,
  normalizeCode,
  normalizeType,
  normalizeInput,
  statusOf,
  view,
  calculate,
  findCode,
  quote,
  consume,
  release,
};
