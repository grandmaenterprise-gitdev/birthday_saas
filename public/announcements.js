/*
 * Public banners, notifications, pop-ups and the header ticker.
 *
 * Loaded by the landing page, policy pages and every birthday site. The server
 * returns only global notices plus the notices for the site in
 * <meta name="tenant-slug">. All copy is rendered with textContent.
 */
(() => {
  'use strict';

  const meta = document.querySelector('meta[name="tenant-slug"]');
  const tenant = (meta && meta.getAttribute('content')) || '';
  const STYLE_ID = 'lm-announcement-styles';

  const CSS = `
    .lm-ann-root { position: relative; z-index: 2147483000; width: 100%; }
    .lm-ann { font-family: 'Nunito', 'Segoe UI', system-ui, sans-serif; font-size: .9rem; line-height: 1.4; }
    .lm-ann-inner { width: 100%; max-width: 1180px; margin: 0 auto; padding: .65rem 1rem; display: flex; align-items: center; justify-content: center; gap: .65rem 1rem; flex-wrap: wrap; text-align: center; }
    .lm-ann-copy { display: inline-flex; align-items: center; gap: .5rem; flex-wrap: wrap; justify-content: center; }
    .lm-ann-title { font-weight: 800; }
    .lm-ann-cta { display: inline-flex; align-items: center; gap: .25rem; padding: .3rem .8rem; border-radius: 999px; background: rgba(255,255,255,.9); color: #2a1a30; font-weight: 800; text-decoration: none; white-space: nowrap; }
    .lm-ann-close { border: 0; background: transparent; color: inherit; font: inherit; font-size: 1.15rem; line-height: 1; padding: .2rem .35rem; cursor: pointer; opacity: .8; }
    .lm-ann-close:hover { opacity: 1; }
    .lm-ann-info { background: #2a1a30; color: #fff; }
    .lm-ann-success { background: #0f766e; color: #fff; }
    .lm-ann-warning { background: #b45309; color: #fff; }
    .lm-ann-promo { background: linear-gradient(90deg, #e9407b, #7a5af8); color: #fff; }
    .lm-ann-ticker { overflow: hidden; }
    .lm-ann-ticker .lm-ann-inner { max-width: none; padding: .55rem 0; display: flex; gap: 1rem; justify-content: flex-start; }
    .lm-ann-ticker-track { display: inline-flex; gap: 3rem; white-space: nowrap; padding-left: 100%; animation: lm-ann-scroll 24s linear infinite; }
    .lm-ann-ticker-item { display: inline-flex; gap: .5rem; align-items: center; }
    .lm-ann-ticker:hover .lm-ann-ticker-track { animation-play-state: paused; }
    @keyframes lm-ann-scroll { from { transform: translateX(0); } to { transform: translateX(-50%); } }
    .lm-ann-stack { position: fixed; top: 1rem; right: 1rem; z-index: 2147483000; display: grid; gap: .6rem; width: min(22rem, calc(100vw - 2rem)); }
    .lm-ann-toast { border-radius: 14px; box-shadow: 0 18px 45px rgba(42,26,48,.22); overflow: hidden; }
    .lm-ann-toast .lm-ann-inner { justify-content: flex-start; text-align: left; padding: .8rem .9rem; }
    .lm-ann-popup-overlay { position: fixed; inset: 0; z-index: 2147483001; background: rgba(42,26,48,.55); display: grid; place-items: center; padding: 1rem; }
    .lm-ann-popup { width: min(30rem, 100%); border-radius: 20px; background: #fff; color: #2a1a30; box-shadow: 0 30px 80px rgba(42,26,48,.35); overflow: hidden; }
    .lm-ann-popup .lm-ann-inner { text-align: left; justify-content: flex-start; padding: 1.4rem 1.5rem; flex-direction: column; align-items: flex-start; }
    .lm-ann-popup .lm-ann-close { position: absolute; top: .6rem; right: .6rem; }
    .lm-ann-popup .lm-ann-cta { background: #e9407b; color: #fff; }
    @media (max-width: 640px) {
      .lm-ann-inner { padding: .6rem .8rem; align-items: flex-start; justify-content: flex-start; text-align: left; }
      .lm-ann-copy { justify-content: flex-start; }
      .lm-ann-stack { top: .5rem; right: .5rem; }
    }
    @media (prefers-reduced-motion: reduce) {
      .lm-ann-ticker-track { animation: none; padding-left: 1rem; overflow-x: auto; }
    }
  `;

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.append(style);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function dismissKey(item) {
    return `lm-ann-${item.id}-${item.updatedAt || ''}`;
  }

  function dismissed(item) {
    try {
      return localStorage.getItem(dismissKey(item)) === '1';
    } catch (error) {
      return false;
    }
  }

  function rememberDismissal(item) {
    try {
      localStorage.setItem(dismissKey(item), '1');
    } catch (error) {
      /* private mode - the notice simply comes back next time */
    }
  }

  function closeButton(item, remove) {
    if (item.dismissible === false) return null;
    const button = el('button', 'lm-ann-close', '×');
    button.type = 'button';
    button.setAttribute('aria-label', 'Dismiss this notice');
    button.addEventListener('click', () => {
      rememberDismissal(item);
      remove();
    });
    return button;
  }

  function copyNode(item) {
    const copy = el('span', 'lm-ann-copy');
    if (item.title) copy.append(el('span', 'lm-ann-title', item.title));
    if (item.message) copy.append(el('span', 'lm-ann-message', item.message));
    return copy;
  }

  function ctaNode(item) {
    if (!item.ctaHref || !item.ctaLabel) return null;
    const link = el('a', 'lm-ann-cta', item.ctaLabel);
    link.href = item.ctaHref;
    link.rel = 'noopener';
    if (/^https?:/i.test(item.ctaHref)) link.target = '_blank';
    return link;
  }

  function tone(item) {
    return ['info', 'success', 'warning', 'promo'].includes(item.style) ? item.style : 'info';
  }

  function renderBanner(item) {
    const bar = el('div', `lm-ann lm-ann-banner lm-ann-${tone(item)}`);
    const inner = el('div', 'lm-ann-inner');
    inner.append(copyNode(item));
    const cta = ctaNode(item);
    if (cta) inner.append(cta);
    const close = closeButton(item, () => bar.remove());
    if (close) inner.append(close);
    bar.append(inner);
    return bar;
  }

  function renderTicker(item) {
    const bar = el('div', `lm-ann lm-ann-ticker lm-ann-${tone(item)}`);
    const inner = el('div', 'lm-ann-inner');
    const track = el('div', 'lm-ann-ticker-track');
    track.style.paddingLeft = '0';
    const text = [item.title, item.message].filter(Boolean).join(' · ');
    for (let index = 0; index < 4; index += 1) {
      const row = el('span', 'lm-ann-ticker-item');
      row.append(el('span', 'lm-ann-title', text));
      row.append(el('span', 'lm-ann-message', '✨'));
      track.append(row);
    }
    inner.append(track);
    const cta = ctaNode(item);
    if (cta) inner.append(cta);
    const close = closeButton(item, () => bar.remove());
    if (close) inner.append(close);
    bar.append(inner);
    return bar;
  }

  function renderNotification(item, stack) {
    const toast = el('div', `lm-ann lm-ann-toast lm-ann-${tone(item)}`);
    const inner = el('div', 'lm-ann-inner');
    const body = el('div', 'lm-ann-copy');
    body.style.flexDirection = 'column';
    body.style.alignItems = 'flex-start';
    body.style.gap = '.2rem';
    if (item.title) body.append(el('strong', 'lm-ann-title', item.title));
    if (item.message) body.append(el('span', 'lm-ann-message', item.message));
    if (item.ctaHref && item.ctaLabel) {
      const cta = ctaNode(item);
      if (cta) body.append(cta);
    }
    inner.append(body);
    const close = closeButton(item, () => toast.remove());
    if (close) inner.append(close);
    toast.append(inner);
    stack.append(toast);
  }

  function renderPopup(item) {
    const overlay = el('div', 'lm-ann-popup-overlay');
    const panel = el('div', `lm-ann-popup lm-ann-${tone(item)}`);
    panel.style.position = 'relative';
    const inner = el('div', 'lm-ann-inner');
    if (item.title) inner.append(el('h2', 'lm-ann-title', item.title));
    if (item.message) inner.append(el('p', 'lm-ann-message', item.message));
    inner.querySelectorAll('h2, p').forEach((node) => {
      node.style.margin = '0';
    });
    const cta = ctaNode(item);
    if (cta) inner.append(cta);
    const close = closeButton(item, () => overlay.remove());
    if (close) panel.append(close);
    panel.append(inner);
    overlay.append(panel);
    overlay.addEventListener('click', (event) => {
      if (event.target !== overlay) return;
      if (item.dismissible === false) return;
      rememberDismissal(item);
      overlay.remove();
    });
    document.body.append(overlay);
  }

  function render(items) {
    const active = (Array.isArray(items) ? items : []).filter((item) => item && item.id && !dismissed(item));
    if (!active.length) return;
    injectStyles();

    const topItems = active.filter((item) => item.kind === 'banner' || item.kind === 'ticker');
    if (topItems.length) {
      const host = el('div', 'lm-ann-root');
      const header = document.querySelector('header.site-header') || document.querySelector('header');
      if (header && header.parentNode) header.parentNode.insertBefore(host, header);
      else document.body.prepend(host);
      topItems.forEach((item) => host.append(item.kind === 'ticker' ? renderTicker(item) : renderBanner(item)));
    }

    const notifications = active.filter((item) => item.kind === 'notification');
    if (notifications.length) {
      const stack = el('div', 'lm-ann-stack');
      document.body.append(stack);
      notifications.forEach((item) => renderNotification(item, stack));
    }

    const popup = active.find((item) => item.kind === 'popup');
    if (popup) renderPopup(popup);
  }

  function load() {
    const query = tenant ? `?tenant=${encodeURIComponent(tenant)}` : '';
    fetch(`/api/announcements${query}`, {
      headers: { accept: 'application/json' },
      credentials: 'same-origin',
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        if (payload && Array.isArray(payload.items)) render(payload.items);
      })
      .catch(() => {
        /* notices are an enhancement; never block the page */
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load, { once: true });
  else load();
})();
