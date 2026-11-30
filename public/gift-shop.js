/* Little Munchkins gift shop — storefront, gift bag and checkout. */
(() => {
  'use strict';

  const CART_KEY = 'lm_gift_shop_cart_v1';
  const PAGE_SIZE = 24;

  const $ = (selector, root = document) => root.querySelector(selector);
  const money = (value) =>
    new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 0,
    }).format(Number(value) || 0);
  const esc = (value) =>
    String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const state = {
    products: [],
    categories: [],
    category: '',
    q: '',
    sort: 'newest',
    page: 1,
    pages: 1,
    total: 0,
    cart: loadCart(),
    checkout: null,
    coupon: null,
    statusTimer: null,
    statusToken: '',
  };

  /* ------------------------------- elements -------------------------------- */

  const shopView = $('#shop-view');
  const statusView = $('#status-view');
  const grid = $('#product-grid');
  const loading = $('#catalogue-loading');
  const empty = $('#catalogue-empty');
  const resultsLabel = $('#results-label');
  const pager = $('#pager');
  const pagePrev = $('#page-prev');
  const pageNext = $('#page-next');
  const categoryRow = $('#category-row');
  const searchInput = $('#search-input');
  const sortSelect = $('#sort-select');
  const clearFilters = $('#clear-filters');
  const cartButton = $('#cart-button');
  const cartCount = $('#cart-count');
  const cartOverlay = $('#cart-overlay');
  const cartLines = $('#cart-lines');
  const cartSubtotal = $('#cart-subtotal');
  const cartTotal = $('#cart-total');
  const cartShipping = $('#cart-shipping');
  const checkoutButton = $('#cart-checkout');
  const checkoutOverlay = $('#checkout-overlay');
  const checkoutForm = $('#checkout-form');
  const checkoutError = $('#checkout-error');
  const checkoutSubmit = $('#checkout-submit');
  const checkoutTotal = $('#checkout-total');
  const checkoutSubtotal = $('#checkout-subtotal');
  const checkoutDiscountRow = $('#checkout-discount-row');
  const checkoutDiscount = $('#checkout-discount');
  const checkoutCouponCode = $('#checkout-coupon-code');
  const couponInput = $('#checkout-coupon');
  const couponApply = $('#checkout-coupon-apply');
  const couponStatus = $('#checkout-coupon-status');
  const toast = $('#toast');

  /* -------------------------------- storage -------------------------------- */

  function loadCart() {
    try {
      const raw = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
      if (!Array.isArray(raw)) return [];
      return raw
        .map((row) => ({
          productId: String((row && row.productId) || ''),
          qty: Math.max(0, Math.min(20, Number(row && row.qty) || 0)),
        }))
        .filter((row) => row.productId && row.qty > 0);
    } catch (err) {
      return [];
    }
  }

  function saveCart() {
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(state.cart));
    } catch (err) {
      /* Private mode or a full quota: the bag still works for this visit. */
    }
  }

  function productById(id) {
    return state.products.find((row) => row.id === id) || null;
  }

  function cartRows() {
    return state.cart
      .map((line) => ({ line, product: productById(line.productId) }))
      .filter((row) => row.product);
  }

  function cartQuantity() {
    return state.cart.reduce((sum, line) => sum + line.qty, 0);
  }

  function cartSubtotalValue() {
    return cartRows().reduce(
      (sum, row) => sum + (Number(row.product.effectivePrice) || 0) * row.line.qty,
      0
    );
  }

  const normalizeCoupon = (value) =>
    String(value || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 20);

  let couponBusy = false;
  let couponRequest = 0;

  function activeCoupon() {
    if (!state.coupon || !state.coupon.valid) return null;
    return state.coupon;
  }

  function setCouponStatus(message, isError) {
    if (!couponStatus) return;
    couponStatus.textContent = message || '';
    couponStatus.classList.toggle('is-error', Boolean(isError));
  }

  /**
   * Invalidate any coupon preview still in flight. The bag can change while a
   * preview is running, and a late response must not re-apply a discount that
   * was calculated for the previous bag.
   */
  function cancelCouponRequest() {
    couponRequest += 1;
    couponBusy = false;
    if (couponApply) {
      couponApply.disabled = false;
      couponApply.textContent = 'Apply';
    }
  }

  function clearCoupon(message) {
    cancelCouponRequest();
    state.coupon = null;
    setCouponStatus(message || '', false);
    updateCheckoutTotals();
  }

  function updateCheckoutTotals() {
    const subtotal = cartSubtotalValue();
    const coupon = activeCoupon();
    const discount = coupon ? Number(coupon.discount) || 0 : 0;
    if (checkoutSubtotal) checkoutSubtotal.textContent = money(subtotal);
    if (checkoutDiscountRow) checkoutDiscountRow.hidden = !(discount > 0);
    if (checkoutDiscount) checkoutDiscount.textContent = `−${money(discount)}`;
    if (checkoutCouponCode) checkoutCouponCode.textContent = coupon ? `(${coupon.code})` : '';
    if (checkoutTotal) checkoutTotal.textContent = money(Math.max(0, subtotal - discount));
  }

  /* ---------------------------------- api ---------------------------------- */

  async function api(path, options = {}) {
    const response = await fetch(path, {
      headers: {
        accept: 'application/json',
        ...(options.body ? { 'content-type': 'application/json' } : {}),
      },
      ...options,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || 'Something went wrong. Please try again.');
      error.status = response.status;
      throw error;
    }
    return data;
  }

  let searchTimer = null;

  async function loadProducts() {
    loading.hidden = false;
    empty.hidden = true;
    const params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category) params.set('category', state.category);
    if (state.sort) params.set('sort', state.sort);
    params.set('page', String(state.page));
    params.set('limit', String(PAGE_SIZE));
    try {
      const data = await api(`/api/marketplace/products?${params.toString()}`);
      state.products = Array.isArray(data.products) ? data.products : [];
      state.categories = Array.isArray(data.categories) ? data.categories : state.categories;
      const pagination = data.pagination || {};
      state.page = pagination.page || 1;
      state.pages = pagination.pages || 1;
      state.total = pagination.total || state.products.length;
      renderCategories();
      renderProducts();
    } catch (err) {
      grid.innerHTML = '';
      empty.hidden = false;
      empty.textContent = err.message;
      resultsLabel.textContent = 'The collection could not be loaded.';
    } finally {
      loading.hidden = true;
    }
  }

  function renderCategories() {
    if (!state.categories.length) return;
    const chips = [{ id: '', label: 'All gifts' }].concat(state.categories);
    categoryRow.innerHTML = chips
      .map(
        (row) =>
          `<button class="chip" type="button" data-category="${esc(row.id)}" aria-pressed="${
            row.id === state.category ? 'true' : 'false'
          }">${esc(row.label)}</button>`
      )
      .join('');
  }

  function productMedia(product) {
    const src = Array.isArray(product.images) && product.images[0] ? product.images[0] : '';
    if (!src) return '<div class="product-placeholder" aria-hidden="true">🎁</div>';
    return `<img src="${esc(src)}" alt="${esc(product.name)}" loading="lazy" decoding="async" />`;
  }

  function renderProducts() {
    grid.innerHTML = state.products
      .map((product) => {
        const onSale = product.salePrice && product.salePrice < product.price;
        const soldOut = Number(product.stock) < 1;
        return `
          <article class="product-card">
            <div class="product-media">
              ${productMedia(product)}
              ${onSale ? '<span class="sale-flag">Sale</span>' : ''}
            </div>
            <div class="product-body">
              <span class="product-vendor">${esc(product.vendorName || product.categoryLabel)}</span>
              <h3 class="product-name">${esc(product.name)}</h3>
              <p class="product-desc">${esc(product.description)}</p>
              <div class="product-price-row">
                <span class="product-price">${money(product.effectivePrice)}</span>
                ${onSale ? `<span class="product-mrp">${money(product.price)}</span>` : ''}
              </div>
              <span class="product-stock">${
                soldOut ? 'Sold out' : `${product.stock} in stock`
              }${
                product.estimatedDeliveryDays ? ` · ${esc(product.estimatedDeliveryDays)}` : ''
              }</span>
              <button class="btn" type="button" data-add="${esc(product.id)}" ${
                soldOut ? 'disabled' : ''
              }>${soldOut ? 'Sold out' : 'Add to bag'}</button>
            </div>
          </article>`;
      })
      .join('');

    empty.hidden = state.products.length > 0;
    if (!state.products.length) {
      empty.textContent = 'No gifts match that search yet. Try another word or category.';
    }
    resultsLabel.textContent = `${state.total} gift${state.total === 1 ? '' : 's'}${
      state.q ? ` matching “${state.q}”` : ''
    }${state.category ? ' in this category' : ''}`;
    pager.hidden = state.pages <= 1;
    pagePrev.disabled = state.page <= 1;
    pageNext.disabled = state.page >= state.pages;
    clearFilters.hidden = !state.q && !state.category && state.sort === 'newest';
  }


  /* -------------------------------- gift bag -------------------------------- */

  let toastTimer = null;

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 2600);
  }

  function openCart() {
    updateCartUI();
    cartOverlay.hidden = false;
    document.body.style.overflow = 'hidden';
    const close = $('#cart-close');
    if (close) close.focus();
  }

  function closeCart() {
    cartOverlay.hidden = true;
    document.body.style.overflow = '';
  }

  function addToCart(productId, qty = 1) {
    const product = productById(productId);
    if (!product) {
      showToast('That gift is not available right now.');
      return;
    }
    const stock = Number(product.stock) || 0;
    if (stock < 1) {
      showToast('That gift is sold out.');
      return;
    }
    const existing = state.cart.find((line) => line.productId === productId);
    const nextQty = Math.min(stock, 20, (existing ? existing.qty : 0) + qty);
    if (existing) existing.qty = nextQty;
    else state.cart.push({ productId, qty: nextQty });
    saveCart();
    if (state.coupon) clearCoupon('Your bag changed — apply the coupon again.');
    else cancelCouponRequest();
    updateCartUI();
    showToast(`${product.name} added to your bag.`);
  }

  function setQty(productId, qty) {
    const product = productById(productId);
    const line = state.cart.find((row) => row.productId === productId);
    if (!line) return;
    const stock = product ? Number(product.stock) || 0 : 0;
    const nextQty = Math.max(0, Math.min(stock, 20, Number(qty) || 0));
    if (nextQty < 1) state.cart = state.cart.filter((row) => row.productId !== productId);
    else line.qty = nextQty;
    saveCart();
    if (state.coupon) clearCoupon('Your bag changed — apply the coupon again.');
    else cancelCouponRequest();
    updateCartUI();
  }

  function removeFromCart(productId) {
    state.cart = state.cart.filter((line) => line.productId !== productId);
    saveCart();
    if (state.coupon) clearCoupon('Your bag changed — apply the coupon again.');
    else cancelCouponRequest();
    updateCartUI();
  }

  function updateCartUI() {
    const rows = cartRows();
    const count = cartQuantity();
    cartCount.textContent = String(count);
    cartButton.setAttribute('aria-label', `Gift bag, ${count} item${count === 1 ? '' : 's'}`);
    cartSubtotal.textContent = money(cartSubtotalValue());
    cartTotal.textContent = money(cartSubtotalValue());
    cartShipping.textContent = rows.length ? 'Added by each vendor at checkout' : '—';

    if (!rows.length) {
      cartLines.innerHTML = `
        <div class="empty" style="border:0;background:transparent">
          Your bag is empty. Add a gift and it will appear here.
        </div>`;
    } else {
      cartLines.innerHTML = rows
        .map(({ line, product }) => {
          const unit = Number(product.effectivePrice) || 0;
          return `
            <div class="cart-line" data-line="${esc(product.id)}">
              ${productMedia(product)}
              <div>
                <div class="cart-line-name">${esc(product.name)}</div>
                <div class="cart-line-vendor">${esc(product.vendorName)}</div>
                <div class="qty-row">
                  <button class="qty-button" type="button" data-dec="${esc(product.id)}" aria-label="Decrease quantity">−</button>
                  <span class="qty-value">${line.qty}</span>
                  <button class="qty-button" type="button" data-inc="${esc(product.id)}" aria-label="Increase quantity">+</button>
                </div>
              </div>
              <div class="cart-line-right">
                <div class="cart-line-total">${money(unit * line.qty)}</div>
                <button class="link-button" type="button" data-remove="${esc(product.id)}">Remove</button>
              </div>
            </div>`;
        })
        .join('');
    }

    if (checkoutButton) {
      checkoutButton.disabled = !rows.length;
      checkoutButton.textContent = rows.length
        ? `Continue to checkout · ${money(cartSubtotalValue())}`
        : 'Continue to checkout';
    }
  }

  /* ------------------------------- checkout UI ------------------------------ */

  function openCheckout() {
    if (!state.cart.length) {
      showToast('Add a gift to your bag first.');
      return;
    }
    closeCart();
    checkoutError.textContent = '';
    if (couponInput && activeCoupon()) couponInput.value = activeCoupon().code;
    updateCheckoutTotals();
    checkoutOverlay.hidden = false;
    document.body.style.overflow = 'hidden';
    const first = checkoutForm.querySelector('input[name="name"]');
    if (first) first.focus();
  }

  function closeCheckout() {
    cancelCouponRequest();
    checkoutOverlay.hidden = true;
    document.body.style.overflow = '';
  }

  async function applyCoupon() {
    if (!couponInput || couponBusy) return false;
    const code = normalizeCoupon(couponInput.value);
    couponInput.value = code;
    if (!code) {
      clearCoupon('');
      return false;
    }

    couponBusy = true;
    const requestId = ++couponRequest;
    if (couponApply) {
      couponApply.disabled = true;
      couponApply.textContent = 'Checking…';
    }
    setCouponStatus('');

    try {
      const data = await api('/api/marketplace/coupon-preview', {
        method: 'POST',
        body: JSON.stringify({
          items: state.cart.map((line) => ({ productId: line.productId, qty: line.qty })),
          code,
        }),
      });
      if (requestId !== couponRequest) return false;
      if (!data || data.valid !== true) {
        state.coupon = null;
        setCouponStatus((data && data.reason) || 'That coupon cannot be used on this bag.', true);
        updateCheckoutTotals();
        return false;
      }
      state.coupon = {
        code: String(data.code || code),
        valid: true,
        discount: Number(data.discount) || 0,
      };
      couponInput.value = state.coupon.code;
      setCouponStatus(
        `${state.coupon.code} applied — you save ${money(state.coupon.discount)}.`,
        false
      );
      updateCheckoutTotals();
      return true;
    } catch (err) {
      if (requestId !== couponRequest) return false;
      state.coupon = null;
      setCouponStatus(err && err.message ? err.message : 'That coupon could not be checked.', true);
      updateCheckoutTotals();
      return false;
    } finally {
      if (requestId === couponRequest) {
        couponBusy = false;
        if (couponApply) {
          couponApply.disabled = false;
          couponApply.textContent = 'Apply';
        }
      }
    }
  }

  function checkoutPayload() {
    const form = new FormData(checkoutForm);
    const text = (name) => String(form.get(name) || '').trim();
    const coupon = activeCoupon();
    return {
      items: state.cart.map((line) => ({ productId: line.productId, qty: line.qty })),
      buyer: { name: text('name'), email: text('email'), phone: text('phone') },
      shippingAddress: {
        name: text('name'),
        phone: text('phone'),
        line1: text('line1'),
        line2: text('line2'),
        city: text('city'),
        state: text('state'),
        pincode: text('pincode'),
      },
      giftNote: text('giftNote'),
      couponCode: coupon ? coupon.code : undefined,
    };
  }

  async function submitCheckout(event) {
    event.preventDefault();
    checkoutError.textContent = '';
    if (!checkoutForm.checkValidity()) {
      checkoutForm.reportValidity();
      return;
    }

    const typedCoupon = normalizeCoupon(couponInput ? couponInput.value : '');
    if (typedCoupon && (!activeCoupon() || activeCoupon().code !== typedCoupon)) {
      const applied = await applyCoupon();
      if (!applied) return;
    }

    checkoutSubmit.disabled = true;
    checkoutSubmit.textContent = 'Starting secure payment…';
    try {
      const data = await api('/api/marketplace/checkout', {
        method: 'POST',
        body: JSON.stringify(checkoutPayload()),
      });
      const checkout = data.checkout || {};
      state.checkout = checkout;
      state.cart = [];
      state.coupon = null;
      if (couponInput) couponInput.value = '';
      saveCart();
      updateCartUI();
      updateCheckoutTotals();
      setCouponStatus('');

      if (checkout.mock && checkout.returnToken) {
        redirectToStatus(checkout.id, checkout.returnToken);
        return;
      }
      if (checkout.checkoutUrl) {
        window.location.assign(checkout.checkoutUrl);
        return;
      }
      if (checkout.paymentSessionId) {
        await startCashfree(checkout.paymentSessionId, checkout.environment);
        return;
      }
      throw new Error('The payment provider did not return a checkout session.');
    } catch (err) {
      checkoutError.textContent = err.message;
      checkoutSubmit.disabled = false;
      checkoutSubmit.textContent = 'Pay securely';
    }
  }

  function redirectToStatus(checkoutId, token) {
    const url = new URL('/gift-shop/', window.location.origin);
    url.searchParams.set('checkout', checkoutId);
    url.searchParams.set('token', token);
    window.location.assign(url.toString());
  }

  async function startCashfree(paymentSessionId, environment) {
    if (typeof window.Cashfree !== 'function') {
      await loadScript('https://sdk.cashfree.com/js/v3/cashfree.js');
    }
    if (typeof window.Cashfree !== 'function') {
      throw new Error('The payment window could not be loaded. Please try again.');
    }
    const mode =
      String(environment || 'sandbox').toLowerCase() === 'production' ? 'production' : 'sandbox';
    const cashfree = window.Cashfree({ mode });
    document.body.style.overflow = '';
    await cashfree.checkout({ paymentSessionId, redirectTarget: '_self' });
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () =>
        reject(new Error('The payment window could not be loaded. Please try again.'));
      document.head.append(script);
    });
  }

  /* ------------------------------ status panel ------------------------------ */

  function statusTitle(status) {
    if (status === 'paid') return 'Payment confirmed — thank you!';
    if (status === 'failed') return 'That payment did not go through.';
    if (status === 'cancelled' || status === 'expired') return 'This checkout is no longer active.';
    return 'Confirming your payment…';
  }

  function statusMessage(status, checkout) {
    if (status === 'paid') {
      return 'Your orders are with the vendors. We have emailed a confirmation with the order details.';
    }
    if (status === 'failed') {
      return 'No money has been taken. You can return to the gift shop and try again with another method.';
    }
    if (status === 'cancelled' || status === 'expired') {
      return 'The payment window closed before the payment completed. Your bag is saved on this device.';
    }
    if (checkout && checkout.mock) {
      return 'This is a mock checkout, so no real payment was taken. Confirm it to complete the orders.';
    }
    return 'Please keep this page open. This usually takes a few seconds.';
  }

  function renderStatus(checkout) {
    const status = checkout.status || 'pending_payment';
    const icon = $('#status-icon');
    const title = $('#status-title');
    const message = $('#status-message');
    const spinner = $('#status-spinner');
    const orders = $('#status-orders');
    const actions = $('#status-actions');
    const paid = status === 'paid';

    icon.textContent = paid ? '🎉' : status === 'failed' ? '⚠️' : status === 'pending_payment' ? '💳' : '⌛';
    title.textContent = statusTitle(status);
    message.textContent = statusMessage(status, checkout);
    spinner.hidden = paid || status === 'failed' || status === 'cancelled' || status === 'expired';
    orders.innerHTML = (checkout.orders || [])
      .map(
        (order) => `
          <div class="status-order">
            <div class="status-order-head">
              <span>${esc(order.orderNumber || order.id)}</span>
              <span>${money(order.total)}</span>
            </div>
            <small>${esc(order.vendorName)} · ${esc(String(order.status || '').replace(/_/g, ' '))}</small>
          </div>`
      )
      .join('');

    const buttons = [];
    if (paid) {
      buttons.push('<button class="btn" type="button" data-status-shop>Keep shopping</button>');
    } else if (status === 'pending_payment' && checkout.mock) {
      buttons.push('<button class="btn" type="button" data-status-mock>Complete mock payment</button>');
    } else if (status === 'pending_payment') {
      buttons.push('<button class="btn btn-soft" type="button" data-status-refresh>Check again</button>');
    } else {
      buttons.push('<button class="btn" type="button" data-status-shop>Back to the gift shop</button>');
    }
    actions.innerHTML = buttons.join('');
  }

  async function refreshStatus({ quiet = false } = {}) {
    if (!state.checkout || !state.checkout.id) return;
    if (!quiet) $('#status-message').textContent = 'Checking the payment status…';
    try {
      const data = await api(
        `/api/marketplace/checkout/${encodeURIComponent(state.checkout.id)}?token=${encodeURIComponent(
          state.statusToken
        )}`
      );
      state.checkout = data.checkout || state.checkout;
      renderStatus(state.checkout);
      if (state.checkout.status === 'paid') stopStatusPolling();
    } catch (err) {
      $('#status-icon').textContent = '⚠️';
      $('#status-title').textContent = 'We could not confirm this order.';
      $('#status-message').textContent = err.message;
      $('#status-spinner').hidden = true;
      $('#status-actions').innerHTML =
        '<a class="btn" href="/gift-shop">Back to the gift shop</a>';
      stopStatusPolling();
    }
  }

  function stopStatusPolling() {
    if (state.statusTimer) clearInterval(state.statusTimer);
    state.statusTimer = null;
  }

  function startStatusPolling() {
    stopStatusPolling();
    state.statusTimer = setInterval(() => refreshStatus({ quiet: true }), 5000);
  }

  async function showStatus(checkoutId, token) {
    state.statusToken = token;
    state.checkout = { id: checkoutId, status: 'pending_payment', orders: [] };
    shopView.hidden = true;
    statusView.hidden = false;
    renderStatus(state.checkout);
    await refreshStatus();
    if (state.checkout && state.checkout.status === 'pending_payment') startStatusPolling();
  }

  async function completeMockPayment() {
    if (!state.checkout || !state.checkout.id) return;
    const button = $('[data-status-mock]');
    if (button) {
      button.disabled = true;
      button.textContent = 'Confirming…';
    }
    try {
      const data = await api(
        `/api/marketplace/checkout/${encodeURIComponent(state.checkout.id)}/mock-pay?token=${encodeURIComponent(
          state.statusToken
        )}`,
        { method: 'POST', body: '{}' }
      );
      state.checkout = data.checkout || state.checkout;
      renderStatus(state.checkout);
      stopStatusPolling();
    } catch (err) {
      showToast(err.message);
      if (button) {
        button.disabled = false;
        button.textContent = 'Complete mock payment';
      }
    }
  }

  function backToShop() {
    stopStatusPolling();
    const url = new URL(window.location.href);
    url.searchParams.delete('checkout');
    url.searchParams.delete('token');
    window.history.replaceState({}, '', url.toString());
    statusView.hidden = true;
    shopView.hidden = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }


  /* --------------------------------- wiring -------------------------------- */

  function bindEvents() {
    grid.addEventListener('click', (event) => {
      const button = event.target.closest('[data-add]');
      if (button) addToCart(button.getAttribute('data-add'));
    });

    categoryRow.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-category]');
      if (!chip) return;
      state.category = chip.getAttribute('data-category') || '';
      state.page = 1;
      loadProducts();
    });

    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.q = searchInput.value.trim();
        state.page = 1;
        loadProducts();
      }, 280);
    });

    sortSelect.addEventListener('change', () => {
      state.sort = sortSelect.value;
      state.page = 1;
      loadProducts();
    });

    clearFilters.addEventListener('click', () => {
      state.q = '';
      state.category = '';
      state.sort = 'newest';
      state.page = 1;
      searchInput.value = '';
      sortSelect.value = 'newest';
      loadProducts();
    });

    pagePrev.addEventListener('click', () => {
      if (state.page > 1) {
        state.page -= 1;
        loadProducts().then(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
      }
    });

    pageNext.addEventListener('click', () => {
      if (state.page < state.pages) {
        state.page += 1;
        loadProducts().then(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
      }
    });

    cartButton.addEventListener('click', openCart);
    $('#cart-close').addEventListener('click', closeCart);
    cartOverlay.addEventListener('click', (event) => {
      if (event.target === cartOverlay) closeCart();
    });

    cartLines.addEventListener('click', (event) => {
      const decrease = event.target.closest('[data-dec]');
      const increase = event.target.closest('[data-inc]');
      const remove = event.target.closest('[data-remove]');
      if (decrease) {
        const id = decrease.getAttribute('data-dec');
        const line = state.cart.find((row) => row.productId === id);
        if (line) setQty(id, line.qty - 1);
      } else if (increase) {
        const id = increase.getAttribute('data-inc');
        const line = state.cart.find((row) => row.productId === id);
        if (line) setQty(id, line.qty + 1);
      } else if (remove) {
        removeFromCart(remove.getAttribute('data-remove'));
      }
    });

    checkoutButton.addEventListener('click', openCheckout);
    $('#checkout-close').addEventListener('click', closeCheckout);
    $('#checkout-back').addEventListener('click', (event) => {
      event.preventDefault();
      closeCheckout();
    });
    checkoutOverlay.addEventListener('click', (event) => {
      if (event.target === checkoutOverlay) closeCheckout();
    });
    if (couponApply) couponApply.addEventListener('click', applyCoupon);
    if (couponInput) {
      couponInput.addEventListener('input', () => {
        cancelCouponRequest();
        const code = normalizeCoupon(couponInput.value);
        couponInput.value = code;
        if (state.coupon && code !== state.coupon.code) {
          state.coupon = null;
          setCouponStatus('');
          updateCheckoutTotals();
        }
      });
      couponInput.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        applyCoupon();
      });
    }
    checkoutForm.addEventListener('submit', submitCheckout);

    $('#status-actions').addEventListener('click', (event) => {
      if (event.target.closest('[data-status-shop]')) {
        backToShop();
      } else if (event.target.closest('[data-status-mock]')) {
        completeMockPayment();
      } else if (event.target.closest('[data-status-refresh]')) {
        refreshStatus();
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (!checkoutOverlay.hidden) closeCheckout();
      else if (!cartOverlay.hidden) closeCart();
    });
  }

  async function init() {
    const year = $('#year');
    if (year) year.textContent = String(new Date().getFullYear());
    updateCartUI();
    bindEvents();

    const params = new URLSearchParams(window.location.search);
    const checkoutId = params.get('checkout');
    const token = params.get('token');
    await loadProducts();
    if (checkoutId && token) showStatus(checkoutId, token);
  }

  init();
})();
