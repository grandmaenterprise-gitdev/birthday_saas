/* Little Munchkins vendor dashboard — products, orders, earnings, settings. */
(() => {
  'use strict';

  const PRODUCT_STATUS_LABELS = {
    draft: 'Draft',
    pending_moderation: 'Awaiting review',
    published: 'Live',
    suspended: 'Suspended',
    rejected: 'Needs changes',
    archived: 'Archived',
  };
  const PRODUCT_STATUS_CLASS = {
    draft: 'badge-grey',
    pending_moderation: 'badge',
    published: 'badge-green',
    suspended: 'badge-red',
    rejected: 'badge-red',
    archived: 'badge-grey',
  };
  const ORDER_STATUS_LABELS = {
    pending_payment: 'Awaiting payment',
    paid: 'Needs packing',
    processing: 'Processing',
    shipped: 'Shipped',
    delivered: 'Delivered',
    cancelled: 'Cancelled',
    refunded: 'Refunded',
  };
  const ORDER_TRANSITIONS = {
    paid: ['processing', 'cancelled'],
    processing: ['shipped', 'cancelled'],
    shipped: ['delivered'],
    delivered: [],
    cancelled: [],
    refunded: [],
    pending_payment: [],
  };
  const INDIAN_STATES = [
    'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana',
    'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur',
    'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana',
    'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal', 'Andaman and Nicobar Islands', 'Chandigarh',
    'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry',
  ];

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  // `form.elements.length` is the collection's numeric length, not the `length`
  // dimension input. Always resolve controls by name so dimensions keep working.
  const field = (form, name) => (form && form.elements.namedItem(name)) || null;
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
  const titleCase = (value) =>
    String(value || '')
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (char) => char.toUpperCase());
  const when = (iso) => {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  };

  const state = {
    vendor: null,
    stats: null,
    categories: [],
    products: [],
    productCounts: {},
    productStats: null,
    productFilter: '',
    productStock: '',
    productSort: 'updated',
    productQuery: '',
    orders: [],
    orderFilter: '',
    earnings: null,
    editingId: null,
    editingImages: [],
    stockProductId: null,
    activeOrder: null,
    tab: 'overview',
  };

  /* ---------------------------------- api ---------------------------------- */

  async function api(path, options = {}) {
    const init = { ...options, headers: { accept: 'application/json', ...(options.headers || {}) } };
    if (options.body && typeof options.body !== 'string' && !(options.body instanceof Blob)) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    const response = await fetch(path, init);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || 'Something went wrong. Please try again.');
      error.status = response.status;
      if (response.status === 401) showLogin();
      throw error;
    }
    return data;
  }

  let toastTimer = null;

  function toastMessage(message) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 3000);
  }

  function showLogin() {
    $('#app-view').hidden = true;
    $('#login-view').hidden = false;
    $('#dash-loading').hidden = true;
    $('#login-error').textContent = '';
  }

  function showApp() {
    $('#login-view').hidden = true;
    $('#app-view').hidden = false;
  }

  function setBusy(button, busy, label) {
    if (!button) return;
    if (busy) {
      button.dataset.label = button.textContent;
      button.disabled = true;
      if (label) button.textContent = label;
    } else {
      button.disabled = false;
      if (button.dataset.label) button.textContent = button.dataset.label;
    }
  }

  /* ------------------------------ session boot ------------------------------ */

  async function loadCategories() {
    try {
      const data = await api('/api/vendor/categories');
      state.categories = Array.isArray(data.categories) ? data.categories : [];
    } catch (err) {
      state.categories = [];
    }
  }

  function fillCategorySelects() {
    const options = state.categories
      .map((row) => `<option value="${esc(row.id)}">${esc(row.label)}</option>`)
      .join('');
    ['#product-category', '#profile-category'].forEach((selector) => {
      const select = $(selector);
      if (!select) return;
      select.innerHTML = `<option value="">Choose a category</option>${options}`;
    });
    const states = $('#product-sell-states');
    if (states && !states.options.length) {
      states.innerHTML = INDIAN_STATES.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join('');
    }
  }

  async function loadMe() {
    const data = await api('/api/vendor/me');
    state.vendor = data.vendor;
    state.stats = data.stats || null;
    applyVendorChrome();
    return data;
  }

  function applyVendorChrome() {
    const vendor = state.vendor || {};
    $('#vendor-name').textContent = vendor.businessName || 'Vendor';
    $('#vendor-email').textContent = vendor.email || '';
    $('#overview-name').textContent = vendor.businessName || 'vendor';
    $('#vendor-initial').textContent = String(vendor.businessName || 'LM')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0].toUpperCase())
      .join('');
  }

  async function boot() {
    await loadCategories();
    fillCategorySelects();
    try {
      await loadMe();
      showApp();
      setTab('overview');
    } catch (err) {
      showLogin();
      if (err.status !== 401) $('#login-error').textContent = err.message;
    }
  }

  async function submitLogin(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const error = $('#login-error');
    error.textContent = '';
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    const submit = $('#login-submit');
    const data = new FormData(form);
    setBusy(submit, true, 'Signing in…');
    try {
      await api('/api/vendor/auth/login', {
        method: 'POST',
        body: {
          email: String(data.get('email') || ''),
          password: String(data.get('password') || ''),
        },
      });
      form.reset();
      await loadMe();
      showApp();
      setTab('overview');
      toastMessage('Signed in. Welcome back!');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(submit, false);
    }
  }

  async function logout() {
    try {
      await api('/api/vendor/auth/logout', { method: 'POST', body: {} });
    } catch (err) {
      /* Signing out locally is still the right outcome. */
    }
    state.vendor = null;
    state.stats = null;
    showLogin();
  }

  /* --------------------- Task 14D: Email | Phone sign-in -------------------- */

  function setLoginTab(tab) {
    $$('.login-tab').forEach((button) => {
      const active = button.dataset.loginTab === tab;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $$('[data-login-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.loginPanel !== tab;
    });
    $('#login-error').textContent = '';
    const phoneError = $('#phone-login-error');
    if (phoneError) phoneError.textContent = '';
    const focusTarget = tab === 'phone' ? $('#phone-login-form [name="phone"]') : $('#login-form [name="email"]');
    if (focusTarget) focusTarget.focus({ preventScroll: true });
  }

  async function sendPhoneOtp() {
    const form = $('#phone-login-form');
    const phone = String((form && form.phone.value) || '').replace(/\D/g, '');
    const error = $('#phone-login-error');
    error.textContent = '';
    if (phone.length !== 10) {
      error.textContent = 'Enter your 10-digit mobile number.';
      return;
    }
    const button = $('#phone-send-otp');
    setBusy(button, true, 'Sending…');
    try {
      const data = await api('/api/onboarding/send-otp', {
        method: 'POST',
        body: { phone, journey: 'vendor' },
      });
      $('#phone-otp-field').hidden = false;
      $('#phone-otp-hint').textContent = data.dev
        ? 'Test mode: enter the DEV_OTP code from the server .env file.'
        : `Code sent to ${data.phone}. It expires in ${Math.round(data.expiresIn / 60)} minutes.`;
      $('#phone-login-submit').disabled = false;
      form.code.focus();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(button, false);
    }
  }

  async function submitPhoneLogin(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const error = $('#phone-login-error');
    error.textContent = '';
    const phone = String(form.phone.value || '').replace(/\D/g, '');
    const code = String(form.code.value || '').replace(/\D/g, '');
    if (phone.length !== 10) {
      error.textContent = 'Enter your 10-digit mobile number.';
      return;
    }
    if (!code) {
      error.textContent = 'Enter the code we sent you.';
      return;
    }
    const button = $('#phone-login-submit');
    setBusy(button, true, 'Checking…');
    try {
      await api('/api/vendor/auth/phone', { method: 'POST', body: { phone, code } });
      form.reset();
      $('#phone-otp-field').hidden = true;
      button.disabled = true;
      await loadMe();
      showApp();
      setTab('overview');
      toastMessage('Signed in. Welcome back!');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(button, false);
    }
  }


  /* --------------------------------- tabs ---------------------------------- */

  async function setTab(tab) {
    state.tab = tab;
    $$('.dash-tab').forEach((button) => {
      button.setAttribute('aria-selected', button.getAttribute('data-tab') === tab ? 'true' : 'false');
    });
    $$('.dash-section').forEach((section) => {
      section.hidden = section.id !== `tab-${tab}`;
    });
    $('#dash-loading').hidden = true;
    try {
      if (tab === 'overview') await loadOverview();
      else if (tab === 'products') await loadProducts();
      else if (tab === 'orders') await loadOrders();
      else if (tab === 'earnings') await loadEarnings();
      else if (tab === 'settings') renderSettings();
    } catch (err) {
      if (err.status !== 401) toastMessage(err.message);
    }
  }

  async function loadOverview() {
    const [me, ordersData] = await Promise.all([loadMe(), api('/api/vendor/orders')]);
    state.orders = ordersData.orders || [];
    const stats = state.stats || {};
    $('#stat-new-orders').textContent = String(stats.newOrders || 0);
    $('#stat-published').textContent = String(stats.publishedProducts || 0);
    $('#stat-pending').textContent = String(stats.pendingProducts || 0);
    $('#stat-delivered').textContent = String(stats.deliveredOrders || 0);
    $('#stat-orders').textContent = String(stats.orders || 0);
    $('#stat-earnings').textContent = money(stats.lifetimeEarnings);

    const orders = (ordersData.orders || []).filter((row) => row.status !== 'pending_payment').slice(0, 5);
    $('#overview-orders').innerHTML = orders.length
      ? orders
          .map(
            (order) => `
              <div class="list-row">
                <span>
                  <strong>${esc(order.buyerName || 'Buyer')}</strong>
                  <small>#${esc(String(order.id || '').slice(-6).toUpperCase())} · ${when(order.createdAt)}</small>
                </span>
                <span style="text-align:right">
                  <strong>${money(order.total)}</strong>
                  <small>${esc(ORDER_STATUS_LABELS[order.status] || order.status)}</small>
                </span>
              </div>`
          )
          .join('')
      : '<div class="empty" style="border:0;background:transparent">No orders yet. Share your listings to get the first one.</div>';

    const vendor = me.vendor || state.vendor || {};
    const bank = vendor.bank || {};
    $('#overview-account').innerHTML = `
      <div><strong>Status</strong> · ${esc(titleCase(vendor.status || 'active'))}</div>
      <div><strong>Category</strong> · ${esc(vendor.categoryLabel || titleCase(vendor.category))}</div>
      <div><strong>Commission</strong> · ${Math.round((Number(vendor.commissionRate) || 0.15) * 100)}%</div>
      <div><strong>Payout account</strong> · ${esc(bank.accountLast4 ? `•••• ${bank.accountLast4}` : 'Not added')}</div>
      ${
        bank.changePending
          ? '<div><strong>Bank change</strong> · awaiting platform review</div>'
          : ''
      }`;
  }


  /* -------------------------------- products -------------------------------- */

  async function loadProducts() {
    const params = new URLSearchParams();
    if (state.productFilter) params.set('status', state.productFilter);
    if (state.productStock) params.set('stock', state.productStock);
    if (state.productQuery) params.set('q', state.productQuery);
    if (state.productSort) params.set('sort', state.productSort);
    const query = params.toString() ? `?${params.toString()}` : '';
    const data = await api(`/api/vendor/products${query}`);
    state.products = data.products || [];
    state.productCounts = data.counts || {};
    state.productStats = data.stats || null;
    renderProducts();
  }

  function returnGiftSummary(returnGift) {
    const rg = returnGift && typeof returnGift === 'object' ? returnGift : {};
    if (!rg.enabled) return '';
    const unit = Number(rg.unitPrice) > 0 ? money(rg.unitPrice) : 'retail price';
    const min = Math.max(1, Number(rg.minQty) || 1);
    const bundle =
      Number(rg.bundleQty) > 1 && Number(rg.bundlePrice) > 0
        ? ` · ${rg.bundleQty} for ${money(rg.bundlePrice)}`
        : '';
    return `Return gifts ${unit === 'retail price' ? unit : `${unit}/pc`} · min ${min}${bundle}`;
  }

  function renderProducts() {
    const list = $('#product-list');
    const empty = $('#product-empty');
    const products = state.products;
    const stats = state.productStats || {};
    empty.hidden = products.length > 0;
    $('#product-count').textContent = `${products.length} ${products.length === 1 ? 'product' : 'products'}`;
    $('#product-stat-live').textContent = String(stats.published || 0);
    $('#product-stat-pending').textContent = String(stats.pending || 0);
    const suspended = $('#product-stat-suspended');
    if (suspended) suspended.textContent = String(stats.suspended || 0);
    $('#product-stat-low').textContent = String(stats.lowStock || 0);
    $('#product-stat-out').textContent = String(stats.outOfStock || 0);
    $('#product-stat-sold').textContent = String(stats.unitsSold || 0);
    if (!products.length) {
      list.innerHTML = '';
      return;
    }
    list.innerHTML = products
      .map((product) => {
        const cover = product.images && product.images.length ? product.images[0] : '';
        const price = product.salePrice ? product.salePrice : product.price;
        const archived = product.status === 'archived';
        const outOfStock = Number(product.stock) < 1;
        const lowStock = !outOfStock && Number(product.stock) <= Number(product.lowStockThreshold || 5);
        const returnSummary = returnGiftSummary(product.returnGift);
        return `
          <div class="table-row">
            ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" />` : '<span class="thumb-placeholder">🎁</span>'}
            <div>
              <div class="table-title">${esc(product.name)}</div>
              <div class="table-meta">${esc(product.sku)} · ${esc(product.categoryLabel)}${
                product.soldCount ? ` · ${product.soldCount} sold` : ''
              }</div>
              <div class="table-meta">${esc(product.availabilityLabel || 'All India')}</div>
              ${
                returnSummary
                  ? `<div class="table-meta" style="color:#067647;font-weight:700">${esc(returnSummary)}</div>`
                  : ''
              }
              ${
                product.rejectionReason
                  ? `<div class="text-danger">Review note: ${esc(product.rejectionReason)}</div>`
                  : ''
              }
              ${product.editRequested ? '<div class="text-danger">The platform asked for edits.</div>' : ''}
              ${
                product.tags && product.tags.length
                  ? `<div class="table-meta">${product.tags.slice(0, 4).map(esc).join(' · ')}</div>`
                  : ''
              }
            </div>
            <div>
              <div class="table-price">${money(price)}</div>
              ${
                product.salePrice
                  ? `<div class="table-stock" style="text-decoration:line-through">${money(product.price)}</div>`
                  : ''
              }
              <div class="table-stock">${product.soldCount || 0} sold</div>
            </div>
            <div>
              <span class="badge ${outOfStock ? 'badge-red' : lowStock ? 'badge' : 'badge-green'}">${
                outOfStock ? 'Out of stock' : lowStock ? `Low: ${product.stock}` : `${product.stock} in stock`
              }</span>
              <div class="table-stock">Updated ${when(product.updatedAt)}</div>
            </div>
            <span class="badge ${PRODUCT_STATUS_CLASS[product.status] || 'badge-grey'}">
              ${esc(PRODUCT_STATUS_LABELS[product.status] || titleCase(product.status))}
            </span>
            <div class="row-actions">
              <button class="btn btn-sm btn-ghost" type="button" data-product-preview="${esc(product.id)}">
                Preview
              </button>
              ${
                archived
                  ? ''
                  : `<button class="btn btn-sm btn-ghost" type="button" data-product-edit="${esc(product.id)}">
                      Edit
                    </button>`
              }
              ${
                product.status === 'published'
                  ? `<button class="btn btn-sm btn-ghost" type="button" data-product-suspend="${esc(product.id)}">
                      Suspend
                    </button>`
                  : ''
              }
              ${
                product.status === 'suspended'
                  ? `<button class="btn btn-sm" type="button" data-product-resume="${esc(product.id)}">
                      Resume
                    </button>`
                  : ''
              }
              ${
                ['draft', 'rejected'].includes(product.status)
                  ? `<button class="btn btn-sm" type="button" data-product-submit="${esc(product.id)}">
                      Submit
                    </button>`
                  : ''
              }
              ${
                archived
                  ? ''
                  : `<button class="btn btn-sm btn-ghost" type="button" data-product-stock="${esc(product.id)}">
                      Stock
                    </button>
                    <button class="btn btn-sm btn-ghost" type="button" data-product-duplicate="${esc(product.id)}">
                      Duplicate
                    </button>
                    <button class="btn btn-sm btn-ghost" type="button" data-product-archive="${esc(product.id)}">
                      Archive
                    </button>`
              }
            </div>
          </div>`;
      })
      .join('');
  }


  function setProductImages(images) {
    state.editingImages = images.slice(0, 5);
    const strip = $('#photo-strip');
    strip.innerHTML = state.editingImages
      .map(
        (url, index) => `
          <div class="photo-chip">
            <img src="${esc(url)}" alt="Product photo ${index + 1}" />
            <button type="button" data-remove-image="${index}" aria-label="Remove photo ${index + 1}">✕</button>
          </div>`
      )
      .join('');
  }

  function syncProductAvailabilityFields() {
    const form = $('#product-form');
    if (!form) return;
    const allIndia = Boolean(form.elements.sellAllIndia && form.elements.sellAllIndia.checked);
    const box = $('#sell-region-fields');
    if (box) box.hidden = allIndia;
    if (form.elements.sellStates) form.elements.sellStates.disabled = allIndia;
    if (form.elements.sellPincodes) form.elements.sellPincodes.disabled = allIndia;
  }

  function syncReturnGiftFields() {
    const form = $('#product-form');
    if (!form) return;
    const enabled = Boolean(form.elements.returnGiftEnabled && form.elements.returnGiftEnabled.checked);
    const box = $('#return-gift-fields');
    if (box) box.hidden = !enabled;
    ['returnGiftUnitPrice', 'returnGiftMinQty', 'returnGiftBundleQty', 'returnGiftBundlePrice', 'returnGiftNote'].forEach(
      (name) => {
        if (form.elements[name]) form.elements[name].disabled = !enabled;
      }
    );
  }

  function openProductModal(product) {
    const form = $('#product-form');
    form.reset();
    $('#product-error').textContent = '';
    state.editingId = product ? product.id : null;
    $('#product-modal-title').textContent = product ? 'Edit product' : 'New product';
    fillCategorySelects();
    if (product) {
      const values = {
        name: product.name,
        category: product.category,
        sku: product.sku,
        description: product.description,
        price: product.price,
        salePrice: product.salePrice || '',
        stock: product.stock,
        weightGrams: product.weightGrams,
        length: product.dimensions && product.dimensions.length,
        width: product.dimensions && product.dimensions.width,
        height: product.dimensions && product.dimensions.height,
        estimatedDeliveryDays: product.estimatedDeliveryDays,
        returnPolicy: product.returnPolicy,
        lowStockThreshold: product.lowStockThreshold == null ? 5 : product.lowStockThreshold,
        hsnCode: product.hsnCode || '',
        tags: (product.tags || []).join(', '),
        deliveryZones: (product.deliveryZones || []).join(', '),
        sellPincodes: (product.sellPincodes || []).join(', '),
        returnGiftUnitPrice:
          product.returnGift && product.returnGift.unitPrice != null ? product.returnGift.unitPrice : '',
        returnGiftMinQty: product.returnGift && product.returnGift.minQty ? product.returnGift.minQty : 10,
        returnGiftBundleQty: product.returnGift && product.returnGift.bundleQty ? product.returnGift.bundleQty : '',
        returnGiftBundlePrice:
          product.returnGift && product.returnGift.bundlePrice != null ? product.returnGift.bundlePrice : '',
        returnGiftNote: (product.returnGift && product.returnGift.note) || '',
      };
      Object.entries(values).forEach(([key, value]) => {
        const control = field(form, key);
        if (control) control.value = value == null ? '' : value;
      });
      if (form.elements.sellAllIndia) form.elements.sellAllIndia.checked = product.sellAllIndia !== false;
      if (form.elements.returnGiftEnabled) {
        form.elements.returnGiftEnabled.checked = Boolean(product.returnGift && product.returnGift.enabled);
      }
      const selectedStates = new Set((product.sellStates || []).map((name) => String(name).toLowerCase()));
      if (form.elements.sellStates) {
        [...form.elements.sellStates.options].forEach((option) => {
          option.selected = selectedStates.has(option.value.toLowerCase());
        });
      }
      setProductImages(Array.isArray(product.images) ? product.images : []);
    } else {
      form.elements.stock.value = '1';
      form.elements.weightGrams.value = '500';
      field(form, 'length').value = '20';
      field(form, 'width').value = '15';
      field(form, 'height').value = '10';
      form.elements.lowStockThreshold.value = '5';
      form.elements.deliveryZones.value = 'all_india';
      if (form.elements.sellAllIndia) form.elements.sellAllIndia.checked = true;
      if (form.elements.returnGiftEnabled) form.elements.returnGiftEnabled.checked = false;
      if (form.elements.sellPincodes) form.elements.sellPincodes.value = '';
      if (form.elements.returnGiftMinQty) form.elements.returnGiftMinQty.value = '10';
      if (form.elements.sellStates) {
        [...form.elements.sellStates.options].forEach((option) => {
          option.selected = false;
        });
      }
      setProductImages([]);
    }
    syncProductAvailabilityFields();
    syncReturnGiftFields();
    $('#product-overlay').hidden = false;
    document.body.classList.add('modal-open');
    setTimeout(() => form.elements.name.focus(), 40);
  }

  function closeProductModal() {
    $('#product-overlay').hidden = true;
    document.body.classList.remove('modal-open');
    state.editingId = null;
  }

  async function uploadProductImage(file) {
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      throw new Error('Choose a JPG, PNG or WebP image.');
    }
    if (file.size > 2 * 1024 * 1024) throw new Error('Each photo must be under 2 MB.');
    const data = await api('/api/vendor/images', {
      method: 'POST',
      headers: { 'content-type': file.type },
      body: file,
    });
    setProductImages(state.editingImages.concat(data.image.url));
  }

  async function submitProduct(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const error = $('#product-error');
    error.textContent = '';
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    const mode = (event.submitter && event.submitter.dataset.productSave) || 'draft';
    if (mode === 'submit' && !state.editingImages.length) {
      error.textContent = 'Add at least one product photo before submitting for review.';
      return;
    }
    const elements = form.elements;
    const body = {
      name: elements.name.value.trim(),
      description: elements.description.value.trim(),
      category: elements.category.value,
      sku: elements.sku.value.trim(),
      price: elements.price.value,
      salePrice: elements.salePrice.value.trim(),
      stock: elements.stock.value,
      weightGrams: elements.weightGrams.value,
      dimensions: {
        length: field(form, 'length').value,
        width: field(form, 'width').value,
        height: field(form, 'height').value,
      },
      estimatedDeliveryDays: elements.estimatedDeliveryDays.value.trim(),
      returnPolicy: elements.returnPolicy.value.trim(),
      lowStockThreshold: elements.lowStockThreshold.value,
      hsnCode: elements.hsnCode.value.trim(),
      tags: elements.tags.value
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
      deliveryZones: elements.deliveryZones.value
        .split(',')
        .map((zone) => zone.trim())
        .filter(Boolean),
      sellAllIndia: Boolean(elements.sellAllIndia && elements.sellAllIndia.checked),
      sellStates: elements.sellStates
        ? [...elements.sellStates.selectedOptions].map((option) => option.value)
        : [],
      sellPincodes: elements.sellPincodes
        ? elements.sellPincodes.value
            .split(',')
            .map((pin) => pin.trim())
            .filter(Boolean)
        : [],
      returnGift: {
        enabled: Boolean(elements.returnGiftEnabled && elements.returnGiftEnabled.checked),
        unitPrice: elements.returnGiftUnitPrice ? elements.returnGiftUnitPrice.value.trim() : '',
        minQty: elements.returnGiftMinQty ? elements.returnGiftMinQty.value.trim() || 1 : 1,
        bundleQty: elements.returnGiftBundleQty ? elements.returnGiftBundleQty.value.trim() : '',
        bundlePrice: elements.returnGiftBundlePrice ? elements.returnGiftBundlePrice.value.trim() : '',
        note: elements.returnGiftNote ? elements.returnGiftNote.value.trim() : '',
      },
      images: state.editingImages,
      submit: mode === 'submit',
    };
    const buttons = $$('[data-product-save]', form);
    buttons.forEach((button) => {
      button.disabled = true;
    });
    try {
      const result = state.editingId
        ? await api(`/api/vendor/products/${encodeURIComponent(state.editingId)}`, {
            method: 'PUT',
            body,
          })
        : await api('/api/vendor/products', { method: 'POST', body });
      closeProductModal();
      toastMessage(result.message || 'Product saved.');
      await loadProducts();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      buttons.forEach((button) => {
        button.disabled = false;
      });
    }
  }


  /* --------------------------------- orders --------------------------------- */

  async function loadOrders() {
    const query = state.orderFilter ? `?status=${encodeURIComponent(state.orderFilter)}` : '';
    const data = await api(`/api/vendor/orders${query}`);
    state.orders = data.orders || [];
    renderOrders();
  }

  function renderOrders() {
    const list = $('#order-list');
    const orders = state.orders;
    $('#order-empty').hidden = orders.length > 0;
    $('#order-count').textContent = `${orders.length} ${orders.length === 1 ? 'order' : 'orders'}`;
    list.innerHTML = orders.length
      ? orders
          .map(
            (order) => `
            <div class="list-row">
              <span>
                <strong>#${esc(String(order.id || '').slice(-6).toUpperCase())} · ${esc(order.buyerName || 'Buyer')}</strong>
                <small>${(order.items || []).length} item(s) · ${when(order.createdAt)}</small>
              </span>
              <span>
                <strong>${money(order.total)}</strong>
                <small>Your payout ${money(order.vendorPayout)}</small>
              </span>
              <span class="badge ${order.status === 'delivered' ? 'badge-green' : order.status === 'cancelled' ? 'badge-red' : ''}">
                ${esc(ORDER_STATUS_LABELS[order.status] || titleCase(order.status))}
              </span>
              <button class="btn btn-sm btn-ghost" type="button" data-order-id="${esc(order.id)}">Manage</button>
            </div>`
          )
          .join('')
      : '';
  }

  function orderItemsHtml(order) {
    return (order.items || [])
      .map((item) => {
        const qty = Number(item.qty || item.quantity) || 0;
        const purpose = item.purposeLabel ? ` · ${esc(item.purposeLabel)}` : '';
        return `
          <div>
            <span>${esc(item.name)} × ${qty}${purpose}</span>
            <span>${money(item.lineTotal || item.price * qty)}</span>
          </div>`;
      })
      .join('');
  }

  function orderDetailHtml(order) {
    const address = order.shippingAddress || {};
    const hasAddress = Boolean(address.line1);
    const steps = [
      ['paid', order.paidAt],
      ['processing', order.processingAt],
      ['shipped', order.shippedAt],
      ['delivered', order.deliveredAt],
      ['cancelled', order.cancelledAt],
      ['refunded', order.refundedAt],
    ].filter((step) => Boolean(step[1]));
    const timeline = steps.length
      ? steps
          .slice()
          .reverse()
          .map(
            (step) => `
              <li>
                <span class="dot"></span>
                <span><strong>${esc(ORDER_STATUS_LABELS[step[0]] || titleCase(step[0]))}</strong> · ${when(step[1])}</span>
              </li>`
          )
          .join('')
      : '<li><span class="dot"></span><span>No updates yet.</span></li>';
    return `
      <p class="hint">
        #${esc(String(order.id || '').slice(-6).toUpperCase())} · placed ${when(order.createdAt)}
        · <span class="badge">${esc(ORDER_STATUS_LABELS[order.status] || titleCase(order.status))}</span>
      </p>
      <p class="hint">
        Delivery: <strong>${esc(order.deliveryTypeLabel || 'Order placer / invitee')}</strong>
        · Shipping: ${esc(order.shippingProviderName || 'Manual shipping')}
        ${order.shippingEta ? ` · ${esc(order.shippingEta)}` : ''}
      </p>
      <div class="order-items">
        ${orderItemsHtml(order)}
        <div><span>Subtotal</span><span>${money(order.subtotal)}</span></div>
        <div><span>Shipping</span><span>${money(order.shippingFee)}</span></div>
        <div><strong>Total</strong><strong>${money(order.total)}</strong></div>
        <div><span>Platform commission</span><span>${money(order.platformCommission)}</span></div>
        <div><strong>Your payout</strong><strong>${money(order.vendorPayout)}</strong></div>
      </div>
      ${
        hasAddress
          ? `<div class="bank-summary">
              <strong>Deliver to ${esc(order.deliveryTypeLabel || 'order placer / invitee')}</strong>
              ${esc(address.name)} · ${esc(address.phone)}<br />
              ${esc(address.line1)}${address.line2 ? `, ${esc(address.line2)}` : ''}<br />
              ${esc(address.city)}, ${esc(address.state)} ${esc(address.pincode)}
            </div>`
          : '<p class="hint">The delivery address appears here once the order is paid.</p>'
      }
      ${
        order.trackingNumber
          ? `<p class="hint" style="margin-top:12px">Tracking: ${esc(order.carrier)} · ${esc(order.trackingNumber)}</p>`
          : ''
      }
      <ul class="timeline">${timeline}</ul>`;
  }


  async function openOrder(orderId) {
    const data = await api(`/api/vendor/orders/${encodeURIComponent(orderId)}`);
    const order = data.order;
    state.activeOrder = order;
    $('#order-detail').innerHTML = orderDetailHtml(order);
    $('#order-error').textContent = '';
    const form = $('#order-form');
    form.reset();
    const nextSteps = ORDER_TRANSITIONS[order.status] || [];
    const select = form.elements.status;
    select.innerHTML = nextSteps
      .map(
        (status) =>
          `<option value="${status}">${esc(ORDER_STATUS_LABELS[status] || titleCase(status))}</option>`
      )
      .join('');
    const editable = nextSteps.length > 0;
    select.disabled = !editable;
    $('#order-submit').hidden = !editable;
    $('#tracking-fields').hidden = !nextSteps.includes('shipped');
    if (!editable) select.innerHTML = '<option>No further actions</option>';
    form.elements.carrier.value = order.carrier || '';
    form.elements.trackingNumber.value = order.trackingNumber || '';
    $('#order-note-field').hidden = !editable;
    $('#order-overlay').hidden = false;
    document.body.classList.add('modal-open');
  }

  function closeOrderModal() {
    $('#order-overlay').hidden = true;
    document.body.classList.remove('modal-open');
    state.activeOrder = null;
  }

  async function submitOrderStatus(event) {
    event.preventDefault();
    const order = state.activeOrder;
    if (!order) return;
    const form = event.currentTarget;
    const error = $('#order-error');
    error.textContent = '';
    const elements = form.elements;
    const status = elements.status.value;
    if (status === 'shipped' && (!elements.carrier.value.trim() || !elements.trackingNumber.value.trim())) {
      error.textContent = 'Add the courier name and tracking number before marking this order shipped.';
      return;
    }
    const note = elements.note.value.trim();
    const submit = $('#order-submit');
    setBusy(submit, true, 'Updating…');
    try {
      const result = await api(`/api/vendor/orders/${encodeURIComponent(order.id)}/status`, {
        method: 'POST',
        body: {
          status,
          carrier: elements.carrier.value.trim(),
          trackingNumber: elements.trackingNumber.value.trim(),
          note,
          reason: status === 'cancelled' ? note || 'Cancelled by vendor' : undefined,
        },
      });
      closeOrderModal();
      toastMessage(`Order moved to ${ORDER_STATUS_LABELS[result.order.status] || result.order.status}.`);
      if (state.tab === 'orders') await loadOrders();
      if (state.tab === 'overview') await loadOverview();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(submit, false);
    }
  }


  /* -------------------------------- earnings -------------------------------- */

  const PAYOUT_STATUS_LABELS = {
    requested: 'Awaiting review',
    approved: 'Approved',
    paid: 'Paid',
    rejected: 'Rejected',
  };

  async function loadEarnings() {
    const data = await api('/api/vendor/earnings');
    state.earnings = data;
    renderEarnings();
  }

  function renderEarnings() {
    const data = state.earnings || {};
    const summary = data.summary || {};
    const held = Math.max(0, (Number(summary.deliveredGross) || 0) - (Number(summary.eligibleGross) || 0));
    $('#earn-available').textContent = money(summary.available);
    $('#earn-held').textContent = money(held);
    $('#earn-committed').textContent = money(summary.committed);
    $('#earn-lifetime').textContent = money(summary.deliveredGross);
    $('#payout-note').textContent = summary.available >= (summary.minimum || 1000)
      ? `You can request up to ${money(summary.available)}. Minimum request ${money(summary.minimum || 1000)}.`
      : `Minimum request ${money(summary.minimum || 1000)}. Delivered orders become payable after ${summary.holdDays || 15} days.`;

    const bank = summary.bank || {};
    $('#earn-bank').innerHTML = bank.accountLast4
      ? `<strong>Payout account</strong>
         ${esc(bank.accountName || '')} · •••• ${esc(bank.accountLast4)} · ${esc(bank.ifsc || '')}
         ${summary.bankChangePending ? '<br /><span class="text-danger">A bank change is awaiting review. Payouts are paused.</span>' : ''}`
      : '<strong>Payout account</strong> Add your bank details in Settings before requesting a payout.';

    const canRequest = Boolean(bank.accountLast4) && !summary.bankChangePending;
    const payoutSubmit = $('#payout-submit');
    payoutSubmit.disabled = !canRequest;
    if (!canRequest) {
      $('#payout-note').textContent = bank.accountLast4
        ? 'Payouts resume once the platform approves your new bank details.'
        : 'Add your bank account in Settings before requesting a payout.';
    }

    const payouts = data.payouts || [];
    $('#payout-empty').hidden = payouts.length > 0;
    $('#payout-list').innerHTML = payouts
      .map(
        (payout) => `
          <div class="list-row">
            <span>
              <strong>${money(payout.amount)}</strong>
              <small>Requested ${when(payout.requestedAt)}${payout.reference ? ` · Ref ${esc(payout.reference)}` : ''}</small>
              ${payout.reviewNote ? `<small>${esc(payout.reviewNote)}</small>` : ''}
            </span>
            <span class="badge ${payout.status === 'paid' ? 'badge-green' : payout.status === 'rejected' ? 'badge-red' : ''}">
              ${esc(PAYOUT_STATUS_LABELS[payout.status] || titleCase(payout.status))}
            </span>
          </div>`
      )
      .join('');

    const orders = data.orders || [];
    $('#earn-orders-empty').hidden = orders.length > 0;
    $('#earn-orders').innerHTML = orders
      .map(
        (order) => `
          <div class="list-row">
            <span>
              <strong>#${esc(String(order.id || '').slice(-6).toUpperCase())} · ${esc(order.buyerName || 'Buyer')}</strong>
              <small>Delivered ${when(order.deliveredAt)}</small>
            </span>
            <span>
              <strong>${money(order.vendorPayout)}</strong>
              <small>Order total ${money(order.total)}</small>
            </span>
          </div>`
      )
      .join('');
  }

  async function submitPayout(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const error = $('#payout-error');
    error.textContent = '';
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    const data = new FormData(form);
    const submit = $('#payout-submit');
    setBusy(submit, true, 'Requesting…');
    try {
      const result = await api('/api/vendor/payouts', {
        method: 'POST',
        body: {
          amount: String(data.get('amount') || ''),
          note: String(data.get('note') || ''),
        },
      });
      form.reset();
      toastMessage(result.message || 'Payout requested.');
      await loadEarnings();
      loadMe().catch(() => {});
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(submit, false);
    }
  }


  /* -------------------------------- settings -------------------------------- */

  function renderSettings() {
    const vendor = state.vendor || {};
    const form = $('#profile-form');
    fillCategorySelects();
    ['businessName', 'contactName', 'phone', 'category', 'gstNumber'].forEach((key) => {
      const control = field(form, key);
      if (control) control.value = vendor[key] || '';
    });
    const bank = vendor.bank || {};
    $('#settings-bank').innerHTML = bank.accountLast4
      ? `<strong>Current account</strong>
         ${esc(bank.accountName || '')} · •••• ${esc(bank.accountLast4)} · ${esc(bank.ifsc || '')}
         ${bank.changePending ? '<br /><span class="text-danger">A new bank account is awaiting platform review.</span>' : ''}`
      : '<strong>No bank account yet</strong> Add one so customers can pay you directly.';
    const bankForm = $('#bank-form');
    bankForm.reset();
    if (bank.accountName) bankForm.elements.accountName.value = bank.accountName;
  }

  async function submitProfile(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const error = $('#profile-error');
    error.textContent = '';
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    const data = new FormData(form);
    const submit = $('#profile-submit');
    setBusy(submit, true, 'Saving…');
    try {
      const result = await api('/api/vendor/profile', {
        method: 'PUT',
        body: {
          businessName: String(data.get('businessName') || '').trim(),
          contactName: String(data.get('contactName') || '').trim(),
          phone: String(data.get('phone') || '').trim(),
          category: String(data.get('category') || ''),
          gstNumber: String(data.get('gstNumber') || '').trim(),
        },
      });
      state.vendor = result.vendor;
      applyVendorChrome();
      renderSettings();
      toastMessage(result.message || 'Profile saved.');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(submit, false);
    }
  }

  async function submitBank(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const error = $('#bank-error');
    error.textContent = '';
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    const data = new FormData(form);
    const submit = $('#bank-submit');
    setBusy(submit, true, 'Sending…');
    try {
      const result = await api('/api/vendor/profile', {
        method: 'PUT',
        body: {
          bankDetails: {
            accountName: String(data.get('accountName') || '').trim(),
            accountNumber: String(data.get('accountNumber') || '').replace(/\s|-/g, ''),
            ifsc: String(data.get('ifsc') || '').trim().toUpperCase(),
          },
        },
      });
      state.vendor = result.vendor;
      applyVendorChrome();
      renderSettings();
      error.textContent = '';
      toastMessage(result.message || 'Bank change requested.');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(submit, false);
    }
  }

  async function submitPassword(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const error = $('#password-error');
    error.textContent = '';
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    const data = new FormData(form);
    const next = String(data.get('newPassword') || '');
    if (next !== String(data.get('confirmPassword') || '')) {
      error.textContent = 'The new passwords do not match.';
      return;
    }
    const submit = $('#password-submit');
    setBusy(submit, true, 'Updating…');
    try {
      await api('/api/vendor/auth/password', {
        method: 'POST',
        body: {
          currentPassword: String(data.get('currentPassword') || ''),
          newPassword: next,
        },
      });
      form.reset();
      toastMessage('Password updated.');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(submit, false);
    }
  }


  /* ------------------------------ event wiring ------------------------------ */

  async function submitProductForReview(productId) {
    const product = state.products.find((row) => row.id === productId);
    if (!product) return;
    if (!window.confirm(`Submit "${product.name}" for review? You cannot edit it until the review finishes.`)) {
      return;
    }
    try {
      const result = await api(`/api/vendor/products/${encodeURIComponent(productId)}/submit`, {
        method: 'POST',
        body: {},
      });
      toastMessage(result.message || 'Submitted for review.');
      await loadProducts();
      loadMe().catch(() => {});
    } catch (err) {
      toastMessage(err.message);
    }
  }

  async function suspendProduct(productId) {
    const product = state.products.find((row) => row.id === productId);
    if (!product) return;
    if (
      !window.confirm(
        `Suspend "${product.name}"? It will be hidden from the gift shop until you resume it.`
      )
    ) {
      return;
    }
    try {
      const result = await api(`/api/vendor/products/${encodeURIComponent(productId)}/suspend`, {
        method: 'POST',
        body: {},
      });
      toastMessage(result.message || 'Product suspended.');
      await loadProducts();
      loadMe().catch(() => {});
    } catch (err) {
      toastMessage(err.message);
    }
  }

  async function resumeProduct(productId) {
    const product = state.products.find((row) => row.id === productId);
    if (!product) return;
    if (!window.confirm(`Resume "${product.name}" and make it live in the gift shop again?`)) {
      return;
    }
    try {
      const result = await api(`/api/vendor/products/${encodeURIComponent(productId)}/resume`, {
        method: 'POST',
        body: {},
      });
      toastMessage(result.message || 'Product is live again.');
      await loadProducts();
      loadMe().catch(() => {});
    } catch (err) {
      toastMessage(err.message);
    }
  }

  async function archiveProduct(productId) {
    const product = state.products.find((row) => row.id === productId);
    if (!product) return;
    const label = product.status === 'published' ? 'Archive' : 'Archive';
    if (!window.confirm(`${label} "${product.name}"? It will be removed from the gift shop.`)) return;
    try {
      const result = await api(`/api/vendor/products/${encodeURIComponent(productId)}`, {
        method: 'DELETE',
      });
      toastMessage(result.message || 'Product archived.');
      await loadProducts();
      loadMe().catch(() => {});
    } catch (err) {
      toastMessage(err.message);
    }
  }

  function previewProduct(productId) {
    const product = state.products.find((row) => row.id === productId);
    if (!product) return;
    const cover = product.images && product.images[0];
    const price = product.salePrice || product.price;
    const returnSummary = returnGiftSummary(product.returnGift);
    $('#product-preview-body').innerHTML = `
      ${cover ? `<img src="${esc(cover)}" alt="" style="width:100%;max-height:300px;object-fit:cover;border-radius:16px" />` : ''}
      <p class="hint">${esc(product.vendorName || state.vendor?.businessName || 'Your store')} · ${esc(
        product.categoryLabel
      )}</p>
      <h3 style="margin:6px 0">${esc(product.name)}</h3>
      <p><strong style="font-size:1.4rem">${money(price)}</strong>${
        product.salePrice ? ` <span class="hint" style="text-decoration:line-through">${money(product.price)}</span>` : ''
      }</p>
      <p>${esc(product.description)}</p>
      <div class="bank-summary">
        <div><strong>Stock</strong> · ${Number(product.stock) || 0} units</div>
        <div><strong>SKU</strong> · ${esc(product.sku)}</div>
        <div><strong>Ships to</strong> · ${esc(product.availabilityLabel || 'All India')}</div>
        <div><strong>Delivery</strong> · ${esc(product.estimatedDeliveryDays || '—')}</div>
        <div><strong>Returns</strong> · ${esc(product.returnPolicy || '—')}</div>
        ${returnSummary ? `<div style="color:#067647"><strong>Return gifts</strong> · ${esc(returnSummary)}</div>` : ''}
        ${product.tags && product.tags.length ? `<div><strong>Tags</strong> · ${product.tags.map(esc).join(', ')}</div>` : ''}
      </div>`;
    $('#product-preview-title').textContent = product.name;
    $('#product-preview-overlay').hidden = false;
    document.body.classList.add('modal-open');
  }

  function closeProductPreview() {
    $('#product-preview-overlay').hidden = true;
    document.body.classList.remove('modal-open');
  }

  async function duplicateProduct(productId) {
    const product = state.products.find((row) => row.id === productId);
    if (!product) return;
    if (!window.confirm(`Duplicate “${product.name}” as a new draft?`)) return;
    try {
      const result = await api(`/api/vendor/products/${encodeURIComponent(productId)}/duplicate`, {
        method: 'POST',
        body: {},
      });
      toastMessage(result.message || 'Product duplicated.');
      await loadProducts();
      loadMe().catch(() => {});
    } catch (err) {
      toastMessage(err.message);
    }
  }

  function openStockModal(productId) {
    const product = state.products.find((row) => row.id === productId);
    if (!product) return;
    state.stockProductId = productId;
    const form = $('#stock-form');
    form.reset();
    form.elements.stock.value = String(product.stock ?? 0);
    $('#stock-product-name').textContent = `“${product.name}” · ${product.sku || 'No SKU'}`;
    $('#stock-error').textContent = '';
    $('#stock-overlay').hidden = false;
    document.body.classList.add('modal-open');
    setTimeout(() => form.elements.stock.focus(), 40);
  }

  function closeStockModal() {
    $('#stock-overlay').hidden = true;
    document.body.classList.remove('modal-open');
    state.stockProductId = null;
  }

  async function submitStock(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const error = $('#stock-error');
    error.textContent = '';
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    const stock = Number(String(form.elements.stock.value || '').replace(/[^\d]/g, ''));
    if (!Number.isFinite(stock) || stock < 0) {
      error.textContent = 'Enter a whole number of units.';
      return;
    }
    const button = $('#stock-submit');
    setBusy(button, true, 'Saving…');
    try {
      const result = await api(`/api/vendor/products/${encodeURIComponent(state.stockProductId)}`, {
        method: 'PUT',
        body: { stock },
      });
      closeStockModal();
      toastMessage(result.message || 'Stock updated.');
      await loadProducts();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(button, false);
    }
  }

  function wireEvents() {
    $('#login-form').addEventListener('submit', submitLogin);
    $$('.login-tab').forEach((button) => {
      button.addEventListener('click', () => setLoginTab(button.dataset.loginTab));
    });
    $('#phone-login-form').addEventListener('submit', submitPhoneLogin);
    $('#phone-send-otp').addEventListener('click', sendPhoneOtp);
    $('#logout-button').addEventListener('click', logout);
    $('#product-form').addEventListener('submit', submitProduct);
    $('#stock-form').addEventListener('submit', submitStock);
    $('#product-sell-all-india')?.addEventListener('change', syncProductAvailabilityFields);
    $('#product-return-gift-enabled')?.addEventListener('change', syncReturnGiftFields);
    $('#order-form').addEventListener('submit', submitOrderStatus);
    $('#payout-form').addEventListener('submit', submitPayout);
    $('#profile-form').addEventListener('submit', submitProfile);
    $('#bank-form').addEventListener('submit', submitBank);
    $('#password-form').addEventListener('submit', submitPassword);
    $('#orders-refresh').addEventListener('click', () => {
      loadOrders().catch((err) => toastMessage(err.message));
    });

    $('#product-filter').addEventListener('change', (event) => {
      state.productFilter = event.target.value;
      loadProducts().catch((err) => toastMessage(err.message));
    });

    let productSearchTimer = null;
    $('#product-search').addEventListener('input', (event) => {
      clearTimeout(productSearchTimer);
      productSearchTimer = setTimeout(() => {
        state.productQuery = event.target.value.trim();
        loadProducts().catch((err) => toastMessage(err.message));
      }, 250);
    });
    $('#product-stock-filter').addEventListener('change', (event) => {
      state.productStock = event.target.value;
      loadProducts().catch((err) => toastMessage(err.message));
    });
    $('#product-sort').addEventListener('change', (event) => {
      state.productSort = event.target.value;
      loadProducts().catch((err) => toastMessage(err.message));
    });
    $('#products-refresh').addEventListener('click', () => {
      loadProducts().catch((err) => toastMessage(err.message));
    });

    $('#order-filter').addEventListener('change', (event) => {
      state.orderFilter = event.target.value;
      loadOrders().catch((err) => toastMessage(err.message));
    });

    $('#product-images').addEventListener('change', async (event) => {
      const input = event.target;
      const file = input.files && input.files[0];
      input.value = '';
      if (!file) return;
      try {
        await uploadProductImage(file);
        toastMessage('Photo uploaded.');
      } catch (err) {
        $('#product-error').textContent = err.message;
      }
    });

    document.addEventListener('click', (event) => {
      const tab = event.target.closest('.dash-tab');
      if (tab) {
        setTab(tab.getAttribute('data-tab'));
        return;
      }
      if (event.target.closest('[data-new-product]')) {
        openProductModal(null);
        return;
      }
      const edit = event.target.closest('[data-product-edit]');
      if (edit) {
        const product = state.products.find((row) => row.id === edit.dataset.productEdit);
        if (product) openProductModal(product);
        return;
      }
      const submit = event.target.closest('[data-product-submit]');
      if (submit) {
        submitProductForReview(submit.dataset.productSubmit);
        return;
      }
      const suspend = event.target.closest('[data-product-suspend]');
      if (suspend) {
        suspendProduct(suspend.dataset.productSuspend);
        return;
      }
      const resume = event.target.closest('[data-product-resume]');
      if (resume) {
        resumeProduct(resume.dataset.productResume);
        return;
      }
      const archive = event.target.closest('[data-product-archive]');
      if (archive) {
        archiveProduct(archive.dataset.productArchive);
        return;
      }
      const preview = event.target.closest('[data-product-preview]');
      if (preview) {
        previewProduct(preview.dataset.productPreview);
        return;
      }
      const duplicate = event.target.closest('[data-product-duplicate]');
      if (duplicate) {
        duplicateProduct(duplicate.dataset.productDuplicate);
        return;
      }
      const stock = event.target.closest('[data-product-stock]');
      if (stock) {
        openStockModal(stock.dataset.productStock);
        return;
      }
      const order = event.target.closest('[data-order-id]');
      if (order) {
        openOrder(order.dataset.orderId).catch((err) => toastMessage(err.message));
        return;
      }
      const removeImage = event.target.closest('[data-remove-image]');
      if (removeImage) {
        const index = Number(removeImage.dataset.removeImage);
        setProductImages(state.editingImages.filter((_, position) => position !== index));
        return;
      }
      if (event.target.closest('#product-close, #product-cancel')) {
        closeProductModal();
        return;
      }
      if (event.target.closest('#order-close, #order-cancel')) {
        closeOrderModal();
        return;
      }
      if (event.target.closest('#stock-close, #stock-cancel')) {
        closeStockModal();
        return;
      }
      if (event.target.closest('#product-preview-close, #product-preview-done')) {
        closeProductPreview();
        return;
      }
      if (event.target.classList.contains('modal-overlay')) {
        closeProductModal();
        closeOrderModal();
        closeStockModal();
        closeProductPreview();
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (!$('#product-overlay').hidden) closeProductModal();
      if (!$('#order-overlay').hidden) closeOrderModal();
      if (!$('#stock-overlay').hidden) closeStockModal();
      if (!$('#product-preview-overlay').hidden) closeProductPreview();
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    wireEvents();
    boot();
  });
})();
