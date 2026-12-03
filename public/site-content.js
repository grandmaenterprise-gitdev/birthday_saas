/* Public site content hydration + contact form. Loaded by landing, legal pages. */
(() => {
  'use strict';

  const clean = (value) => (typeof value === 'string' ? value.trim() : '');

  function pageFromPath() {
    const path = String(window.location.pathname || '').replace(/\/+$/, '');
    const dynamic = path.match(/^\/p\/([^/]+)$/i);
    if (dynamic) {
      try {
        return decodeURIComponent(dynamic[1]).toLowerCase();
      } catch {
        return dynamic[1].toLowerCase();
      }
    }
    const slug = path.replace(/^\/+/, '').replace(/\.html$/i, '').toLowerCase();
    return slug && /^[a-z0-9-]+$/.test(slug) ? slug : '';
  }

  const page = document.body.getAttribute('data-content-page') || pageFromPath();
  if (!page) return;

  const buttonIcon = (el) => el.getAttribute('data-cms-icon') || '';

  function setButtonLabel(el, label) {
    if (!label) return;
    el.textContent = label;
    const icon = buttonIcon(el);
    if (!icon) return;
    const span = document.createElement('span');
    span.setAttribute('aria-hidden', 'true');
    span.textContent = icon;
    el.append(' ', span);
  }

  function renderRichHeading(el, value) {
    if (!value) return;
    const words = value.split(/\s+/).filter(Boolean);
    el.textContent = '';
    if (words.length > 2) el.append(`${words.slice(0, -2).join(' ')} `);
    const highlight = document.createElement('span');
    highlight.className = 'highlight';
    highlight.textContent = words.slice(-2).join(' ');
    el.append(highlight);
  }

  function initials(name) {
    return String(name || '?')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join('');
  }

  function renderTestimonials(root, rows) {
    if (!root || !Array.isArray(rows) || !rows.length) return;
    const nodes = rows
      .filter((row) => row && clean(row.quote) && clean(row.name))
      .map((row) => {
        const article = document.createElement('article');
        article.className = 'quote-card';
        const stars = Math.max(1, Math.min(5, Number(row.stars) || 5));
        const starRow = document.createElement('div');
        starRow.className = 'quote-stars';
        starRow.setAttribute('aria-label', `${stars} out of five stars`);
        starRow.textContent = '★'.repeat(stars);
        const quote = document.createElement('blockquote');
        quote.textContent = `“${clean(row.quote)}”`;
        const person = document.createElement('div');
        person.className = 'quote-person';
        const avatar = document.createElement('span');
        avatar.className = 'quote-avatar';
        avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = initials(row.name);
        const meta = document.createElement('div');
        const name = document.createElement('strong');
        name.textContent = clean(row.name);
        const detail = document.createElement('span');
        detail.textContent = clean(row.detail);
        meta.append(name, detail);
        person.append(avatar, meta);
        article.append(starRow, quote, person);
        return article;
      });
    if (nodes.length) root.replaceChildren(...nodes);
  }

  function renderFaqs(root, rows) {
    if (!root || !Array.isArray(rows) || !rows.length) return;
    const nodes = rows
      .filter((row) => row && clean(row.question) && clean(row.answer))
      .map((row) => {
        const details = document.createElement('details');
        details.className = 'faq-item';
        const summary = document.createElement('summary');
        summary.textContent = clean(row.question);
        const answer = document.createElement('div');
        answer.className = 'faq-answer';
        clean(row.answer)
          .split(/\n{2,}/)
          .filter(Boolean)
          .forEach((part) => {
            const p = document.createElement('p');
            p.textContent = part;
            answer.append(p);
          });
        details.append(summary, answer);
        return details;
      });
    if (nodes.length) root.replaceChildren(...nodes);
  }

  function renderSections(root, rows) {
    if (!root || !Array.isArray(rows) || !rows.length) return;
    const nodes = [];
    rows.forEach((row) => {
      if (!row || !clean(row.heading)) return;
      const heading = document.createElement('h2');
      heading.textContent = clean(row.heading);
      nodes.push(heading);
      clean(row.body)
        .split(/\n{2,}/)
        .filter(Boolean)
        .forEach((part) => {
          const p = document.createElement('p');
          p.textContent = part;
          nodes.push(p);
        });
    });
    if (nodes.length) root.replaceChildren(...nodes);
  }

  function renderNavigation(navigation) {
    if (!navigation || typeof navigation !== 'object') return;
    const items = Array.isArray(navigation.footer) ? navigation.footer : [];
    const headerItems = Array.isArray(navigation.header) ? navigation.header : [];
    document.querySelectorAll('[data-cms-nav="footer"]').forEach((root) => {
      const isList = String(root.tagName || '').toUpperCase() === 'UL';
      const nodes = [];
      items.forEach((item, index) => {
        if (!item || !item.href || !item.label) return;
        const link = document.createElement('a');
        link.href = item.href;
        link.textContent = item.label;
        if (isList) {
          const li = document.createElement('li');
          li.append(link);
          nodes.push(li);
        } else {
          if (index) nodes.push(document.createTextNode(' · '));
          nodes.push(link);
        }
      });
      root.replaceChildren(...nodes);
    });
    document.querySelectorAll('[data-cms-nav="header"]').forEach((root) => {
      const nodes = headerItems
        .filter((item) => item && item.href && item.label)
        .map((item) => {
          const link = document.createElement('a');
          link.href = item.href;
          link.textContent = item.label;
          return link;
        });
      root.replaceChildren(...nodes);
    });
  }

  function applyPageMeta(content) {
    if (!content || typeof content !== 'object') return;
    const heading = clean(content.seoTitle || (page === 'landing' ? '' : content.heading));
    if (heading) document.title = heading.includes('Little Munchkins') ? heading : `${heading} — Little Munchkins`;
    const description = clean(content.seoDescription || content.intro);
    const meta = document.querySelector('meta[name="description"]');
    if (meta && description) meta.setAttribute('content', description.slice(0, 320));
    if (content.status === 'draft') {
      const error = document.getElementById('page-error');
      if (error) error.hidden = false;
    }
  }

  function hydrate(content, navigation) {
    if (!content || typeof content !== 'object') return;
    applyPageMeta(content);
    renderNavigation(navigation);

    document.querySelectorAll('[data-cms]').forEach((el) => {
      const value = content[el.getAttribute('data-cms')];
      if (clean(value)) el.textContent = value;
    });

    document.querySelectorAll('[data-cms-rich]').forEach((el) => {
      renderRichHeading(el, clean(content[el.getAttribute('data-cms-rich')]));
    });

    document.querySelectorAll('[data-cms-href]').forEach((el) => {
      const value = clean(content[el.getAttribute('data-cms-href')]);
      if (value) el.setAttribute('href', value);
    });

    document.querySelectorAll('[data-cms-label]').forEach((el) => {
      setButtonLabel(el, clean(content[el.getAttribute('data-cms-label')]));
    });

    document.querySelectorAll('[data-cms-email]').forEach((el) => {
      const value = clean(content[el.getAttribute('data-cms-email')]);
      if (!value) return;
      el.textContent = value;
      el.setAttribute('href', `mailto:${value}`);
    });

    if (page === 'landing') {
      renderTestimonials(document.querySelector('[data-cms-list="testimonials"]'), content.testimonials);
      renderFaqs(document.querySelector('[data-cms-list="faqs"]'), content.faqs);
    }

    if (Array.isArray(content.sections)) {
      renderSections(document.querySelector('[data-cms-list="sections"]'), content.sections);
    }
  }


  function wireContactForm() {
    const form = document.getElementById('contact-form');
    if (!form) return;
    const status = document.getElementById('contact-status');
    const button = form.querySelector('button[type="submit"]');

    function show(message, tone) {
      if (!status) return;
      status.textContent = message;
      status.className = `form-status ${tone || ''}`.trim();
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!form.reportValidity()) return;
      const data = Object.fromEntries(new FormData(form).entries());
      if (button) {
        button.disabled = true;
        button.textContent = 'Sending…';
      }
      show('Sending your message…', '');
      try {
        const response = await fetch('/api/support/tickets', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(data),
        });
        let payload = {};
        try {
          payload = await response.json();
        } catch (error) {
          payload = {};
        }
        if (!response.ok) {
          throw new Error(payload.error || 'We could not send your message. Please try again.');
        }
        form.reset();
        show(
          payload.reference
            ? `Thank you! We received your message (${payload.reference}) and will reply by email.`
            : 'Thank you! We received your message and will reply by email.',
          'success'
        );
      } catch (error) {
        show(error && error.message ? error.message : 'We could not send your message. Please try again.', 'error');
      } finally {
        if (button) {
          button.disabled = false;
          button.textContent = 'Send message';
        }
      }
    });
  }

  wireContactForm();

  fetch(`/api/content?page=${encodeURIComponent(page)}`, {
    headers: { accept: 'application/json' },
    credentials: 'same-origin',
  })
    .then((response) => (response.ok ? response.json() : null))
    .then((payload) => {
      if (!payload || !payload.page) {
        const error = document.getElementById('page-error');
        if (error) error.hidden = false;
        const title = document.querySelector('[data-cms="heading"]');
        if (title) title.textContent = 'Page not found';
        return;
      }
      hydrate(payload.page, payload.navigation);
    })
    .catch(() => {
      /* Static copy is the fallback when the content API is unavailable. */
    });
})();

