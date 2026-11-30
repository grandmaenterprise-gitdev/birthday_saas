'use strict';

const crypto = require('crypto');
const { PaymentProvider } = require('./PaymentProvider');

const API_VERSION = '2023-08-01';
const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

const clean = (value) => String(value === undefined || value === null ? '' : value).trim();

function headerValue(headers, name) {
  if (!headers) return '';
  const wanted = name.toLowerCase();
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === wanted);
  return key ? clean(headers[key]) : '';
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function parseEvent(payload) {
  const body = payload && typeof payload === 'object' ? payload : {};
  const data = body.data && typeof body.data === 'object' ? body.data : {};
  const order = data.order && typeof data.order === 'object' ? data.order : {};
  const payment = data.payment && typeof data.payment === 'object' ? data.payment : {};
  const status = clean(order.order_status || payment.payment_status).toUpperCase();
  const amount = Number(order.order_amount !== undefined ? order.order_amount : payment.payment_amount);
  return {
    type: clean(body.type || body.event_type),
    status,
    orderId: clean(order.order_id || payment.order_id),
    amount: Number.isFinite(amount) ? amount : undefined,
    currency: clean(order.order_currency || payment.payment_currency) || 'INR',
    raw: body,
  };
}

function providerError(message, status = 502) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function loadSdk() {
  try {
    // The SDK is optional at boot: local JSON/mock installs still work even if a
    // trimmed production image omits optional dependencies.
    const mod = require('cashfree-pg');
    return mod && mod.Cashfree ? mod : null;
  } catch {
    return null;
  }
}

function sdkMessage(err) {
  const data = err && err.response && err.response.data;
  return clean(
    (data && (data.message || data.error_description || data.code)) ||
      (err && err.message) ||
      'Cashfree request failed'
  ).slice(0, 300);
}

/**
 * Cashfree Payment Gateway (Orders API v2023-08-01).
 *
 * Real mode uses the official `cashfree-pg` SDK. A small REST fallback keeps the
 * service alive if an older deployment image has not installed the SDK yet.
 *
 *   CASHFREE_ENV=sandbox|production
 *   CASHFREE_CLIENT_ID=...
 *   CASHFREE_CLIENT_SECRET=...
 *   CASHFREE_WEBHOOK_SECRET=...
 *
 * `CASHFREE_MOCK=true` (never in production) answers with a fake session so the
 * full checkout + webhook + provisioning flow can be exercised before KYC.
 */
class CashfreeProvider extends PaymentProvider {
  constructor(config = {}) {
    super('cashfree');
    this.clientId = clean(config.clientId !== undefined ? config.clientId : process.env.CASHFREE_CLIENT_ID);
    this.clientSecret = clean(
      config.clientSecret !== undefined ? config.clientSecret : process.env.CASHFREE_CLIENT_SECRET
    );
    this.webhookSecret = clean(
      config.webhookSecret !== undefined ? config.webhookSecret : process.env.CASHFREE_WEBHOOK_SECRET
    );
    this.env = clean(config.env || process.env.CASHFREE_ENV).toLowerCase() === 'production' ? 'production' : 'sandbox';
    this.apiVersion = clean(config.apiVersion || process.env.CASHFREE_API_VERSION) || API_VERSION;
    this.apiBase = this.env === 'production' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg';
    this.mockRequested =
      config.mock === true || String(process.env.CASHFREE_MOCK || '').toLowerCase() === 'true';
    this.mock = this.mockRequested && process.env.NODE_ENV !== 'production' && this.env !== 'production';
    this.sdkModule = loadSdk();
    this.sdk = null;
    if (this.sdkModule && this.configured) {
      try {
        this.sdk = new this.sdkModule.Cashfree(
          this.env === 'production' ? this.sdkModule.CFEnvironment.PRODUCTION : this.sdkModule.CFEnvironment.SANDBOX,
          this.clientId,
          this.clientSecret
        );
      } catch (err) {
        console.warn(`[cashfree] SDK initialisation failed, using REST: ${err.message}`);
      }
    }
  }

  get configured() {
    return Boolean(this.clientId && this.clientSecret);
  }

  get usingMock() {
    return this.mock;
  }

  getProviderName() {
    return 'cashfree';
  }

  assertReady() {
    if (this.configured || this.usingMock) return;
    throw providerError(
      'Cashfree is not configured. Set CASHFREE_CLIENT_ID and CASHFREE_CLIENT_SECRET (or CASHFREE_MOCK=true locally).',
      503
    );
  }

  headers() {
    return {
      accept: 'application/json',
      'content-type': 'application/json',
      'x-client-id': this.clientId,
      'x-client-secret': this.clientSecret,
      'x-api-version': this.apiVersion,
    };
  }

  async createOrder({ orderId, amount, currency = 'INR', customer = {}, notes = {}, returnUrl, notifyUrl } = {}) {
    this.assertReady();
    if (this.usingMock) {
      return {
        orderId,
        paymentSessionId: `mock_session_${orderId}`,
        checkoutUrl: '',
        environment: this.env,
        amount: Number(amount) || 0,
        currency,
        mock: true,
      };
    }

    const digits = clean(customer.phone).replace(/\D/g, '');
    const body = {
      order_id: orderId,
      order_amount: Number(amount),
      order_currency: currency || 'INR',
      customer_details: {
        customer_id: clean(customer.id) || orderId,
        customer_name: clean(customer.name).slice(0, 100),
        customer_phone: digits.slice(-10),
        ...(clean(customer.email) ? { customer_email: clean(customer.email).slice(0, 200) } : {}),
      },
      order_note: clean(notes.description || notes.planName || notes.planId).slice(0, 200),
      order_tags: Object.fromEntries(
        Object.entries(notes)
          .filter(([, value]) => value !== undefined && value !== null && String(value).trim())
          .map(([key, value]) => [clean(key).slice(0, 40), clean(value).slice(0, 120)])
      ),
      order_meta: {
        ...(returnUrl ? { return_url: returnUrl } : {}),
        ...(notifyUrl ? { notify_url: notifyUrl } : {}),
      },
    };

    let payload;
    if (this.sdk) {
      try {
        const response = await this.sdk.PGCreateOrder(body, undefined, undefined, { timeout: 20000 });
        payload = response && response.data ? response.data : {};
      } catch (err) {
        throw providerError(`Cashfree refused the order: ${sdkMessage(err)}`, 502);
      }
    } else {
      payload = await this.createOrderRest(body);
    }

    if (!payload || !payload.payment_session_id) {
      throw providerError('Cashfree accepted the order but returned no payment session.', 502);
    }

    return {
      orderId: clean(payload.order_id) || orderId,
      paymentSessionId: clean(payload.payment_session_id),
      checkoutUrl: '',
      environment: this.env,
      amount: Number(payload.order_amount) || Number(amount) || 0,
      currency: clean(payload.order_currency) || currency,
      mock: false,
    };
  }

  async createOrderRest(body) {
    let response;
    try {
      response = await fetch(`${this.apiBase}/orders`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
    } catch (err) {
      throw providerError(`Could not reach Cashfree (${err.message})`, 502);
    }

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const reason = payload && (payload.message || payload.error_description || payload.code);
      throw providerError(`Cashfree refused the order: ${reason || `HTTP ${response.status}`}`, 502);
    }
    return payload;
  }

  /**
   * Cashfree signs `timestamp + rawBody` with HMAC-SHA256 and base64-encodes
   * the result. The body must be the exact bytes received, which is why
   * server.js keeps `req.rawBody` for this route.
   *
   * Real Cashfree accounts sign with the client secret; CASHFREE_WEBHOOK_SECRET
   * is supported when a merchant configures a separate webhook secret. With no
   * separate secret the official SDK performs the check.
   */
  async verifyWebhook({ rawBody, body, headers } = {}) {
    const payload = body && typeof body === 'object' ? body : JSON.parse(String(rawBody || '{}'));
    if (this.usingMock) return parseEvent(payload);

    const signature = headerValue(headers, 'x-webhook-signature');
    const timestamp = headerValue(headers, 'x-webhook-timestamp');
    if (!signature || !timestamp) throw providerError('Cashfree webhook signature is missing.', 401);

    const seconds = Number(timestamp);
    if (Number.isFinite(seconds)) {
      const normalized = seconds > 1e12 ? Math.floor(seconds / 1000) : seconds;
      if (Math.abs(Math.floor(Date.now() / 1000) - normalized) > WEBHOOK_TOLERANCE_SECONDS) {
        throw providerError('Cashfree webhook timestamp is too old.', 401);
      }
    }

    const raw = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''));
    if (this.webhookSecret) {
      const expected = crypto
        .createHmac('sha256', this.webhookSecret)
        .update(Buffer.concat([Buffer.from(timestamp), raw]))
        .digest('base64');
      if (!safeEqual(signature, expected)) throw providerError('Cashfree webhook signature is invalid.', 401);
    } else if (this.sdk) {
      try {
        this.sdk.PGVerifyWebhookSignature(signature, raw.toString('utf8'), timestamp);
      } catch {
        throw providerError('Cashfree webhook signature is invalid.', 401);
      }
    } else {
      throw providerError('CASHFREE_WEBHOOK_SECRET is not set - refusing the webhook.', 503);
    }

    return parseEvent(payload);
  }

  async fetchOrder(orderId) {
    this.assertReady();
    if (!this.configured) {
      throw providerError('Cashfree is running in mock mode - there is no order to fetch.', 503);
    }

    let payload;
    if (this.sdk) {
      try {
        const response = await this.sdk.PGFetchOrder(orderId, undefined, undefined, { timeout: 15000 });
        payload = response && response.data ? response.data : {};
      } catch (err) {
        throw providerError(`Cashfree could not show that order: ${sdkMessage(err)}`, 502);
      }
    } else {
      let response;
      try {
        response = await fetch(`${this.apiBase}/orders/${encodeURIComponent(orderId)}`, {
          method: 'GET',
          headers: this.headers(),
          signal: AbortSignal.timeout(15000),
        });
      } catch (err) {
        throw providerError(`Could not reach Cashfree (${err.message})`, 502);
      }
      payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const reason = payload && (payload.message || payload.code);
        throw providerError(`Cashfree could not show that order: ${reason || `HTTP ${response.status}`}`, 502);
      }
    }

    return {
      orderId: clean(payload.order_id) || orderId,
      status: clean(payload.order_status).toUpperCase(),
      amount: Number(payload.order_amount) || 0,
      currency: clean(payload.order_currency) || 'INR',
      raw: payload,
    };
  }

  /**
   * Full or partial refund. Used by the Super Admin subscription screen before
   * the commission ledger is reversed. Mock mode answers with a synthetic id so
   * the local flow can be exercised without moving money.
   */
  async refundOrder({ orderId, refundId, amount, note } = {}) {
    this.assertReady();
    const id = clean(refundId) || `rf_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const refundAmount = Number(amount);
    if (!orderId) throw providerError('A Cashfree order id is required for a refund.', 400);
    if (!Number.isFinite(refundAmount) || refundAmount <= 0) {
      throw providerError('A positive refund amount is required.', 400);
    }
    if (this.usingMock) {
      return {
        refundId: id,
        orderId,
        amount: refundAmount,
        status: 'MOCK_PROCESSED',
        mock: true,
        raw: { refund_id: id, refund_amount: refundAmount, refund_status: 'MOCK_PROCESSED' },
      };
    }

    let response;
    try {
      response = await fetch(`${this.apiBase}/orders/${encodeURIComponent(orderId)}/refunds`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          refund_id: id,
          refund_amount: refundAmount,
          refund_note: clean(note || 'Refund requested by platform admin').slice(0, 200),
        }),
        signal: AbortSignal.timeout(20000),
      });
    } catch (err) {
      throw providerError(`Could not reach Cashfree for the refund (${err.message})`, 502);
    }

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw providerError(
        `Cashfree rejected the refund: ${clean(payload.message || payload.code) || `HTTP ${response.status}`}`,
        502
      );
    }
    return {
      refundId: clean(payload.refund_id || payload.cf_refund_id) || id,
      orderId,
      amount: Number(payload.refund_amount) || refundAmount,
      status: clean(payload.refund_status) || 'PENDING',
      raw: payload,
    };
  }
}

/** One place to swap in another gateway later. */
function getPaymentProvider(config = {}) {
  return new CashfreeProvider(config);
}

module.exports = { CashfreeProvider, getPaymentProvider, parseEvent };
