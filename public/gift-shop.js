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
    vendor: '',
    site: '',
    productId: '',
    purpose: 'gift',
    state: '',
    pincode: '',
    deliveryType: 'invitee',
    cart: loadCart(),
    productCache: {},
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
  const modeNote = $('#shop-mode-note');
  const regionState = $('#region-state');
  const regionPincode = $('#region-pincode');
  const regionClear = $('#region-clear');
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
  const deliveryTypeSelect = $('#checkout-delivery-type');
  const deliveryHint = $('#checkout-delivery-hint');
  const addressLabel = $('#checkout-address-label');
  const shippingRow = $('#checkout-shipping-row');
  const shippingValue = $('#checkout-shipping');
  const shippingProvider = $('#checkout-shipping-provider');
  const shippingNote = $('#checkout-shipping-note');
  const toast = $('#toast');

  /* -------------------------------- storage -------------------------------- */

  function loadCart() {
    try {
      const raw = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
      if (!Array.isArray(raw)) return [];
      return raw
        .map((row) => ({
          productId: String((row && row.productId) || ''),
          qty: Math.max(0, Math.min(500, Number(row && row.qty) || 0)),
          purpose: row && row.purpose === 'return-gift' ? 'return-gift' : 'gift',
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

  function rememberProducts(rows) {
    (Array.isArray(rows) ? rows : []).forEach((row) => {
      if (row && row.id) state.productCache[row.id] = row;
    });
  }

  function productById(id) {
    // The current page only holds one result page (and switching to return-gift
    // mode changes the query). The cache keeps every product already added to
    // the bag visible and priceable until checkout re-validates it.
    return state.products.find((row) => row.id === id) || state.productCache[id] || null;
  }

  const lineKey = (line) => `${line.productId}|${line.purpose || 'gift'}`;

  function lineFromKey(key) {
    const [productId, purpose] = String(key || '').split('|');
    if (!productId) return null;
    return state.cart.find(
      (line) => line.productId === productId && (line.purpose || 'gift') === (purpose || 'gift')
    ) || null;
  }

  function syncShopUrl() {
    try {
      const url = new URL(window.location.href);
      const setOrDelete = (key, value) => {
        if (value) url.searchParams.set(key, value);
        else url.searchParams.delete(key);
      };
      setOrDelete('site', state.site);
      setOrDelete('vendor', state.vendor);
      setOrDelete('product', state.productId);
      setOrDelete('purpose', state.purpose === 'return-gift' ? 'return-gift' : '');
      setOrDelete('state', state.state);
      setOrDelete('pincode', state.pincode);
      window.history.replaceState({}, '', url.toString());
    } catch (err) {
      /* The shop still works when history is unavailable. */
    }
  }

  function linePricing(product, line) {
    const qty = Math.max(1, Number(line.qty) || 1);
    const regular = Number(product.effectivePrice) || 0;
    const rg = product.returnGift && typeof product.returnGift === 'object' ? product.returnGift : {};
    if (line.purpose !== 'return-gift' || !rg.enabled) {
      return { unitPrice: regular, lineTotal: regular * qty, bundleQty: 0, bundlePrice: null };
    }
    const unitPrice = Number(rg.unitPrice) > 0 ? Number(rg.unitPrice) : regular;
    const bundleQty = Number(rg.bundleQty) > 1 ? Number(rg.bundleQty) : 0;
    const bundlePrice = bundleQty && Number(rg.bundlePrice) > 0 ? Number(rg.bundlePrice) : 0;
    if (bundleQty && bundlePrice) {
      const bundles = Math.floor(qty / bundleQty);
      const remainder = qty % bundleQty;
      return {
        unitPrice,
        lineTotal: bundles * bundlePrice + remainder * unitPrice,
        bundleQty,
        bundlePrice,
      };
    }
    return { unitPrice, lineTotal: unitPrice * qty, bundleQty: 0, bundlePrice: null };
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
    return cartRows().reduce((sum, row) => sum + linePricing(row.product, row.line).lineTotal, 0);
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

  function checkoutWeightGrams() {
    return state.cart.reduce((sum, line) => {
      const product = productById(line.productId);
      return sum + Math.max(1, Number(product && product.weightGrams) || 500) * line.qty;
    }, 0);
  }

  let shippingRequest = 0;
  let shippingTimer = null;

  function scheduleShippingQuote() {
    if (!shippingRow || checkoutOverlay.hidden) return;
    clearTimeout(shippingTimer);
    const pincode = String((checkoutForm.querySelector('[name="pincode"]') || {}).value || '').replace(/\D/g, '');
    if (pincode.length !== 6) {
      shippingRow.hidden = true;
      if (shippingNote) shippingNote.textContent = 'Enter a 6-digit PIN code to see the shipping estimate.';
      return;
    }
    shippingTimer = setTimeout(async () => {
      const requestId = (shippingRequest += 1);
      const params = new URLSearchParams({
        subtotal: String(Math.max(0, cartSubtotalValue() - (activeCoupon()?.discount || 0))),
        pincode,
        weightGrams: String(checkoutWeightGrams()),
        deliveryType: state.deliveryType,
        country: 'IN',
      });
      try {
        const data = await api(`/api/marketplace/shipping/quote?${params.toString()}`);
        if (requestId !== shippingRequest) return;
        const quote = data.quote || {};
        shippingRow.hidden = false;
        shippingValue.textContent = quote.freeShipping ? 'Free' : money(quote.fee);
        shippingProvider.textContent = quote.providerName ? `· ${quote.providerName}` : '';
        shippingNote.textContent = quote.reason
          ? quote.reason
          : quote.eta
            ? `Estimated delivery: ${quote.eta}. Shipping is added once per vendor at payment.`
            : 'Shipping is added once per vendor at payment.';
      } catch (err) {
        if (requestId !== shippingRequest) return;
        shippingRow.hidden = true;
        shippingNote.textContent = 'The shipping estimate is unavailable right now. The payment page will show the final amount.';
      }
    }, 300);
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
    scheduleShippingQuote();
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
    if (state.vendor) params.set('vendorId', state.vendor);
    if (state.productId) params.set('product', state.productId);
    if (state.purpose === 'return-gift') params.set('purpose', 'return-gift');
    if (state.state) params.set('state', state.state);
    if (state.pincode) params.set('pincode', state.pincode);
    if (state.sort) params.set('sort', state.sort);
    params.set('page', String(state.page));
    params.set('limit', String(PAGE_SIZE));
    try {
      const data = await api(`/api/marketplace/products?${params.toString()}`);
      state.products = Array.isArray(data.products) ? data.products : [];
      rememberProducts(state.products);
      state.categories = Array.isArray(data.categories) ? data.categories : state.categories;
      if (data.states && regionState && regionState.options.length <= 1) {
        regionState.innerHTML = `<option value="">All states</option>${data.states
          .map((name) => `<option value="${esc(name)}">${esc(name)}</option>`)
          .join('')}`;
        regionState.value = state.state;
      }
      const pagination = data.pagination || {};
      state.page = pagination.page || 1;
      state.pages = pagination.pages || 1;
      state.total = pagination.total || state.products.length;
      renderCategories();
      renderProducts();
      updateCartUI();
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
    const returnMode = state.purpose === 'return-gift';
    document.querySelectorAll('[data-purpose]').forEach((button) => {
      button.setAttribute('aria-selected', button.dataset.purpose === state.purpose ? 'true' : 'false');
    });
    if (modeNote) {
      modeNote.textContent = returnMode
        ? 'Return-gift mode: order the minimum quantity shown, with bundle pricing when the vendor offers it. Perfect for school packs and party giveaways.'
        : state.deliveryType === 'host'
          ? 'Gift mode: one thoughtful present. Switch to Return gifts for bulk party giveaways.'
          : 'Gift mode: one thoughtful present for the birthday child.';
    }

    grid.innerHTML = state.products
      .map((product) => {
        const onSale = product.salePrice && product.salePrice < product.price;
        const soldOut = Number(product.stock) < 1;
        const rg = product.returnGift && typeof product.returnGift === 'object' ? product.returnGift : {};
        const isReturn = returnMode && rg.enabled;
        const minQty = Math.max(1, Number(rg.minQty) || 1);
        const returnUnit = Number(rg.unitPrice) > 0 ? Number(rg.unitPrice) : Number(product.effectivePrice) || 0;
        const bundle =
          Number(rg.bundleQty) > 1 && Number(rg.bundlePrice) > 0
            ? `${rg.bundleQty} for ${money(rg.bundlePrice)}`
            : '';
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
                <span class="product-price">${money(isReturn ? returnUnit : product.effectivePrice)}</span>
                ${onSale ? `<span class="product-mrp">${money(product.price)}</span>` : ''}
                ${isReturn ? '<span class="product-stock">/ piece</span>' : ''}
              </div>
              ${
                isReturn
                  ? `<span class="return-gift-price">Minimum ${minQty} pieces${bundle ? ` · ${bundle}` : ''}</span>`
                  : state.deliveryType === 'host' && product.returnGiftEligible
                    ? '<span class="return-gift-flag">Return-gift pricing available</span>'
                    : ''
              }
              <span class="product-availability">${esc(product.availabilityLabel || 'All India')}</span>
              <span class="product-stock">${
                soldOut ? 'Sold out' : `${product.stock} in stock`
              }${product.estimatedDeliveryDays ? ` · ${esc(product.estimatedDeliveryDays)}` : ''}</span>
              <button class="btn" type="button" data-add="${esc(product.id)}" ${
                soldOut ? 'disabled' : ''
              }>${soldOut ? 'Sold out' : isReturn ? 'Add return gifts' : 'Add to bag'}</button>
            </div>
          </article>`;
      })
      .join('');

    empty.hidden = state.products.length > 0;
    if (!state.products.length) {
      empty.textContent = returnMode
        ? 'No return-gift bundles deliver here yet. Try another state or PIN, or switch back to Gifts.'
        : 'No gifts match that search yet. Try another word, category or delivery PIN.';
    }
    resultsLabel.textContent = `${state.total} ${returnMode ? 'return-gift ' : ''}gift${
      state.total === 1 ? '' : 's'
    }${state.q ? ` matching “${state.q}”` : ''}${state.category ? ' in this category' : ''}${
      state.vendor ? ' from this vendor' : ''
    }${state.pincode ? ` · deliverable to ${state.pincode}` : state.state ? ` · deliverable in ${state.state}` : ''}`;
    pager.hidden = state.pages <= 1;
    pagePrev.disabled = state.page <= 1;
    pageNext.disabled = state.page >= state.pages;
    clearFilters.hidden =
      !state.q && !state.category && state.sort === 'newest' && !state.vendor && !state.productId;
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

  function addToCart(productId, qty = 1, purpose = state.purpose) {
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
    const rg = product.returnGift && typeof product.returnGift === 'object' ? product.returnGift : {};
    if (purpose === 'return-gift' && !rg.enabled) {
      showToast('This gift is not available for return-gift pricing.');
      return;
    }
    const minQty = purpose === 'return-gift' ? Math.max(1, Number(rg.minQty) || 1) : 1;
    if (stock < minQty) {
      showToast(
        purpose === 'return-gift'
          ? `Only ${stock} in stock. The return-gift minimum is ${minQty} pieces.`
          : 'That gift is sold out.'
      );
      return;
    }
    const existing = state.cart.find(
      (line) => line.productId === productId && (line.purpose || 'gift') === purpose
    );
    const nextQty = Math.min(stock, purpose === 'return-gift' ? 500 : 20, Math.max(minQty, (existing ? existing.qty : 0) + qty));
    if (existing) existing.qty = nextQty;
    else state.cart.push({ productId, qty: nextQty, purpose });
    saveCart();
    if (state.coupon) clearCoupon('Your bag changed — apply the coupon again.');
    else cancelCouponRequest();
    updateCartUI();
    showToast(
      purpose === 'return-gift' && !existing
        ? `${product.name} added at the return-gift minimum of ${minQty}.`
        : `${product.name} added to your bag.`
    );
  }

  function setQty(productId, qty, purpose = 'gift') {
    const product = productById(productId);
    const line = state.cart.find(
      (row) => row.productId === productId && (row.purpose || 'gift') === purpose
    );
    if (!line) return;
    const stock = product ? Number(product.stock) || 0 : 0;
    const rg = product && product.returnGift ? product.returnGift : {};
    const minQty = purpose === 'return-gift' ? Math.max(1, Number(rg.minQty) || 1) : 1;
    if (stock < minQty) {
      state.cart = state.cart.filter(
        (row) => !(row.productId === productId && (row.purpose || 'gift') === purpose)
      );
      saveCart();
      if (state.coupon) clearCoupon('Your bag changed — apply the coupon again.');
      else cancelCouponRequest();
      updateCartUI();
      showToast(
        purpose === 'return-gift'
          ? `Only ${stock} in stock. The return-gift minimum is ${minQty} pieces.`
          : 'That gift is no longer in stock.'
      );
      return;
    }
    const raw = Number(qty) || 0;
    const nextQty = raw < 1 ? 0 : Math.max(minQty, Math.min(stock, purpose === 'return-gift' ? 500 : 20, raw));
    if (nextQty < 1) {
      state.cart = state.cart.filter(
        (row) => !(row.productId === productId && (row.purpose || 'gift') === purpose)
      );
    } else line.qty = nextQty;
    saveCart();
    if (state.coupon) clearCoupon('Your bag changed — apply the coupon again.');
    else cancelCouponRequest();
    updateCartUI();
  }

  function removeFromCart(productId, purpose = 'gift') {
    state.cart = state.cart.filter(
      (line) => !(line.productId === productId && (line.purpose || 'gift') === purpose)
    );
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
          const pricing = linePricing(product, line);
          const key = lineKey(line);
          const isReturn = line.purpose === 'return-gift';
          return `
            <div class="cart-line" data-line="${esc(key)}">
              ${productMedia(product)}
              <div>
                <div class="cart-line-name">${esc(product.name)}</div>
                <div class="cart-line-vendor">${esc(product.vendorName)}</div>
                ${
                  isReturn
                    ? `<div class="cart-line-vendor">Return gift${
                        pricing.bundleQty ? ` · ${pricing.bundleQty} for ${money(pricing.bundlePrice)}` : ''
                      }</div>`
                    : ''
                }
                <div class="qty-row">
                  <button class="qty-button" type="button" data-dec="${esc(key)}" aria-label="Decrease quantity">−</button>
                  <span class="qty-value">${line.qty}</span>
                  <button class="qty-button" type="button" data-inc="${esc(key)}" aria-label="Increase quantity">+</button>
                </div>
              </div>
              <div class="cart-line-right">
                <div class="cart-line-total">${money(pricing.lineTotal)}</div>
                <button class="link-button" type="button" data-remove="${esc(key)}">Remove</button>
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

  function syncDeliveryUi() {
    const host = deliveryTypeSelect && deliveryTypeSelect.value === 'host';
    state.deliveryType = host ? 'host' : 'invitee';
    if (addressLabel) addressLabel.textContent = host ? "Host's delivery address *" : 'Delivery address *';
    if (deliveryHint) {
      deliveryHint.textContent = host
        ? 'We will send the gift to the birthday venue or host address you enter below.'
        : 'The courier will deliver to the address below.';
    }
  }

  function openCheckout() {
    if (!state.cart.length) {
      showToast('Add a gift to your bag first.');
      return;
    }
    closeCart();
    checkoutError.textContent = '';
    if (couponInput && activeCoupon()) couponInput.value = activeCoupon().code;
    if (deliveryTypeSelect) deliveryTypeSelect.value = state.deliveryType;
    syncDeliveryUi();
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
          items: state.cart.map((line) => ({
            productId: line.productId,
            qty: line.qty,
            purpose: line.purpose || 'gift',
          })),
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
      items: state.cart.map((line) => ({
        productId: line.productId,
        qty: line.qty,
        purpose: line.purpose || 'gift',
      })),
      buyer: { name: text('name'), email: text('email'), phone: text('phone') },
      deliveryType: state.deliveryType,
      site: state.site || undefined,
      tenantSlug: state.site || undefined,
      shippingAddress: {
        name: text('name'),
        phone: text('phone'),
        line1: text('line1'),
        line2: text('line2'),
        city: text('city'),
        state: text('state'),
        pincode: text('pincode'),
        country: 'IN',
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

    document.querySelectorAll('[data-purpose]').forEach((button) => {
      button.addEventListener('click', () => {
        state.purpose = button.dataset.purpose === 'return-gift' ? 'return-gift' : 'gift';
        state.productId = '';
        state.page = 1;
        syncShopUrl();
        loadProducts();
      });
    });

    regionState?.addEventListener('change', () => {
      state.state = regionState.value;
      state.page = 1;
      syncShopUrl();
      loadProducts();
    });

    let regionTimer = null;
    regionPincode?.addEventListener('input', () => {
      regionPincode.value = regionPincode.value.replace(/\D/g, '').slice(0, 6);
      clearTimeout(regionTimer);
      regionTimer = setTimeout(() => {
        state.pincode = regionPincode.value;
        state.page = 1;
        syncShopUrl();
        loadProducts();
      }, 320);
    });

    regionClear?.addEventListener('click', () => {
      state.state = '';
      state.pincode = '';
      if (regionState) regionState.value = '';
      if (regionPincode) regionPincode.value = '';
      state.page = 1;
      syncShopUrl();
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
      state.vendor = '';
      state.productId = '';
      state.sort = 'newest';
      state.page = 1;
      searchInput.value = '';
      sortSelect.value = 'newest';
      syncShopUrl();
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
        const key = decrease.getAttribute('data-dec');
        const line = lineFromKey(key);
        if (line) setQty(line.productId, line.qty - 1, line.purpose);
      } else if (increase) {
        const key = increase.getAttribute('data-inc');
        const line = lineFromKey(key);
        if (line) setQty(line.productId, line.qty + 1, line.purpose);
      } else if (remove) {
        const key = remove.getAttribute('data-remove');
        const line = lineFromKey(key);
        if (line) removeFromCart(line.productId, line.purpose);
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
    if (deliveryTypeSelect) {
      deliveryTypeSelect.addEventListener('change', () => {
        syncDeliveryUi();
        scheduleShippingQuote();
      });
    }
    const pincodeInput = checkoutForm.querySelector('[name="pincode"]');
    if (pincodeInput) pincodeInput.addEventListener('input', scheduleShippingQuote);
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
    state.site = String(params.get('site') || '').trim();
    state.vendor = String(params.get('vendor') || '').trim();
    state.productId = String(params.get('product') || '').trim();
    state.deliveryType = params.get('delivery') === 'host' ? 'host' : 'invitee';
    // Return-gift bundles are a host tool. An invitee link never exposes that
    // mode, even if an old URL still says purpose=return-gift.
    state.purpose =
      state.deliveryType === 'host' && params.get('purpose') === 'return-gift' ? 'return-gift' : 'gift';
    if (state.deliveryType !== 'host' && state.cart.some((line) => line.purpose === 'return-gift')) {
      state.cart = state.cart.filter((line) => line.purpose !== 'return-gift');
      saveCart();
      updateCartUI();
    }
    state.state = String(params.get('state') || '').trim();
    state.pincode = String(params.get('pincode') || '').replace(/\D/g, '').slice(0, 6);
    if (regionPincode) regionPincode.value = state.pincode;
    document.querySelectorAll('[data-purpose]').forEach((button) => {
      if (button.dataset.purpose === 'return-gift') button.hidden = state.deliveryType !== 'host';
      button.setAttribute('aria-selected', button.dataset.purpose === state.purpose ? 'true' : 'false');
    });
    if (deliveryTypeSelect) deliveryTypeSelect.value = state.deliveryType;
    syncDeliveryUi();
    await loadProducts();
    if (regionState && state.state) regionState.value = state.state;
    if (checkoutId && token) showStatus(checkoutId, token);
  }

  init();
})();
