'use strict';

/**
 * A tiny SMTP client for the provider catalogue.
 *
 * We deliberately do not add nodemailer: the product only needs EHLO, STARTTLS,
 * AUTH LOGIN/PLAIN, MAIL/RCPT/DATA and QUIT. Keeping this here means a Super
 * Admin can switch from Resend to Zoho, Outlook, Google or an on-premise relay
 * without another runtime dependency.
 */

const crypto = require('crypto');
const net = require('net');
const os = require('os');
const tls = require('tls');

const clean = (value, max = 2000) =>
  String(value === undefined || value === null ? '' : value).trim().slice(0, max);
const stripCrlf = (value, max = 2000) => clean(value, max).replace(/[\r\n]+/g, ' ');
const addressOnly = (value) => {
  const text = stripCrlf(value, 500);
  const match = text.match(/<([^>]+)>/);
  return (match ? match[1] : text).trim();
};
const base64 = (value) => Buffer.from(String(value), 'utf8').toString('base64');

function dotStuff(value) {
  return String(value || '').replace(/(^|\r\n)\./g, '$1..');
}

function mimeMessage({ from, to, subject, html, text, replyTo }) {
  const boundary = `lm-${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}`;
  const messageId = `<${Date.now().toString(36)}.${crypto.randomBytes(6).toString('hex')}@littlemunchkins.in>`;
  const encodedSubject = /^[\x20-\x7E]*$/.test(subject || '')
    ? stripCrlf(subject || 'Little Munchkins', 300)
    : `=?UTF-8?B?${base64(subject || 'Little Munchkins')}?=`;
  const headers = [
    `From: ${stripCrlf(from, 500)}`,
    `To: ${stripCrlf(to, 500)}`,
    `Subject: ${encodedSubject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
  ];
  if (replyTo) headers.push(`Reply-To: ${stripCrlf(replyTo, 500)}`);
  headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
  const body = [
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64(String(text || '')),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64(String(html || text || '')),
    `--${boundary}--`,
  ].join('\r\n');
  return `${headers.join('\r\n')}\r\n\r\n${dotStuff(body)}\r\n`;
}


function openSession({ host, port, secure = false, timeoutMs = 15000 } = {}) {
  const server = stripCrlf(host, 300);
  const serverPort = Number(port) || (secure ? 465 : 587);
  if (!server) return Promise.reject(new Error('SMTP host is missing.'));

  return new Promise((resolve, reject) => {
    let socket = null;
    let buffer = '';
    let current = null;
    let finished = false;
    let resolved = false;
    let failure = null;
    const responses = [];
    const waiters = [];
    const timer = setTimeout(() => fail(new Error('SMTP server did not answer in time.')), timeoutMs);

    const pump = () => {
      while (waiters.length && responses.length) waiters.shift().resolve(responses.shift());
      if (failure) while (waiters.length) waiters.shift().reject(failure);
    };
    const fail = (error) => {
      if (failure || (finished && !resolved)) return;
      failure = error instanceof Error ? error : new Error(String(error));
      if (!resolved) {
        finished = true;
        clearTimeout(timer);
        try { socket?.destroy(); } catch { /* ignore */ }
        reject(failure);
      }
      pump();
    };
    const feed = (chunk) => {
      buffer += chunk;
      let cut = buffer.indexOf('\r\n');
      while (cut !== -1) {
        const line = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        if (!current) current = { code: Number(line.slice(0, 3)), lines: [] };
        current.lines.push(line);
        if (/^\d{3} /.test(line)) {
          responses.push(current);
          current = null;
          pump();
        }
        cut = buffer.indexOf('\r\n');
      }
    };
    const attach = (next) => {
      socket = next;
      socket.setEncoding('utf8');
      socket.setTimeout(timeoutMs, () => fail(new Error('SMTP connection timed out.')));
      socket.on('data', feed);
      socket.once('error', fail);
      socket.once('close', () => {
        if (!finished) fail(new Error('SMTP connection closed unexpectedly.'));
      });
    };
    const read = () => {
      if (responses.length) return Promise.resolve(responses.shift());
      if (failure) return Promise.reject(failure);
      return new Promise((resolveRead, rejectRead) => waiters.push({ resolve: resolveRead, reject: rejectRead }));
    };
    const write = (line) => {
      if (failure) return Promise.reject(failure);
      socket.write(`${line}\r\n`);
      return read();
    };
    const writeRaw = (value) => {
      if (failure) return Promise.reject(failure);
      socket.write(value);
      return read();
    };
    const expect = async (line, codes) => {
      const response = await write(line);
      if (!codes.includes(response.code)) {
        throw new Error(`SMTP ${line.split(' ')[0]} failed (${response.code} ${response.lines.join(' ')})`);
      }
      return response;
    };
    const upgrade = () => new Promise((resolveUpgrade, rejectUpgrade) => {
      socket.removeAllListeners('data');
      socket.removeAllListeners('error');
      socket.removeAllListeners('close');
      const upgraded = tls.connect({ socket, servername: server }, resolveUpgrade);
      upgraded.once('error', rejectUpgrade);
      attach(upgraded);
    });

    try {
      attach(
        secure
          ? tls.connect({ host: server, port: serverPort, servername: server })
          : net.connect({ host: server, port: serverPort })
      );
    } catch (error) {
      fail(error);
      return;
    }

    read()
      .then(async (greeting) => {
        if (greeting.code !== 220) {
          throw new Error(`SMTP greeting failed (${greeting.code} ${greeting.lines.join(' ')})`);
        }
        const ehloLine = `EHLO ${os.hostname() || 'littlemunchkins'}`;
        let ehlo = await expect(ehloLine, [250]);
        const capabilities = ehlo.lines.join('\n').toUpperCase();
        if (!secure && capabilities.includes('STARTTLS')) {
          await expect('STARTTLS', [220]);
          await upgrade();
          ehlo = await expect(ehloLine, [250]);
        }
        clearTimeout(timer);
        resolved = true;
        resolve({
          capabilities: () => ehlo.lines.join('\n').toUpperCase(),
          write,
          writeRaw,
          expect,
          read,
          close: async () => {
            try { await write('QUIT'); } catch { /* best effort */ }
            finished = true;
            clearTimeout(timer);
            try { socket.end(); } catch { /* ignore */ }
            try { socket.destroy(); } catch { /* ignore */ }
          },
          fail,
        });
      })
      .catch(fail);
  });
}

async function authenticate(session, { user, password } = {}) {
  const username = clean(user, 500);
  const secret = String(password || '');
  if (!username) return;
  const capabilities = session.capabilities();
  if (capabilities.includes('AUTH') && capabilities.includes('PLAIN')) {
    try {
      await session.expect(`AUTH PLAIN ${base64(`\0${username}\0${secret}`)}`, [235]);
      return;
    } catch {
      /* fall through to LOGIN */
    }
  }
  if (capabilities.includes('AUTH') && capabilities.includes('LOGIN')) {
    await session.expect('AUTH LOGIN', [334]);
    await session.expect(base64(username), [334]);
    await session.expect(base64(secret), [235]);
    return;
  }
  throw new Error('The SMTP server did not advertise AUTH LOGIN or AUTH PLAIN.');
}

async function verifySmtp(options = {}) {
  const session = await openSession(options);
  try {
    await authenticate(session, options);
    await session.close();
    return { ok: true, message: `Connected to ${options.host}:${options.port || (options.secure ? 465 : 587)}.` };
  } catch (error) {
    await session.close();
    throw error;
  }
}

async function sendSmtp({ from, to, subject, html, text, replyTo, ...options } = {}) {
  const recipient = addressOnly(to);
  const sender = addressOnly(from);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) throw new Error('A valid recipient email is required.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender)) throw new Error('A valid sender email is required.');

  const session = await openSession(options);
  try {
    await authenticate(session, options);
    await session.expect(`MAIL FROM:<${sender}>`, [250]);
    await session.expect(`RCPT TO:<${recipient}>`, [250, 251]);
    await session.expect('DATA', [354]);
    const message = mimeMessage({ from, to, subject, html, text, replyTo });
    const accepted = await session.writeRaw(`${message}.\r\n`);
    if (![250, 252].includes(accepted.code)) {
      throw new Error(`SMTP DATA failed (${accepted.code} ${accepted.lines.join(' ')})`);
    }
    await session.close();
    return { id: accepted.lines.join(' ').slice(0, 300) };
  } catch (error) {
    await session.close();
    throw error;
  }
}

module.exports = { mimeMessage, openSession, sendSmtp, verifySmtp };

