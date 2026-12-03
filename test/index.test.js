import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { duplexPair, Readable } from 'node:stream';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { loadEnvFiles } from '../src/env.js';
import { filterListings, initialListings } from '../src/listings.js';
import { createPasswordResetNotifier } from '../src/mailer.js';

function createMockResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(statusCode, headers) {
      this.statusCode = statusCode;
      this.headers = headers || {};
    },
    end(chunk) {
      this.body = chunk ? Buffer.from(chunk).toString('utf8') : '';
    },
  };
}

async function invokeApp(app, { method = 'GET', url = '/', body = null, headers = {} } = {}) {
  const req = body
    ? Readable.from([typeof body === 'string' ? body : JSON.stringify(body)])
    : Readable.from([]);
  req.method = method;
  req.url = url;
  req.headers = headers;
  const res = createMockResponse();
  await app(req, res);
  return res;
}

function extractSessionCookie(res) {
  const setCookie = res.headers['Set-Cookie'] || '';
  return setCookie.split(';')[0];
}

function createTestApp() {
  return createApp(
    initialListings.map((item) => ({ ...item })),
    { storagePath: null, usersStoragePath: null },
  );
}

test('GET / and GET /panel serve HTML pages with auth modals/gates', async () => {
  const app = createTestApp();
  const homeRes = await invokeApp(app, { url: '/' });
  const panelRes = await invokeApp(app, { url: '/panel' });

  assert.equal(homeRes.statusCode, 200);
  assert.match(homeRes.headers['Content-Type'], /text\/html/);
  assert.match(homeRes.body, /id="nav-panel-link" href="\/panel" class="btn-panel hidden">User Panel/);
  assert.match(homeRes.body, /Login \/ Register/);
  assert.doesNotMatch(homeRes.body, /placeholder="e\.g\. rahul@example\.com"/);

  assert.equal(panelRes.statusCode, 200);
  assert.match(panelRes.headers['Content-Type'], /text\/html/);
  assert.match(panelRes.body, /Create New Post/);
  assert.match(panelRes.body, /Register or Login/);
  assert.doesNotMatch(panelRes.body, /placeholder="e\.g\. rahul@example\.com"/);
});

test('GET static assets serve CSS and JS modules', async () => {
  const app = createTestApp();
  const assets = [
    ['/styles.css', /text\/css/],
    ['/app.js', /application\/javascript/],
    ['/panel.js', /application\/javascript/],
    ['/shared.js', /application\/javascript/],
  ];

  for (const [assetUrl, mimePattern] of assets) {
    const res = await invokeApp(app, { url: assetUrl });
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['Content-Type'], mimePattern);
  }
});

test('filterListings filters by category, query, location, ownerId, and status', () => {
  const filtered = filterListings(initialListings, {
    category: 'Mobiles',
    query: 'iPhone',
    location: 'Mumbai',
    ownerId: 'demo-user',
    status: 'active',
  });

  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 1);
});

test('Unauthenticated users cannot post, edit, delete, or view mine listings', async () => {
  const app = createTestApp();

  const meRes = await invokeApp(app, { url: '/api/auth/me' });
  assert.equal(meRes.statusCode, 401);

  const mineRes = await invokeApp(app, { url: '/api/listings?mine=1' });
  assert.equal(mineRes.statusCode, 401);

  const postRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/listings',
    body: {
      title: 'Unauthorized Ad',
      category: 'Mobiles',
      price: 10000,
      location: 'Delhi',
    },
  });
  assert.equal(postRes.statusCode, 401);

  const patchRes = await invokeApp(app, {
    method: 'PATCH',
    url: '/api/listings/1',
    body: { price: 5000 },
  });
  assert.equal(patchRes.statusCode, 401);

  const deleteRes = await invokeApp(app, {
    method: 'DELETE',
    url: '/api/listings/1',
  });
  assert.equal(deleteRes.statusCode, 401);
});

test('Users must register, login, and then create, edit, mark sold, and delete their own posts', async () => {
  const app = createTestApp();

  // 1. Register user Ananya
  const registerRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/register',
    body: {
      name: 'Ananya',
      email: 'ananya@example.com',
      phone: '+91 99000 11122',
      city: 'Bengaluru',
      password: 'password123',
    },
  });
  assert.equal(registerRes.statusCode, 201);
  const registered = JSON.parse(registerRes.body).user;
  assert.equal(registered.email, 'ananya@example.com');
  assert.equal(registered.passwordHash, undefined);

  // Duplicate email rejected
  const dupRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/register',
    body: {
      name: 'Ananya Duplicate',
      email: 'ANANYA@example.com',
      password: 'password123',
    },
  });
  assert.equal(dupRes.statusCode, 409);

  // Wrong password rejected
  const badLogin = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'ananya@example.com', password: 'wrongpass' },
  });
  assert.equal(badLogin.statusCode, 401);

  // 2. Login as Ananya
  const loginRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'ananya@example.com', password: 'password123' },
  });
  assert.equal(loginRes.statusCode, 200);
  const ananyaCookie = extractSessionCookie(loginRes);
  assert.match(ananyaCookie, /^bazaarhub_session=/);

  // Check /api/auth/me
  const meRes = await invokeApp(app, {
    url: '/api/auth/me',
    headers: { cookie: ananyaCookie },
  });
  assert.equal(meRes.statusCode, 200);
  assert.equal(JSON.parse(meRes.body).user.id, registered.id);

  // 3. Create post as logged-in Ananya
  const postRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/listings',
    headers: { cookie: ananyaCookie },
    body: {
      ownerId: 'spoofed-id',
      title: 'Sony WH-1000XM5 Headphones',
      category: 'Electronics',
      condition: 'Like New',
      price: 22000,
      location: 'Bengaluru, Indiranagar',
      description: 'Box packed',
    },
  });
  assert.equal(postRes.statusCode, 201);
  const created = JSON.parse(postRes.body).listing;
  assert.equal(created.ownerId, registered.id);
  assert.equal(created.sellerName, 'Ananya');
  assert.equal(created.status, 'active');

  // Register & login second user Vikram
  await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/register',
    body: {
      name: 'Vikram',
      email: 'vikram@example.com',
      password: 'password123',
    },
  });
  const vikramLogin = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'vikram@example.com', password: 'password123' },
  });
  const vikramCookie = extractSessionCookie(vikramLogin);

  // Vikram cannot edit or delete Ananya's listing
  const forbiddenEdit = await invokeApp(app, {
    method: 'PATCH',
    url: `/api/listings/${created.id}`,
    headers: { cookie: vikramCookie },
    body: { price: 15000 },
  });
  assert.equal(forbiddenEdit.statusCode, 403);

  const forbiddenDelete = await invokeApp(app, {
    method: 'DELETE',
    url: `/api/listings/${created.id}`,
    headers: { cookie: vikramCookie },
  });
  assert.equal(forbiddenDelete.statusCode, 403);

  // Ananya edits & marks sold
  const patchRes = await invokeApp(app, {
    method: 'PATCH',
    url: `/api/listings/${created.id}`,
    headers: { cookie: ananyaCookie },
    body: { price: 20500, status: 'sold' },
  });
  assert.equal(patchRes.statusCode, 200);
  const updated = JSON.parse(patchRes.body).listing;
  assert.equal(updated.price, 20500);
  assert.equal(updated.status, 'sold');

  // Mine endpoint returns Ananya's post
  const mineRes = await invokeApp(app, {
    url: '/api/listings?mine=1',
    headers: { cookie: ananyaCookie },
  });
  assert.equal(JSON.parse(mineRes.body).listings.length, 1);

  // Ananya deletes her post
  const deleteRes = await invokeApp(app, {
    method: 'DELETE',
    url: `/api/listings/${created.id}`,
    headers: { cookie: ananyaCookie },
  });
  assert.equal(deleteRes.statusCode, 200);

  const mineAfterDelete = await invokeApp(app, {
    url: '/api/listings?mine=1',
    headers: { cookie: ananyaCookie },
  });
  assert.equal(JSON.parse(mineAfterDelete.body).listings.length, 0);

  // Logout invalidates session
  const logoutRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/logout',
    headers: { cookie: ananyaCookie },
  });
  assert.equal(logoutRes.statusCode, 200);

  const postAfterLogout = await invokeApp(app, {
    method: 'POST',
    url: '/api/listings',
    headers: { cookie: ananyaCookie },
    body: {
      title: 'After Logout',
      category: 'Mobiles',
      price: 5000,
      location: 'Delhi',
    },
  });
  assert.equal(postAfterLogout.statusCode, 401);
});

test('Authenticated user can upload single or multiple images and serve them via /uploads', async () => {
  const tempUploads = await fs.mkdtemp(path.join(os.tmpdir(), 'bazaarhub-uploads-'));
  const tinyPng =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  try {
    const app = createApp(
      initialListings.map((item) => ({ ...item })),
      { storagePath: null, usersStoragePath: null, uploadsDir: tempUploads },
    );

    await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: { name: 'Riya', email: 'riya@example.com', password: 'password123' },
    });
    const loginRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'riya@example.com', password: 'password123' },
    });
    const cookie = extractSessionCookie(loginRes);

    // Reject more than 6 images
    const tooManyRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/listings',
      headers: { cookie },
      body: {
        title: 'Too Many Photos',
        category: 'Mobiles',
        price: 15000,
        location: 'Mumbai',
        images: Array(7).fill(tinyPng),
      },
    });
    assert.equal(tooManyRes.statusCode, 400);

    // Reject unsupported image format
    const badFormatRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/listings',
      headers: { cookie },
      body: {
        title: 'Bad Image',
        category: 'Mobiles',
        price: 15000,
        location: 'Mumbai',
        images: ['data:text/plain;base64,aGVsbG8='],
      },
    });
    assert.equal(badFormatRes.statusCode, 400);

    // Create post with 2 images
    const createRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/listings',
      headers: { cookie },
      body: {
        title: 'Camera with 2 photos',
        category: 'Electronics',
        price: 45000,
        location: 'Pune',
        images: [tinyPng, tinyPng],
      },
    });
    assert.equal(createRes.statusCode, 201);
    const created = JSON.parse(createRes.body).listing;
    assert.equal(created.images.length, 2);
    assert.match(created.images[0], /^\/uploads\/.+\.png$/);

    // Uploaded image is served
    const imgRes = await invokeApp(app, { url: created.images[0] });
    assert.equal(imgRes.statusCode, 200);
    assert.equal(imgRes.headers['Content-Type'], 'image/png');

    // Update listing keeping 1 existing image and adding 1 new image
    const patchRes = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/listings/${created.id}`,
      headers: { cookie },
      body: { images: [created.images[0], tinyPng] },
    });
    assert.equal(patchRes.statusCode, 200);
    const updated = JSON.parse(patchRes.body).listing;
    assert.equal(updated.images.length, 2);
    assert.equal(updated.images[0], created.images[0]);
  } finally {
    await fs.rm(tempUploads, { recursive: true, force: true });
  }
});

test('Superadmin must approve new posts before they appear on the public website', async () => {
  const app = createApp([], {
    storagePath: null,
    usersStoragePath: null,
    uploadsDir: null,
    superadmin: {
      email: 'admin@bazaarhub.com',
      password: 'AdminSecret99',
      name: 'Chief Admin',
    },
  });

  // Superadmin page & script served
  const pageRes = await invokeApp(app, { url: '/superadmin' });
  assert.equal(pageRes.statusCode, 200);
  assert.match(pageRes.body, /Superadmin Panel/);
  const scriptRes = await invokeApp(app, { url: '/superadmin.js' });
  assert.equal(scriptRes.statusCode, 200);

  // Regular user registers, logs in, and submits a post
  await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/register',
    body: { name: 'Karan', email: 'karan@example.com', password: 'password123' },
  });
  const userLogin = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'karan@example.com', password: 'password123' },
  });
  const userCookie = extractSessionCookie(userLogin);

  const postRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/listings',
    headers: { cookie: userCookie },
    body: {
      title: 'Pending Laptop Post',
      category: 'Electronics',
      price: 55000,
      location: 'Delhi',
    },
  });
  assert.equal(postRes.statusCode, 201);
  const created = JSON.parse(postRes.body).listing;
  assert.equal(created.approvalStatus, 'pending');

  // Public website does NOT show pending post
  const publicBefore = await invokeApp(app, { url: '/api/listings' });
  assert.equal(JSON.parse(publicBefore.body).listings.length, 0);

  // Regular user still sees their pending post in ?mine=1
  const mineRes = await invokeApp(app, {
    url: '/api/listings?mine=1',
    headers: { cookie: userCookie },
  });
  assert.equal(JSON.parse(mineRes.body).listings.length, 1);

  // Unauthenticated & regular user blocked from admin endpoints
  const unauthAdmin = await invokeApp(app, { url: '/api/admin/listings' });
  assert.equal(unauthAdmin.statusCode, 401);

  const userAdminGet = await invokeApp(app, {
    url: '/api/admin/listings',
    headers: { cookie: userCookie },
  });
  assert.equal(userAdminGet.statusCode, 403);

  const userAdminApprove = await invokeApp(app, {
    method: 'PATCH',
    url: `/api/admin/listings/${created.id}`,
    headers: { cookie: userCookie },
    body: { approvalStatus: 'approved' },
  });
  assert.equal(userAdminApprove.statusCode, 403);

  // Superadmin logs in
  const adminLogin = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'admin@bazaarhub.com', password: 'AdminSecret99' },
  });
  assert.equal(adminLogin.statusCode, 200);
  assert.equal(JSON.parse(adminLogin.body).user.role, 'superadmin');
  const adminCookie = extractSessionCookie(adminLogin);

  // Superadmin sees pending post
  const pendingRes = await invokeApp(app, {
    url: '/api/admin/listings?approvalStatus=pending',
    headers: { cookie: adminCookie },
  });
  assert.equal(JSON.parse(pendingRes.body).listings.length, 1);

  // Superadmin approves post -> now visible on public website
  const approveRes = await invokeApp(app, {
    method: 'PATCH',
    url: `/api/admin/listings/${created.id}`,
    headers: { cookie: adminCookie },
    body: { approvalStatus: 'approved' },
  });
  assert.equal(approveRes.statusCode, 200);
  assert.equal(JSON.parse(approveRes.body).listing.approvalStatus, 'approved');

  const publicAfter = await invokeApp(app, { url: '/api/listings' });
  assert.equal(JSON.parse(publicAfter.body).listings.length, 1);
  assert.equal(JSON.parse(publicAfter.body).listings[0].id, created.id);

  // Superadmin rejects post -> hidden from public website again
  const rejectRes = await invokeApp(app, {
    method: 'PATCH',
    url: `/api/admin/listings/${created.id}`,
    headers: { cookie: adminCookie },
    body: { approvalStatus: 'rejected' },
  });
  assert.equal(rejectRes.statusCode, 200);

  const publicAfterReject = await invokeApp(app, { url: '/api/listings' });
  assert.equal(JSON.parse(publicAfterReject.body).listings.length, 0);

  // Superadmin deletes post
  const adminDelete = await invokeApp(app, {
    method: 'DELETE',
    url: `/api/admin/listings/${created.id}`,
    headers: { cookie: adminCookie },
  });
  assert.equal(adminDelete.statusCode, 200);
});

test('SQLite persists users, sessions, and listings across app restarts', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bazaarhub-sqlite-'));
  const dbPath = path.join(tempDir, 'bazaarhub.db');

  let app1 = null;
  let app2 = null;

  try {
    app1 = createApp([], {
      dbPath,
      uploadsDir: null,
      superadmin: {
        email: 'admin@bazaarhub.com',
        password: 'AdminSecret99',
      },
    });

    const regRes = await invokeApp(app1, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: 'Meera',
        email: 'meera@example.com',
        phone: '9876543210',
        city: 'Jaipur',
        password: 'password123',
      },
    });
    assert.equal(regRes.statusCode, 201);

    const loginRes = await invokeApp(app1, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'meera@example.com', password: 'password123' },
    });
    assert.equal(loginRes.statusCode, 200);
    const cookie = extractSessionCookie(loginRes);

    const postRes = await invokeApp(app1, {
      method: 'POST',
      url: '/api/listings',
      headers: { cookie },
      body: {
        title: 'Wooden Study Desk',
        category: 'Furniture',
        price: 8500,
        location: 'Jaipur, Malviya Nagar',
      },
    });
    assert.equal(postRes.statusCode, 201);
    const createdId = JSON.parse(postRes.body).listing.id;

    // Approve via superadmin
    const adminLogin = await invokeApp(app1, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'admin@bazaarhub.com', password: 'AdminSecret99' },
    });
    const adminCookie = extractSessionCookie(adminLogin);
    const approveRes = await invokeApp(app1, {
      method: 'PATCH',
      url: `/api/admin/listings/${createdId}`,
      headers: { cookie: adminCookie },
      body: { approvalStatus: 'approved' },
    });
    assert.equal(approveRes.statusCode, 200);

    app1.close();
    app1 = null;

    // Reopen app against the same SQLite database file
    app2 = createApp([], { dbPath, uploadsDir: null });

    // Session persisted in SQLite
    const meRes = await invokeApp(app2, {
      url: '/api/auth/me',
      headers: { cookie },
    });
    assert.equal(meRes.statusCode, 200);
    assert.equal(JSON.parse(meRes.body).user.email, 'meera@example.com');

    // Public listing persisted in SQLite
    const listRes = await invokeApp(app2, { url: '/api/listings?category=Furniture&q=Desk' });
    assert.equal(listRes.statusCode, 200);
    const listings = JSON.parse(listRes.body).listings;
    assert.equal(listings.length, 1);
    assert.equal(listings[0].id, createdId);
    assert.equal(listings[0].title, 'Wooden Study Desk');
  } finally {
    app1?.close();
    app2?.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('SQLite migrates legacy JSON users and listings when database is empty', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bazaarhub-migrate-'));
  const dbPath = path.join(tempDir, 'bazaarhub.db');
  const legacyUsersPath = path.join(tempDir, 'users.json');
  const legacyListingsPath = path.join(tempDir, 'listings.json');

  let store = null;
  try {
    await fs.writeFile(
      legacyUsersPath,
      JSON.stringify([
        {
          id: 'user-1',
          name: 'Legacy User',
          email: 'legacy@example.com',
          phone: '9999999999',
          city: 'Delhi',
          passwordHash: 'salt:hash',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ]),
    );
    await fs.writeFile(
      legacyListingsPath,
      JSON.stringify([
        {
          id: 101,
          ownerId: 'user-1',
          sellerName: 'Legacy User',
          sellerPhone: '9999999999',
          title: 'Legacy Phone',
          price: 12000,
          category: 'Mobiles',
          location: 'Delhi',
          status: 'active',
          approvalStatus: 'approved',
          images: ['/uploads/sample.png'],
        },
      ]),
    );

    store = openDatabase(dbPath, { legacyUsersPath, legacyListingsPath });
    const user = store.findUserByEmail('legacy@example.com');
    assert.equal(user.id, 'user-1');
    assert.equal(user.name, 'Legacy User');

    const listings = store.findListings({ approvalStatus: 'approved' });
    assert.equal(listings.length, 1);
    assert.equal(listings[0].id, 101);
    assert.deepEqual(listings[0].images, ['/uploads/sample.png']);
  } finally {
    store?.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Superadmin can manage Category Master and City Master and public /api/masters reflects updates', async () => {
  const app = createApp([], {
    storagePath: null,
    uploadsDir: null,
    superadmin: {
      email: 'admin@bazaarhub.com',
      password: 'AdminSecret99',
    },
  });

  try {
    // Superadmin HTML includes Category Master & City Master UI
    const adminPage = await invokeApp(app, { url: '/superadmin' });
    assert.equal(adminPage.statusCode, 200);
    assert.match(adminPage.body, /Category Master/);
    assert.match(adminPage.body, /City Master/);

    // Public /api/masters returns seeded defaults
    const initialMasters = await invokeApp(app, { url: '/api/masters' });
    assert.equal(initialMasters.statusCode, 200);
    const initialData = JSON.parse(initialMasters.body);
    assert.equal(initialData.categories.length, 6);
    assert.equal(initialData.cities.length, 6);

    // Unauthenticated requests to admin masters blocked
    const unauthCat = await invokeApp(app, {
      method: 'POST',
      url: '/api/admin/categories',
      body: { name: 'Books' },
    });
    assert.equal(unauthCat.statusCode, 401);

    const unauthCity = await invokeApp(app, {
      method: 'POST',
      url: '/api/admin/cities',
      body: { name: 'Jaipur' },
    });
    assert.equal(unauthCity.statusCode, 401);

    // Regular user blocked
    await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: { name: 'Aman', email: 'aman@example.com', password: 'password123' },
    });
    const userLogin = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'aman@example.com', password: 'password123' },
    });
    const userCookie = extractSessionCookie(userLogin);

    const forbiddenCat = await invokeApp(app, {
      method: 'POST',
      url: '/api/admin/categories',
      headers: { cookie: userCookie },
      body: { name: 'Books' },
    });
    assert.equal(forbiddenCat.statusCode, 403);

    // Superadmin logs in
    const adminLogin = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'admin@bazaarhub.com', password: 'AdminSecret99' },
    });
    const adminCookie = extractSessionCookie(adminLogin);

    // Create new category
    const createCat = await invokeApp(app, {
      method: 'POST',
      url: '/api/admin/categories',
      headers: { cookie: adminCookie },
      body: { name: 'Books', color: '#fde68a' },
    });
    assert.equal(createCat.statusCode, 201);
    const createdCat = JSON.parse(createCat.body).category;
    assert.equal(createdCat.name, 'Books');
    assert.equal(createdCat.color, '#fde68a');

    // Duplicate category rejected (case-insensitive)
    const dupCat = await invokeApp(app, {
      method: 'POST',
      url: '/api/admin/categories',
      headers: { cookie: adminCookie },
      body: { name: 'books' },
    });
    assert.equal(dupCat.statusCode, 409);

    // User creates listing in custom category and gets its master color
    const postRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/listings',
      headers: { cookie: userCookie },
      body: {
        title: 'Clean Code Book',
        category: 'Books',
        price: 500,
        location: 'Jaipur',
      },
    });
    assert.equal(postRes.statusCode, 201);
    const createdListing = JSON.parse(postRes.body).listing;
    assert.equal(createdListing.color, '#fde68a');

    // Superadmin renames category & updates color -> existing listing updates too
    const patchCat = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/admin/categories/${createdCat.id}`,
      headers: { cookie: adminCookie },
      body: { name: 'Books & Notes', color: '#bbf7d0' },
    });
    assert.equal(patchCat.statusCode, 200);
    assert.equal(JSON.parse(patchCat.body).category.name, 'Books & Notes');

    const mineAfterRename = await invokeApp(app, {
      url: '/api/listings?mine=1',
      headers: { cookie: userCookie },
    });
    const myUpdatedListing = JSON.parse(mineAfterRename.body).listings[0];
    assert.equal(myUpdatedListing.category, 'Books & Notes');
    assert.equal(myUpdatedListing.color, '#bbf7d0');

    // Create, edit, and delete City Master
    const createCity = await invokeApp(app, {
      method: 'POST',
      url: '/api/admin/cities',
      headers: { cookie: adminCookie },
      body: { name: 'Jaipur' },
    });
    assert.equal(createCity.statusCode, 201);
    const createdCity = JSON.parse(createCity.body).city;
    assert.equal(createdCity.name, 'Jaipur');

    const dupCity = await invokeApp(app, {
      method: 'POST',
      url: '/api/admin/cities',
      headers: { cookie: adminCookie },
      body: { name: 'jaipur' },
    });
    assert.equal(dupCity.statusCode, 409);

    const patchCity = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/admin/cities/${createdCity.id}`,
      headers: { cookie: adminCookie },
      body: { name: 'Jaipur Pink City' },
    });
    assert.equal(patchCity.statusCode, 200);
    assert.equal(JSON.parse(patchCity.body).city.name, 'Jaipur Pink City');

    // Public /api/masters reflects updated category and city
    const mastersAfter = await invokeApp(app, { url: '/api/masters' });
    const afterData = JSON.parse(mastersAfter.body);
    assert.ok(afterData.categories.some((c) => c.name === 'Books & Notes'));
    assert.ok(afterData.cities.some((c) => c.name === 'Jaipur Pink City'));

    // Delete category and city
    const delCat = await invokeApp(app, {
      method: 'DELETE',
      url: `/api/admin/categories/${createdCat.id}`,
      headers: { cookie: adminCookie },
    });
    assert.equal(delCat.statusCode, 200);

    const delCity = await invokeApp(app, {
      method: 'DELETE',
      url: `/api/admin/cities/${createdCity.id}`,
      headers: { cookie: adminCookie },
    });
    assert.equal(delCity.statusCode, 200);
  } finally {
    app.close();
  }
});

test('Users can reset a forgotten password via 6-digit verification code and old sessions are invalidated', async () => {
  const app = createTestApp();

  try {
    // HTML pages include Forgot Password controls
    const homeRes = await invokeApp(app, { url: '/' });
    const panelRes = await invokeApp(app, { url: '/panel' });
    assert.match(homeRes.body, /id="open-forgot-btn"/);
    assert.match(homeRes.body, /id="forgot-request-form"/);
    assert.match(homeRes.body, /id="forgot-reset-form"/);
    assert.match(panelRes.body, /id="panel-open-forgot-btn"/);
    assert.match(panelRes.body, /id="panel-forgot-request-form"/);
    assert.match(panelRes.body, /id="panel-forgot-reset-form"/);

    // Register & log in
    await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: 'Priya',
        email: 'priya@example.com',
        password: 'oldpassword',
      },
    });
    const loginBefore = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'priya@example.com', password: 'oldpassword' },
    });
    assert.equal(loginBefore.statusCode, 200);
    const oldCookie = extractSessionCookie(loginBefore);

    // Unknown email returns generic 200 without devCode
    const unknownRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/forgot-password',
      body: { email: 'nobody@example.com' },
    });
    assert.equal(unknownRes.statusCode, 200);
    assert.equal(JSON.parse(unknownRes.body).devCode, undefined);

    // Invalid email rejected
    const invalidEmailRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/forgot-password',
      body: { email: 'not-an-email' },
    });
    assert.equal(invalidEmailRes.statusCode, 400);

    // Request reset code for Priya
    const forgotRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/forgot-password',
      body: { email: 'PRIYA@example.com' },
    });
    assert.equal(forgotRes.statusCode, 200);
    const forgotBody = JSON.parse(forgotRes.body);
    assert.match(forgotBody.devCode, /^\d{6}$/);

    // Short password rejected
    const shortPwRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/reset-password',
      body: {
        email: 'priya@example.com',
        code: forgotBody.devCode,
        newPassword: '123',
      },
    });
    assert.equal(shortPwRes.statusCode, 400);

    // Reset with valid code
    const resetRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/reset-password',
      body: {
        email: 'priya@example.com',
        code: forgotBody.devCode,
        newPassword: 'newpassword123',
      },
    });
    assert.equal(resetRes.statusCode, 200);

    // Old session invalidated
    const oldMeRes = await invokeApp(app, {
      url: '/api/auth/me',
      headers: { cookie: oldCookie },
    });
    assert.equal(oldMeRes.statusCode, 401);

    // Old password rejected, new password accepted
    const oldLoginRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'priya@example.com', password: 'oldpassword' },
    });
    assert.equal(oldLoginRes.statusCode, 401);

    const newLoginRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'priya@example.com', password: 'newpassword123' },
    });
    assert.equal(newLoginRes.statusCode, 200);

    // Reusing the same code fails
    const reuseRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/reset-password',
      body: {
        email: 'priya@example.com',
        code: forgotBody.devCode,
        newPassword: 'anotherpassword',
      },
    });
    assert.equal(reuseRes.statusCode, 400);
  } finally {
    app.close();
  }
});

test('Password reset enforces expiry, max attempts, and supports hidden code with notifier', async () => {
  const sent = [];
  const app = createApp([], {
    storagePath: null,
    uploadsDir: null,
    exposeResetCode: false,
    onPasswordResetCode: (payload) => {
      sent.push(payload);
    },
  });

  try {
    await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: { name: 'Dev', email: 'dev@example.com', password: 'password123' },
    });

    const forgotRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/forgot-password',
      body: { email: 'dev@example.com' },
    });
    assert.equal(forgotRes.statusCode, 200);
    assert.equal(JSON.parse(forgotRes.body).devCode, undefined);
    assert.equal(sent.length, 1);
    const issuedCode = sent[0].code;

    // 5 wrong attempts lock out the code even if the 6th uses the right code
    for (let i = 0; i < 4; i += 1) {
      const wrongRes = await invokeApp(app, {
        method: 'POST',
        url: '/api/auth/reset-password',
        body: { email: 'dev@example.com', code: '000000', newPassword: 'newpassword123' },
      });
      assert.equal(wrongRes.statusCode, 400);
    }
    const fifthWrong = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/reset-password',
      body: { email: 'dev@example.com', code: '000000', newPassword: 'newpassword123' },
    });
    assert.equal(fifthWrong.statusCode, 429);

    const afterLockout = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/reset-password',
      body: { email: 'dev@example.com', code: issuedCode, newPassword: 'newpassword123' },
    });
    assert.equal(afterLockout.statusCode, 429);
  } finally {
    app.close();
  }

  // Expired reset code rejected
  const expiredApp = createApp([], {
    storagePath: null,
    uploadsDir: null,
    resetCodeTtlMs: -1,
  });

  try {
    await invokeApp(expiredApp, {
      method: 'POST',
      url: '/api/auth/register',
      body: { name: 'Zara', email: 'zara@example.com', password: 'password123' },
    });
    const forgotRes = await invokeApp(expiredApp, {
      method: 'POST',
      url: '/api/auth/forgot-password',
      body: { email: 'zara@example.com' },
    });
    const code = JSON.parse(forgotRes.body).devCode;
    const resetRes = await invokeApp(expiredApp, {
      method: 'POST',
      url: '/api/auth/reset-password',
      body: { email: 'zara@example.com', code, newPassword: 'newpassword123' },
    });
    assert.equal(resetRes.statusCode, 400);
    assert.match(JSON.parse(resetRes.body).error, /expired/i);
  } finally {
    expiredApp.close();
  }
});

test('Production hardening: security headers, secure cookies, rate limiting, and auth body limits', async () => {
  const app = createApp([], {
    storagePath: null,
    uploadsDir: null,
    trustProxy: true,
    rateLimit: { loginMax: 2, forgotMax: 2, windowMs: 60_000 },
  });

  try {
    // Security headers present on HTML and JSON responses
    const homeRes = await invokeApp(app, { url: '/' });
    assert.equal(homeRes.headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(homeRes.headers['X-Frame-Options'], 'DENY');
    assert.match(homeRes.headers['Content-Security-Policy'], /script-src 'self'/);

    const healthRes = await invokeApp(app, { url: '/health' });
    assert.equal(healthRes.headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(healthRes.headers['X-Frame-Options'], 'DENY');

    // Oversized JSON payload on auth route returns 413
    const hugeBody = JSON.stringify({ email: 'a@b.com', password: 'x'.repeat(70 * 1024) });
    const tooLargeRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: hugeBody,
    });
    assert.equal(tooLargeRes.statusCode, 413);

    // Secure flag added to cookie when behind HTTPS proxy
    await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: { name: 'Sec User', email: 'sec@example.com', password: 'password123' },
    });

    const httpsLogin = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-proto': 'https' },
      body: { email: 'sec@example.com', password: 'password123' },
    });
    assert.equal(httpsLogin.statusCode, 200);
    assert.match(httpsLogin.headers['Set-Cookie'], /;\s*Secure\b/);

    // Rate limiting kicks in on 3rd login attempt (max 2)
    await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'sec@example.com', password: 'wrong' },
    });
    const rateLimitedLogin = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'sec@example.com', password: 'password123' },
    });
    assert.equal(rateLimitedLogin.statusCode, 429);
    assert.ok(Number(rateLimitedLogin.headers['Retry-After']) >= 1);
  } finally {
    app.close();
  }
});

test('Production mode requires explicit non-default superadmin credentials', () => {
  const prevEnv = process.env.NODE_ENV;
  const prevEmail = process.env.SUPERADMIN_EMAIL;
  const prevPassword = process.env.SUPERADMIN_PASSWORD;

  try {
    process.env.NODE_ENV = 'production';
    delete process.env.SUPERADMIN_EMAIL;
    delete process.env.SUPERADMIN_PASSWORD;

    assert.throws(
      () => createApp([], { storagePath: null, uploadsDir: null }),
      /SUPERADMIN_EMAIL/,
    );

    assert.throws(
      () =>
        createApp([], {
          storagePath: null,
          uploadsDir: null,
          superadmin: { email: 'admin@example.com', password: 'SuperAdmin@123' },
        }),
      /SUPERADMIN_PASSWORD/,
    );

    const validApp = createApp([], {
      storagePath: null,
      uploadsDir: null,
      superadmin: { email: 'admin@example.com', password: 'StrongProdPassword#99' },
    });
    validApp.close();
  } finally {
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
    if (prevEmail === undefined) delete process.env.SUPERADMIN_EMAIL;
    else process.env.SUPERADMIN_EMAIL = prevEmail;
    if (prevPassword === undefined) delete process.env.SUPERADMIN_PASSWORD;
    else process.env.SUPERADMIN_PASSWORD = prevPassword;
  }
});

test('Orphan uploaded images are deleted on listing update/delete and profile edits sync seller info', async () => {
  const tempUploads = await fs.mkdtemp(path.join(os.tmpdir(), 'bazaarhub-cleanup-'));
  const tinyPng =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  const app = createApp([], {
    storagePath: null,
    uploadsDir: tempUploads,
  });

  try {
    await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: { name: 'Kabir', email: 'kabir@example.com', phone: '1111111111', password: 'password123' },
    });
    const loginRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'kabir@example.com', password: 'password123' },
    });
    const cookie = extractSessionCookie(loginRes);

    const createRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/listings',
      headers: { cookie },
      body: {
        title: 'Vintage Watch',
        category: 'Electronics',
        price: 5000,
        location: 'Mumbai',
        images: [tinyPng, tinyPng],
      },
    });
    const listing = JSON.parse(createRes.body).listing;
    const [img1, img2] = listing.images;
    const file1 = path.join(tempUploads, path.basename(img1));
    const file2 = path.join(tempUploads, path.basename(img2));

    // Both files exist initially
    await fs.access(file1);
    await fs.access(file2);

    // Updating profile syncs sellerName and sellerPhone onto existing listing
    const profileRes = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/auth/profile',
      headers: { cookie },
      body: { name: 'Kabir Khan', phone: '9999988888' },
    });
    assert.equal(profileRes.statusCode, 200);

    const mineAfterProfile = await invokeApp(app, {
      url: '/api/listings?mine=1',
      headers: { cookie },
    });
    const syncedListing = JSON.parse(mineAfterProfile.body).listings[0];
    assert.equal(syncedListing.sellerName, 'Kabir Khan');
    assert.equal(syncedListing.sellerPhone, '9999988888');

    // Removing img1 via PATCH deletes file1 from disk, keeps file2
    const patchRes = await invokeApp(app, {
      method: 'PATCH',
      url: `/api/listings/${listing.id}`,
      headers: { cookie },
      body: { images: [img2] },
    });
    assert.equal(patchRes.statusCode, 200);
    await assert.rejects(() => fs.access(file1), { code: 'ENOENT' });
    await fs.access(file2);

    // Deleting listing removes remaining file2 from disk
    const delRes = await invokeApp(app, {
      method: 'DELETE',
      url: `/api/listings/${listing.id}`,
      headers: { cookie },
    });
    assert.equal(delRes.statusCode, 200);
    await assert.rejects(() => fs.access(file2), { code: 'ENOENT' });
  } finally {
    app.close();
    await fs.rm(tempUploads, { recursive: true, force: true });
  }
});

test('loadEnvFiles loads .env and .env.local with correct precedence', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bazaarhub-env-'));
  const keys = ['TEST_ENV_BASE', 'TEST_ENV_OVERRIDE', 'TEST_ENV_PRESET'];

  try {
    await fs.writeFile(
      path.join(tempDir, '.env'),
      'TEST_ENV_BASE=from-env\nTEST_ENV_OVERRIDE=from-env\nTEST_ENV_PRESET=from-env\n',
    );
    await fs.writeFile(
      path.join(tempDir, '.env.local'),
      'TEST_ENV_OVERRIDE=from-local\n',
    );
    process.env.TEST_ENV_PRESET = 'from-process';

    loadEnvFiles(tempDir);

    assert.equal(process.env.TEST_ENV_BASE, 'from-env');
    assert.equal(process.env.TEST_ENV_OVERRIDE, 'from-local');
    assert.equal(process.env.TEST_ENV_PRESET, 'from-process');
  } finally {
    for (const key of keys) delete process.env[key];
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('createPasswordResetNotifier delivers password reset code via SMTP', async () => {
  const received = { commands: [], data: '' };
  const [clientStream, serverStream] = duplexPair();

  serverStream.setEncoding('utf8');
  let buffer = '';
  let inData = false;
  let authLoginStep = 0;

  serverStream.on('data', (chunk) => {
    buffer += chunk;

    if (inData) {
      const endIdx = buffer.indexOf('\r\n.\r\n');
      if (endIdx !== -1) {
        received.data = buffer.slice(0, endIdx);
        buffer = buffer.slice(endIdx + 5);
        inData = false;
        serverStream.write('250 2.0.0 OK queued\r\n');
      }
      return;
    }

    while (true) {
      const nl = buffer.indexOf('\r\n');
      if (nl === -1) break;
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 2);
      received.commands.push(line);

      if (authLoginStep === 1) {
        authLoginStep = 2;
        serverStream.write('334 UGFzc3dvcmQ6\r\n');
        continue;
      }
      if (authLoginStep === 2) {
        authLoginStep = 0;
        serverStream.write('235 2.7.0 Authentication successful\r\n');
        continue;
      }

      const upper = line.toUpperCase();
      if (upper.startsWith('EHLO')) {
        serverStream.write('250-mock.smtp.local\r\n250 AUTH LOGIN\r\n');
      } else if (upper === 'AUTH LOGIN') {
        authLoginStep = 1;
        serverStream.write('334 VXNlcm5hbWU6\r\n');
      } else if (upper.startsWith('MAIL FROM:') || upper.startsWith('RCPT TO:')) {
        serverStream.write('250 2.1.0 Ok\r\n');
      } else if (upper === 'DATA') {
        inData = true;
        serverStream.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        break;
      } else if (upper === 'QUIT') {
        serverStream.write('221 2.0.0 Bye\r\n');
        serverStream.end();
      }
    }
  });

  const notifier = createPasswordResetNotifier({
    env: {
      NODE_ENV: 'production',
      SMTP_HOST: 'smtp.mock.local',
      SMTP_PORT: '587',
      SMTP_SECURE: 'false',
      SMTP_USER: 'mailer@bazaarhub.local',
      SMTP_PASS: 'app-secret-pass',
      SMTP_FROM: 'BazaarHub <mailer@bazaarhub.local>',
    },
    createSocket: () => {
      queueMicrotask(() => serverStream.write('220 mock.smtp.local ESMTP\r\n'));
      return clientStream;
    },
  });

  assert.equal(notifier.mode, 'smtp');
  assert.equal(notifier.hasExternalTransport, true);

  await notifier.send({
    user: { name: 'Rohan', email: 'rohan@example.com' },
    code: '482910',
    expiresAt: Date.now() + 900_000,
  });

  assert.ok(received.commands.includes('AUTH LOGIN'));
  assert.ok(received.commands.includes('MAIL FROM:<mailer@bazaarhub.local>'));
  assert.ok(received.commands.includes('RCPT TO:<rohan@example.com>'));
  assert.match(received.data, /^From: BazaarHub <mailer@bazaarhub\.local>/m);
  assert.match(received.data, /^To: rohan@example\.com/m);
  assert.match(received.data, /^Subject: BazaarHub Password Reset Code/m);
  assert.match(received.data, /482910/);
});
