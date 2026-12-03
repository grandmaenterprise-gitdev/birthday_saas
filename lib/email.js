'use strict';

/**
 * Transactional email.
 *
 * The Super Admin can make any configured provider active in
 * Settings -> Email & SMS. HTTP providers (Resend, Brevo, SendGrid, Mailgun,
 * Postmark) use their JSON APIs; Zoho, Microsoft 365, Google Workspace, Amazon
 * SES and custom SMTP use lib/smtp-client.js. When no provider is configured the
 * original Resend environment fallback still works:
 *
 *   RESEND_API_KEY=re_...
 *   EMAIL_FROM=hello@littlemunchkins.in
 *   EMAIL_FROM_NAME=Little Munchkins
 *
 * Email is deliberately best-effort: a missing key or an outage must never
 * roll back a paid tenant. When nothing can send, the welcome details are printed
 * to the server log (never to an API response) so beta orders can be handled by hand.
 */

const { providerDefinition, providerConfigured } = require('./provider-catalog');
const { sendSmtp } = require('./smtp-client');

const clean = (value, max = 400) => String(value === undefined || value === null ? '' : value).trim().slice(0, max);
const stripHeader = (value, max = 500) => clean(value, max).replace(/[\r\n]+/g, ' ');

const escapeHtml = (value) =>
  clean(value, 2000).replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });

const money = (amount, currency = 'INR') => {
  const number = Number(amount) || 0;
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: currency || 'INR',
      maximumFractionDigits: 0,
    }).format(number);
  } catch {
    return `₹${Math.round(number)}`;
  }
};

let cachedKey = '';
let cachedClient = null;
let providerResolver = null;

/**
 * Server boot installs a resolver so this module can read the Super Admin's
 * active provider without importing Express, the store or phase4.
 */
function setProviderResolver(resolver) {
  providerResolver = typeof resolver === 'function' ? resolver : null;
}

async function activeProvider() {
  if (!providerResolver) return null;
  try {
    const doc = await providerResolver();
    if (!doc || typeof doc !== 'object') return null;
    const source = doc.providers && typeof doc.providers === 'object' ? doc.providers : doc;
    const active = doc.active && typeof doc.active === 'object' ? doc.active : {};
    const id = clean(active.email, 40).toLowerCase();
    const def = providerDefinition(id);
    if (!def || def.channel !== 'email') return null;
    const raw = source[def.id];
    if (!raw || typeof raw !== 'object') return null;
    const credentialsSource = raw.credentials && typeof raw.credentials === 'object' ? raw.credentials : raw;
    const configSource = raw.config && typeof raw.config === 'object' ? raw.config : raw;
    const credentials = {};
    for (const field of def.fields) credentials[field.key] = clean(credentialsSource[field.key], 4000);
    const config = { ...(def.defaultConfig || {}) };
    for (const field of def.configFields) {
      const value = clean(configSource[field.key], 240);
      if (value) config[field.key] = value;
    }
    const record = {
      enabled: raw.enabled === undefined ? def.defaultEnabled : Boolean(raw.enabled),
      credentials,
      config,
    };
    return record.enabled && providerConfigured(def, record) ? { def, record } : null;
  } catch (err) {
    console.warn(`[email] could not resolve the active provider (${err.message})`);
    return null;
  }
}

function fromEmailFor(record = {}) {
  const config = record.config || {};
  return clean(config.fromAddress || process.env.EMAIL_FROM, 200) || 'hello@littlemunchkins.in';
}

function fromNameFor(record = {}) {
  const config = record.config || {};
  return clean(config.fromName || process.env.EMAIL_FROM_NAME, 120) || 'Little Munchkins';
}

function fromFor(record = {}) {
  return `${stripHeader(fromNameFor(record), 120)} <${stripHeader(fromEmailFor(record), 200)}>`;
}

function replyToFor(record = {}) {
  const config = record.config || {};
  return (
    stripHeader(process.env.EMAIL_REPLY_TO || config.fromAddress || process.env.EMAIL_FROM, 200) ||
    'hello@littlemunchkins.in'
  );
}

function smtpOptions(record = {}) {
  const config = record.config || {};
  const flag = String(config.secure || '').toLowerCase();
  return {
    host: clean(config.host, 300),
    port: Number(config.port) || (['true', '1', 'yes', 'on'].includes(flag) ? 465 : 587),
    secure: ['true', '1', 'yes', 'on'].includes(flag),
    user: clean((record.credentials || {}).user, 500),
    password: String((record.credentials || {}).password || ''),
  };
}

async function responseError(response, provider) {
  let detail = '';
  try {
    detail = await response.text();
  } catch {
    detail = '';
  }
  throw new Error(`${provider} refused the email (HTTP ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ''})`);
}



/** Lazily creates one Resend client; null means "log instead of sending". */
async function deliverWithHttp(def, record, { recipient, subject, html, text }) {
  const credentials = record.credentials || {};
  const config = record.config || {};
  const from = fromFor(record);
  const replyTo = replyToFor(record);
  if (def.id === 'resend') {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${credentials.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to: [recipient], reply_to: replyTo, subject, html, text }),
    });
    if (!response.ok) await responseError(response, def.name);
    const payload = await response.json().catch(() => ({}));
    return { id: payload.id || '' };
  }
  if (def.id === 'brevo') {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': credentials.apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { email: fromEmailFor(record), name: fromNameFor(record) },
        to: [{ email: recipient }],
        replyTo: { email: replyTo },
        subject,
        htmlContent: html,
        textContent: text,
      }),
    });
    if (!response.ok) await responseError(response, def.name);
    const payload = await response.json().catch(() => ({}));
    return { id: payload.messageId || '' };
  }
  if (def.id === 'sendgrid') {
    const response = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: { authorization: `Bearer ${credentials.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: recipient }] }],
        from: { email: fromEmailFor(record), name: fromNameFor(record) },
        reply_to: { email: replyTo },
        subject,
        content: [
          { type: 'text/plain', value: text || '' },
          { type: 'text/html', value: html || text || '' },
        ],
      }),
    });
    if (!response.ok) await responseError(response, def.name);
    return { id: response.headers.get('x-message-id') || '' };
  }

  if (def.id === 'mailgun') {
    const host = /^(eu|europe)$/i.test(config.region || '') ? 'api.eu.mailgun.net' : 'api.mailgun.net';
    const domain = clean(config.domain, 300);
    if (!domain) throw new Error('Mailgun needs a sending domain.');
    const body = new URLSearchParams({ from, to: recipient, subject, html: html || text || '', text: text || '' });
    if (replyTo) body.set('h:Reply-To', replyTo);
    const response = await fetch(`https://${host}/v3/${encodeURIComponent(domain)}/messages`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`api:${credentials.apiKey}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body,
    });
    if (!response.ok) await responseError(response, def.name);
    const payload = await response.json().catch(() => ({}));
    return { id: payload.id || '' };
  }
  if (def.id === 'postmark') {
    const response = await fetch('https://api.postmarkapp.com/email', {
      method: 'POST',
      headers: {
        'x-postmark-server-token': credentials.serverToken,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        From: fromEmailFor(record),
        To: recipient,
        ReplyTo: replyTo,
        Subject: subject,
        HtmlBody: html || text || '',
        TextBody: text || '',
        MessageStream: config.messageStream || 'outbound',
      }),
    });
    if (!response.ok) await responseError(response, def.name);
    const payload = await response.json().catch(() => ({}));
    return { id: payload.MessageID || '' };
  }
  throw new Error(`No HTTP delivery adapter for ${def.name}.`);
}

async function deliverWithProvider(def, record, message) {
  if (def.transport === 'smtp') {
    const result = await sendSmtp({
      ...smtpOptions(record),
      from: fromFor(record),
      to: message.recipient,
      subject: message.subject,
      html: message.html,
      text: message.text,
      replyTo: replyToFor(record),
    });
    return { id: result.id || '' };
  }
  return deliverWithHttp(def, record, message);
}


function resendClient() {
  const key = clean(process.env.RESEND_API_KEY, 200);
  if (!key) return null;
  if (cachedClient && cachedKey === key) return cachedClient;
  try {
    const { Resend } = require('resend');
    cachedClient = new Resend(key);
    cachedKey = key;
    return cachedClient;
  } catch (err) {
    console.warn(`[email] Resend SDK could not load: ${err.message}`);
    return null;
  }
}

function fromAddress() {
  const address = clean(process.env.EMAIL_FROM, 200) || 'hello@littlemunchkins.in';
  const name = clean(process.env.EMAIL_FROM_NAME, 120) || 'Little Munchkins';
  return `${name} <${address}>`;
}

function replyToAddress() {
  return clean(process.env.EMAIL_REPLY_TO, 200) || clean(process.env.EMAIL_FROM, 200) || 'hello@littlemunchkins.in';
}

function skipped(fallback) {
  console.log('[email] No active email provider and RESEND_API_KEY is not set - no email was sent.');
  if (fallback && typeof fallback === 'object') {
    Object.entries(fallback).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') console.log(`[email] ${key}: ${value}`);
    });
  }
  return { ok: false, skipped: true, reason: 'No active email provider' };
}

async function deliver({ to, subject, html, text, fallback }) {
  const recipient = clean(to, 200);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    return { ok: false, skipped: true, reason: 'A valid recipient email is required' };
  }

  const active = await activeProvider();
  if (active) {
    try {
      const result = await deliverWithProvider(active.def, active.record, {
        recipient,
        subject: stripHeader(subject, 300) || 'Little Munchkins',
        html,
        text,
      });
      return { ok: true, id: result.id || '', provider: active.def.id };
    } catch (err) {
      console.warn(`[email] ${active.def.name} delivery failed: ${err.message}`);
      throw err;
    }
  }

  const client = resendClient();
  if (!client) return skipped({ ...fallback, to: recipient });

  const result = await client.emails.send({
    from: fromAddress(),
    reply_to: replyToAddress(),
    to: [recipient],
    subject,
    html,
    text,
  });

  if (result && result.error) {
    throw new Error(result.error.message || 'Resend refused the email');
  }
  return { ok: true, id: result && result.data ? result.data.id : '' };
}

function welcomeHtml({ parentName, childName, siteUrl, dashboardUrl, password, autoLoginUrl }) {
  const parent = escapeHtml(parentName || 'there');
  const child = escapeHtml(childName || 'your little one');
  const site = escapeHtml(siteUrl);
  const dashboard = escapeHtml(dashboardUrl);
  const login = escapeHtml(autoLoginUrl);
  const visiblePassword = escapeHtml(password);

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Your Little Munchkins site is live</title>
  </head>
  <body style="margin:0;padding:32px 14px;background:#FFF7FB;font-family:'Nunito','Segoe UI',Arial,sans-serif;color:#2A1A30;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:22px;padding:36px 30px;box-shadow:0 12px 32px rgba(122,90,248,0.12);">
      <p style="margin:0 0 8px;font-size:13px;letter-spacing:.12em;text-transform:uppercase;color:#7A5AF8;font-weight:700;">Little Munchkins</p>
      <h1 style="margin:0 0 18px;font-family:'Fredoka','Trebuchet MS',Arial,sans-serif;color:#FF6B9D;font-size:28px;line-height:1.25;">🎉 Welcome, ${parent}!</h1>
      <p style="margin:0 0 18px;font-size:16px;line-height:1.65;">Your birthday site for <strong>${child}</strong> is live and ready to share.</p>

      <div style="background:#FFF0F6;border-radius:14px;padding:18px 20px;margin:22px 0;">
        <p style="margin:0 0 7px;font-size:13px;color:#6B5673;">Your site URL</p>
        <a href="${site}" style="color:#E9407B;font-size:17px;font-weight:700;word-break:break-all;text-decoration:none;">${site}</a>
      </div>

      <div style="background:#F7F4FF;border-radius:14px;padding:18px 20px;margin:22px 0;">
        <p style="margin:0 0 8px;font-size:13px;color:#6B5673;">Your dashboard password (save this)</p>
        <code style="display:inline-block;background:#ffffff;padding:9px 13px;border-radius:8px;font-size:17px;font-weight:700;color:#2A1A30;letter-spacing:.04em;">${visiblePassword}</code>
        <p style="margin:10px 0 0;font-size:12px;color:#8A7893;">Dashboard: <a href="${dashboard}" style="color:#7A5AF8;">${dashboard}</a></p>
      </div>

      <p style="margin:22px 0 14px;text-align:center;">
        <a href="${login}" style="display:inline-block;background:#FF6B9D;color:#ffffff;padding:14px 30px;border-radius:999px;text-decoration:none;font-weight:800;font-size:16px;">Go to Dashboard →</a>
      </p>
      <p style="margin:0 0 24px;text-align:center;font-size:12px;color:#8A7893;">This sign-in link works once and expires in 24 hours. The password above always works.</p>

      <div style="border-top:1px solid #F0E6F5;padding-top:20px;">
        <p style="margin:0 0 8px;font-size:15px;font-weight:700;">Your next three steps</p>
        <ol style="margin:0;padding-left:20px;font-size:14px;line-height:1.75;color:#5E4A68;">
          <li>Paste your Google Drive photo folder link.</li>
          <li>Add your guest list.</li>
          <li>Share the site URL on WhatsApp.</li>
        </ol>
      </div>

      <p style="margin:30px 0 0;padding-top:18px;border-top:1px solid #F0E6F5;text-align:center;font-size:12px;line-height:1.7;color:#A09AB5;">
        Questions? Reply to this email.<br />
        Little Munchkins · Made with ♥ in India
      </p>
    </div>
  </body>
</html>`;
}

async function sendWelcomeEmail({
  to,
  parentName,
  childName,
  siteUrl,
  dashboardUrl,
  password,
  loginToken,
} = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'No parent email address on the order' };

  const autoLoginUrl = withQueryParam(dashboardUrl, 'token', loginToken || '');
  const html = welcomeHtml({ parentName, childName, siteUrl, dashboardUrl, password, autoLoginUrl });
  const text = [
    `Welcome to Little Munchkins, ${clean(parentName, 120) || 'there'}!`,
    '',
    `Your site for ${clean(childName, 60) || 'your little one'} is live:`,
    siteUrl,
    '',
    `Dashboard: ${dashboardUrl}`,
    `Password: ${clean(password, 120)}`,
    `One-time sign-in: ${autoLoginUrl}`,
    '',
    'Next steps: paste a Drive photo folder, add your guest list, then share the site URL.',
    '',
    'Little Munchkins · Made with love in India',
  ].join('\n');

  return deliver({
    to: email,
    subject: `🎉 ${clean(childName, 60) || 'Your child'}'s birthday site is live!`,
    html,
    text,
    fallback: {
      to: email,
      siteUrl,
      dashboardUrl,
      password,
      autoLoginUrl,
    },
  });
}

async function sendPaymentReceipt({ to, parentName, orderId, amount, currency = 'INR', planName, paidAt } = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'No parent email address on the order' };

  const parent = escapeHtml(parentName || 'there');
  const reference = escapeHtml(orderId || '—');
  const plan = escapeHtml(planName || 'Birthday website');
  const total = money(amount, currency);
  const when = paidAt ? new Date(paidAt) : new Date();
  const paidLabel = Number.isFinite(when.getTime())
    ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(when)
    : '';

  const html = `<!DOCTYPE html>
<html lang="en">
  <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
  <body style="margin:0;padding:32px 14px;background:#FFF7FB;font-family:'Nunito','Segoe UI',Arial,sans-serif;color:#2A1A30;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:22px;padding:36px 30px;box-shadow:0 12px 32px rgba(122,90,248,0.12);">
      <p style="margin:0 0 8px;font-size:13px;letter-spacing:.12em;text-transform:uppercase;color:#7A5AF8;font-weight:700;">Payment receipt</p>
      <h1 style="margin:0 0 18px;font-family:'Fredoka','Trebuchet MS',Arial,sans-serif;color:#2A1A30;font-size:26px;">Thank you, ${parent} 🧾</h1>
      <p style="margin:0 0 20px;font-size:15px;line-height:1.65;color:#5E4A68;">We received your payment. Your Little Munchkins site is being set up now.</p>
      <table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;">
        <tr><td style="padding:10px 0;color:#8A7893;">Plan</td><td style="padding:10px 0;text-align:right;font-weight:700;">${plan}</td></tr>
        <tr><td style="padding:10px 0;color:#8A7893;">Order</td><td style="padding:10px 0;text-align:right;">${reference}</td></tr>
        ${paidLabel ? `<tr><td style="padding:10px 0;color:#8A7893;">Paid</td><td style="padding:10px 0;text-align:right;">${escapeHtml(paidLabel)}</td></tr>` : ''}
        <tr><td style="padding:14px 0;border-top:1px solid #F0E6F5;font-size:16px;font-weight:700;">Total</td><td style="padding:14px 0;border-top:1px solid #F0E6F5;text-align:right;font-size:18px;font-weight:800;color:#E9407B;">${escapeHtml(total)}</td></tr>
      </table>
      <p style="margin:24px 0 0;font-size:12px;line-height:1.7;color:#A09AB5;">This is an automated receipt for a one-time digital service. No physical goods are shipped. Keep this email for your records.</p>
    </div>
  </body>
</html>`;

  return deliver({
    to: email,
    subject: `Your Little Munchkins receipt · ${total}`,
    html,
    text: `Payment receipt\n\nParent: ${clean(parentName, 120)}\nPlan: ${clean(planName, 120)}\nOrder: ${clean(orderId, 120)}\nTotal: ${total}\nPaid: ${paidLabel}\n\nLittle Munchkins`,
    fallback: { to: email, orderId, amount: total, planName },
  });
}

/* ----------------------------- marketplace email ---------------------------- */

const emailShell = (eyebrow, title, body, footer) => `<!DOCTYPE html>
<html lang="en">
  <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
  <body style="margin:0;padding:32px 14px;background:#FFF7FB;font-family:'Nunito','Segoe UI',Arial,sans-serif;color:#2A1A30;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:22px;padding:34px 30px;box-shadow:0 12px 32px rgba(122,90,248,0.12);">
      <p style="margin:0 0 8px;font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#9A4506;font-weight:700;">${escapeHtml(eyebrow)}</p>
      <h1 style="margin:0 0 18px;font-family:'Fredoka','Trebuchet MS',Arial,sans-serif;font-size:25px;">${title}</h1>
      ${body}
      <p style="margin:24px 0 0;font-size:12px;line-height:1.7;color:#A09AB5;">${footer || 'Little Munchkins · Return gifts that make little faces light up.'}</p>
    </div>
  </body>
</html>`;

const orderLines = (items) =>
  (Array.isArray(items) ? items : [])
    .map(
      (item) =>
        `<tr><td style="padding:8px 0;color:#5E4A68;">${escapeHtml(item.name)} × ${escapeHtml(item.qty)}</td><td style="padding:8px 0;text-align:right;font-weight:600;">${escapeHtml(money(item.lineTotal))}</td></tr>`
    )
    .join('');

async function sendVendorApplicationReceived({ to, contactName, businessName, applicationId } = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'No vendor email address' };
  const name = escapeHtml(contactName || 'there');
  const business = escapeHtml(businessName || 'your business');
  const reference = escapeHtml(applicationId || '—');
  const html = emailShell(
    'Vendor application',
    `Thanks, ${name} 🧸`,
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">We received the application for <strong>${business}</strong>. Our team reviews new partners within 2 working days.</p>
     <p style="margin:0 0 8px;font-size:13px;color:#8A7893;">Application reference</p>
     <p style="margin:0 0 16px;font-family:Consolas,monospace;font-size:13px;">${reference}</p>
     <p style="margin:0;font-size:13px;line-height:1.65;color:#8A7893;">We will email your login details once the application is approved.</p>`
  );
  return deliver({
    to: email,
    subject: 'We received your Little Munchkins vendor application',
    html,
    text: `Vendor application received\n\nBusiness: ${clean(businessName, 120)}\nReference: ${clean(applicationId, 120)}\n\nWe will email your login details once approved.`,
    fallback: { to: email, applicationId },
  });
}

async function sendVendorApproved({ to, contactName, businessName, email, password, loginUrl, commissionRate } = {}) {
  const recipient = clean(to, 200);
  if (!recipient) return { ok: false, skipped: true, reason: 'No vendor email address' };
  const name = escapeHtml(contactName || 'there');
  const business = escapeHtml(businessName || 'your shop');
  const rate = `${Math.round((Number(commissionRate) || 0.15) * 100)}%`;
  const html = emailShell(
    'You are approved',
    `Welcome aboard, ${name} 🎉`,
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;"><strong>${business}</strong> is now an approved Little Munchkins vendor. You can add products, manage orders and track earnings from your dashboard.</p>
     <table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;background:#FFF8F2;border-radius:14px;padding:12px;">
       <tr><td style="padding:10px 14px;color:#8A7893;">Login email</td><td style="padding:10px 14px;text-align:right;font-weight:700;">${escapeHtml(email || recipient)}</td></tr>
       <tr><td style="padding:10px 14px;color:#8A7893;">Temporary password</td><td style="padding:10px 14px;text-align:right;font-weight:700;font-family:Consolas,monospace;">${escapeHtml(password || '')}</td></tr>
       <tr><td style="padding:10px 14px;color:#8A7893;">Commission</td><td style="padding:10px 14px;text-align:right;font-weight:700;">${escapeHtml(rate)} per sale</td></tr>
     </table>
     <p style="margin:20px 0 0;"><a href="${escapeHtml(loginUrl || '')}" style="display:inline-block;background:#9A4506;color:#fff;text-decoration:none;padding:12px 22px;border-radius:12px;font-weight:700;">Open vendor dashboard</a></p>
     <p style="margin:16px 0 0;font-size:12px;line-height:1.65;color:#A09AB5;">Please change the temporary password after your first sign-in. Payouts are processed monthly with a 15-day hold.</p>`
  );
  return deliver({
    to: recipient,
    subject: `You're approved · ${clean(businessName, 120)} on Little Munchkins`,
    html,
    text: `Vendor approved\n\nBusiness: ${clean(businessName, 120)}\nLogin: ${clean(email || recipient, 200)}\nTemporary password: ${clean(password, 120)}\nCommission: ${rate}\nDashboard: ${clean(loginUrl, 500)}`,
    fallback: { to: recipient, loginUrl, email: email || recipient, password },
  });
}

/**
 * `dashboardUrl` may already carry a query (`/admin?site=<slug>`), so the token
 * is appended with the right separator - a second `?` would hide both params.
 */
function withQueryParam(url, key, value) {
  const text = String(url || '');
  if (!text) return '';
  const separator = text.includes('?') ? '&' : '?';
  return `${text}${separator}${key}=${encodeURIComponent(value === undefined || value === null ? '' : value)}`;
}

/** Renders the welcome email without sending it (used for visual QA/tests). */
function renderWelcomeEmail({ parentName, childName, siteUrl, dashboardUrl, password, loginToken } = {}) {
  return welcomeHtml({
    parentName,
    childName,
    siteUrl,
    dashboardUrl,
    password,
    autoLoginUrl: withQueryParam(dashboardUrl, 'token', loginToken || ''),
  });
}

async function sendVendorNewOrder({ to, businessName, order } = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'No vendor email address' };
  const id = escapeHtml(order && order.id);
  const total = money(order && order.total);
  const body = `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">A parent just placed an order with <strong>${escapeHtml(businessName || 'your shop')}</strong>.</p>
    <table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;">${orderLines(order && order.items)}
    <tr><td style="padding:14px 0;border-top:1px solid #F0E6F5;font-weight:700;">Order total</td><td style="padding:14px 0;border-top:1px solid #F0E6F5;text-align:right;font-weight:800;color:#9A4506;">${escapeHtml(total)}</td></tr></table>
    <p style="margin:16px 0 0;font-size:13px;color:#8A7893;">Order ${id}. Open your dashboard to accept and ship it.</p>`;
  return deliver({
    to: email,
    subject: `New marketplace order ${clean(order && order.id, 120)}`,
    html: emailShell('New order', 'You have a new order 📦', body),
    text: `New order\n\nOrder: ${clean(order && order.id, 120)}\nTotal: ${total}\n\nOpen your vendor dashboard to process it.`,
    fallback: { to: email, orderId: order && order.id, total },
  });
}

async function sendBuyerOrderConfirmation({ to, name, orders, amount } = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'No buyer email address' };
  const list = Array.isArray(orders) ? orders : [];
  const rows = list
    .map(
      (order) =>
        `<tr><td style="padding:10px 0;color:#8A7893;">${escapeHtml(order.id)}</td><td style="padding:10px 0;text-align:right;font-weight:700;">${escapeHtml(money(order.total))}</td></tr>`
    )
    .join('');
  const body = `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">Thank you, ${escapeHtml(name || 'there')}! Your return gifts are on their way to the vendors.</p>
    <table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;">${rows}
    <tr><td style="padding:14px 0;border-top:1px solid #F0E6F5;font-size:16px;font-weight:700;">Paid</td><td style="padding:14px 0;border-top:1px solid #F0E6F5;text-align:right;font-size:18px;font-weight:800;color:#9A4506;">${escapeHtml(money(amount))}</td></tr></table>
    <p style="margin:16px 0 0;font-size:13px;line-height:1.65;color:#8A7893;">Track each order from the Gift Shop → My Orders section of your dashboard.</p>`;
  return deliver({
    to: email,
    subject: 'Your Little Munchkins gift shop order',
    html: emailShell('Order confirmed', 'Your gifts are booked 🎁', body),
    text: `Order confirmed\n\n${list.map((order) => `${order.id}: ${money(order.total)}`).join('\n')}\nPaid: ${money(amount)}`,
    fallback: { to: email, orders: list.map((order) => order.id), amount },
  });
}

async function sendOrderStatusUpdate({ to, name, order, status, trackingNumber } = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'No buyer email address' };
  const labels = {
    processing: 'is being packed',
    shipped: 'has been shipped',
    delivered: 'has been delivered',
    cancelled: 'was cancelled',
    refunded: 'was refunded',
  };
  const label = labels[status] || `is now ${status}`;
  const body = `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">Hi ${escapeHtml(name || 'there')}, order <strong>${escapeHtml(order && order.id)}</strong> ${escapeHtml(label)}.</p>
    ${trackingNumber ? `<p style="margin:0 0 16px;font-size:14px;">Tracking number: <strong>${escapeHtml(trackingNumber)}</strong></p>` : ''}
    <p style="margin:0;font-size:13px;color:#8A7893;">You can see the latest status in your parent dashboard.</p>`;
  return deliver({
    to: email,
    subject: `Order ${clean(order && order.id, 120)} ${label}`,
    html: emailShell('Order update', 'A little update 📬', body),
    text: `Order ${clean(order && order.id, 120)} ${label}.${trackingNumber ? ` Tracking: ${clean(trackingNumber, 120)}` : ''}`,
    fallback: { to: email, orderId: order && order.id, status, trackingNumber },
  });
}


/* ------------------------------- partner email ------------------------------ */

async function sendPartnerApplicationReceived({ to, contactName, businessName, applicationId } = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'No partner email address' };
  const name = escapeHtml(contactName || 'there');
  const business = escapeHtml(businessName || 'your business');
  const html = emailShell(
    'Partner programme',
    `Thanks, ${name} 🤝`,
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">We received the partner application for <strong>${business}</strong>. Our team reviews new partners within 2 working days.</p>
     <p style="margin:0 0 8px;font-size:13px;color:#8A7893;">Application reference</p>
     <p style="margin:0 0 16px;font-family:Consolas,monospace;font-size:13px;">${escapeHtml(applicationId || '—')}</p>
     <p style="margin:0;font-size:13px;line-height:1.65;color:#8A7893;">Once approved you will receive a referral code, a share link and your dashboard login.</p>`
  );
  return deliver({
    to: email,
    subject: 'We received your Little Munchkins partner application',
    html,
    text: `Partner application received\n\nBusiness: ${clean(businessName, 120)}\nReference: ${clean(applicationId, 120)}\n\nWe will email your referral code and login once approved.`,
    fallback: { to: email, applicationId },
  });
}

async function sendPartnerApproved({
  to,
  contactName,
  businessName,
  email,
  password,
  referralCode,
  loginUrl,
  commissionLabel,
} = {}) {
  const recipient = clean(to, 200);
  if (!recipient) return { ok: false, skipped: true, reason: 'No partner email address' };
  const name = escapeHtml(contactName || 'there');
  const business = escapeHtml(businessName || 'your business');
  const code = escapeHtml(referralCode || '');
  const html = emailShell(
    'Welcome to the partner programme',
    `You are approved, ${name} 🎉`,
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;"><strong>${business}</strong> is now an approved Little Munchkins partner. Share your referral link with parents — when their site goes live, your commission starts its hold period.</p>
     <div style="background:#E8F5F4;border-radius:14px;padding:18px 20px;margin:22px 0;text-align:center;">
       <p style="margin:0 0 6px;font-size:13px;color:#4C6B69;">Your referral code</p>
       <p style="margin:0;font-family:Consolas,monospace;font-size:28px;font-weight:800;letter-spacing:.14em;color:#0B6B6A;">${code}</p>
       <p style="margin:10px 0 0;font-size:13px;color:#4C6B69;">Dashboard: <a href="${escapeHtml(loginUrl || '')}" style="color:#0B6B6A;">${escapeHtml(loginUrl || '')}</a></p>
     </div>
     <table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;background:#F7FBFA;border-radius:14px;padding:12px;">
       <tr><td style="padding:10px 14px;color:#8A7893;">Login email</td><td style="padding:10px 14px;text-align:right;font-weight:700;">${escapeHtml(email || recipient)}</td></tr>
       <tr><td style="padding:10px 14px;color:#8A7893;">Temporary password</td><td style="padding:10px 14px;text-align:right;font-weight:700;font-family:Consolas,monospace;">${escapeHtml(password || '')}</td></tr>
       <tr><td style="padding:10px 14px;color:#8A7893;">Commission</td><td style="padding:10px 14px;text-align:right;font-weight:700;">${escapeHtml(commissionLabel || '10% of subscription revenue')}</td></tr>
     </table>
     <p style="margin:20px 0 0;"><a href="${escapeHtml(loginUrl || '')}" style="display:inline-block;background:#0B6B6A;color:#fff;text-decoration:none;padding:12px 22px;border-radius:12px;font-weight:700;">Open partner dashboard</a></p>
     <p style="margin:16px 0 0;font-size:12px;line-height:1.65;color:#A09AB5;">Please change the temporary password after your first sign-in. Commission becomes payable after a 15-day hold, with a minimum payout of ₹1,000.</p>`
  );
  return deliver({
    to: recipient,
    subject: `You're approved · ${clean(businessName, 120)} on Little Munchkins`,
    html,
    text: `Partner approved\n\nBusiness: ${clean(businessName, 120)}\nReferral code: ${clean(referralCode, 20)}\nLogin: ${clean(email || recipient, 200)}\nTemporary password: ${clean(password, 120)}\nDashboard: ${clean(loginUrl, 500)}`,
    fallback: { to: recipient, loginUrl, email: email || recipient, password, referralCode },
  });
}

async function sendPartnerCommissionEarned({
  to,
  contactName,
  businessName,
  commissionAmount,
  grossAmount,
  parentLabel,
  holdUntil,
  dashboardUrl,
} = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'No partner email address' };
  const earned = money(commissionAmount);
  const gross = money(grossAmount);
  const when = holdUntil ? new Date(holdUntil) : null;
  const holdText =
    when && Number.isFinite(when.getTime())
      ? when.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })
      : '';
  const html = emailShell(
    'Commission earned',
    `🎉 You earned ${escapeHtml(money(earned))}`,
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">${escapeHtml(parentLabel || 'A parent you referred')} just launched a Little Munchkins site${businessName ? ` thanks to <strong>${escapeHtml(businessName)}</strong>` : ''}.</p>
     <table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;background:#F7FBFA;border-radius:14px;padding:12px;">
       <tr><td style="padding:10px 14px;color:#8A7893;">Subscription paid</td><td style="padding:10px 14px;text-align:right;font-weight:700;">${escapeHtml(money(gross))}</td></tr>
       <tr><td style="padding:10px 14px;color:#8A7893;">Your commission</td><td style="padding:10px 14px;text-align:right;font-weight:800;color:#0B6B6A;">${escapeHtml(money(earned))}</td></tr>
       ${holdText ? `<tr><td style="padding:10px 14px;color:#8A7893;">Payable from</td><td style="padding:10px 14px;text-align:right;font-weight:700;">${escapeHtml(holdText)}</td></tr>` : ''}
     </table>
     <p style="margin:20px 0 0;"><a href="${escapeHtml(dashboardUrl || '')}" style="display:inline-block;background:#0B6B6A;color:#fff;text-decoration:none;padding:12px 22px;border-radius:12px;font-weight:700;">See your earnings</a></p>`
  );
  return deliver({
    to: email,
    subject: `🎉 You earned ${money(earned)} from a new referral`,
    html,
    text: `Commission earned\n\nPaid: ${money(gross)}\nCommission: ${money(earned)}\n${holdText ? `Payable from: ${holdText}\n` : ''}Dashboard: ${clean(dashboardUrl, 500)}`,
    fallback: { to: email, commissionAmount: earned, grossAmount: gross, holdUntil },
  });
}

async function sendDelegatedSiteLive({ to, parentName, childName, siteUrl, dashboardUrl, partnerName } = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'No parent email address' };
  const name = escapeHtml(parentName || 'there');
  const child = escapeHtml(childName || 'your little one');
  const html = emailShell(
    'Your site is live',
    `Your site is live, ${name} 🎈`,
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">The birthday site for <strong>${child}</strong> is ready to share. ${partnerName ? `${escapeHtml(partnerName)} set it up for you and has management access for 90 days.` : ''}</p>
     <div style="background:#FFF0F6;border-radius:14px;padding:18px 20px;margin:22px 0;">
       <p style="margin:0 0 7px;font-size:13px;color:#6B5673;">Your site URL</p>
       <a href="${escapeHtml(siteUrl || '')}" style="color:#E9407B;font-size:17px;font-weight:700;word-break:break-all;text-decoration:none;">${escapeHtml(siteUrl || '')}</a>
       <p style="margin:10px 0 0;font-size:13px;color:#6B5673;">Dashboard: <a href="${escapeHtml(dashboardUrl || '')}" style="color:#7A5AF8;">${escapeHtml(dashboardUrl || '')}</a></p>
     </div>
     <p style="margin:0;font-size:13px;line-height:1.65;color:#8A7893;">You own this site and can sign in at any time. Open Dashboard → Partners to see who has access and remove it whenever you like.</p>`
  );
  return deliver({
    to: email,
    subject: `Your Little Munchkins site for ${clean(childName, 60)} is live`,
    html,
    text: `Your site is live\n\nSite: ${clean(siteUrl, 500)}\nDashboard: ${clean(dashboardUrl, 500)}\n${partnerName ? `${clean(partnerName, 120)} has management access for 90 days; you can remove it from Dashboard -> Partners.` : ''}`,
    fallback: { to: email, siteUrl, dashboardUrl },
  });
}

async function sendPartnerSiteCreated({ to, contactName, businessName, childName, parentName, siteUrl, dashboardUrl, expiresAt, commissionAmount } = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'No partner email address' };
  const name = escapeHtml(contactName || 'there');
  const until = expiresAt ? new Date(expiresAt) : null;
  const accessText =
    until && Number.isFinite(until.getTime())
      ? until.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })
      : '';
  const html = emailShell(
    'Delegated site created',
    `Site created, ${name} 🎉`,
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">The site for <strong>${escapeHtml(childName || 'the birthday child')}</strong> (parent: ${escapeHtml(parentName || '—')}) is live. You have management access${accessText ? ` until ${escapeHtml(accessText)}` : ' for 90 days'}.</p>
     <p style="margin:0 0 16px;font-size:14px;line-height:1.65;"><a href="${escapeHtml(siteUrl || '')}" style="color:#0B6B6A;">${escapeHtml(siteUrl || '')}</a><br />
     <a href="${escapeHtml(dashboardUrl || '')}" style="color:#0B6B6A;">${escapeHtml(dashboardUrl || '')}</a></p>
     ${commissionAmount ? `<p style="margin:0 0 16px;font-size:14px;">Commission earned: <strong>${escapeHtml(money(commissionAmount))}</strong></p>` : ''}
     <p style="margin:0;font-size:13px;line-height:1.65;color:#8A7893;">The parent can revoke your access at any time from their dashboard. Ask them to contact us if a site needs to move to a new owner.</p>`
  );
  return deliver({
    to: email,
    subject: `Site created for ${clean(childName, 60)}`,
    html,
    text: `Delegated site created\n\nChild: ${clean(childName, 60)}\nParent: ${clean(parentName, 120)}\nSite: ${clean(siteUrl, 500)}\nDashboard: ${clean(dashboardUrl, 500)}\nAccess until: ${clean(accessText, 40)}`,
    fallback: { to: email, siteUrl, dashboardUrl },
  });
}

async function sendPartnerConsentRequest({ to, parentName, childName, partnerName, code, consentUrl, expiresInMinutes = 30 } = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'No parent email address' };
  const html = emailShell(
    'A partner needs your approval',
    `${escapeHtml(partnerName || 'A party organizer')} wants to create a site`,
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">Hi ${escapeHtml(parentName || 'there')}, ${escapeHtml(partnerName || 'a partner')} would like to create a Little Munchkins birthday site for <strong>${escapeHtml(childName || 'your child')}</strong> on your behalf.</p>
     <p style="margin:0 0 10px;font-size:13px;color:#8A7893;">Share this approval code with them:</p>
     <p style="margin:0 0 18px;font-family:Consolas,monospace;font-size:30px;font-weight:800;letter-spacing:.18em;color:#0B6B6A;">${escapeHtml(code || '')}</p>
     <p style="margin:0 0 18px;"><a href="${escapeHtml(consentUrl || '')}" style="display:inline-block;background:#0B6B6A;color:#fff;text-decoration:none;padding:12px 22px;border-radius:12px;font-weight:700;">Review and approve</a></p>
     <p style="margin:0;font-size:12px;line-height:1.65;color:#A09AB5;">This code expires in ${escapeHtml(String(expiresInMinutes))} minutes. If you did not expect this request, ignore the message — nothing will be created.</p>`
  );
  return deliver({
    to: email,
    subject: `Approve a Little Munchkins site for ${clean(childName, 60)}`,
    html,
    text: `Approval needed\n\n${clean(partnerName, 120)} wants to create a site for ${clean(childName, 60)}.\nApproval code: ${clean(code, 20)}\nExpires in ${expiresInMinutes} minutes.\nReview: ${clean(consentUrl, 500)}`,
    fallback: { to: email, code, consentUrl },
  });
}

/**
 * Sent when finance records a manual vendor/partner payout. The transfer itself
 * happens outside the app (UPI/NEFT), so the reference is the audit anchor.
 */
async function sendPayoutInitiated({ to, name, kind, amount, reference, note } = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'No payout email address' };
  const label = kind === 'partner' ? 'partner commission' : 'vendor payout';
  const html = emailShell(
    'Payout initiated',
    `${escapeHtml(money(amount))} is on its way`,
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">Hi ${escapeHtml(name || 'there')}, we have initiated your ${escapeHtml(label)} of <strong>${escapeHtml(money(amount))}</strong>.</p>
     <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">Reference: <strong>${escapeHtml(reference || '—')}</strong>${note ? `<br />Note: ${escapeHtml(note)}` : ''}</p>
     <p style="margin:0;font-size:13px;line-height:1.65;color:#8A7893;">Bank/UPI credits can take up to 2 working days. Reply to this email if the reference does not match your statement.</p>`
  );
  return deliver({
    to: email,
    subject: `Payout initiated — ${clean(reference, 80) || clean(money(amount), 40)}`,
    html,
    text: `Payout initiated\n\n${label}: ${money(amount)}\nReference: ${clean(reference, 120)}\n${note ? `Note: ${clean(note, 300)}` : ''}`,
    fallback: { to: email, amount, reference },
  });
}

/**
 * A reply from the Super Admin support inbox. Plain text is preserved but every
 * value is escaped before it reaches the HTML body.
 */
async function sendSupportReply({ to, name, ticketId, subject, body, agentName } = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'The ticket has no email address' };
  const paragraphs = clean(body, 8000)
    .split(/\n{2,}/)
    .map((paragraph) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.7;color:#5E4A68;">${escapeHtml(paragraph).replace(/\n/g, '<br />')}</p>`)
    .join('');
  const html = emailShell(
    'Support reply',
    clean(subject, 160) || `Your ticket ${clean(ticketId, 40)}`,
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">Hi ${escapeHtml(name || 'there')},</p>
     ${paragraphs}
     <p style="margin:18px 0 0;font-size:13px;line-height:1.65;color:#8A7893;">Reply to this email and it will reach ${escapeHtml(agentName || 'the Little Munchkins team')}. Your reference is <strong>${escapeHtml(ticketId || '—')}</strong>.</p>`
  );
  return deliver({
    to: email,
    subject: clean(subject, 160) || `Re: ${clean(ticketId, 40)}`,
    html,
    text: `Hi ${clean(name, 120) || 'there'},\n\n${clean(body, 8000)}\n\nReference: ${clean(ticketId, 40)}`,
    fallback: { to: email, ticketId, body },
  });
}

/* ------------------------------- ai themes -------------------------------- */

async function sendAiThemeApproved({ to, parentName, childName, themeName, siteUrl } = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'No parent email address' };
  const link = escapeHtml(siteUrl || '');
  const html = emailShell(
    'AI theme approved',
    'Your custom theme is live ✨',
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">Hi ${escapeHtml(
      parentName || 'there'
    )}, our team reviewed the AI theme for <strong>${escapeHtml(childName || 'your little one')}</strong> and it is now live on the invitation.</p>
     <div style="background:#FFF0F6;border-radius:14px;padding:18px 20px;margin:20px 0;">
       <p style="margin:0 0 6px;font-size:12px;color:#6B5673;text-transform:uppercase;letter-spacing:.1em;">Theme</p>
       <p style="margin:0;font-size:17px;font-weight:700;">${escapeHtml(themeName || 'Your custom theme')}</p>
     </div>
     ${link ? `<p style="margin:20px 0 0;text-align:center;"><a href="${link}" style="display:inline-block;background:#FF6B9D;color:#ffffff;padding:13px 28px;border-radius:999px;text-decoration:none;font-weight:700;">View the invitation →</a></p>` : ''}`
  );
  return deliver({
    to: email,
    subject: `Your custom theme is live — ${clean(themeName, 60) || 'AI theme'}`,
    html,
    text: `Hi ${clean(parentName, 120) || 'there'},\n\nYour AI theme "${clean(
      themeName,
      80
    )}" has been approved and is now live on the invitation.${siteUrl ? `\n\nView it: ${clean(siteUrl, 400)}` : ''}`,
    fallback: { to: email, themeName, siteUrl },
  });
}

async function sendAiThemeRejected({
  to,
  parentName,
  childName,
  themeName,
  reason,
  refundAmount,
  siteUrl,
} = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'No parent email address' };
  const refund = Number(refundAmount) > 0 ? money(refundAmount) : '';
  const html = emailShell(
    'AI theme review',
    'A note about your custom theme',
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">Hi ${escapeHtml(
      parentName || 'there'
    )}, we reviewed the AI theme for <strong>${escapeHtml(
      childName || 'your little one'
    )}</strong> and could not publish it.</p>
     <div style="background:#FFF7ED;border-radius:14px;padding:18px 20px;margin:20px 0;">
       <p style="margin:0 0 6px;font-size:12px;color:#8A5A2B;text-transform:uppercase;letter-spacing:.1em;">Theme</p>
       <p style="margin:0 0 10px;font-size:16px;font-weight:700;">${escapeHtml(themeName || 'Custom theme')}</p>
       <p style="margin:0;font-size:14px;line-height:1.6;color:#5E4A68;">${escapeHtml(
         reason || 'It did not match our design guidelines.'
       )}</p>
     </div>
     ${refund ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.65;color:#5E4A68;">A refund of <strong>${escapeHtml(
       refund
     )}</strong> has been initiated to the original payment method. Banks can take up to 5 working days to credit it.</p>` : ''}
     <p style="margin:0;font-size:14px;line-height:1.65;color:#5E4A68;">You can keep using the standard themes, or reply to this email and we will help you try again.</p>
     ${siteUrl ? `<p style="margin:18px 0 0;font-size:13px;"><a href="${escapeHtml(siteUrl)}" style="color:#E9407B;">Open your dashboard</a></p>` : ''}`
  );
  return deliver({
    to: email,
    subject: `AI theme update — ${clean(themeName, 60) || 'your custom theme'}`,
    html,
    text: `Hi ${clean(parentName, 120) || 'there'},\n\nWe could not publish the AI theme "${clean(
      themeName,
      80
    )}".\nReason: ${clean(reason, 600)}\n${refund ? `Refund initiated: ${refund}\n` : ''}${
      siteUrl ? `\nDashboard: ${clean(siteUrl, 400)}` : ''
    }`,
    fallback: { to: email, themeName, reason, refund },
  });
}

async function sendDomainStatus({
  to,
  parentName,
  childName,
  domain,
  status,
  error,
  siteUrl,
} = {}) {
  const email = clean(to, 200);
  if (!email) return { ok: false, skipped: true, reason: 'No parent email address' };
  const host = clean(domain, 200);
  const state = clean(status, 20).toLowerCase();
  const label =
    state === 'active'
      ? 'Your custom domain is live'
      : state === 'verified'
        ? 'Your domain is verified'
        : state === 'failed'
          ? 'We could not verify your domain'
          : state === 'removed'
            ? 'Your custom domain was removed'
            : 'Custom domain update';
  const detail =
    state === 'active'
      ? `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">Hi ${escapeHtml(
          parentName || 'there'
        )}, your custom domain is now live with a secure certificate. Guests can use it instead of the original link.</p>
        <div style="background:#E8F7EF;border-radius:14px;padding:18px 20px;margin:20px 0;">
          <p style="margin:0 0 6px;font-size:12px;color:#227A50;text-transform:uppercase;letter-spacing:.1em;">Live address</p>
          <p style="margin:0;font-size:16px;font-weight:700;">${escapeHtml(host)}</p>
        </div>`
      : state === 'verified'
        ? `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">Hi ${escapeHtml(
            parentName || 'there'
          )}, the DNS record for <strong>${escapeHtml(
            host
          )}</strong> is correct. We are finishing the secure certificate and will email you when it is live.</p>`
        : state === 'removed'
          ? `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">Hi ${escapeHtml(
              parentName || 'there'
            )}, the custom domain <strong>${escapeHtml(
              host
            )}</strong> has been removed from your invitation. The original site link still works.</p>`
          : `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#5E4A68;">Hi ${escapeHtml(
              parentName || 'there'
            )}, the DNS check for <strong>${escapeHtml(host)}</strong> did not pass yet.</p>
          <div style="background:#FFF7ED;border-radius:14px;padding:18px 20px;margin:20px 0;">
            <p style="margin:0;font-size:14px;line-height:1.6;color:#5E4A68;">${escapeHtml(
              error || 'Add the CNAME record shown in your dashboard, then press Verify again.'
            )}</p>
          </div>`;
  const html = emailShell(
    'Custom domain',
    label,
    `${detail}
     <p style="margin:0 0 16px;font-size:14px;line-height:1.65;color:#5E4A68;">This is for <strong>${escapeHtml(
       childName || 'your birthday site'
     )}</strong>.</p>
     ${
       siteUrl
         ? `<p style="margin:18px 0 0;font-size:13px;"><a href="${escapeHtml(
             siteUrl
           )}" style="color:#E9407B;">Open the invitation</a></p>`
         : ''
     }`
  );
  return deliver({
    to: email,
    subject: `Custom domain update - ${host}`,
    html,
    text: `Hi ${clean(parentName, 120) || 'there'},\n\n${label}: ${host}${
      error ? `\n${clean(error, 300)}` : ''
    }${siteUrl ? `\n\n${clean(siteUrl, 400)}` : ''}`,
    fallback: { to: email, domain: host, status: state, error: clean(error, 300) },
  });
}

module.exports = {
  setProviderResolver,
  sendWelcomeEmail,
  sendPaymentReceipt,
  renderWelcomeEmail,
  sendVendorApplicationReceived,
  sendVendorApproved,
  sendVendorNewOrder,
  sendBuyerOrderConfirmation,
  sendOrderStatusUpdate,
  sendPartnerApplicationReceived,
  sendPartnerApproved,
  sendPartnerCommissionEarned,
  sendDelegatedSiteLive,
  sendPartnerSiteCreated,
  sendPartnerConsentRequest,
  sendPayoutInitiated,
  sendSupportReply,
  sendAiThemeApproved,
  sendAiThemeRejected,
  sendDomainStatus,
};


