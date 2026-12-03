import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';

function sanitizeHeaderValue(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

function extractEmailAddress(value) {
  const clean = sanitizeHeaderValue(value);
  const angleMatch = clean.match(/<([^<>\s]+@[^<>\s]+)>/);
  return angleMatch ? angleMatch[1] : clean;
}

function dotStuffBody(text) {
  return String(text || '')
    .replace(/\r?\n/g, '\r\n')
    .split('\r\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');
}

function createSmtpClient(initialSocket, timeoutMs) {
  let socket = initialSocket;
  let buffer = '';
  let waiter = null;

  function attachListeners(sock) {
    sock.setEncoding('utf8');
    if (typeof sock.setTimeout === 'function') {
      sock.setTimeout(timeoutMs);
    }

    sock.on('data', (chunk) => {
      buffer += chunk;
      flushWaiter();
    });
    sock.on('timeout', () => {
      rejectWaiter(new Error('SMTP connection timed out.'));
    });
    sock.on('error', (err) => {
      rejectWaiter(err);
    });
    sock.on('close', () => {
      rejectWaiter(new Error('SMTP connection closed unexpectedly.'));
    });
  }

  function detachListeners(sock) {
    sock.removeAllListeners('data');
    sock.removeAllListeners('timeout');
    sock.removeAllListeners('error');
    sock.removeAllListeners('close');
  }

  function rejectWaiter(err) {
    if (!waiter) return;
    const current = waiter;
    waiter = null;
    current.reject(err);
  }

  function flushWaiter() {
    if (!waiter) return;
    const parsed = tryParseReply();
    if (!parsed) return;
    const current = waiter;
    waiter = null;
    current.resolve(parsed);
  }

  function tryParseReply() {
    const lines = [];
    let cursor = 0;

    while (true) {
      const newlineIdx = buffer.indexOf('\n', cursor);
      if (newlineIdx === -1) return null;

      const line = buffer.slice(cursor, newlineIdx).replace(/\r$/, '');
      cursor = newlineIdx + 1;
      lines.push(line);

      if (/^\d{3}(?: |$)/.test(line)) {
        buffer = buffer.slice(cursor);
        return {
          code: Number(line.slice(0, 3)),
          lines,
          message: lines.join('\n'),
        };
      }
    }
  }

  function readReply() {
    const immediate = tryParseReply();
    if (immediate) return Promise.resolve(immediate);
    return new Promise((resolve, reject) => {
      waiter = { resolve, reject };
    });
  }

  async function command(line, expectedCodes) {
    if (line !== null) {
      socket.write(`${line}\r\n`);
    }
    const reply = await readReply();
    if (!expectedCodes.includes(reply.code)) {
      throw new Error(`SMTP error (${reply.code}): ${reply.message}`);
    }
    return reply;
  }

  async function upgradeTls(host, rejectUnauthorized) {
    detachListeners(socket);
    const upgraded = await new Promise((resolve, reject) => {
      const tlsSocket = tls.connect(
        {
          socket,
          servername: host,
          rejectUnauthorized,
        },
        () => resolve(tlsSocket),
      );
      tlsSocket.once('error', reject);
    });
    buffer = '';
    socket = upgraded;
    attachListeners(socket);
  }

  function close() {
    waiter = null;
    if (typeof socket.destroy === 'function') {
      socket.destroy();
    }
  }

  attachListeners(socket);
  return { command, upgradeTls, close };
}

/**
 * Sends a plain-text email over SMTP (supporting implicit TLS, STARTTLS, AUTH PLAIN, and AUTH LOGIN).
 */
export async function sendSmtpMail({
  host,
  port = 587,
  secure = false,
  user = '',
  pass = '',
  from,
  to,
  subject,
  text,
  rejectUnauthorized = true,
  timeoutMs = 15000,
  createSocket = null,
}) {
  if (!host) {
    throw new Error('SMTP_HOST is required.');
  }
  const resolvedFrom = sanitizeHeaderValue(from || user);
  const resolvedTo = sanitizeHeaderValue(to);
  const resolvedSubject = sanitizeHeaderValue(subject);
  const envelopeFrom = extractEmailAddress(resolvedFrom);
  const envelopeTo = extractEmailAddress(resolvedTo);

  if (!envelopeFrom || !envelopeTo) {
    throw new Error('Both sender and recipient email addresses are required.');
  }

  const rawSocket = createSocket
    ? await createSocket({ host, port: Number(port), secure })
    : await new Promise((resolve, reject) => {
        const onConnect = () => resolve(sock);
        const sock = secure
          ? tls.connect({ host, port: Number(port), servername: host, rejectUnauthorized }, onConnect)
          : net.createConnection({ host, port: Number(port) }, onConnect);
        sock.once('error', reject);
      });

  const client = createSmtpClient(rawSocket, timeoutMs);

  try {
    await client.command(null, [220]);

    const ehloDomain = extractEmailAddress(envelopeFrom).split('@')[1] || 'localhost';
    let ehloReply = await client.command(`EHLO ${ehloDomain}`, [250]);
    let capabilities = ehloReply.lines.map((line) => line.slice(4).toUpperCase());

    if (!secure && capabilities.some((cap) => cap.startsWith('STARTTLS'))) {
      await client.command('STARTTLS', [220]);
      await client.upgradeTls(host, rejectUnauthorized);
      ehloReply = await client.command(`EHLO ${ehloDomain}`, [250]);
      capabilities = ehloReply.lines.map((line) => line.slice(4).toUpperCase());
    }

    if (user && pass) {
      const authCaps = capabilities.find((cap) => cap.startsWith('AUTH ')) || '';
      if (authCaps.includes('PLAIN')) {
        const token = Buffer.from(`\u0000${user}\u0000${pass}`, 'utf8').toString('base64');
        await client.command(`AUTH PLAIN ${token}`, [235]);
      } else {
        await client.command('AUTH LOGIN', [334]);
        await client.command(Buffer.from(String(user), 'utf8').toString('base64'), [334]);
        await client.command(Buffer.from(String(pass), 'utf8').toString('base64'), [235]);
      }
    }

    await client.command(`MAIL FROM:<${envelopeFrom}>`, [250]);
    await client.command(`RCPT TO:<${envelopeTo}>`, [250, 251]);
    await client.command('DATA', [354]);

    const messageId = `<${crypto.randomUUID()}@${ehloDomain}>`;
    const headers = [
      `From: ${resolvedFrom}`,
      `To: ${resolvedTo}`,
      `Subject: ${resolvedSubject}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: ${messageId}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
    ].join('\r\n');

    const payload = `${headers}\r\n\r\n${dotStuffBody(text)}\r\n.`;
    await client.command(payload, [250]);
    await client.command('QUIT', [221]).catch(() => {});
  } finally {
    client.close();
  }
}

export function getSmtpConfigFromEnv(env = process.env) {
  const host = String(env.SMTP_HOST || '').trim();
  if (!host) return null;

  const port = Number(env.SMTP_PORT) || 587;
  const secure =
    env.SMTP_SECURE !== undefined && String(env.SMTP_SECURE).trim() !== ''
      ? String(env.SMTP_SECURE).trim().toLowerCase() === 'true'
      : port === 465;

  return {
    host,
    port,
    secure,
    user: String(env.SMTP_USER || '').trim(),
    pass: String(env.SMTP_PASS || ''),
    from: String(env.SMTP_FROM || env.SMTP_USER || '').trim(),
    rejectUnauthorized: String(env.SMTP_REJECT_UNAUTHORIZED || 'true').trim().toLowerCase() !== 'false',
  };
}

/**
 * Builds the password-reset delivery callback using SMTP (preferred), EMAIL_WEBHOOK_URL,
 * or local console logging in development.
 */
export function createPasswordResetNotifier({
  env = process.env,
  logger = console,
  createSocket = null,
} = {}) {
  const isProduction = env.NODE_ENV === 'production';
  const smtpConfig = getSmtpConfigFromEnv(env);
  const webhookUrl = String(env.EMAIL_WEBHOOK_URL || '').trim();
  const webhookSecret = String(env.EMAIL_WEBHOOK_SECRET || '').trim();

  const hasExternalTransport = Boolean(smtpConfig || webhookUrl);

  if (isProduction && !hasExternalTransport) {
    logger.warn(
      '[BazaarHub] Warning: Neither SMTP_HOST nor EMAIL_WEBHOOK_URL is configured. Password reset codes will not be delivered externally in production.',
    );
  }

  return {
    hasExternalTransport,
    mode: smtpConfig ? 'smtp' : webhookUrl ? 'webhook' : 'console',
    async send({ user, code, expiresAt }) {
      const subject = 'BazaarHub Password Reset Code';
      const text = `Hi ${user.name},\n\nYour BazaarHub password reset verification code is: ${code}\n\nThis code will expire in 15 minutes. If you did not request a password reset, you can ignore this email.`;

      if (smtpConfig) {
        await sendSmtpMail({
          ...smtpConfig,
          to: user.email,
          subject,
          text,
          createSocket,
        });
        return;
      }

      if (webhookUrl) {
        const headers = { 'Content-Type': 'application/json' };
        if (webhookSecret) {
          headers.Authorization = `Bearer ${webhookSecret}`;
        }
        const response = await fetch(webhookUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            type: 'password_reset',
            to: user.email,
            name: user.name,
            code,
            expiresAt,
            subject,
            text,
          }),
        });
        if (!response.ok) {
          throw new Error(`Email webhook failed with status ${response.status}`);
        }
        return;
      }

      if (!isProduction) {
        logger.log(`[Password Reset] ${user.email} -> verification code: ${code}`);
      }
    },
  };
}
