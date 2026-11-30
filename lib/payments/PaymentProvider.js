'use strict';

/**
 * The payment gateway contract. Cashfree is the first implementation; adding
 * Razorpay/Stripe later means one new file and one line in `getProvider()`.
 *
 * Every provider must:
 *   - create an order and return a `paymentSessionId` the browser can open
 *   - verify a webhook signature against the *raw* request body
 *   - fetch the order from the gateway so a webhook can never be trusted on
 *     its own (the signature proves the sender, not the amount)
 */
class PaymentProvider {
  constructor(name) {
    if (!name) throw new Error('PaymentProvider needs a name');
    this.name = name;
  }

  /** True when real API keys are present. */
  get configured() {
    return false;
  }

  /**
   * @param {{ orderId: string, amount: number, currency: string,
   *           customer: { id: string, name: string, email: string, phone: string },
   *           notes?: Record<string, string>, returnUrl?: string,
   *           notifyUrl?: string }} _input
   * @returns {Promise<{ orderId: string, paymentSessionId: string, checkoutUrl?: string,
   *                     environment?: string, mock?: boolean }>}
   */
  async createOrder(_input) {
    throw new Error(`${this.name}: createOrder() is not implemented`);
  }

  /**
   * @param {{ rawBody: Buffer|string, body: any, headers: Record<string, any> }} _input
   * @returns {Promise<{ type: string, status: string, orderId: string, amount?: number, currency?: string, raw?: any }>}
   */
  async verifyWebhook(_input) {
    throw new Error(`${this.name}: verifyWebhook() is not implemented`);
  }

  /**
   * Server-to-server lookup, used after a webhook.
   * @param {string} _orderId
   * @returns {Promise<{ orderId: string, status: string, amount: number, currency: string, raw?: any }>}
   */
  async fetchOrder(_orderId) {
    throw new Error(`${this.name}: fetchOrder() is not implemented`);
  }
}

module.exports = { PaymentProvider };
