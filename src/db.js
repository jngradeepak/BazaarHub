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
`;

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

  const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  if (userCount === 0) {
    const initialUsers = seedUsers.length > 0 ? seedUsers : readLegacyJsonArray(legacyUsersPath);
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
      seedListings.length > 0 ? seedListings : readLegacyJsonArray(legacyListingsPath);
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

  const selectUserByIdStmt = db.prepare('SELECT * FROM users WHERE id = ?');
  const selectUserByEmailStmt = db.prepare('SELECT * FROM users WHERE email = ?');
  const updateUserProfileStmt = db.prepare(
    'UPDATE users SET name = ?, phone = ?, city = ? WHERE id = ?',
  );

  const selectListingByIdStmt = db.prepare('SELECT * FROM listings WHERE id = ?');
  const maxSortOrderStmt = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM listings');
  const deleteListingStmt = db.prepare('DELETE FROM listings WHERE id = ?');

  const insertSessionStmt = db.prepare(
    'INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)',
  );
  const selectSessionStmt = db.prepare('SELECT user_id, expires_at FROM sessions WHERE token = ?');
  const deleteSessionStmt = db.prepare('DELETE FROM sessions WHERE token = ?');
  const deleteExpiredSessionsStmt = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');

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
      updateUserProfileStmt.run(name, phone, city, id);
      return this.findUserById(id);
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

    close() {
      db.close();
    },
  };
}
