/* Little Munchkins vendor dashboard — products, orders, earnings, settings. */
(() => {
  'use strict';

  const PRODUCT_STATUS_LABELS = {
    draft: 'Draft',
    pending_moderation: 'Awaiting review',
    published: 'Live',
    rejected: 'Needs changes',
    archived: 'Archived',
  };
  const PRODUCT_STATUS_CLASS = {
    draft: 'badge-grey',
    pending_moderation: 'badge',
    published: 'badge-green',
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

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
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
    productFilter: '',
    orders: [],
    orderFilter: '',
    earnings: null,
    editingId: null,
    editingImages: [],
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
    const query = state.productFilter ? `?status=${encodeURIComponent(state.productFilter)}` : '';
    const data = await api(`/api/vendor/products${query}`);
    state.products = data.products || [];
    state.productCounts = data.counts || {};
    renderProducts();
  }

  function renderProducts() {
    const list = $('#product-list');
    const empty = $('#product-empty');
    const products = state.products;
    empty.hidden = products.length > 0;
    $('#product-count').textContent = `${products.length} ${products.length === 1 ? 'product' : 'products'}`;
    if (!products.length) {
      list.innerHTML = '';
      return;
    }
    list.innerHTML = products
      .map((product) => {
        const cover = product.images && product.images.length ? product.images[0] : '';
        const price = product.salePrice ? product.salePrice : product.price;
        const archived = product.status === 'archived';
        return `
          <div class="table-row">
            ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" />` : '<span class="thumb-placeholder">🎁</span>'}
            <div>
              <div class="table-title">${esc(product.name)}</div>
              <div class="table-meta">${esc(product.sku)} · ${esc(product.categoryLabel)}</div>
              ${
                product.rejectionReason
                  ? `<div class="text-danger">Review note: ${esc(product.rejectionReason)}</div>`
                  : ''
              }
              ${product.editRequested ? '<div class="text-danger">The platform asked for edits.</div>' : ''}
            </div>
            <div>
              <div class="table-price">${money(price)}</div>
              <div class="table-stock">${product.stock} in stock</div>
            </div>
            <span class="badge ${PRODUCT_STATUS_CLASS[product.status] || 'badge-grey'}">
              ${esc(PRODUCT_STATUS_LABELS[product.status] || titleCase(product.status))}
            </span>
            <div class="row-actions">
              ${
                archived
                  ? ''
                  : `<button class="btn btn-sm btn-ghost" type="button" data-product-edit="${esc(product.id)}">
                      Edit
                    </button>`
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
                  : `<button class="btn btn-sm btn-ghost" type="button" data-product-archive="${esc(product.id)}">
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
      };
      Object.entries(values).forEach(([key, value]) => {
        if (form.elements[key]) form.elements[key].value = value == null ? '' : value;
      });
      setProductImages(Array.isArray(product.images) ? product.images : []);
    } else {
      form.elements.stock.value = '1';
      form.elements.weightGrams.value = '500';
      form.elements.length.value = '20';
      form.elements.width.value = '15';
      form.elements.height.value = '10';
      setProductImages([]);
    }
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
        length: elements.length.value,
        width: elements.width.value,
        height: elements.height.value,
      },
      estimatedDeliveryDays: elements.estimatedDeliveryDays.value.trim(),
      returnPolicy: elements.returnPolicy.value.trim(),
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
      .map(
        (item) => `
          <div>
            <span>${esc(item.name)} × ${item.quantity}</span>
            <span>${money(item.lineTotal || item.price * item.quantity)}</span>
          </div>`
      )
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
              <strong>Ship to</strong>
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
      if (form.elements[key]) form.elements[key].value = vendor[key] || '';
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

  function wireEvents() {
    $('#login-form').addEventListener('submit', submitLogin);
    $$('.login-tab').forEach((button) => {
      button.addEventListener('click', () => setLoginTab(button.dataset.loginTab));
    });
    $('#phone-login-form').addEventListener('submit', submitPhoneLogin);
    $('#phone-send-otp').addEventListener('click', sendPhoneOtp);
    $('#logout-button').addEventListener('click', logout);
    $('#product-form').addEventListener('submit', submitProduct);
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
      const archive = event.target.closest('[data-product-archive]');
      if (archive) {
        archiveProduct(archive.dataset.productArchive);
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
      if (event.target.classList.contains('modal-overlay')) {
        closeProductModal();
        closeOrderModal();
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (!$('#product-overlay').hidden) closeProductModal();
      if (!$('#order-overlay').hidden) closeOrderModal();
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    wireEvents();
    boot();
  });
})();
