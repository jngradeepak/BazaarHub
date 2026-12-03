import {
  apiRequest,
  createEl,
  fetchCurrentUser,
  formatPrice,
  loginUser,
  logoutUser,
  safeHexColor,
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

const sectionTabs = document.getElementById('admin-section-tabs');
const sectionPosts = document.getElementById('admin-section-posts');
const sectionCategories = document.getElementById('admin-section-categories');
const sectionCities = document.getElementById('admin-section-cities');

const categoryCreateForm = document.getElementById('category-create-form');
const categoryFeedback = document.getElementById('category-feedback');
const adminCategoriesCount = document.getElementById('admin-categories-count');
const adminCategoriesList = document.getElementById('admin-categories-list');
const adminCategoriesEmpty = document.getElementById('admin-categories-empty');

const cityCreateForm = document.getElementById('city-create-form');
const cityFeedback = document.getElementById('city-feedback');
const adminCitiesCount = document.getElementById('admin-cities-count');
const adminCitiesList = document.getElementById('admin-cities-list');
const adminCitiesEmpty = document.getElementById('admin-cities-empty');

let currentUser = null;
let allListings = [];
let allCategories = [];
let allCities = [];
let activeFilter = 'pending';
let activeSection = 'posts';
let editingCategoryId = null;
let editingCityId = null;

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

function showFeedback(element, message, isError = false) {
  element.textContent = message;
  element.classList.toggle('error', isError);
  element.classList.remove('hidden');
  setTimeout(() => element.classList.add('hidden'), 3500);
}

function setActiveSection(section) {
  activeSection = section;
  for (const btn of sectionTabs.querySelectorAll('.auth-tab')) {
    btn.classList.toggle('active', btn.dataset.section === section);
  }
  sectionPosts.classList.toggle('hidden', section !== 'posts');
  sectionCategories.classList.toggle('hidden', section !== 'categories');
  sectionCities.classList.toggle('hidden', section !== 'cities');
}

function getApprovalLabel(approvalStatus) {
  if (approvalStatus === 'pending') return 'Pending Approval';
  if (approvalStatus === 'rejected') return 'Rejected';
  return 'Approved';
}

async function fetchAllAdminData() {
  if (!currentUser || currentUser.role !== 'superadmin') return;
  await Promise.all([fetchAllAdminListings(), fetchCategories(), fetchCities()]);
}

async function fetchCategories() {
  if (!currentUser || currentUser.role !== 'superadmin') return;
  const data = await apiRequest('/api/admin/categories');
  allCategories = data.categories || [];
  renderCategories();
}

async function fetchCities() {
  if (!currentUser || currentUser.role !== 'superadmin') return;
  const data = await apiRequest('/api/admin/cities');
  allCities = data.cities || [];
  renderCities();
}

function renderCategories() {
  adminCategoriesCount.textContent = `${allCategories.length} ${allCategories.length === 1 ? 'category' : 'categories'}`;
  adminCategoriesList.innerHTML = '';

  if (allCategories.length === 0) {
    adminCategoriesEmpty.classList.remove('hidden');
    return;
  }
  adminCategoriesEmpty.classList.add('hidden');

  for (const cat of allCategories) {
    const row = document.createElement('article');
    row.className = 'my-ad-row';

    if (editingCategoryId === cat.id) {
      const form = document.createElement('form');
      form.className = 'master-inline-form';

      const colorInput = document.createElement('input');
      colorInput.type = 'color';
      colorInput.name = 'color';
      colorInput.value = cat.color || '#e2e8f0';

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.name = 'name';
      nameInput.required = true;
      nameInput.value = cat.name;

      const saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.className = 'btn-approve btn-small';
      saveBtn.textContent = 'Save';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn-secondary btn-small';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => {
        editingCategoryId = null;
        renderCategories();
      });

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        try {
          await apiRequest(`/api/admin/categories/${cat.id}`, {
            method: 'PATCH',
            body: JSON.stringify({
              name: nameInput.value.trim(),
              color: colorInput.value,
            }),
          });
          editingCategoryId = null;
          showFeedback(categoryFeedback, 'Category updated!');
          await fetchCategories();
          await fetchAllAdminListings();
        } catch (err) {
          showFeedback(categoryFeedback, err.message, true);
        }
      });

      form.append(colorInput, nameInput, saveBtn, cancelBtn);
      row.appendChild(form);
      adminCategoriesList.appendChild(row);
      continue;
    }

    const left = document.createElement('div');
    left.className = 'my-ad-left';

    const swatch = document.createElement('div');
    swatch.className = 'master-swatch';
    swatch.style.background = cat.color || '#e2e8f0';
    swatch.textContent = (cat.name[0] || 'C').toUpperCase();

    const info = document.createElement('div');
    info.className = 'my-ad-info';

    const title = document.createElement('h3');
    title.className = 'my-ad-title';
    title.textContent = cat.name;

    const meta = document.createElement('p');
    meta.className = 'my-ad-meta';
    meta.textContent = `Badge Color: ${cat.color || '#e2e8f0'}`;

    info.append(title, meta);
    left.append(swatch, info);

    const actions = document.createElement('div');
    actions.className = 'my-ad-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn-secondary btn-small';
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', () => {
      editingCategoryId = cat.id;
      renderCategories();
    });

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'btn-danger btn-small';
    deleteBtn.textContent = 'Delete';
    deleteBtn.addEventListener('click', async () => {
      try {
        await apiRequest(`/api/admin/categories/${cat.id}`, { method: 'DELETE' });
        showFeedback(categoryFeedback, `Deleted category "${cat.name}".`);
        await fetchCategories();
      } catch (err) {
        showFeedback(categoryFeedback, err.message, true);
      }
    });

    actions.append(editBtn, deleteBtn);
    row.append(left, actions);
    adminCategoriesList.appendChild(row);
  }
}

function renderCities() {
  adminCitiesCount.textContent = `${allCities.length} ${allCities.length === 1 ? 'city' : 'cities'}`;
  adminCitiesList.innerHTML = '';

  if (allCities.length === 0) {
    adminCitiesEmpty.classList.remove('hidden');
    return;
  }
  adminCitiesEmpty.classList.add('hidden');

  for (const city of allCities) {
    const row = document.createElement('article');
    row.className = 'my-ad-row';

    if (editingCityId === city.id) {
      const form = document.createElement('form');
      form.className = 'master-inline-form';

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.name = 'name';
      nameInput.required = true;
      nameInput.value = city.name;

      const saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.className = 'btn-approve btn-small';
      saveBtn.textContent = 'Save';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn-secondary btn-small';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => {
        editingCityId = null;
        renderCities();
      });

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        try {
          await apiRequest(`/api/admin/cities/${city.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ name: nameInput.value.trim() }),
          });
          editingCityId = null;
          showFeedback(cityFeedback, 'City updated!');
          await fetchCities();
        } catch (err) {
          showFeedback(cityFeedback, err.message, true);
        }
      });

      form.append(nameInput, saveBtn, cancelBtn);
      row.appendChild(form);
      adminCitiesList.appendChild(row);
      continue;
    }

    const left = document.createElement('div');
    left.className = 'my-ad-left';

    const swatch = document.createElement('div');
    swatch.className = 'master-swatch';
    swatch.style.background = '#e0f2fe';
    swatch.textContent = (city.name[0] || 'C').toUpperCase();

    const info = document.createElement('div');
    info.className = 'my-ad-info';

    const title = document.createElement('h3');
    title.className = 'my-ad-title';
    title.textContent = city.name;

    info.appendChild(title);
    left.append(swatch, info);

    const actions = document.createElement('div');
    actions.className = 'my-ad-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn-secondary btn-small';
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', () => {
      editingCityId = city.id;
      renderCities();
    });

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'btn-danger btn-small';
    deleteBtn.textContent = 'Delete';
    deleteBtn.addEventListener('click', async () => {
      try {
        await apiRequest(`/api/admin/cities/${city.id}`, { method: 'DELETE' });
        showFeedback(cityFeedback, `Deleted city "${city.name}".`);
        await fetchCities();
      } catch (err) {
        showFeedback(cityFeedback, err.message, true);
      }
    });

    actions.append(editBtn, deleteBtn);
    row.append(left, actions);
    adminCitiesList.appendChild(row);
  }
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
    const approval =
      item.approvalStatus === 'pending' || item.approvalStatus === 'rejected'
        ? item.approvalStatus
        : 'approved';

    const row = createEl('article', 'my-ad-row');
    const left = createEl('div', 'my-ad-left');

    const thumb = createEl('div', 'my-ad-thumb');
    thumb.style.background = safeHexColor(item.color);
    if (images.length > 0) {
      const thumbImg = document.createElement('img');
      thumbImg.src = images[0];
      thumbImg.alt = item.title;
      thumb.appendChild(thumbImg);
    } else {
      thumb.textContent = (item.category || 'A')[0];
    }

    const info = createEl('div', 'my-ad-info');
    const top = createEl('div', 'my-ad-top');
    top.appendChild(createEl('span', `status-pill approval-${approval}`, getApprovalLabel(approval)));
    top.appendChild(createEl('span', 'badge', item.category));
    if (images.length > 0) {
      top.appendChild(
        createEl(
          'span',
          'results-count',
          `${images.length} ${images.length === 1 ? 'photo' : 'photos'}`,
        ),
      );
    }

    const sellerText = [item.sellerName, item.sellerPhone].filter(Boolean).join(' • ');
    info.appendChild(top);
    info.appendChild(createEl('h3', 'my-ad-title', `${item.title} — ${formatPrice(item.price)}`));
    info.appendChild(
      createEl(
        'p',
        'my-ad-meta',
        `${item.location} • ${item.condition || 'Used'} • Seller: ${sellerText || 'User'} • ${item.postedAt}`,
      ),
    );
    info.appendChild(createEl('p', 'my-ad-desc', item.description || ''));
    left.append(thumb, info);

    const actions = createEl('div', 'my-ad-actions');
    if (approval !== 'approved') {
      const approveBtn = createEl('button', 'btn-approve btn-small', 'Approve');
      approveBtn.type = 'button';
      approveBtn.addEventListener('click', () => updateApproval(item.id, 'approved'));
      actions.appendChild(approveBtn);
    }
    if (approval !== 'rejected') {
      const rejectBtn = createEl('button', 'btn-secondary btn-small', 'Reject');
      rejectBtn.type = 'button';
      rejectBtn.addEventListener('click', () => updateApproval(item.id, 'rejected'));
      actions.appendChild(rejectBtn);
    }
    const deleteBtn = createEl('button', 'btn-danger btn-small', 'Delete');
    deleteBtn.type = 'button';
    deleteBtn.addEventListener('click', () => deleteListing(item.id));
    actions.appendChild(deleteBtn);

    row.append(left, actions);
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

sectionTabs.addEventListener('click', (event) => {
  const button = event.target.closest('.auth-tab');
  if (!button) return;
  setActiveSection(button.dataset.section);
});

categoryCreateForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const formData = new FormData(categoryCreateForm);
  const name = String(formData.get('name') || '').trim();
  const color = String(formData.get('color') || '#e0f2fe');

  try {
    await apiRequest('/api/admin/categories', {
      method: 'POST',
      body: JSON.stringify({ name, color }),
    });
    categoryCreateForm.reset();
    categoryCreateForm.elements.color.value = '#e0f2fe';
    showFeedback(categoryFeedback, `Category "${name}" added!`);
    await fetchCategories();
  } catch (err) {
    showFeedback(categoryFeedback, err.message, true);
  }
});

cityCreateForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const formData = new FormData(cityCreateForm);
  const name = String(formData.get('name') || '').trim();

  try {
    await apiRequest('/api/admin/cities', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    cityCreateForm.reset();
    showFeedback(cityFeedback, `City "${name}" added!`);
    await fetchCities();
  } catch (err) {
    showFeedback(cityFeedback, err.message, true);
  }
});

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
    setActiveSection(activeSection);
    await fetchAllAdminData();
  } catch (err) {
    adminAuthFeedback.textContent = err.message;
    adminAuthFeedback.classList.remove('hidden');
  }
});

adminLogoutBtn.addEventListener('click', async () => {
  await logoutUser();
  currentUser = null;
  allListings = [];
  allCategories = [];
  allCities = [];
  renderAuthState();
});

async function init() {
  currentUser = await fetchCurrentUser();
  renderAuthState();
  setActiveSection('posts');
  if (currentUser && currentUser.role === 'superadmin') {
    await fetchAllAdminData();
  }
}

init();
