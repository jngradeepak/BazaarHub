import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const SESSION_COOKIE_NAME = 'bazaarhub_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, originalHex] = storedHash.split(':');
  if (!salt || !originalHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone || '',
    city: user.city || 'Mumbai',
    role: user.role || 'user',
    createdAt: user.createdAt || null,
  };
}

export function parseCookies(cookieHeader = '') {
  const cookies = {};
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(value);
      } catch {
        cookies[key] = value;
      }
    }
  }
  return cookies;
}

export function buildSessionCookie(token) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}`;
}

export function buildClearSessionCookie() {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`;
}

export function validateRegistration(body) {
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const phone = String(body.phone || '').trim();
  const city = String(body.city || 'Mumbai').trim() || 'Mumbai';

  if (!name) return { error: 'Name is required.' };
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: 'A valid email address is required.' };
  }
  if (password.length < 6) {
    return { error: 'Password must be at least 6 characters long.' };
  }

  return {
    data: { name, email, password, phone, city },
  };
}

export async function loadStoredUsers(storagePath, fallback = []) {
  if (!storagePath) return [...fallback];
  try {
    const raw = await fs.readFile(storagePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('Failed to read users storage:', err);
    }
  }
  return [...fallback];
}

export async function saveStoredUsers(storagePath, users) {
  if (!storagePath) return;
  await fs.mkdir(path.dirname(storagePath), { recursive: true });
  await fs.writeFile(storagePath, JSON.stringify(users, null, 2), 'utf8');
}

export function createSessionStore() {
  const sessions = new Map();

  return {
    create(userId) {
      const token = crypto.randomBytes(32).toString('hex');
      sessions.set(token, {
        userId,
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
      return token;
    },
    getUserId(token) {
      if (!token) return null;
      const entry = sessions.get(token);
      if (!entry) return null;
      if (Date.now() > entry.expiresAt) {
        sessions.delete(token);
        return null;
      }
      return entry.userId;
    },
    destroy(token) {
      if (token) sessions.delete(token);
    },
  };
}
