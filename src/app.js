import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  createSessionStore,
  generateResetCode,
  hashPassword,
  hashResetCode,
  isValidEmail,
  MAX_RESET_ATTEMPTS,
  normalizeEmail,
  parseCookies,
  RESET_CODE_TTL_MS,
  sanitizeUser,
  SESSION_COOKIE_NAME,
  validatePassword,
  validateRegistration,
  verifyPassword,
  verifyResetCode,
} from './auth.js';
import { openDatabase } from './db.js';
import { getCategoryColor } from './listings.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const DEFAULT_DB_PATH = path.resolve(__dirname, '..', 'data', 'bazaarhub.db');
const LEGACY_DATA_PATH = path.resolve(__dirname, '..', 'data', 'listings.json');
const LEGACY_USERS_PATH = path.resolve(__dirname, '..', 'data', 'users.json');
const DEFAULT_UPLOADS_DIR = path.resolve(__dirname, '..', 'data', 'uploads');

const MAX_IMAGES_PER_LISTING = 6;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_AUTH_BODY_BYTES = 64 * 1024;
const MAX_JSON_BODY_BYTES = 25 * 1024 * 1024;

const DEFAULT_SUPERADMIN_EMAIL = 'superadmin@bazaarhub.com';
const DEFAULT_SUPERADMIN_PASSWORD = 'SuperAdmin@123';

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const ROUTE_ALIASES = {
  '/': 'index.html',
  '/panel': 'panel.html',
  '/superadmin': 'superadmin.html',
};

const VALID_APPROVAL_STATUSES = new Set(['pending', 'approved', 'rejected']);

function safeStringEqual(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a)).digest();
  const hashB = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function sendJsonBodyError(res, err) {
  sendJson(res, err?.status === 413 ? 413 : 400, {
    error: err?.status === 413 ? err.message : 'Invalid JSON payload.',
  });
}

async function readJsonBody(req, maxBytes = MAX_AUTH_BODY_BYTES) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      const err = new Error('Payload too large.');
      err.status = 413;
      throw err;
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

function createRateLimiter({ windowMs = 15 * 60 * 1000, max = 20 } = {}) {
  const buckets = new Map();
  return {
    check(key) {
      const now = Date.now();
      if (buckets.size > 1000) {
        for (const [bucketKey, entry] of buckets) {
          if (now > entry.resetAt) buckets.delete(bucketKey);
        }
      }
      let entry = buckets.get(key);
      if (!entry || now > entry.resetAt) {
        entry = { count: 0, resetAt: now + windowMs };
        buckets.set(key, entry);
      }
      entry.count += 1;
      if (entry.count > max) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
        };
      }
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}

function getClientIp(req, trustProxy) {
  if (trustProxy) {
    const forwarded = String(req.headers?.['x-forwarded-for'] || '');
    const firstIp = forwarded.split(',')[0].trim();
    if (firstIp) return firstIp;
  }
  return req.socket?.remoteAddress || 'unknown';
}

async function cleanupOrphanUploads(candidateUrls, uploadsDir, dbStore) {
  if (!uploadsDir || !Array.isArray(candidateUrls) || candidateUrls.length === 0) return;
  const resolvedRoot = path.resolve(uploadsDir);
  for (const rawUrl of candidateUrls) {
    const match = String(rawUrl || '').match(/^\/uploads\/([a-zA-Z0-9._-]+)$/);
    if (!match) continue;
    if (dbStore.isUploadReferenced(rawUrl)) continue;
    const filePath = path.resolve(resolvedRoot, match[1]);
    if (!filePath.startsWith(`${resolvedRoot}${path.sep}`)) continue;
    await fs.unlink(filePath).catch((err) => {
      if (err.code !== 'ENOENT') {
        console.error(`Failed to remove orphan upload ${filePath}:`, err);
      }
    });
  }
}

async function serveFileFromDir(res, rootDir, relativePath) {
  const resolvedPath = path.resolve(rootDir, relativePath);

  if (!resolvedPath.startsWith(`${rootDir}${path.sep}`)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  try {
    const content = await fs.readFile(resolvedPath);
    const ext = path.extname(resolvedPath).toLowerCase();
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    });
    res.end(content);
  } catch (err) {
    if (err.code === 'ENOENT') {
      sendJson(res, 404, { error: 'Not Found' });
      return;
    }
    sendJson(res, 500, { error: 'Internal Server Error' });
  }
}

async function serveStaticFile(res, urlPath) {
  const relativePath = ROUTE_ALIASES[urlPath] || urlPath.replace(/^\/+/, '');
  await serveFileFromDir(res, PUBLIC_DIR, relativePath);
}

async function processListingImages(rawImages, uploadsDir) {
  if (rawImages === undefined) {
    return { images: undefined };
  }
  if (!Array.isArray(rawImages)) {
    return { error: 'Images must be an array.' };
  }
  if (rawImages.length > MAX_IMAGES_PER_LISTING) {
    return { error: `You can upload up to ${MAX_IMAGES_PER_LISTING} images per post.` };
  }

  const savedImages = [];
  for (const item of rawImages) {
    if (typeof item !== 'string') {
      return { error: 'Invalid image entry.' };
    }
    const trimmed = item.trim();
    if (!trimmed) continue;

    if (/^\/uploads\/[a-zA-Z0-9._-]+$/.test(trimmed)) {
      savedImages.push(trimmed);
      continue;
    }

    const match = trimmed.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      return { error: 'Unsupported image format. Use PNG, JPG, WEBP, or GIF.' };
    }

    const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
      return { error: 'Each image must be 5 MB or smaller.' };
    }

    if (uploadsDir) {
      await fs.mkdir(uploadsDir, { recursive: true });
      const filename = `${crypto.randomUUID()}.${ext}`;
      await fs.writeFile(path.join(uploadsDir, filename), buffer);
      savedImages.push(`/uploads/${filename}`);
    } else {
      savedImages.push(trimmed);
    }
  }

  return { images: savedImages };
}

function validateListingFields(body, { partial = false } = {}) {
  const updates = {};

  if (!partial || body.title !== undefined) {
    const title = String(body.title || '').trim();
    if (!title) return { error: 'Title is required.' };
    updates.title = title;
  }

  if (!partial || body.category !== undefined) {
    const category = String(body.category || '').trim();
    if (!category) return { error: 'Category is required.' };
    updates.category = category;
    updates.color = getCategoryColor(category);
  }

  if (!partial || body.location !== undefined) {
    const location = String(body.location || '').trim();
    if (!location) return { error: 'Location is required.' };
    updates.location = location;
  }

  if (!partial || body.price !== undefined) {
    const price = Number(body.price);
    if (!Number.isFinite(price) || price <= 0) {
      return { error: 'A valid price greater than 0 is required.' };
    }
    updates.price = price;
  }

  if (body.description !== undefined || !partial) {
    updates.description = String(body.description || '').trim();
  }

  if (body.condition !== undefined || !partial) {
    updates.condition = String(body.condition || 'Used').trim() || 'Used';
  }

  if (body.status !== undefined) {
    const status = String(body.status).trim().toLowerCase();
    if (status !== 'active' && status !== 'sold') {
      return { error: 'Status must be active or sold.' };
    }
    updates.status = status;
  }

  return { updates };
}

export function createApp(
  seedListings = [],
  {
    dbPath,
    storagePath,
    uploadsDir,
    seedUsers = [],
    superadmin = {},
    onPasswordResetCode = null,
    exposeResetCode,
    resetCodeTtlMs = RESET_CODE_TTL_MS,
    cookieSecure,
    trustProxy = process.env.TRUST_PROXY === 'true',
    rateLimit = {},
  } = {},
) {
  const isProduction = process.env.NODE_ENV === 'production';
  const resolvedSuperadminEmail = String(
    superadmin.email || process.env.SUPERADMIN_EMAIL || (isProduction ? '' : DEFAULT_SUPERADMIN_EMAIL),
  )
    .trim()
    .toLowerCase();
  const resolvedSuperadminPassword = String(
    superadmin.password ||
      process.env.SUPERADMIN_PASSWORD ||
      (isProduction ? '' : DEFAULT_SUPERADMIN_PASSWORD),
  );

  if (isProduction) {
    if (!isValidEmail(resolvedSuperadminEmail)) {
      throw new Error('SUPERADMIN_EMAIL must be configured with a valid email in production.');
    }
    if (
      resolvedSuperadminPassword.length < 10 ||
      resolvedSuperadminPassword === DEFAULT_SUPERADMIN_PASSWORD
    ) {
      throw new Error(
        'SUPERADMIN_PASSWORD must be configured with a strong non-default password (at least 10 characters) in production.',
      );
    }
  }

  const shouldExposeResetCode =
    exposeResetCode !== undefined
      ? Boolean(exposeResetCode)
      : !isProduction && typeof onPasswordResetCode !== 'function';
  const defaultDbPath = process.env.DB_PATH || DEFAULT_DB_PATH;
  const resolvedDbPath =
    dbPath !== undefined
      ? dbPath || ':memory:'
      : storagePath === null
        ? ':memory:'
        : storagePath || defaultDbPath;
  const isDefaultDb = resolvedDbPath === defaultDbPath;
  const resolvedUploadsDir =
    uploadsDir !== undefined ? uploadsDir : isDefaultDb ? DEFAULT_UPLOADS_DIR : null;

  const dbStore = openDatabase(resolvedDbPath, {
    seedListings,
    seedUsers,
    legacyListingsPath: isDefaultDb ? LEGACY_DATA_PATH : null,
    legacyUsersPath: isDefaultDb ? LEGACY_USERS_PATH : null,
  });
  const sessionStore = createSessionStore(dbStore);
  const superadminAccount = {
    id: 'superadmin',
    name: String(superadmin.name || process.env.SUPERADMIN_NAME || 'Super Admin').trim(),
    email: resolvedSuperadminEmail,
    password: resolvedSuperadminPassword,
    phone: '',
    city: 'India',
    role: 'superadmin',
    createdAt: null,
  };

  const rateLimitWindowMs = rateLimit && rateLimit.windowMs ? Number(rateLimit.windowMs) : 15 * 60 * 1000;
  const rateLimiters =
    rateLimit === false
      ? null
      : {
          login: createRateLimiter({ windowMs: rateLimitWindowMs, max: rateLimit.loginMax || 20 }),
          register: createRateLimiter({
            windowMs: rateLimitWindowMs,
            max: rateLimit.registerMax || 10,
          }),
          forgot: createRateLimiter({ windowMs: rateLimitWindowMs, max: rateLimit.forgotMax || 5 }),
          reset: createRateLimiter({ windowMs: rateLimitWindowMs, max: rateLimit.resetMax || 10 }),
        };

  function enforceRateLimit(limiterName, req, res) {
    if (!rateLimiters) return true;
    const limiter = rateLimiters[limiterName];
    if (!limiter) return true;
    const result = limiter.check(getClientIp(req, trustProxy));
    if (!result.allowed) {
      sendJson(
        res,
        429,
        { error: 'Too many requests. Please try again later.' },
        { 'Retry-After': String(result.retryAfterSeconds) },
      );
      return false;
    }
    return true;
  }

  function isSecureCookie(req) {
    if (cookieSecure !== undefined) return Boolean(cookieSecure);
    if (process.env.COOKIE_SECURE === 'true') return true;
    if (process.env.COOKIE_SECURE === 'false') return false;
    if (req.socket?.encrypted) return true;
    if (trustProxy) {
      const proto = String(req.headers?.['x-forwarded-proto'] || '')
        .split(',')[0]
        .trim()
        .toLowerCase();
      if (proto === 'https') return true;
    }
    return isProduction;
  }

  function extractSessionToken(req) {
    const cookies = parseCookies(req.headers?.cookie || '');
    if (cookies[SESSION_COOKIE_NAME]) {
      return cookies[SESSION_COOKIE_NAME];
    }
    const authHeader = req.headers?.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
    }
    return '';
  }

  function getAuthenticatedUser(req) {
    const token = extractSessionToken(req);
    const userId = sessionStore.getUserId(token);
    if (!userId) return null;
    if (userId === superadminAccount.id) {
      return superadminAccount;
    }
    return dbStore.findUserById(userId);
  }

  function requireSuperadmin(req, res) {
    const user = getAuthenticatedUser(req);
    if (!user) {
      sendJson(res, 401, { error: 'Superadmin login required.' });
      return null;
    }
    if (user.role !== 'superadmin') {
      sendJson(res, 403, { error: 'Superadmin access required.' });
      return null;
    }
    return user;
  }

  async function routeRequest(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');

    if (url.pathname === '/health' && req.method === 'GET') {
      sendJson(res, 200, { status: 'ok' });
      return;
    }

    if (url.pathname === '/api/auth/register' && req.method === 'POST') {
      if (!enforceRateLimit('register', req, res)) return;
      try {
        const body = await readJsonBody(req);
        const { error, data } = validateRegistration(body);
        if (error) {
          sendJson(res, 400, { error });
          return;
        }

        const exists =
          data.email === superadminAccount.email || Boolean(dbStore.findUserByEmail(data.email));
        if (exists) {
          sendJson(res, 409, { error: 'An account with this email already exists.' });
          return;
        }

        const newUser = dbStore.createUser({
          id: `user-${crypto.randomUUID()}`,
          name: data.name,
          email: data.email,
          phone: data.phone,
          city: data.city,
          role: 'user',
          passwordHash: hashPassword(data.password),
          createdAt: new Date().toISOString(),
        });

        sendJson(res, 201, { user: sanitizeUser(newUser) });
      } catch (err) {
        sendJsonBodyError(res, err);
      }
      return;
    }

    if (url.pathname === '/api/auth/login' && req.method === 'POST') {
      if (!enforceRateLimit('login', req, res)) return;
      try {
        const body = await readJsonBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');

        if (!email || !password) {
          sendJson(res, 400, { error: 'Email and password are required.' });
          return;
        }

        const secure = isSecureCookie(req);

        if (
          email === superadminAccount.email &&
          safeStringEqual(password, superadminAccount.password)
        ) {
          const token = sessionStore.create(superadminAccount.id);
          sendJson(
            res,
            200,
            { user: sanitizeUser(superadminAccount) },
            { 'Set-Cookie': buildSessionCookie(token, { secure }) },
          );
          return;
        }

        const user = dbStore.findUserByEmail(email);
        if (!user || !verifyPassword(password, user.passwordHash)) {
          sendJson(res, 401, { error: 'Invalid email or password.' });
          return;
        }

        const token = sessionStore.create(user.id);
        sendJson(
          res,
          200,
          { user: sanitizeUser(user) },
          { 'Set-Cookie': buildSessionCookie(token, { secure }) },
        );
      } catch (err) {
        sendJsonBodyError(res, err);
      }
      return;
    }

    if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
      const token = extractSessionToken(req);
      sessionStore.destroy(token);
      sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': buildClearSessionCookie({ secure: isSecureCookie(req) }) },
      );
      return;
    }

    if (url.pathname === '/api/auth/forgot-password' && req.method === 'POST') {
      if (!enforceRateLimit('forgot', req, res)) return;
      try {
        const body = await readJsonBody(req);
        const email = normalizeEmail(body.email);
        if (!isValidEmail(email)) {
          sendJson(res, 400, { error: 'A valid email address is required.' });
          return;
        }

        if (email === superadminAccount.email) {
          sendJson(res, 400, {
            error: 'Superadmin password must be updated via server environment configuration.',
          });
          return;
        }

        const genericMessage =
          'If an account with that email exists, a 6-digit verification code has been generated.';
        const user = dbStore.findUserByEmail(email);
        if (!user) {
          sendJson(res, 200, { ok: true, message: genericMessage });
          return;
        }

        const code = generateResetCode();
        const codeHash = hashResetCode(code);
        const { expiresAt } = dbStore.createPasswordReset(user.id, codeHash, resetCodeTtlMs);

        if (typeof onPasswordResetCode === 'function') {
          await onPasswordResetCode({ user: sanitizeUser(user), code, expiresAt });
        }

        const payload = {
          ok: true,
          message: shouldExposeResetCode
            ? 'Verification code generated for local testing.'
            : genericMessage,
          expiresInMinutes: Math.max(1, Math.round(resetCodeTtlMs / 60000)),
        };
        if (shouldExposeResetCode) {
          payload.devCode = code;
        }

        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, err.status || 400, {
          error: err.status === 413 ? err.message : 'Invalid JSON payload.',
        });
      }
      return;
    }

    if (url.pathname === '/api/auth/reset-password' && req.method === 'POST') {
      if (!enforceRateLimit('reset', req, res)) return;
      try {
        const body = await readJsonBody(req);
        const email = normalizeEmail(body.email);
        const code = String(body.code || '').trim();
        const newPassword = String(body.newPassword ?? body.password ?? '');

        if (!isValidEmail(email)) {
          sendJson(res, 400, { error: 'A valid email address is required.' });
          return;
        }
        if (!code) {
          sendJson(res, 400, { error: 'Verification code is required.' });
          return;
        }
        const passwordError = validatePassword(newPassword);
        if (passwordError) {
          sendJson(res, 400, { error: passwordError });
          return;
        }
        if (email === superadminAccount.email) {
          sendJson(res, 400, {
            error: 'Superadmin password must be updated via server environment configuration.',
          });
          return;
        }

        const user = dbStore.findUserByEmail(email);
        const resetEntry = user ? dbStore.findLatestActivePasswordReset(user.id) : null;
        if (!user || !resetEntry) {
          sendJson(res, 400, { error: 'Invalid or expired verification code.' });
          return;
        }

        if (Date.now() > resetEntry.expiresAt) {
          dbStore.markPasswordResetUsed(resetEntry.id);
          sendJson(res, 400, {
            error: 'Verification code has expired. Please request a new code.',
          });
          return;
        }

        if (resetEntry.attempts >= MAX_RESET_ATTEMPTS) {
          sendJson(res, 429, {
            error: 'Too many invalid attempts. Please request a new verification code.',
          });
          return;
        }

        if (!verifyResetCode(code, resetEntry.codeHash)) {
          dbStore.incrementPasswordResetAttempts(resetEntry.id);
          if (resetEntry.attempts + 1 >= MAX_RESET_ATTEMPTS) {
            sendJson(res, 429, {
              error: 'Too many invalid attempts. Please request a new verification code.',
            });
          } else {
            sendJson(res, 400, { error: 'Invalid verification code.' });
          }
          return;
        }

        dbStore.markPasswordResetUsed(resetEntry.id);
        dbStore.updateUserPassword(user.id, hashPassword(newPassword));
        sendJson(res, 200, {
          ok: true,
          message: 'Password reset successful! Please log in with your new password.',
        });
      } catch (err) {
        sendJson(res, err.status || 400, {
          error: err.status === 413 ? err.message : 'Invalid JSON payload.',
        });
      }
      return;
    }

    if (url.pathname === '/api/auth/me' && req.method === 'GET') {
      const user = getAuthenticatedUser(req);
      if (!user) {
        sendJson(res, 401, { error: 'Authentication required.' });
        return;
      }
      sendJson(res, 200, { user: sanitizeUser(user) });
      return;
    }

    if (url.pathname === '/api/auth/profile' && req.method === 'PATCH') {
      const user = getAuthenticatedUser(req);
      if (!user) {
        sendJson(res, 401, { error: 'Authentication required.' });
        return;
      }

      try {
        const body = await readJsonBody(req);
        let nextName = user.name;
        let nextPhone = user.phone || '';
        let nextCity = user.city || 'Mumbai';

        if (body.name !== undefined) {
          const name = String(body.name || '').trim();
          if (!name) {
            sendJson(res, 400, { error: 'Name is required.' });
            return;
          }
          nextName = name;
        }
        if (body.phone !== undefined) {
          nextPhone = String(body.phone || '').trim();
        }
        if (body.city !== undefined) {
          nextCity = String(body.city || '').trim() || 'Mumbai';
        }

        let updatedUser;
        if (user.id === superadminAccount.id) {
          superadminAccount.name = nextName;
          superadminAccount.phone = nextPhone;
          superadminAccount.city = nextCity;
          updatedUser = superadminAccount;
        } else {
          updatedUser = dbStore.updateUserProfile(user.id, {
            name: nextName,
            phone: nextPhone,
            city: nextCity,
          });
        }

        sendJson(res, 200, { user: sanitizeUser(updatedUser) });
      } catch (err) {
        sendJsonBodyError(res, err);
      }
      return;
    }

    if (url.pathname === '/api/masters' && req.method === 'GET') {
      sendJson(res, 200, {
        categories: dbStore.listCategories(),
        cities: dbStore.listCities(),
      });
      return;
    }

    if (url.pathname === '/api/admin/categories') {
      const admin = requireSuperadmin(req, res);
      if (!admin) return;

      if (req.method === 'GET') {
        sendJson(res, 200, { categories: dbStore.listCategories() });
        return;
      }

      if (req.method === 'POST') {
        try {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          if (!name) {
            sendJson(res, 400, { error: 'Category name is required.' });
            return;
          }
          const rawColor = body.color !== undefined ? String(body.color).trim() : '#e2e8f0';
          if (rawColor && !/^#[0-9a-fA-F]{6}$/.test(rawColor)) {
            sendJson(res, 400, { error: 'Color must be a 6-digit hex code (e.g. #e0f2fe).' });
            return;
          }
          if (dbStore.findCategoryByName(name)) {
            sendJson(res, 409, { error: 'Category already exists.' });
            return;
          }

          const category = dbStore.createCategory({
            name,
            color: rawColor || '#e2e8f0',
          });
          sendJson(res, 201, { category });
        } catch (err) {
          sendJson(res, err.status || 400, { error: err.status === 413 ? err.message : 'Invalid JSON payload.' });
        }
        return;
      }
    }

    const adminCategoryMatch = url.pathname.match(/^\/api\/admin\/categories\/(\d+)$/);
    if (adminCategoryMatch) {
      const admin = requireSuperadmin(req, res);
      if (!admin) return;

      const categoryId = Number(adminCategoryMatch[1]);
      const existing = dbStore.findCategoryById(categoryId);
      if (!existing) {
        sendJson(res, 404, { error: 'Category not found.' });
        return;
      }

      if (req.method === 'PATCH') {
        try {
          const body = await readJsonBody(req);
          const updates = {};

          if (body.name !== undefined) {
            const name = String(body.name || '').trim();
            if (!name) {
              sendJson(res, 400, { error: 'Category name is required.' });
              return;
            }
            const conflict = dbStore.findCategoryByName(name);
            if (conflict && conflict.id !== categoryId) {
              sendJson(res, 409, { error: 'Another category with this name already exists.' });
              return;
            }
            updates.name = name;
          }

          if (body.color !== undefined) {
            const color = String(body.color || '').trim();
            if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
              sendJson(res, 400, { error: 'Color must be a 6-digit hex code (e.g. #e0f2fe).' });
              return;
            }
            updates.color = color;
          }

          const category = dbStore.updateCategory(categoryId, updates);
          sendJson(res, 200, { category });
        } catch (err) {
          sendJson(res, err.status || 400, { error: err.status === 413 ? err.message : 'Invalid JSON payload.' });
        }
        return;
      }

      if (req.method === 'DELETE') {
        const deleted = dbStore.deleteCategory(categoryId);
        sendJson(res, 200, { deleted });
        return;
      }
    }

    if (url.pathname === '/api/admin/cities') {
      const admin = requireSuperadmin(req, res);
      if (!admin) return;

      if (req.method === 'GET') {
        sendJson(res, 200, { cities: dbStore.listCities() });
        return;
      }

      if (req.method === 'POST') {
        try {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          if (!name) {
            sendJson(res, 400, { error: 'City name is required.' });
            return;
          }
          if (dbStore.findCityByName(name)) {
            sendJson(res, 409, { error: 'City already exists.' });
            return;
          }

          const city = dbStore.createCity({ name });
          sendJson(res, 201, { city });
        } catch (err) {
          sendJson(res, err.status || 400, { error: err.status === 413 ? err.message : 'Invalid JSON payload.' });
        }
        return;
      }
    }

    const adminCityMatch = url.pathname.match(/^\/api\/admin\/cities\/(\d+)$/);
    if (adminCityMatch) {
      const admin = requireSuperadmin(req, res);
      if (!admin) return;

      const cityId = Number(adminCityMatch[1]);
      const existing = dbStore.findCityById(cityId);
      if (!existing) {
        sendJson(res, 404, { error: 'City not found.' });
        return;
      }

      if (req.method === 'PATCH') {
        try {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          if (!name) {
            sendJson(res, 400, { error: 'City name is required.' });
            return;
          }
          const conflict = dbStore.findCityByName(name);
          if (conflict && conflict.id !== cityId) {
            sendJson(res, 409, { error: 'Another city with this name already exists.' });
            return;
          }

          const city = dbStore.updateCity(cityId, { name });
          sendJson(res, 200, { city });
        } catch (err) {
          sendJson(res, err.status || 400, { error: err.status === 413 ? err.message : 'Invalid JSON payload.' });
        }
        return;
      }

      if (req.method === 'DELETE') {
        const deleted = dbStore.deleteCity(cityId);
        sendJson(res, 200, { deleted });
        return;
      }
    }

    if (url.pathname === '/api/listings' && req.method === 'GET') {
      const mine = url.searchParams.get('mine') === '1';
      let ownerFilter = url.searchParams.get('ownerId') || '';
      let approvalFilter = 'approved';

      if (mine) {
        const user = getAuthenticatedUser(req);
        if (!user) {
          sendJson(res, 401, { error: 'Authentication required.' });
          return;
        }
        ownerFilter = user.id;
        approvalFilter = url.searchParams.get('approvalStatus') || '';
      }

      const filtered = dbStore.findListings({
        category: url.searchParams.get('category') || '',
        query: url.searchParams.get('q') || '',
        location: url.searchParams.get('location') || '',
        ownerId: ownerFilter,
        status: url.searchParams.get('status') || '',
        approvalStatus: approvalFilter,
      });
      sendJson(res, 200, { listings: filtered });
      return;
    }

    if (url.pathname === '/api/admin/listings' && req.method === 'GET') {
      const admin = requireSuperadmin(req, res);
      if (!admin) return;

      const filtered = dbStore.findListings({
        category: url.searchParams.get('category') || '',
        query: url.searchParams.get('q') || '',
        location: url.searchParams.get('location') || '',
        status: url.searchParams.get('status') || '',
        approvalStatus: url.searchParams.get('approvalStatus') || '',
      });
      sendJson(res, 200, { listings: filtered });
      return;
    }

    const adminItemMatch = url.pathname.match(/^\/api\/admin\/listings\/(\d+)$/);
    if (adminItemMatch) {
      const admin = requireSuperadmin(req, res);
      if (!admin) return;

      const listingId = Number(adminItemMatch[1]);
      const existing = dbStore.findListingById(listingId);
      if (!existing) {
        sendJson(res, 404, { error: 'Listing not found.' });
        return;
      }

      if (req.method === 'PATCH') {
        try {
          const body = await readJsonBody(req);
          const approvalStatus = String(body.approvalStatus || '').trim().toLowerCase();
          if (!VALID_APPROVAL_STATUSES.has(approvalStatus)) {
            sendJson(res, 400, { error: 'approvalStatus must be pending, approved, or rejected.' });
            return;
          }

          const updated = dbStore.updateListing(listingId, { approvalStatus });
          sendJson(res, 200, { listing: updated });
        } catch (err) {
          sendJson(res, err.status || 400, { error: err.status === 413 ? err.message : 'Invalid JSON payload.' });
        }
        return;
      }

      if (req.method === 'DELETE') {
        const removed = dbStore.deleteListing(listingId);
        await cleanupOrphanUploads(removed?.images, resolvedUploadsDir, dbStore);
        sendJson(res, 200, { deleted: removed });
        return;
      }
    }

    if (url.pathname === '/api/listings' && req.method === 'POST') {
      const user = getAuthenticatedUser(req);
      if (!user) {
        sendJson(res, 401, { error: 'Please login to post an ad.' });
        return;
      }

      try {
        const body = await readJsonBody(req, MAX_JSON_BODY_BYTES);
        const { error, updates } = validateListingFields(body);
        if (error) {
          sendJson(res, 400, { error });
          return;
        }
        if (updates.category) {
          const masterCat = dbStore.findCategoryByName(updates.category);
          if (masterCat?.color) {
            updates.color = masterCat.color;
          }
        }

        const { error: imgError, images } = await processListingImages(
          body.images === undefined ? [] : body.images,
          resolvedUploadsDir,
        );
        if (imgError) {
          sendJson(res, 400, { error: imgError });
          return;
        }

        const newListing = dbStore.createListing({
          id: Date.now() + Math.floor(Math.random() * 1000),
          ownerId: user.id,
          sellerName: user.name,
          sellerPhone: user.phone || '',
          ...updates,
          images: images || [],
          status: 'active',
          approvalStatus: 'pending',
          postedAt: 'Just now',
          badge: 'New',
        });

        sendJson(res, 201, { listing: newListing });
      } catch (err) {
        sendJson(res, err.status || 400, { error: err.status === 413 ? err.message : 'Invalid JSON payload.' });
      }
      return;
    }

    const itemMatch = url.pathname.match(/^\/api\/listings\/(\d+)$/);
    if (itemMatch) {
      const listingId = Number(itemMatch[1]);
      const existing = dbStore.findListingById(listingId);

      if (!existing) {
        sendJson(res, 404, { error: 'Listing not found.' });
        return;
      }

      if (req.method === 'PATCH') {
        const user = getAuthenticatedUser(req);
        if (!user) {
          sendJson(res, 401, { error: 'Please login to edit listings.' });
          return;
        }
        if (existing.ownerId !== user.id) {
          sendJson(res, 403, { error: 'You can only edit your own listings.' });
          return;
        }

        try {
          const body = await readJsonBody(req, MAX_JSON_BODY_BYTES);
          const { error, updates } = validateListingFields(body, { partial: true });
          if (error) {
            sendJson(res, 400, { error });
            return;
          }
          if (updates.category) {
            const masterCat = dbStore.findCategoryByName(updates.category);
            if (masterCat?.color) {
              updates.color = masterCat.color;
            }
          }

          const { error: imgError, images } = await processListingImages(
            body.images,
            resolvedUploadsDir,
          );
          if (imgError) {
            sendJson(res, 400, { error: imgError });
            return;
          }
          if (images !== undefined) {
            updates.images = images;
          }

          const updated = dbStore.updateListing(listingId, updates);
          if (images !== undefined && Array.isArray(existing.images)) {
            const removedImages = existing.images.filter((img) => !updated.images.includes(img));
            await cleanupOrphanUploads(removedImages, resolvedUploadsDir, dbStore);
          }
          sendJson(res, 200, { listing: updated });
        } catch (err) {
          sendJsonBodyError(res, err);
        }
        return;
      }

      if (req.method === 'DELETE') {
        const user = getAuthenticatedUser(req);
        if (!user) {
          sendJson(res, 401, { error: 'Please login to delete listings.' });
          return;
        }
        if (existing.ownerId !== user.id) {
          sendJson(res, 403, { error: 'You can only delete your own listings.' });
          return;
        }

        const removed = dbStore.deleteListing(listingId);
        await cleanupOrphanUploads(removed?.images, resolvedUploadsDir, dbStore);
        sendJson(res, 200, { deleted: removed });
        return;
      }
    }

    if (req.method === 'GET' && url.pathname.startsWith('/uploads/')) {
      if (!resolvedUploadsDir) {
        sendJson(res, 404, { error: 'Not Found' });
        return;
      }
      const filename = url.pathname.slice('/uploads/'.length);
      await serveFileFromDir(res, resolvedUploadsDir, filename);
      return;
    }

    if (req.method === 'GET') {
      await serveStaticFile(res, url.pathname);
      return;
    }

    sendJson(res, 405, { error: 'Method Not Allowed' });
  }

  async function handleRequest(req, res) {
    try {
      await routeRequest(req, res);
    } catch (err) {
      console.error('Unhandled request error:', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal Server Error' });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  }

  handleRequest.close = () => dbStore.close();
  return handleRequest;
}
