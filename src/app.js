import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  createSessionStore,
  hashPassword,
  loadStoredUsers,
  parseCookies,
  sanitizeUser,
  saveStoredUsers,
  SESSION_COOKIE_NAME,
  validateRegistration,
  verifyPassword,
} from './auth.js';
import { filterListings, getCategoryColor } from './listings.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const DEFAULT_DATA_PATH = path.resolve(__dirname, '..', 'data', 'listings.json');
const DEFAULT_USERS_PATH = path.resolve(__dirname, '..', 'data', 'users.json');
const DEFAULT_UPLOADS_DIR = path.resolve(__dirname, '..', 'data', 'uploads');

const MAX_IMAGES_PER_LISTING = 6;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_JSON_BODY_BYTES = 25 * 1024 * 1024;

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
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    totalBytes += buf.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      const err = new Error('Payload too large.');
      err.status = 413;
      throw err;
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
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
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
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

async function loadStoredListings(storagePath, fallback) {
  if (!storagePath) return [...fallback];
  try {
    const raw = await fs.readFile(storagePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('Failed to read listings storage:', err);
    }
  }
  return [...fallback];
}

async function saveStoredListings(storagePath, listings) {
  if (!storagePath) return;
  await fs.mkdir(path.dirname(storagePath), { recursive: true });
  await fs.writeFile(storagePath, JSON.stringify(listings, null, 2), 'utf8');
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
    storagePath = DEFAULT_DATA_PATH,
    usersStoragePath = storagePath === DEFAULT_DATA_PATH ? DEFAULT_USERS_PATH : null,
    uploadsDir = storagePath === DEFAULT_DATA_PATH ? DEFAULT_UPLOADS_DIR : null,
    seedUsers = [],
    superadmin = {},
  } = {},
) {
  let listingsPromise = null;
  let usersPromise = null;
  const sessionStore = createSessionStore();
  const superadminAccount = {
    id: 'superadmin',
    name: String(superadmin.name || process.env.SUPERADMIN_NAME || 'Super Admin').trim(),
    email: String(superadmin.email || process.env.SUPERADMIN_EMAIL || 'superadmin@bazaarhub.com')
      .trim()
      .toLowerCase(),
    password: String(superadmin.password || process.env.SUPERADMIN_PASSWORD || 'SuperAdmin@123'),
    phone: '',
    city: 'India',
    role: 'superadmin',
    createdAt: null,
  };

  async function getListings() {
    if (!listingsPromise) {
      listingsPromise = loadStoredListings(storagePath, seedListings);
    }
    return listingsPromise;
  }

  async function getUsers() {
    if (!usersPromise) {
      usersPromise = loadStoredUsers(usersStoragePath, seedUsers);
    }
    return usersPromise;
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

  async function getAuthenticatedUser(req) {
    const token = extractSessionToken(req);
    const userId = sessionStore.getUserId(token);
    if (!userId) return null;
    if (userId === superadminAccount.id) {
      return superadminAccount;
    }
    const users = await getUsers();
    return users.find((user) => user.id === userId) || null;
  }

  async function requireSuperadmin(req, res) {
    const user = await getAuthenticatedUser(req);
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

  return async function handleRequest(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');

    if (url.pathname === '/health' && req.method === 'GET') {
      sendJson(res, 200, { status: 'ok' });
      return;
    }

    if (url.pathname === '/api/auth/register' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const { error, data } = validateRegistration(body);
        if (error) {
          sendJson(res, 400, { error });
          return;
        }

        const users = await getUsers();
        const exists =
          data.email === superadminAccount.email ||
          users.some((user) => user.email === data.email);
        if (exists) {
          sendJson(res, 409, { error: 'An account with this email already exists.' });
          return;
        }

        const newUser = {
          id: `user-${crypto.randomUUID()}`,
          name: data.name,
          email: data.email,
          phone: data.phone,
          city: data.city,
          passwordHash: hashPassword(data.password),
          createdAt: new Date().toISOString(),
        };

        users.push(newUser);
        await saveStoredUsers(usersStoragePath, users);
        sendJson(res, 201, { user: sanitizeUser(newUser) });
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON payload.' });
      }
      return;
    }

    if (url.pathname === '/api/auth/login' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');

        if (!email || !password) {
          sendJson(res, 400, { error: 'Email and password are required.' });
          return;
        }

        if (
          email === superadminAccount.email &&
          safeStringEqual(password, superadminAccount.password)
        ) {
          const token = sessionStore.create(superadminAccount.id);
          sendJson(
            res,
            200,
            { user: sanitizeUser(superadminAccount) },
            { 'Set-Cookie': buildSessionCookie(token) },
          );
          return;
        }

        const users = await getUsers();
        const user = users.find((item) => item.email === email);
        if (!user || !verifyPassword(password, user.passwordHash)) {
          sendJson(res, 401, { error: 'Invalid email or password.' });
          return;
        }

        const token = sessionStore.create(user.id);
        sendJson(
          res,
          200,
          { user: sanitizeUser(user) },
          { 'Set-Cookie': buildSessionCookie(token) },
        );
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON payload.' });
      }
      return;
    }

    if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
      const token = extractSessionToken(req);
      sessionStore.destroy(token);
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildClearSessionCookie() });
      return;
    }

    if (url.pathname === '/api/auth/me' && req.method === 'GET') {
      const user = await getAuthenticatedUser(req);
      if (!user) {
        sendJson(res, 401, { error: 'Authentication required.' });
        return;
      }
      sendJson(res, 200, { user: sanitizeUser(user) });
      return;
    }

    if (url.pathname === '/api/auth/profile' && req.method === 'PATCH') {
      const user = await getAuthenticatedUser(req);
      if (!user) {
        sendJson(res, 401, { error: 'Authentication required.' });
        return;
      }

      try {
        const body = await readJsonBody(req);
        if (body.name !== undefined) {
          const name = String(body.name || '').trim();
          if (!name) {
            sendJson(res, 400, { error: 'Name is required.' });
            return;
          }
          user.name = name;
        }
        if (body.phone !== undefined) {
          user.phone = String(body.phone || '').trim();
        }
        if (body.city !== undefined) {
          user.city = String(body.city || '').trim() || 'Mumbai';
        }

        const users = await getUsers();
        await saveStoredUsers(usersStoragePath, users);
        sendJson(res, 200, { user: sanitizeUser(user) });
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON payload.' });
      }
      return;
    }

    if (url.pathname === '/api/listings' && req.method === 'GET') {
      const mine = url.searchParams.get('mine') === '1';
      let ownerFilter = url.searchParams.get('ownerId') || '';
      let approvalFilter = 'approved';

      if (mine) {
        const user = await getAuthenticatedUser(req);
        if (!user) {
          sendJson(res, 401, { error: 'Authentication required.' });
          return;
        }
        ownerFilter = user.id;
        approvalFilter = url.searchParams.get('approvalStatus') || '';
      }

      const listings = await getListings();
      const filtered = filterListings(listings, {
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
      const admin = await requireSuperadmin(req, res);
      if (!admin) return;

      const listings = await getListings();
      const filtered = filterListings(listings, {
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
      const admin = await requireSuperadmin(req, res);
      if (!admin) return;

      const listingId = Number(adminItemMatch[1]);
      const listings = await getListings();
      const index = listings.findIndex((item) => item.id === listingId);
      if (index === -1) {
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

          listings[index] = { ...listings[index], approvalStatus };
          await saveStoredListings(storagePath, listings);
          sendJson(res, 200, { listing: listings[index] });
        } catch (err) {
          sendJson(res, err.status || 400, { error: err.status === 413 ? err.message : 'Invalid JSON payload.' });
        }
        return;
      }

      if (req.method === 'DELETE') {
        const [removed] = listings.splice(index, 1);
        await saveStoredListings(storagePath, listings);
        sendJson(res, 200, { deleted: removed });
        return;
      }
    }

    if (url.pathname === '/api/listings' && req.method === 'POST') {
      const user = await getAuthenticatedUser(req);
      if (!user) {
        sendJson(res, 401, { error: 'Please login to post an ad.' });
        return;
      }

      try {
        const body = await readJsonBody(req);
        const { error, updates } = validateListingFields(body);
        if (error) {
          sendJson(res, 400, { error });
          return;
        }

        const { error: imgError, images } = await processListingImages(
          body.images === undefined ? [] : body.images,
          uploadsDir,
        );
        if (imgError) {
          sendJson(res, 400, { error: imgError });
          return;
        }

        const listings = await getListings();
        const newListing = {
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
        };

        listings.unshift(newListing);
        await saveStoredListings(storagePath, listings);
        sendJson(res, 201, { listing: newListing });
      } catch (err) {
        sendJson(res, err.status || 400, { error: err.status === 413 ? err.message : 'Invalid JSON payload.' });
      }
      return;
    }

    const itemMatch = url.pathname.match(/^\/api\/listings\/(\d+)$/);
    if (itemMatch) {
      const listingId = Number(itemMatch[1]);
      const listings = await getListings();
      const index = listings.findIndex((item) => item.id === listingId);

      if (index === -1) {
        sendJson(res, 404, { error: 'Listing not found.' });
        return;
      }

      if (req.method === 'PATCH') {
        const user = await getAuthenticatedUser(req);
        if (!user) {
          sendJson(res, 401, { error: 'Please login to edit listings.' });
          return;
        }
        if (listings[index].ownerId !== user.id) {
          sendJson(res, 403, { error: 'You can only edit your own listings.' });
          return;
        }

        try {
          const body = await readJsonBody(req);
          const { error, updates } = validateListingFields(body, { partial: true });
          if (error) {
            sendJson(res, 400, { error });
            return;
          }

          const { error: imgError, images } = await processListingImages(body.images, uploadsDir);
          if (imgError) {
            sendJson(res, 400, { error: imgError });
            return;
          }
          if (images !== undefined) {
            updates.images = images;
          }

          listings[index] = { ...listings[index], ...updates };
          await saveStoredListings(storagePath, listings);
          sendJson(res, 200, { listing: listings[index] });
        } catch (err) {
          sendJson(res, err.status || 400, { error: err.status === 413 ? err.message : 'Invalid JSON payload.' });
        }
        return;
      }

      if (req.method === 'DELETE') {
        const user = await getAuthenticatedUser(req);
        if (!user) {
          sendJson(res, 401, { error: 'Please login to delete listings.' });
          return;
        }
        if (listings[index].ownerId !== user.id) {
          sendJson(res, 403, { error: 'You can only delete your own listings.' });
          return;
        }

        const [removed] = listings.splice(index, 1);
        await saveStoredListings(storagePath, listings);
        sendJson(res, 200, { deleted: removed });
        return;
      }
    }

    if (req.method === 'GET' && url.pathname.startsWith('/uploads/')) {
      if (!uploadsDir) {
        sendJson(res, 404, { error: 'Not Found' });
        return;
      }
      const filename = url.pathname.slice('/uploads/'.length);
      await serveFileFromDir(res, uploadsDir, filename);
      return;
    }

    if (req.method === 'GET') {
      await serveStaticFile(res, url.pathname);
      return;
    }

    sendJson(res, 405, { error: 'Method Not Allowed' });
  };
}
