'use strict';

/**
 * Delivery provider catalogue shared by Super Admin and the email transport.
 *
 * HTTP providers can be tested with a short request to their API. SMTP providers
 * (Zoho, Microsoft 365, Google Workspace, Amazon SES and a generic SMTP server)
 * all use the lightweight SMTP client in lib/smtp-client.js, so adding another
 * mailbox host only needs a new entry here - no new npm dependency.
 */

const EMAIL_FROM_FIELDS = [
  { key: 'fromAddress', label: 'From address', placeholder: 'hello@yourdomain.in' },
  { key: 'fromName', label: 'From name', placeholder: 'Little Munchkins' },
];

const SMTP_FIELDS = [
  { key: 'host', label: 'SMTP host', placeholder: 'smtp.example.com' },
  { key: 'port', label: 'Port', placeholder: '587' },
  {
    key: 'secure',
    label: 'Encryption',
    placeholder: 'false',
    hint: 'Use true for implicit TLS on port 465. Leave false to upgrade with STARTTLS on port 587.',
  },
  ...EMAIL_FROM_FIELDS,
];

const SMTP_CREDENTIALS = [
  { key: 'user', label: 'SMTP username', placeholder: 'hello@yourdomain.in' },
  { key: 'password', label: 'SMTP / app password', placeholder: 'App password, not your normal login' },
];

const PROVIDER_DEFS = [
  {
    id: 'resend',
    channel: 'email',
    transport: 'http',
    name: 'Resend',
    description: 'Transactional email used for welcome notes and receipts.',
    fields: [{ key: 'apiKey', label: 'API key', placeholder: 're_...' }],
    configFields: EMAIL_FROM_FIELDS,
    defaultEnabled: true,
  },
  {
    id: 'brevo',
    channel: 'email',
    transport: 'http',
    name: 'Brevo',
    description: 'Transactional email with an India-friendly free tier.',
    fields: [{ key: 'apiKey', label: 'API key', placeholder: 'xkeysib-...' }],
    configFields: EMAIL_FROM_FIELDS,
    defaultEnabled: false,
  },
  {
    id: 'sendgrid',
    channel: 'email',
    transport: 'http',
    name: 'Twilio SendGrid',
    description: 'Global transactional email with dedicated IP options.',
    fields: [{ key: 'apiKey', label: 'API key', placeholder: 'SG....' }],
    configFields: EMAIL_FROM_FIELDS,
    defaultEnabled: false,
  },
  {
    id: 'mailgun',
    channel: 'email',
    transport: 'http',
    name: 'Mailgun',
    description: 'Global email API; set the sending domain and region below.',
    fields: [{ key: 'apiKey', label: 'Private API key', placeholder: 'key-...' }],
    configFields: [
      { key: 'domain', label: 'Sending domain', placeholder: 'mg.yourdomain.in' },
      { key: 'region', label: 'Region', placeholder: 'US or EU' },
      ...EMAIL_FROM_FIELDS,
    ],
    requiredConfig: ['domain'],
    defaultEnabled: false,
  },
  {
    id: 'postmark',
    channel: 'email',
    transport: 'http',
    name: 'Postmark',
    description: 'Fast transactional delivery with a message stream.',
    fields: [{ key: 'serverToken', label: 'Server token', placeholder: 'server token' }],
    configFields: [
      { key: 'messageStream', label: 'Message stream', placeholder: 'outbound' },
      ...EMAIL_FROM_FIELDS,
    ],
    defaultEnabled: false,
  },
  {
    id: 'zoho',
    channel: 'email',
    transport: 'smtp',
    name: 'Zoho Mail',
    description: 'Zoho Mail SMTP. India accounts use smtp.zoho.in; global accounts use smtp.zoho.com.',
    fields: SMTP_CREDENTIALS,
    configFields: SMTP_FIELDS,
    defaultConfig: {
      host: 'smtp.zoho.in',
      port: '465',
      secure: 'true',
      fromName: 'Little Munchkins',
    },
    defaultEnabled: false,
  },
  {
    id: 'outlook',
    channel: 'email',
    transport: 'smtp',
    name: 'Microsoft 365 / Outlook',
    description: 'Microsoft 365 SMTP with an app password or SMTP AUTH credentials.',
    fields: SMTP_CREDENTIALS,
    configFields: SMTP_FIELDS,
    defaultConfig: {
      host: 'smtp.office365.com',
      port: '587',
      secure: 'false',
      fromName: 'Little Munchkins',
    },
    defaultEnabled: false,
  },
  {
    id: 'google',
    channel: 'email',
    transport: 'smtp',
    name: 'Google Workspace / Gmail',
    description: 'Google Workspace SMTP. Use an app password (or SMTP relay credentials).',
    fields: SMTP_CREDENTIALS,
    configFields: SMTP_FIELDS,
    defaultConfig: {
      host: 'smtp.gmail.com',
      port: '465',
      secure: 'true',
      fromName: 'Little Munchkins',
    },
    defaultEnabled: false,
  },
  {
    id: 'ses',
    channel: 'email',
    transport: 'smtp',
    name: 'Amazon SES (SMTP)',
    description: 'Amazon SES SMTP endpoint. Create SMTP credentials in the SES console.',
    fields: [
      { key: 'user', label: 'SMTP username', placeholder: 'AKIA...' },
      { key: 'password', label: 'SMTP password', placeholder: 'SES SMTP password' },
    ],
    configFields: SMTP_FIELDS,
    defaultConfig: {
      host: 'email-smtp.ap-south-1.amazonaws.com',
      port: '587',
      secure: 'false',
      fromName: 'Little Munchkins',
    },
    defaultEnabled: false,
  },
  {
    id: 'smtp',
    channel: 'email',
    transport: 'smtp',
    name: 'Custom SMTP',
    description: 'Any standards-compliant mailbox or relay, including an on-premise server.',
    fields: SMTP_CREDENTIALS,
    configFields: SMTP_FIELDS,
    defaultConfig: {
      port: '587',
      secure: 'false',
      fromName: 'Little Munchkins',
    },
    requiredConfig: ['host'],
    defaultEnabled: false,
  },
  {
    id: 'fast2sms',
    channel: 'sms',
    transport: 'api',
    name: 'Fast2SMS',
    description: 'OTP and consent SMS delivery in India.',
    fields: [{ key: 'apiKey', label: 'API key' }],
    configFields: [{ key: 'senderId', label: 'Sender ID', placeholder: 'LMKIDS' }],
    defaultEnabled: true,
  },
  {
    id: 'firebase',
    channel: 'sms',
    transport: 'server',
    name: 'Firebase / fallback SMS',
    description: 'Uses the Firebase service account already configured on the server.',
    fields: [],
    configFields: [],
    defaultEnabled: false,
  },
];

const PROVIDER_BY_ID = Object.fromEntries(PROVIDER_DEFS.map((def) => [def.id, def]));

const clean = (value, max = 500) =>
  String(value === undefined || value === null ? '' : value).trim().slice(0, max);

function providerDefinition(id) {
  return PROVIDER_BY_ID[clean(id, 40).toLowerCase()] || null;
}

function providerDefaultConfig(def) {
  return def && def.defaultConfig && typeof def.defaultConfig === 'object' ? def.defaultConfig : {};
}

function providerConfigured(def, record) {
  if (!def || !record) return false;
  const credentialsReady = def.fields.every((field) => Boolean(record.credentials && record.credentials[field.key]));
  const configReady = (def.requiredConfig || []).every((key) => Boolean(record.config && record.config[key]));
  return credentialsReady && configReady;
}

module.exports = {
  PROVIDER_DEFS,
  PROVIDER_BY_ID,
  providerDefinition,
  providerDefaultConfig,
  providerConfigured,
};

