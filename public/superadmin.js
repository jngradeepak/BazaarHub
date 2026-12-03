import {
  apiRequest,
  fetchCurrentUser,
  formatPrice,
  loginUser,
  logoutUser,
} from './shared.js';

const adminUserPill = document.getElementById('admin-user-pill');
const adminLogoutBtn = document.getElementById('admin-logout-btn');
const adminAuthGate = document.getElementById('admin-auth-gate');
const adminAuthSubtitle = document.getElementById('admin-auth-subtitle');
const adminLoginForm = document.getElementById('admin-login-form');
const adminAuthFeedback = document.getElementById('admin-auth-feedback');
const adminDashboard = document.getElementById('admin-dashboard');

const statPending = document.getElementById('admin-stat-pending');
const statApproved = document.getElementById('admin-stat-approved');
const statRejected = document.getElementById('admin-stat-rejected');
const statTotal = document.getElementById('admin-stat-total');

const filterTabs = document.getElementById('admin-filter-tabs');
const adminAdsCount = document.getElementById('admin-ads-count');
const adminAdsList = document.getElementById('admin-ads-list');
const adminAdsEmpty = document.getElementById('admin-ads-empty');

let currentUser = null;
let allListings = [];
let activeFilter = 'pending';

function renderAuthState() {
  const isSuperadmin = Boolean(currentUser && currentUser.role === 'superadmin');
  adminAuthGate.classList.toggle('hidden', isSuperadmin);
  adminDashboard.classList.toggle('hidden', !isSuperadmin);
  adminLogoutBtn.classList.toggle('hidden', !currentUser);
  adminUserPill.classList.toggle('hidden', !isSuperadmin);

  if (isSuperadmin) {
    adminUserPill.textContent = `${currentUser.name} (${currentUser.email})`;
  } else if (currentUser) {
    adminAuthSubtitle.textContent =
      'You are currently logged in with a regular user account. Please log in with Superadmin credentials to approve posts.';
  } else {
    adminAuthSubtitle.textContent =
      'Please log in with Superadmin credentials to approve posts.';
  }
}

function getApprovalLabel(approvalStatus) {
  if (approvalStatus === 'pending') return 'Pending Approval';
  if (approvalStatus === 'rejected') return 'Rejected';
  return 'Approved';
}

async function fetchAllAdminListings() {
  if (!currentUser || currentUser.role !== 'superadmin') return;
  try {
    const data = await apiRequest('/api/admin/listings');
    allListings = data.listings || [];
    renderAdminListings();
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      currentUser = null;
      renderAuthState();
    }
  }
}

function renderAdminListings() {
  const normalized = allListings.map((item) => ({
    ...item,
    approvalStatus: (item.approvalStatus || 'approved').toLowerCase(),
  }));

  const pendingCount = normalized.filter((item) => item.approvalStatus === 'pending').length;
  const approvedCount = normalized.filter((item) => item.approvalStatus === 'approved').length;
  const rejectedCount = normalized.filter((item) => item.approvalStatus === 'rejected').length;

  statPending.textContent = String(pendingCount);
  statApproved.textContent = String(approvedCount);
  statRejected.textContent = String(rejectedCount);
  statTotal.textContent = String(normalized.length);

  const visible =
    activeFilter === 'all'
      ? normalized
      : normalized.filter((item) => item.approvalStatus === activeFilter);

  adminAdsCount.textContent = `${visible.length} ${visible.length === 1 ? 'post' : 'posts'}`;
  adminAdsList.innerHTML = '';

  if (visible.length === 0) {
    adminAdsEmpty.classList.remove('hidden');
    return;
  }

  adminAdsEmpty.classList.add('hidden');

  for (const item of visible) {
    const images = Array.isArray(item.images) ? item.images : [];
    const approval = item.approvalStatus;
    const row = document.createElement('article');
    row.className = 'my-ad-row';

    row.innerHTML = `
      <div class="my-ad-left">
        <div class="my-ad-thumb" style="background:${item.color || '#e2e8f0'}"></div>
        <div class="my-ad-info">
          <div class="my-ad-top">
            <span class="status-pill approval-${approval}">${getApprovalLabel(approval)}</span>
            <span class="badge">${item.category}</span>
            ${images.length > 0 ? `<span class="results-count">${images.length} ${images.length === 1 ? 'photo' : 'photos'}</span>` : ''}
          </div>
          <h3 class="my-ad-title"></h3>
          <p class="my-ad-meta"></p>
          <p class="my-ad-desc"></p>
        </div>
      </div>
      <div class="my-ad-actions">
        ${approval !== 'approved' ? '<button type="button" class="btn-approve btn-small" data-action="approve">Approve</button>' : ''}
        ${approval !== 'rejected' ? '<button type="button" class="btn-secondary btn-small" data-action="reject">Reject</button>' : ''}
        <button type="button" class="btn-danger btn-small" data-action="delete">Delete</button>
      </div>
    `;

    if (images.length > 0) {
      const thumbImg = document.createElement('img');
      thumbImg.src = images[0];
      thumbImg.alt = item.title;
      row.querySelector('.my-ad-thumb').appendChild(thumbImg);
    } else {
      row.querySelector('.my-ad-thumb').textContent = item.category[0] || 'A';
    }

    row.querySelector('.my-ad-title').textContent = `${item.title} — ${formatPrice(item.price)}`;
    const sellerText = [item.sellerName, item.sellerPhone].filter(Boolean).join(' • ');
    row.querySelector('.my-ad-meta').textContent =
      `${item.location} • ${item.condition || 'Used'} • Seller: ${sellerText || 'User'} • ${item.postedAt}`;
    row.querySelector('.my-ad-desc').textContent = item.description || '';

    const approveBtn = row.querySelector('[data-action="approve"]');
    if (approveBtn) {
      approveBtn.addEventListener('click', () => updateApproval(item.id, 'approved'));
    }

    const rejectBtn = row.querySelector('[data-action="reject"]');
    if (rejectBtn) {
      rejectBtn.addEventListener('click', () => updateApproval(item.id, 'rejected'));
    }

    row.querySelector('[data-action="delete"]').addEventListener('click', () => deleteListing(item.id));
    adminAdsList.appendChild(row);
  }
}

async function updateApproval(id, approvalStatus) {
  await apiRequest(`/api/admin/listings/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ approvalStatus }),
  });
  await fetchAllAdminListings();
}

async function deleteListing(id) {
  await apiRequest(`/api/admin/listings/${id}`, { method: 'DELETE' });
  await fetchAllAdminListings();
}

filterTabs.addEventListener('click', (event) => {
  const button = event.target.closest('.cat-chip');
  if (!button) return;

  for (const chip of filterTabs.querySelectorAll('.cat-chip')) {
    chip.classList.remove('active');
  }
  button.classList.add('active');
  activeFilter = button.dataset.approval;
  renderAdminListings();
});

adminLoginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  adminAuthFeedback.classList.add('hidden');
  const formData = new FormData(adminLoginForm);

  try {
    const user = await loginUser({
      email: formData.get('email'),
      password: formData.get('password'),
    });
    if (user.role !== 'superadmin') {
      adminAuthFeedback.textContent = 'This account is not a Superadmin. Please enter Superadmin email and password.';
      adminAuthFeedback.classList.remove('hidden');
      return;
    }
    currentUser = user;
    adminLoginForm.reset();
    renderAuthState();
    await fetchAllAdminListings();
  } catch (err) {
    adminAuthFeedback.textContent = err.message;
    adminAuthFeedback.classList.remove('hidden');
  }
});

adminLogoutBtn.addEventListener('click', async () => {
  await logoutUser();
  currentUser = null;
  allListings = [];
  renderAuthState();
});

async function init() {
  currentUser = await fetchCurrentUser();
  renderAuthState();
  if (currentUser && currentUser.role === 'superadmin') {
    await fetchAllAdminListings();
  }
}

init();
