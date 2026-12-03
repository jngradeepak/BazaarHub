import crypto from 'node:crypto';

export const SESSION_COOKIE_NAME = 'bazaarhub_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const RESET_CODE_TTL_MS = 15 * 60 * 1000;
export const MAX_RESET_ATTEMPTS = 5;

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function isValidEmail(email) {
  const normalized = normalizeEmail(email);
  return Boolean(normalized && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized));
}

export function validatePassword(password) {
  if (String(password || '').length < 6) {
    return 'Password must be at least 6 characters long.';
  }
  return null;
}

export function generateResetCode() {
  return String(crypto.randomInt(100000, 1000000));
}

export function hashResetCode(code) {
  return crypto.createHash('sha256').update(String(code || '').trim()).digest('hex');
}

export function verifyResetCode(code, expectedHash) {
  if (!expectedHash) return false;
  const candidateBuf = Buffer.from(hashResetCode(code), 'hex');
  const expectedBuf = Buffer.from(String(expectedHash), 'hex');
  if (candidateBuf.length === 0 || candidateBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(candidateBuf, expectedBuf);
}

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

export function buildSessionCookie(token, { secure = false } = {}) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const secureFlag = secure ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${secureFlag}`;
}

export function buildClearSessionCookie({ secure = false } = {}) {
  const secureFlag = secure ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secureFlag}`;
}

export function validateRegistration(body) {
  const name = String(body.name || '').trim();
  const email = normalizeEmail(body.email);
  const password = String(body.password || '');
  const phone = String(body.phone || '').trim();
  const city = String(body.city || 'Mumbai').trim() || 'Mumbai';

  if (!name) return { error: 'Name is required.' };
  if (!isValidEmail(email)) {
    return { error: 'A valid email address is required.' };
  }
  const passwordError = validatePassword(password);
  if (passwordError) {
    return { error: passwordError };
  }

  return {
    data: { name, email, password, phone, city },
  };
}

export function createSessionStore(dbStore = null) {
  if (dbStore) {
    return {
      create(userId) {
        return dbStore.createSession(userId, SESSION_TTL_MS);
      },
      getUserId(token) {
        return dbStore.getSessionUserId(token);
      },
      destroy(token) {
        dbStore.destroySession(token);
      },
    };
  }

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
