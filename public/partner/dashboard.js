/* Little Munchkins partner dashboard — referrals, managed sites, earnings. */
(() => {
  'use strict';

  const REFERRAL_LABELS = {
    clicked: 'Clicked',
    signed_up: 'Signed up',
    converted: 'Converted',
    expired: 'Expired',
  };
  const REFERRAL_CLASS = {
    clicked: 'badge-grey',
    signed_up: 'badge',
    converted: 'badge-green',
    expired: 'badge-red',
  };
  const CONSENT_LABELS = {
    pending: 'Waiting for parent',
    verified: 'Code verified',
    approved: 'Approved',
    declined: 'Declined',
    expired: 'Expired',
  };
  const PAYOUT_LABELS = {
    requested: 'Requested',
    approved: 'Approved',
    paid: 'Paid',
    rejected: 'Rejected',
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
    if (!iso) return '—';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  };

  const state = {
    partner: null,
    stats: null,
    referralLink: '',
    referralText: '',
    referrals: [],
    commissions: [],
    payouts: [],
    delegations: [],
    consents: [],
    plans: [],
    referralFilter: '',
    minimumPayout: 1000,
    holdDays: 15,
    consentToken: '',
    consentUrl: '',
    consentParentEmail: '',
    consentPoll: null,
    tab: 'overview',
    cashfreeSdk: null,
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
    toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 3200);
  }

  function showLogin() {
    $('#app-view').hidden = true;
    $('#login-view').hidden = false;
    $('#dash-loading').hidden = true;
    const error = $('#login-error');
    if (error) error.textContent = '';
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

  function setTab(tab) {
    state.tab = tab;
    $$('.dash-tab').forEach((button) => {
      const active = button.getAttribute('data-tab') === tab;
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $$('.dash-section').forEach((panel) => {
      panel.hidden = panel.id !== `tab-${tab}`;
    });
  }

  async function copyText(value, label) {
    const text = String(value || '');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toastMessage(`${label || 'Copied'} to the clipboard`);
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand('copy');
        toastMessage(`${label || 'Copied'} to the clipboard`);
      } catch {
        toastMessage('Copy failed. Select the link and copy it manually.');
      }
      area.remove();
    }
  }

  /* ------------------------------ session boot ------------------------------ */

  async function boot() {
    try {
      const data = await api('/api/partner/me');
      state.partner = data.partner;
      state.stats = data.stats || {};
      showApp();
      renderPartnerChrome();
      renderOverview();
      $('#dash-loading').hidden = true;
      setTab('overview');
      await Promise.all([loadSharing(), loadPlans(), loadTerms(), loadReferrals(), loadEarnings(), loadSites()]);
      renderOverview();
    } catch (err) {
      if (err.status === 401) showLogin();
      else {
        showLogin();
        const box = $('#login-error');
        if (box) box.textContent = err.message;
      }
    }
  }

  function renderPartnerChrome() {
    const partner = state.partner || {};
    $('#partner-name').textContent = partner.businessName || 'Partner';
    $('#partner-email').textContent = partner.email || '';
    $('#overview-name').textContent = (partner.contactName || partner.businessName || 'partner').split(' ')[0];
    const initial = $('#partner-initial');
    if (initial) {
      initial.textContent = (partner.businessName || 'LM')
        .split(/\s+/)
        .map((word) => word[0])
        .join('')
        .slice(0, 2)
        .toUpperCase();
    }
    const status = $('#overview-status');
    if (status) {
      status.textContent = partner.commissionLabel || 'Approved partner';
    }
  }

  function renderOverview() {
    const stats = state.stats || {};
    const set = (id, value) => {
      const node = $(`#${id}`);
      if (node) node.textContent = value;
    };
    set('stat-referrals', String(stats.referrals || 0));
    set('stat-converted', String(stats.converted || 0));
    set('stat-earnings', money(stats.lifetimeEarnings));
    set('stat-managed', String(stats.managedSites || 0));
    set('funnel-clicked', String(stats.clicked || 0));
    set('funnel-signup', String(stats.referrals || 0));
    set('funnel-converted', String(stats.converted || 0));
    set('funnel-rate', `${Number(stats.conversionRate || 0)}%`);
    renderRecent();
  }

  function renderRecent() {
    const referralBox = $('#overview-referrals');
    const commissionBox = $('#overview-commission');
    const pending = state.referrals
      .filter((row) => ['signed_up', 'converted'].includes(row.status))
      .slice(0, 5);
    referralBox.innerHTML = pending
      .map(
        (row) => `<div class="list-row">
          <span><strong>${esc(row.referredName || 'A parent')}</strong><small>${esc(row.referredPhone || row.referredEmail || 'No contact yet')}</small></span>
          <span class="${REFERRAL_CLASS[row.status] || 'badge-grey'}">${esc(REFERRAL_LABELS[row.status] || titleCase(row.status))}</span>
        </div>`
      )
      .join('');
    $('#overview-referrals-empty').hidden = pending.length > 0;

    const recent = state.commissions.slice(0, 5);
    commissionBox.innerHTML = recent
      .map(
        (row) => `<div class="list-row">
          <span><strong>${money(row.commissionAmount)}</strong><small>${esc(when(row.createdAt))} · ${esc(row.tenantSlug || row.orderId || '')}</small></span>
          <span class="${row.status === 'reversed' ? 'badge-red' : row.status === 'settled' ? 'badge-green' : 'badge'}">${esc(titleCase(row.status))}</span>
        </div>`
      )
      .join('');
    $('#overview-commission-empty').hidden = recent.length > 0;
  }

  async function loadSharing() {
    const data = await api('/api/partner/referral-link');
    state.referralLink = data.url || '';
    state.referralText = data.whatsappText || '';
    $('#referral-code').textContent = data.code || '————';
    const input = $('#referral-link');
    if (input) input.value = state.referralLink;
    const qr = $('#qr-image');
    if (qr && state.referralLink) {
      qr.src = `https://api.qrserver.com/v1/create-qr-code/?size=336x336&margin=12&data=${encodeURIComponent(
        state.referralLink
      )}`;
    }
    const share = $('#whatsapp-share');
    if (share) {
      share.href = `https://wa.me/?text=${encodeURIComponent(state.referralText || state.referralLink)}`;
    }
    const account = state.partner && state.partner.payoutAccount;
    if (account) renderPayoutAccountSummary(account);
  }

  async function loadReferrals() {
    const query = state.referralFilter ? `?status=${encodeURIComponent(state.referralFilter)}` : '';
    const data = await api(`/api/partner/referrals${query}`);
    state.referrals = data.referrals || [];
    renderReferrals();
    if (state.tab === 'overview') {
      renderOverview();
    }
  }

  function renderReferrals() {
    const rows = state.referrals;
    const body = $('#referral-list');
    body.innerHTML = rows
      .map(
        (row) => `<tr>
          <td>${esc(when(row.createdAt))}</td>
          <td><strong>${esc(row.referredName || '—')}</strong></td>
          <td>${esc(row.referredPhone || '—')}</td>
          <td><span class="${REFERRAL_CLASS[row.status] || 'badge-grey'}">${esc(
            REFERRAL_LABELS[row.status] || titleCase(row.status)
          )}</span></td>
          <td class="num">${row.commissionAmount == null ? '—' : money(row.commissionAmount)}</td>
        </tr>`
      )
      .join('');
    $('#referral-empty').hidden = rows.length > 0;
    $('#referral-count').textContent = `${rows.length} referral${rows.length === 1 ? '' : 's'}`;
  }

  /* -------------------------------- earnings -------------------------------- */

  async function loadEarnings() {
    const data = await api('/api/partner/earnings');
    state.stats = data.stats || state.stats;
    state.commissions = data.commissions || [];
    state.payouts = data.payouts || [];
    state.minimumPayout = Number(data.minimumPayout) || 1000;
    state.holdDays = Number(data.holdDays) || 15;
    renderEarnings();
    renderOverview();
  }

  function renderEarnings() {
    const stats = state.stats || {};
    $('#earn-available').textContent = money(stats.availableEarnings);
    $('#earn-held').textContent = money(stats.heldEarnings);
    $('#earn-requested').textContent = money(stats.requestedPayouts);
    $('#earn-lifetime').textContent = money(stats.lifetimeEarnings);
    const amountInput = $('#payout-form [name="amount"]');
    if (amountInput) amountInput.value = Number(stats.availableEarnings || 0).toFixed(2);
    $('#payout-note').textContent = `Minimum request ${money(
      state.minimumPayout
    )}. Commission is released ${state.holdDays} days after a site goes live.`;

    const list = $('#payout-list');
    list.innerHTML = state.payouts
      .map(
        (row) => `<div class="list-row">
          <span><strong>${money(row.amount)}</strong><small>${esc(when(row.requestedAt))} · ${
            row.account && row.account.method === 'upi'
              ? `UPI ${esc(row.account.upiId || '')}`
              : `Bank •••• ${esc((row.account && row.account.accountLast4) || '')}`
          }</small></span>
          <span class="${row.status === 'paid' ? 'badge-green' : row.status === 'rejected' ? 'badge-red' : 'badge'}">${esc(
            PAYOUT_LABELS[row.status] || titleCase(row.status)
          )}</span>
        </div>`
      )
      .join('');
    $('#payout-empty').hidden = state.payouts.length > 0;

    const body = $('#commission-list');
    body.innerHTML = state.commissions
      .map(
        (row) => `<tr>
          <td>${esc(when(row.createdAt))}</td>
          <td><span class="code-inline">${esc(row.orderId || '—')}</span></td>
          <td>${
            row.tenantSlug
              ? `<a href="/${esc(row.tenantSlug)}" target="_blank" rel="noopener">/${esc(row.tenantSlug)}</a>`
              : '—'
          }</td>
          <td class="num">${money(row.grossAmount)}</td>
          <td class="num"><strong>${money(row.commissionAmount)}</strong></td>
          <td><span class="${
            row.status === 'reversed' ? 'badge-red' : row.status === 'settled' ? 'badge-green' : 'badge'
          }">${esc(titleCase(row.status))}</span></td>
          <td>${row.status === 'pending' ? esc(when(row.holdUntil)) : '—'}</td>
        </tr>`
      )
      .join('');
    $('#commission-empty').hidden = state.commissions.length > 0;
  }

  function renderPayoutAccountSummary(account) {
    const box = $('#payout-account-summary');
    if (!box) return;
    if (!account || !account.method) {
      box.innerHTML = `<h3>No payout account</h3><p>Add a UPI ID or bank account in Settings to request payouts.</p>`;
      return;
    }
    const detail =
      account.method === 'upi'
        ? `UPI · ${esc(account.upiId || '')}`
        : `Bank •••• ${esc(account.accountLast4 || '')} · ${esc(account.ifsc || '')}`;
    box.innerHTML = `<h3>Payout account</h3><p>${detail}<br />${esc(account.accountName || '')}</p>`;
  }

  async function submitPayout(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $('#payout-submit');
    const error = $('#payout-error');
    error.textContent = '';
    if (!form.elements.confirm.checked) {
      error.textContent = 'Confirm the payout account is correct to continue.';
      return;
    }
    setBusy(button, true, 'Requesting…');
    try {
      const data = await api('/api/partner/payout/request', {
        method: 'POST',
        body: {
          amount: Number(state.stats && state.stats.availableEarnings) || 0,
          note: String(form.elements.note.value || '').trim(),
        },
      });
      toastMessage(data.message || 'Payout requested.');
      form.reset();
      await loadEarnings();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(button, false);
    }
  }

  /* -------------------------------- settings -------------------------------- */

  async function loadTerms() {
    try {
      const data = await api('/api/partner/config');
      const commission = data.commission || {};
      const box = $('#terms-box');
      if (box) {
        box.innerHTML = `<h3>Commission structure</h3>
          <p><strong>${Math.round((Number(commission.percentage) || 0) * 100)}%</strong> of subscription revenue for percentage partners, or the fixed amount agreed at approval.</p>
          <p>Hold: <strong>${Number(commission.holdDays) || 0} days</strong> after a site goes live.<br />
          Minimum payout: <strong>${money(commission.payoutMinAmount || 1000)}</strong>.<br />
          Referral credit lasts <strong>${Number(commission.attributionDays) || 30} days</strong> from the first click.</p>`;
      }
      state.minimumPayout = Number(commission.payoutMinAmount) || state.minimumPayout;
      state.holdDays = Number(commission.holdDays) || state.holdDays;
    } catch {
      /* Settings still works without the terms panel. */
    }
  }

  function fillProfileForm() {
    const partner = state.partner || {};
    const form = $('#profile-form');
    if (!form) return;
    form.elements.businessName.value = partner.businessName || '';
    form.elements.contactName.value = partner.contactName || '';
    form.elements.phone.value = partner.phone || '';
    form.elements.businessType.value = partner.businessType || 'other';
    form.elements.address.value = partner.address || '';
    form.elements.city.value = partner.city || '';
    form.elements.website.value = partner.website || '';
    const account = partner.payoutAccount || {};
    const accountForm = $('#account-form');
    if (accountForm) {
      accountForm.elements.method.value = account.method === 'bank' ? 'bank' : 'upi';
      accountForm.elements.accountName.value = account.accountName || '';
      if (account.method === 'upi') accountForm.elements.upiId.value = account.upiId || '';
      syncAccountMethod();
    }
  }

  async function submitProfile(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $('#profile-submit');
    const error = $('#profile-error');
    error.textContent = '';
    setBusy(button, true, 'Saving…');
    try {
      const data = await api('/api/partner/profile', {
        method: 'PUT',
        body: {
          businessName: form.elements.businessName.value,
          contactName: form.elements.contactName.value,
          phone: form.elements.phone.value,
          businessType: form.elements.businessType.value,
          address: form.elements.address.value,
          city: form.elements.city.value,
          website: form.elements.website.value,
        },
      });
      state.partner = data.partner;
      renderPartnerChrome();
      toastMessage(data.message || 'Profile saved.');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(button, false);
    }
  }

  function syncAccountMethod() {
    const method = $('#account-method').value;
    $('#upi-fields').hidden = method !== 'upi';
    $('#bank-fields').hidden = method !== 'bank';
  }

  async function submitAccount(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $('#account-submit');
    const error = $('#account-error');
    error.textContent = '';
    const method = form.elements.method.value;
    const account = { method, accountName: form.elements.accountName.value };
    if (method === 'upi') account.upiId = form.elements.upiId.value;
    else {
      account.accountNumber = form.elements.accountNumber.value;
      account.ifsc = form.elements.ifsc.value;
    }
    setBusy(button, true, 'Saving…');
    try {
      const data = await api('/api/partner/profile', {
        method: 'PUT',
        body: { payoutAccount: account },
      });
      state.partner = data.partner;
      renderPayoutAccountSummary(data.partner.payoutAccount);
      toastMessage(data.message || 'Payout account saved.');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(button, false);
    }
  }

  async function submitPassword(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $('#password-submit');
    const error = $('#password-error');
    error.textContent = '';
    setBusy(button, true, 'Updating…');
    try {
      const data = await api('/api/partner/auth/password', {
        method: 'POST',
        body: {
          currentPassword: form.elements.currentPassword.value,
          newPassword: form.elements.newPassword.value,
        },
      });
      form.reset();
      toastMessage(data.message || 'Password updated.');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(button, false);
    }
  }

  /* ---------------------------- managed sites ------------------------------- */

  async function loadSites() {
    const [delegated, consents] = await Promise.all([
      api('/api/partner/delegated-tenants'),
      api('/api/partner/consents'),
    ]);
    state.delegations = delegated.delegatedTenants || [];
    state.consents = consents.consents || [];
    renderSites();
    renderConsents();
    const managed = $('#stat-managed');
    if (managed) managed.textContent = String(delegated.active || 0);
  }

  function renderSites() {
    const body = $('#site-list');
    body.innerHTML = state.delegations
      .map((row) => {
        const active = row.status === 'active';
        return `<tr>
          <td><strong>${esc(row.childName || '—')}</strong></td>
          <td>${esc(row.parentName || '—')}<br /><small class="muted">${esc(row.parentPhone || row.parentEmail || '')}</small></td>
          <td><span class="${active ? 'badge-green' : 'badge-grey'}">${esc(titleCase(row.status))}</span></td>
          <td>${active ? esc(when(row.expiresAt)) : '—'}</td>
          <td>
            <div class="row-actions">
              <a class="btn btn-ghost btn-sm" href="/${esc(row.tenantSlug || row.tenantId)}" target="_blank" rel="noopener">View site</a>
              <a class="btn btn-ghost btn-sm" href="/${esc(row.tenantSlug || row.tenantId)}/dashboard" target="_blank" rel="noopener">Dashboard</a>
              ${
                active
                  ? `<button class="btn btn-soft btn-sm" type="button" data-revoke-site="${esc(
                      row.tenantId
                    )}">Remove access</button>`
                  : ''
              }
            </div>
          </td>
        </tr>`;
      })
      .join('');
    $('#site-empty').hidden = state.delegations.length > 0;
  }

  function renderConsents() {
    const body = $('#consent-list');
    body.innerHTML = state.consents
      .map((row) => {
        const canVerify = ['pending', 'verified'].includes(row.status);
        return `<tr>
          <td>${esc(when(row.createdAt))}</td>
          <td><strong>${esc(row.childName || '—')}</strong><br /><small class="muted">${esc(row.planName || '')}</small></td>
          <td>${esc(row.parentPhone || '—')}</td>
          <td><span class="${
            row.status === 'approved' ? 'badge-green' : row.status === 'declined' ? 'badge-red' : 'badge'
          }">${esc(CONSENT_LABELS[row.status] || titleCase(row.status))}</span></td>
          <td>
            <div class="row-actions">
              ${
                canVerify
                  ? `<button class="btn btn-soft btn-sm" type="button" data-verify-consent="${esc(
                      row.token
                    )}" data-parent-email="${esc(row.parentEmail || '')}">Enter code</button>`
                  : ''
              }
              ${
                ['verified', 'approved'].includes(row.status) && !row.orderId
                  ? `<button class="btn btn-sm" type="button" data-order-consent="${esc(
                      row.token
                    )}" data-parent-email="${esc(row.parentEmail || '')}">Create site</button>`
                  : ''
              }
              ${
                row.tenantSlug
                  ? `<a class="btn btn-ghost btn-sm" href="/${esc(row.tenantSlug)}" target="_blank" rel="noopener">View</a>`
                  : ''
              }
            </div>
          </td>
        </tr>`;
      })
      .join('');
    $('#consent-empty').hidden = state.consents.length > 0;
  }

  async function revokeSite(tenantId) {
    if (!tenantId) return;
    if (!window.confirm('Remove your access to this site? The parent keeps full control.')) return;
    try {
      const data = await api(`/api/partner/delegated-tenants/${encodeURIComponent(tenantId)}`, {
        method: 'DELETE',
      });
      toastMessage(data.message || 'Access removed.');
      await loadSites();
    } catch (err) {
      toastMessage(err.message);
    }
  }

  async function loadPlans() {
    try {
      const response = await fetch('/api/platform/plans', { headers: { accept: 'application/json' } });
      const data = await response.json().catch(() => ({}));
      state.plans = Array.isArray(data.plans) ? data.plans : [];
      const select = $('#consent-plan');
      if (select) {
        select.innerHTML =
          '<option value="">Choose a plan</option>' +
          state.plans
            .map(
              (plan) =>
                `<option value="${esc(plan.id)}">${esc(plan.name)} · ${money(plan.price)} · ${esc(
                  String(plan.durationDays)
                )} days</option>`
            )
            .join('');
      }
    } catch {
      const select = $('#consent-plan');
      if (select) select.innerHTML = '<option value="">Plans unavailable — try again</option>';
    }
  }

  /* ------------------------------ consent modal ------------------------------ */

  function closeConsentModal() {
    $('#consent-overlay').hidden = true;
    if (state.consentPoll) {
      clearInterval(state.consentPoll);
      state.consentPoll = null;
    }
  }

  function resetConsentModal() {
    const form = $('#consent-form');
    form.reset();
    form.hidden = false;
    $('#consent-step-2').hidden = true;
    $('#consent-error').textContent = '';
    $('#consent-verify-error').textContent = '';
    $('#consent-order-error').textContent = '';
    $('#consent-status').textContent = 'Waiting for the code.';
    $('#consent-checkout').hidden = true;
    $('#consent-parent-email').value = '';
    $('#consent-code').value = '';
    state.consentToken = '';
    state.consentUrl = '';
    state.consentParentEmail = '';
  }

  function openConsentModal() {
    resetConsentModal();
    $('#consent-overlay').hidden = false;
    if (!state.plans.length) loadPlans();
    const first = $('#consent-form input, #consent-form select');
    if (first) first.focus({ preventScroll: true });
  }

  function showConsentStepTwo({ token, consentUrl, parentEmail, status, devCode }) {
    state.consentToken = token;
    state.consentUrl = consentUrl || '';
    state.consentParentEmail = parentEmail || '';
    $('#consent-form').hidden = true;
    $('#consent-step-2').hidden = false;
    $('#consent-code').value = devCode || '';
    $('#consent-status').textContent =
      status === 'approved'
        ? 'The parent approved this request. You can create the site now.'
        : devCode
          ? `Dev mode: the consent code is ${devCode}.`
          : 'Waiting for the parent to share the code.';
    $('#consent-checkout').hidden = !['verified', 'approved'].includes(status);
    $('#consent-parent-email').value = state.consentParentEmail;
    if (state.consentPoll) clearInterval(state.consentPoll);
    state.consentPoll = setInterval(pollConsentStatus, 8000);
  }

  async function submitConsentRequest(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $('#consent-submit');
    const error = $('#consent-error');
    error.textContent = '';

    const parentName = String(form.elements.parentName.value || '').trim();
    const parentPhone = String(form.elements.parentPhone.value || '')
      .replace(/\D/g, '')
      .replace(/^91(?=\d{10}$)/, '');
    const parentEmail = String(form.elements.parentEmail.value || '').trim();
    const childName = String(form.elements.childName.value || '').trim();
    const planId = String(form.elements.planId.value || '').trim();

    if (parentName.length < 2) {
      error.textContent = "Enter the parent's name.";
      return;
    }
    if (!/^\d{10}$/.test(parentPhone)) {
      error.textContent = "Enter the parent's 10-digit mobile number.";
      return;
    }
    if (parentEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(parentEmail)) {
      error.textContent = 'Enter a valid parent email, or leave it blank.';
      return;
    }
    if (childName.length < 2) {
      error.textContent = "Enter the child's name.";
      return;
    }
    if (!planId) {
      error.textContent = 'Choose a plan.';
      return;
    }

    setBusy(button, true, 'Sending…');
    try {
      const data = await api('/api/partner/consent/request', {
        method: 'POST',
        body: {
          parentName,
          parentPhone,
          parentEmail,
          childName,
          partyDate: String(form.elements.partyDate.value || ''),
          planId,
        },
      });
      const consent = data.consent || {};
      const note = $('#consent-sent-note');
      if (note) {
        note.textContent =
          data.delivery === 'dev'
            ? 'Development mode: the consent code is shown below instead of being texted.'
            : `We sent a consent code to ${consent.parentPhone || 'the parent'}. Ask them to share it with you.`;
      }
      showConsentStepTwo({
        token: consent.token || '',
        consentUrl: data.consentUrl || '',
        parentEmail,
        status: consent.status || 'pending',
        devCode: data.devCode || '',
      });
      if (data.consentUrl) copyText(data.consentUrl, 'Parent approval link');
      await loadSites();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(button, false);
    }
  }

  async function verifyConsentCode() {
    const button = $('#consent-verify');
    const error = $('#consent-verify-error');
    error.textContent = '';
    const code = String($('#consent-code').value || '').replace(/\D/g, '');
    if (code.length !== 6) {
      error.textContent = 'Enter the 6-digit code the parent shared.';
      return;
    }
    setBusy(button, true, 'Checking…');
    try {
      const data = await api('/api/partner/consent/verify', {
        method: 'POST',
        body: { token: state.consentToken, code },
      });
      $('#consent-status').textContent = 'Consent verified. You can create and pay for the site.';
      $('#consent-checkout').hidden = false;
      if (state.consentPoll) {
        clearInterval(state.consentPoll);
        state.consentPoll = null;
      }
      const parentEmail = data.consent && data.consent.parentEmail;
      if (!state.consentParentEmail && parentEmail) {
        $('#consent-parent-email').value = parentEmail;
      }
      toastMessage('Consent verified.');
      await loadSites();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(button, false);
    }
  }

  async function pollConsentStatus() {
    if (!state.consentToken || $('#consent-overlay').hidden) return;
    try {
      const data = await api(`/api/partner/consent/status/${encodeURIComponent(state.consentToken)}`);
      const status = data.consent && data.consent.status;
      if (status === 'approved') {
        $('#consent-status').textContent = 'The parent approved this request. You can create the site now.';
        $('#consent-checkout').hidden = false;
        if (!state.consentParentEmail && data.consent.parentEmail) {
          $('#consent-parent-email').value = data.consent.parentEmail;
        }
      } else if (status === 'declined') {
        $('#consent-status').textContent = 'The parent declined this request.';
        $('#consent-checkout').hidden = true;
      } else if (data.expired || status === 'expired') {
        $('#consent-status').textContent = 'This consent has expired. Close and send a new request.';
        $('#consent-checkout').hidden = true;
      }
    } catch {
      /* polling is best-effort */
    }
  }

  function successUrlFor(order) {
    return `/checkout-success?order_id=${encodeURIComponent(order.id || '')}&token=${encodeURIComponent(
      order.returnToken || ''
    )}`;
  }

  function loadCashfreeSdk() {
    if (window.Cashfree) return Promise.resolve(window.Cashfree);
    if (state.cashfreeSdk) return state.cashfreeSdk;
    state.cashfreeSdk = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
      script.async = true;
      script.onload = () => resolve(window.Cashfree);
      script.onerror = () => reject(new Error('Could not load the payment window. Please try again.'));
      document.head.appendChild(script);
    });
    return state.cashfreeSdk;
  }

  async function payForConsentOrder() {
    const button = $('#consent-create-order');
    const error = $('#consent-order-error');
    error.textContent = '';
    const parentEmail = String($('#consent-parent-email').value || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(parentEmail)) {
      error.textContent = "Enter the parent's email so we can send the site link.";
      return;
    }
    setBusy(button, true, 'Creating order…');
    try {
      const data = await api('/api/partner/checkout/create-order', {
        method: 'POST',
        body: { token: state.consentToken, parentEmail },
      });
      const order = data.order || {};
      if (order.mock) {
        await api('/api/checkout/mock-pay', {
          method: 'POST',
          body: { order_id: order.id, token: order.returnToken },
        });
        window.location.assign(successUrlFor(order));
        return;
      }
      if (order.paymentSessionId) {
        const Cashfree = await loadCashfreeSdk();
        const environment = order.environment === 'production' ? 'production' : 'sandbox';
        const cashfree = Cashfree({ mode: environment });
        await cashfree.checkout({ paymentSessionId: order.paymentSessionId, redirectTarget: '_self' });
        return;
      }
      if (order.checkoutUrl) {
        window.location.assign(order.checkoutUrl);
        return;
      }
      throw new Error('Payment could not be opened. Please try again.');
    } catch (err) {
      error.textContent = err.message;
      setBusy(button, false);
    }
  }

  function openExistingConsent(token, parentEmail) {
    resetConsentModal();
    $('#consent-overlay').hidden = false;
    showConsentStepTwo({ token, consentUrl: '', parentEmail, status: 'pending', devCode: '' });
    pollConsentStatus();
  }

  /* ------------------------------- event wiring ------------------------------ */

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

  async function sendPartnerPhoneOtp() {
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
        body: { phone, journey: 'partner' },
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

  async function submitPartnerPhoneLogin(event) {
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
      await api('/api/partner/auth/phone', { method: 'POST', body: { phone, code } });
      form.reset();
      $('#phone-otp-field').hidden = true;
      button.disabled = true;
      await boot();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(button, false);
    }
  }

  function wireEvents() {
    $$('.login-tab').forEach((button) => {
      button.addEventListener('click', () => setLoginTab(button.dataset.loginTab));
    });
    $('#phone-login-form').addEventListener('submit', submitPartnerPhoneLogin);
    $('#phone-send-otp').addEventListener('click', sendPartnerPhoneOtp);

    $('#login-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const button = $('#login-submit');
      const error = $('#login-error');
      error.textContent = '';
      setBusy(button, true, 'Signing in…');
      try {
        await api('/api/partner/auth/login', {
          method: 'POST',
          body: {
            email: form.elements.email.value,
            password: form.elements.password.value,
          },
        });
        form.reset();
        await boot();
      } catch (err) {
        error.textContent = err.message;
      } finally {
        setBusy(button, false);
      }
    });

    $('#logout-button').addEventListener('click', async () => {
      try {
        await api('/api/partner/auth/logout', { method: 'POST' });
      } catch {
        /* signing out locally is still correct */
      }
      state.partner = null;
      showLogin();
    });

    $$('.dash-tab').forEach((button) => {
      button.addEventListener('click', async () => {
        const tab = button.getAttribute('data-tab');
        setTab(tab);
        try {
          if (tab === 'overview' || tab === 'referrals') await loadReferrals();
          if (tab === 'sites') await loadSites();
          if (tab === 'earnings') await loadEarnings();
          if (tab === 'settings') {
            fillProfileForm();
            await loadTerms();
          }
        } catch (err) {
          toastMessage(err.message);
        }
      });
    });

    $('#referral-filter').addEventListener('change', async (event) => {
      state.referralFilter = event.target.value;
      try {
        await loadReferrals();
      } catch (err) {
        toastMessage(err.message);
      }
    });
    $('#referrals-refresh').addEventListener('click', async () => {
      try {
        await loadReferrals();
        toastMessage('Referrals refreshed.');
      } catch (err) {
        toastMessage(err.message);
      }
    });

    $('#copy-code').addEventListener('click', () =>
      copyText((state.partner && state.partner.referralCode) || '', 'Referral code')
    );
    $('#copy-link').addEventListener('click', () => copyText(state.referralLink, 'Referral link'));
    $('#qr-download').addEventListener('click', async () => {
      const qr = $('#qr-image');
      if (!qr || !qr.src) return;
      try {
        const response = await fetch(qr.src);
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `little-munchkins-${state.partner ? state.partner.referralCode : 'partner'}-qr.png`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
      } catch {
        window.open(qr.src, '_blank', 'noopener');
      }
    });

    $('#payout-form').addEventListener('submit', submitPayout);
    $('#profile-form').addEventListener('submit', submitProfile);
    $('#account-form').addEventListener('submit', submitAccount);
    $('#account-method').addEventListener('change', syncAccountMethod);
    $('#password-form').addEventListener('submit', submitPassword);

    $('#open-consent').addEventListener('click', openConsentModal);
    $('#consent-form').addEventListener('submit', submitConsentRequest);
    $('#consent-close').addEventListener('click', closeConsentModal);
    $('#consent-cancel').addEventListener('click', closeConsentModal);
    $('#consent-done').addEventListener('click', () => {
      closeConsentModal();
      loadSites().catch(() => {});
    });
    $('#consent-verify').addEventListener('click', verifyConsentCode);
    $('#consent-copy-link').addEventListener('click', () => {
      copyText(state.consentUrl, 'Parent approval link');
    });
    $('#consent-create-order').addEventListener('click', payForConsentOrder);

    $('#site-list').addEventListener('click', (event) => {
      const button = event.target.closest('button[data-revoke-site]');
      if (button) revokeSite(button.getAttribute('data-revoke-site'));
    });
    $('#consent-list').addEventListener('click', (event) => {
      const verify = event.target.closest('button[data-verify-consent]');
      if (verify) {
        openExistingConsent(
          verify.getAttribute('data-verify-consent'),
          verify.getAttribute('data-parent-email') || ''
        );
        return;
      }
      const order = event.target.closest('button[data-order-consent]');
      if (order) {
        openExistingConsent(
          order.getAttribute('data-order-consent'),
          order.getAttribute('data-parent-email') || ''
        );
        $('#consent-status').textContent = 'Consent is on file. Create the site and pay now.';
        $('#consent-checkout').hidden = false;
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !$('#consent-overlay').hidden) closeConsentModal();
    });
  }

  wireEvents();
  boot();
})();
