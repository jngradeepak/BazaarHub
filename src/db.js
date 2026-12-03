import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    phone TEXT NOT NULL DEFAULT '',
    city TEXT NOT NULL DEFAULT 'Mumbai',
    role TEXT NOT NULL DEFAULT 'user',
    password_hash TEXT NOT NULL,
    created_at TEXT
  );

  CREATE TABLE IF NOT EXISTS listings (
    id INTEGER PRIMARY KEY,
    owner_id TEXT NOT NULL,
    seller_name TEXT NOT NULL,
    seller_phone TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    price REAL NOT NULL,
    category TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#e2e8f0',
    location TEXT NOT NULL,
    condition TEXT NOT NULL DEFAULT 'Used',
    status TEXT NOT NULL DEFAULT 'active',
    approval_status TEXT NOT NULL DEFAULT 'approved',
    posted_at TEXT NOT NULL DEFAULT 'Just now',
    badge TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    images TEXT NOT NULL DEFAULT '[]',
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_listings_owner ON listings(owner_id);
  CREATE INDEX IF NOT EXISTS idx_listings_approval ON listings(approval_status);
  CREATE INDEX IF NOT EXISTS idx_listings_category ON listings(category);

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS password_resets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    used_at INTEGER,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);
  CREATE INDEX IF NOT EXISTS idx_password_resets_expires ON password_resets(expires_at);

  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    color TEXT NOT NULL DEFAULT '#e2e8f0',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT NOT NULL
  );
`;

const DEFAULT_CATEGORIES = [
  { name: 'Mobiles', color: '#e0f2fe' },
  { name: 'Vehicles', color: '#fef3c7' },
  { name: 'Property', color: '#f3e8ff' },
  { name: 'Electronics', color: '#ede9fe' },
  { name: 'Furniture', color: '#dcfce7' },
  { name: 'Bikes', color: '#fee2e2' },
];

const DEFAULT_CITIES = ['Mumbai', 'Delhi', 'Bengaluru', 'Hyderabad', 'Pune', 'Chennai'];

function rowToCategory(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    createdAt: row.created_at,
  };
}

function rowToCity(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
  };
}

function readLegacyJsonArray(filePath) {
  if (!filePath) return [];
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error(`Failed to read legacy JSON file (${filePath}):`, err);
    }
    return [];
  }
}

function rowToUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    city: row.city,
    role: row.role,
    passwordHash: row.password_hash,
    createdAt: row.created_at,
  };
}

function rowToPasswordReset(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    codeHash: row.code_hash,
    expiresAt: row.expires_at,
    attempts: row.attempts,
    usedAt: row.used_at,
    createdAt: row.created_at,
  };
}

function rowToListing(row) {
  if (!row) return null;
  let images = [];
  try {
    const parsed = JSON.parse(row.images || '[]');
    if (Array.isArray(parsed)) images = parsed;
  } catch {
    images = [];
  }
  return {
    id: row.id,
    ownerId: row.owner_id,
    sellerName: row.seller_name,
    sellerPhone: row.seller_phone,
    title: row.title,
    price: row.price,
    category: row.category,
    color: row.color,
    location: row.location,
    condition: row.condition,
    status: row.status,
    approvalStatus: row.approval_status,
    postedAt: row.posted_at,
    badge: row.badge,
    description: row.description,
    images,
  };
}

function runInTransaction(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Opens (or creates) a SQLite database at `dbPath` (or `:memory:`), initializes
 * tables/indexes, and seeds or migrates initial users and listings if empty.
 */
export function openDatabase(
  dbPath,
  { seedListings = [], seedUsers = [], legacyListingsPath = null, legacyUsersPath = null } = {},
) {
  const isMemory = !dbPath || dbPath === ':memory:';
  const resolvedPath = isMemory ? ':memory:' : path.resolve(dbPath);
  if (!isMemory) {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  const db = new DatabaseSync(resolvedPath);
  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA_SQL);

  const insertUserStmt = db.prepare(`
    INSERT INTO users (id, name, email, phone, city, role, password_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertListingStmt = db.prepare(`
    INSERT INTO listings (
      id, owner_id, seller_name, seller_phone, title, price, category, color,
      location, condition, status, approval_status, posted_at, badge, description,
      images, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const isLegacyMigrated = Boolean(
    db.prepare("SELECT 1 FROM meta WHERE key = 'legacy_migrated'").get(),
  );

  const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  if (userCount === 0) {
    const initialUsers =
      seedUsers.length > 0
        ? seedUsers
        : isLegacyMigrated
          ? []
          : readLegacyJsonArray(legacyUsersPath);
    if (initialUsers.length > 0) {
      runInTransaction(db, () => {
        for (const u of initialUsers) {
          insertUserStmt.run(
            String(u.id),
            String(u.name || ''),
            String(u.email || '').trim().toLowerCase(),
            String(u.phone || ''),
            String(u.city || 'Mumbai'),
            String(u.role || 'user'),
            String(u.passwordHash || ''),
            u.createdAt || null,
          );
        }
      });
    }
  }

  const listingCount = db.prepare('SELECT COUNT(*) AS count FROM listings').get().count;
  if (listingCount === 0) {
    const initialItems =
      seedListings.length > 0
        ? seedListings
        : isLegacyMigrated
          ? []
          : readLegacyJsonArray(legacyListingsPath);
    if (initialItems.length > 0) {
      runInTransaction(db, () => {
        initialItems.forEach((item, index) => {
          const imagesJson = JSON.stringify(Array.isArray(item.images) ? item.images : []);
          const sortOrder = initialItems.length - index;
          insertListingStmt.run(
            Number(item.id || Date.now() + index),
            String(item.ownerId || ''),
            String(item.sellerName || ''),
            String(item.sellerPhone || ''),
            String(item.title || ''),
            Number(item.price || 0),
            String(item.category || ''),
            String(item.color || '#e2e8f0'),
            String(item.location || ''),
            String(item.condition || 'Used'),
            String(item.status || 'active'),
            String(item.approvalStatus || 'approved'),
            String(item.postedAt || 'Just now'),
            String(item.badge || ''),
            String(item.description || ''),
            imagesJson,
            sortOrder,
          );
        });
      });
    }
  }

  if (!isLegacyMigrated && (legacyUsersPath || legacyListingsPath)) {
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('legacy_migrated', '1')").run();
  }

  const areMastersSeeded = Boolean(
    db.prepare("SELECT 1 FROM meta WHERE key = 'masters_seeded'").get(),
  );
  if (!areMastersSeeded) {
    const nowIso = new Date().toISOString();
    const catCount = db.prepare('SELECT COUNT(*) AS count FROM categories').get().count;
    if (catCount === 0) {
      const insertCat = db.prepare(
        'INSERT INTO categories (name, color, created_at) VALUES (?, ?, ?)',
      );
      runInTransaction(db, () => {
        for (const cat of DEFAULT_CATEGORIES) {
          insertCat.run(cat.name, cat.color, nowIso);
        }
      });
    }

    const cityCount = db.prepare('SELECT COUNT(*) AS count FROM cities').get().count;
    if (cityCount === 0) {
      const insertCity = db.prepare('INSERT INTO cities (name, created_at) VALUES (?, ?)');
      runInTransaction(db, () => {
        for (const cityName of DEFAULT_CITIES) {
          insertCity.run(cityName, nowIso);
        }
      });
    }

    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('masters_seeded', '1')").run();
  }

  const selectUserByIdStmt = db.prepare('SELECT * FROM users WHERE id = ?');
  const selectUserByEmailStmt = db.prepare('SELECT * FROM users WHERE email = ?');
  const updateUserProfileStmt = db.prepare(
    'UPDATE users SET name = ?, phone = ?, city = ? WHERE id = ?',
  );
  const syncSellerInfoStmt = db.prepare(
    'UPDATE listings SET seller_name = ?, seller_phone = ? WHERE owner_id = ?',
  );
  const updateUserPasswordStmt = db.prepare(
    'UPDATE users SET password_hash = ? WHERE id = ?',
  );

  const selectListingByIdStmt = db.prepare('SELECT * FROM listings WHERE id = ?');
  const maxSortOrderStmt = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM listings');
  const deleteListingStmt = db.prepare('DELETE FROM listings WHERE id = ?');

  const insertSessionStmt = db.prepare(
    'INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)',
  );
  const selectSessionStmt = db.prepare('SELECT user_id, expires_at FROM sessions WHERE token = ?');
  const deleteSessionStmt = db.prepare('DELETE FROM sessions WHERE token = ?');
  const deleteSessionsByUserStmt = db.prepare('DELETE FROM sessions WHERE user_id = ?');
  const deleteExpiredSessionsStmt = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');

  const insertPasswordResetStmt = db.prepare(`
    INSERT INTO password_resets (user_id, code_hash, expires_at, attempts, used_at, created_at)
    VALUES (?, ?, ?, 0, NULL, ?)
  `);
  const selectLatestActiveResetStmt = db.prepare(`
    SELECT * FROM password_resets
    WHERE user_id = ? AND used_at IS NULL
    ORDER BY id DESC
    LIMIT 1
  `);
  const deleteUnusedResetsByUserStmt = db.prepare(
    'DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL',
  );
  const deleteExpiredResetsStmt = db.prepare(
    'DELETE FROM password_resets WHERE expires_at <= ?',
  );
  const incrementResetAttemptsStmt = db.prepare(
    'UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?',
  );
  const markResetUsedStmt = db.prepare(
    'UPDATE password_resets SET used_at = ? WHERE id = ?',
  );

  const listCategoriesStmt = db.prepare('SELECT * FROM categories ORDER BY id ASC');
  const selectCategoryByIdStmt = db.prepare('SELECT * FROM categories WHERE id = ?');
  const selectCategoryByNameStmt = db.prepare('SELECT * FROM categories WHERE name = ?');
  const insertCategoryStmt = db.prepare(
    'INSERT INTO categories (name, color, created_at) VALUES (?, ?, ?)',
  );
  const updateCategoryStmt = db.prepare('UPDATE categories SET name = ?, color = ? WHERE id = ?');
  const deleteCategoryStmt = db.prepare('DELETE FROM categories WHERE id = ?');

  const listCitiesStmt = db.prepare('SELECT * FROM cities ORDER BY id ASC');
  const selectCityByIdStmt = db.prepare('SELECT * FROM cities WHERE id = ?');
  const selectCityByNameStmt = db.prepare('SELECT * FROM cities WHERE name = ?');
  const insertCityStmt = db.prepare('INSERT INTO cities (name, created_at) VALUES (?, ?)');
  const updateCityStmt = db.prepare('UPDATE cities SET name = ? WHERE id = ?');
  const deleteCityStmt = db.prepare('DELETE FROM cities WHERE id = ?');

  return {
    db,

    findUserById(id) {
      return rowToUser(selectUserByIdStmt.get(id));
    },

    findUserByEmail(email) {
      return rowToUser(selectUserByEmailStmt.get(String(email || '').trim().toLowerCase()));
    },

    createUser({ id, name, email, phone = '', city = 'Mumbai', role = 'user', passwordHash, createdAt }) {
      const normalizedEmail = String(email).trim().toLowerCase();
      insertUserStmt.run(id, name, normalizedEmail, phone, city, role, passwordHash, createdAt);
      return this.findUserById(id);
    },

    updateUserProfile(id, { name, phone, city }) {
      runInTransaction(db, () => {
        updateUserProfileStmt.run(name, phone, city, id);
        syncSellerInfoStmt.run(name, phone, id);
      });
      return this.findUserById(id);
    },

    updateUserPassword(id, passwordHash) {
      runInTransaction(db, () => {
        updateUserPasswordStmt.run(passwordHash, id);
        deleteSessionsByUserStmt.run(id);
      });
      return this.findUserById(id);
    },

    createPasswordReset(userId, codeHash, ttlMs) {
      const now = Date.now();
      const expiresAt = now + ttlMs;
      const info = runInTransaction(db, () => {
        deleteExpiredResetsStmt.run(now);
        deleteUnusedResetsByUserStmt.run(userId);
        return insertPasswordResetStmt.run(userId, codeHash, expiresAt, now);
      });
      return {
        id: Number(info.lastInsertRowid),
        expiresAt,
      };
    },

    findLatestActivePasswordReset(userId) {
      return rowToPasswordReset(selectLatestActiveResetStmt.get(userId));
    },

    incrementPasswordResetAttempts(id) {
      incrementResetAttemptsStmt.run(Number(id));
    },

    markPasswordResetUsed(id) {
      markResetUsedStmt.run(Date.now(), Number(id));
    },

    findListings({
      category = '',
      query = '',
      location = '',
      ownerId = '',
      status = '',
      approvalStatus = '',
    } = {}) {
      const conditions = [];
      const params = [];

      const normalizedCategory = String(category).trim().toLowerCase();
      if (normalizedCategory && normalizedCategory !== 'all') {
        conditions.push('LOWER(category) = ?');
        params.push(normalizedCategory);
      }

      const normalizedLocation = String(location).trim().toLowerCase();
      if (normalizedLocation) {
        conditions.push('INSTR(LOWER(location), ?) > 0');
        params.push(normalizedLocation);
      }

      const normalizedOwnerId = String(ownerId).trim();
      if (normalizedOwnerId) {
        conditions.push('owner_id = ?');
        params.push(normalizedOwnerId);
      }

      const normalizedStatus = String(status).trim().toLowerCase();
      if (normalizedStatus) {
        conditions.push('LOWER(status) = ?');
        params.push(normalizedStatus);
      }

      const normalizedApproval = String(approvalStatus).trim().toLowerCase();
      if (normalizedApproval && normalizedApproval !== 'all') {
        conditions.push('LOWER(approval_status) = ?');
        params.push(normalizedApproval);
      }

      const normalizedQuery = String(query).trim().toLowerCase();
      if (normalizedQuery) {
        conditions.push(
          '(INSTR(LOWER(title), ?) > 0 OR INSTR(LOWER(location), ?) > 0 OR INSTR(LOWER(category), ?) > 0)',
        );
        params.push(normalizedQuery, normalizedQuery, normalizedQuery);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const sql = `SELECT * FROM listings ${whereClause} ORDER BY sort_order DESC, rowid DESC`;
      return db.prepare(sql).all(...params).map(rowToListing);
    },

    findListingById(id) {
      return rowToListing(selectListingByIdStmt.get(Number(id)));
    },

    createListing(listing) {
      const id = Number(listing.id || Date.now() + Math.floor(Math.random() * 1000));
      const nextSortOrder = maxSortOrderStmt.get().max_order + 1;
      insertListingStmt.run(
        id,
        String(listing.ownerId),
        String(listing.sellerName),
        String(listing.sellerPhone || ''),
        String(listing.title),
        Number(listing.price),
        String(listing.category),
        String(listing.color || '#e2e8f0'),
        String(listing.location),
        String(listing.condition || 'Used'),
        String(listing.status || 'active'),
        String(listing.approvalStatus || 'pending'),
        String(listing.postedAt || 'Just now'),
        String(listing.badge || ''),
        String(listing.description || ''),
        JSON.stringify(Array.isArray(listing.images) ? listing.images : []),
        nextSortOrder,
      );
      return this.findListingById(id);
    },

    updateListing(id, updates) {
      const columnMap = {
        title: 'title',
        category: 'category',
        color: 'color',
        location: 'location',
        price: 'price',
        description: 'description',
        condition: 'condition',
        status: 'status',
        approvalStatus: 'approval_status',
      };

      const setClauses = [];
      const params = [];

      for (const [key, column] of Object.entries(columnMap)) {
        if (updates[key] !== undefined) {
          setClauses.push(`${column} = ?`);
          params.push(updates[key]);
        }
      }

      if (updates.images !== undefined) {
        setClauses.push('images = ?');
        params.push(JSON.stringify(Array.isArray(updates.images) ? updates.images : []));
      }

      if (setClauses.length === 0) {
        return this.findListingById(id);
      }

      params.push(Number(id));
      db.prepare(`UPDATE listings SET ${setClauses.join(', ')} WHERE id = ?`).run(...params);
      return this.findListingById(id);
    },

    deleteListing(id) {
      const existing = this.findListingById(id);
      if (!existing) return null;
      deleteListingStmt.run(Number(id));
      return existing;
    },

    isUploadReferenced(uploadUrl) {
      const token = JSON.stringify(String(uploadUrl || ''));
      const row = db
        .prepare('SELECT 1 AS found FROM listings WHERE INSTR(images, ?) > 0 LIMIT 1')
        .get(token);
      return Boolean(row);
    },

    createSession(userId, ttlMs) {
      const now = Date.now();
      deleteExpiredSessionsStmt.run(now);
      const token = crypto.randomBytes(32).toString('hex');
      insertSessionStmt.run(token, userId, now + ttlMs);
      return token;
    },

    getSessionUserId(token) {
      if (!token) return null;
      const row = selectSessionStmt.get(token);
      if (!row) return null;
      if (Date.now() > row.expires_at) {
        deleteSessionStmt.run(token);
        return null;
      }
      return row.user_id;
    },

    destroySession(token) {
      if (token) {
        deleteSessionStmt.run(token);
      }
    },

    listCategories() {
      return listCategoriesStmt.all().map(rowToCategory);
    },

    findCategoryById(id) {
      return rowToCategory(selectCategoryByIdStmt.get(Number(id)));
    },

    findCategoryByName(name) {
      return rowToCategory(selectCategoryByNameStmt.get(String(name || '').trim()));
    },

    createCategory({ name, color = '#e2e8f0' }) {
      const info = insertCategoryStmt.run(
        String(name).trim(),
        String(color || '#e2e8f0').trim(),
        new Date().toISOString(),
      );
      return this.findCategoryById(info.lastInsertRowid);
    },

    updateCategory(id, { name, color }) {
      const existing = this.findCategoryById(id);
      if (!existing) return null;
      const nextName = name !== undefined ? String(name).trim() : existing.name;
      const nextColor = color !== undefined ? String(color).trim() : existing.color;
      runInTransaction(db, () => {
        updateCategoryStmt.run(nextName, nextColor, Number(id));
        if (nextName !== existing.name || nextColor !== existing.color) {
          db.prepare('UPDATE listings SET category = ?, color = ? WHERE LOWER(category) = LOWER(?)').run(
            nextName,
            nextColor,
            existing.name,
          );
        }
      });
      return this.findCategoryById(id);
    },

    deleteCategory(id) {
      const existing = this.findCategoryById(id);
      if (!existing) return null;
      deleteCategoryStmt.run(Number(id));
      return existing;
    },

    listCities() {
      return listCitiesStmt.all().map(rowToCity);
    },

    findCityById(id) {
      return rowToCity(selectCityByIdStmt.get(Number(id)));
    },

    findCityByName(name) {
      return rowToCity(selectCityByNameStmt.get(String(name || '').trim()));
    },

    createCity({ name }) {
      const info = insertCityStmt.run(String(name).trim(), new Date().toISOString());
      return this.findCityById(info.lastInsertRowid);
    },

    updateCity(id, { name }) {
      const existing = this.findCityById(id);
      if (!existing) return null;
      const nextName = String(name).trim();
      updateCityStmt.run(nextName, Number(id));
      return this.findCityById(id);
    },

    deleteCity(id) {
      const existing = this.findCityById(id);
      if (!existing) return null;
      deleteCityStmt.run(Number(id));
      return existing;
    },

    close() {
      db.close();
    },
  };
}
