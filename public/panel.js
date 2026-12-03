import {
  apiRequest,
  createEl,
  createForgotPasswordController,
  createImageUploader,
  fetchCurrentUser,
  fetchMasters,
  formatPrice,
  loginUser,
  logoutUser,
  populateSelectOptions,
  registerUser,
  safeHexColor,
  updateProfile,
} from './shared.js';

const panelUserPill = document.getElementById('panel-user-pill');
const panelLogoutBtn = document.getElementById('panel-logout-btn');
const authGate = document.getElementById('auth-gate');
const panelDashboard = document.getElementById('panel-dashboard');

const panelTabLogin = document.getElementById('panel-tab-login');
const panelTabRegister = document.getElementById('panel-tab-register');
const panelLoginForm = document.getElementById('panel-login-form');
const panelRegisterForm = document.getElementById('panel-register-form');
const panelOpenForgotBtn = document.getElementById('panel-open-forgot-btn');
const panelForgotRequestForm = document.getElementById('panel-forgot-request-form');
const panelForgotResetForm = document.getElementById('panel-forgot-reset-form');
const panelForgotResendBtn = document.getElementById('panel-forgot-resend-btn');
const panelAuthFeedback = document.getElementById('panel-auth-feedback');

const profileForm = document.getElementById('profile-form');
const profileNameInput = document.getElementById('profile-name');
const profilePhoneInput = document.getElementById('profile-phone');
const profileCitySelect = document.getElementById('profile-city');
const profileFeedback = document.getElementById('profile-feedback');
const createLocationInput = document.getElementById('create-location');

const createAdForm = document.getElementById('create-ad-form');
const postFeedback = document.getElementById('post-feedback');

const myAdsList = document.getElementById('my-ads-list');
const myAdsEmpty = document.getElementById('my-ads-empty');
const myAdsCount = document.getElementById('my-ads-count');

const statTotal = document.getElementById('stat-total');
const statActive = document.getElementById('stat-active');
const statSold = document.getElementById('stat-sold');

const editModal = document.getElementById('edit-modal');
const editForm = document.getElementById('edit-form');

const createUploader = createImageUploader({
  inputEl: document.getElementById('create-images-input'),
  previewEl: document.getElementById('create-images-preview'),
  errorEl: document.getElementById('create-images-error'),
});

const editUploader = createImageUploader({
  inputEl: document.getElementById('edit-images-input'),
  previewEl: document.getElementById('edit-images-preview'),
  errorEl: document.getElementById('edit-images-error'),
});

let currentUser = null;
let myListings = [];

function showFeedback(element, message, isError = false) {
  element.textContent = message;
  element.classList.toggle('error', isError);
  element.classList.remove('hidden');
  setTimeout(() => element.classList.add('hidden'), 3500);
}

function setPanelAuthTab(tab) {
  panelForgotController.hide();
  const isLogin = tab === 'login';
  panelTabLogin.classList.toggle('active', isLogin);
  panelTabRegister.classList.toggle('active', !isLogin);
  panelLoginForm.classList.toggle('hidden', !isLogin);
  panelRegisterForm.classList.toggle('hidden', isLogin);
}

function showPanelAuthFeedback(message, isError = false) {
  panelAuthFeedback.textContent = message;
  panelAuthFeedback.classList.toggle('error', isError);
  panelAuthFeedback.classList.remove('hidden');
}

function clearPanelAuthFeedback() {
  panelAuthFeedback.textContent = '';
  panelAuthFeedback.classList.add('hidden');
  panelAuthFeedback.classList.remove('error');
}

const panelForgotController = createForgotPasswordController({
  requestForm: panelForgotRequestForm,
  resetForm: panelForgotResetForm,
  loginForm: panelLoginForm,
  resendBtn: panelForgotResendBtn,
  backButtons: Array.from(authGate.querySelectorAll('.panel-forgot-back-btn')),
  onShow: () => {
    panelTabLogin.classList.remove('active');
    panelTabRegister.classList.remove('active');
    panelLoginForm.classList.add('hidden');
    panelRegisterForm.classList.add('hidden');
  },
  onBackToLogin: () => setPanelAuthTab('login'),
  onResetSuccess: (email, message) => {
    setPanelAuthTab('login');
    panelLoginForm.elements.email.value = email;
    panelLoginForm.elements.password.value = '';
    showPanelAuthFeedback(message);
  },
  showFeedback: showPanelAuthFeedback,
  clearFeedback: clearPanelAuthFeedback,
});

function renderAuthState() {
  const isLoggedIn = Boolean(currentUser);
  authGate.classList.toggle('hidden', isLoggedIn);
  panelDashboard.classList.toggle('hidden', !isLoggedIn);
  panelLogoutBtn.classList.toggle('hidden', !isLoggedIn);
  panelUserPill.classList.toggle('hidden', !isLoggedIn);

  if (isLoggedIn) {
    panelUserPill.textContent = `${currentUser.name} (${currentUser.email})`;
    renderProfile();
  }
}

function renderProfile() {
  if (!currentUser) return;
  document.getElementById('user-avatar').textContent = (currentUser.name[0] || 'U').toUpperCase();
  document.getElementById('user-display-name').textContent = currentUser.name;
  document.getElementById('user-display-sub').textContent = [
    currentUser.email,
    currentUser.city,
    currentUser.phone,
  ]
    .filter(Boolean)
    .join(' • ');

  profileNameInput.value = currentUser.name;
  profilePhoneInput.value = currentUser.phone || '';
  profileCitySelect.value = currentUser.city || 'Mumbai';

  if (!createLocationInput.value) {
    createLocationInput.value = currentUser.city || '';
  }
}

async function fetchMyListings() {
  if (!currentUser) {
    myListings = [];
    renderMyListings();
    return;
  }

  try {
    const data = await apiRequest('/api/listings?mine=1');
    myListings = data.listings || [];
    renderMyListings();
  } catch (err) {
    if (err.status === 401) {
      currentUser = null;
      renderAuthState();
    }
  }
}

function renderMyListings() {
  myAdsList.innerHTML = '';
  const activeCount = myListings.filter((item) => (item.status || 'active') === 'active').length;
  const soldCount = myListings.length - activeCount;

  statTotal.textContent = String(myListings.length);
  statActive.textContent = String(activeCount);
  statSold.textContent = String(soldCount);
  myAdsCount.textContent = `${myListings.length} ${myListings.length === 1 ? 'post' : 'posts'}`;

  if (myListings.length === 0) {
    myAdsEmpty.classList.remove('hidden');
    return;
  }

  myAdsEmpty.classList.add('hidden');

  for (const item of myListings) {
    const status = (item.status || 'active').toLowerCase() === 'sold' ? 'sold' : 'active';
    const rawApproval = (item.approvalStatus || 'approved').toLowerCase();
    const approval =
      rawApproval === 'pending' || rawApproval === 'rejected' ? rawApproval : 'approved';
    const approvalLabel =
      approval === 'pending'
        ? 'Pending Approval'
        : approval === 'rejected'
          ? 'Rejected'
          : 'Approved';
    const images = Array.isArray(item.images) ? item.images : [];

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
    top.appendChild(createEl('span', `status-pill approval-${approval}`, approvalLabel));
    top.appendChild(createEl('span', `status-pill ${status}`, status));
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

    info.appendChild(top);
    info.appendChild(createEl('h3', 'my-ad-title', `${item.title} — ${formatPrice(item.price)}`));
    info.appendChild(
      createEl(
        'p',
        'my-ad-meta',
        `${item.location} • ${item.condition || 'Used'} • ${item.postedAt}`,
      ),
    );
    left.append(thumb, info);

    const actions = createEl('div', 'my-ad-actions');
    const editBtn = createEl('button', 'btn-secondary btn-small', 'Edit');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => openEditModal(item));

    const toggleBtn = createEl(
      'button',
      'btn-secondary btn-small',
      status === 'active' ? 'Mark Sold' : 'Reactivate',
    );
    toggleBtn.type = 'button';
    toggleBtn.addEventListener('click', () => toggleAdStatus(item));

    const deleteBtn = createEl('button', 'btn-danger btn-small', 'Delete');
    deleteBtn.type = 'button';
    deleteBtn.addEventListener('click', () => deleteAd(item.id));

    actions.append(editBtn, toggleBtn, deleteBtn);
    row.append(left, actions);
    myAdsList.appendChild(row);
  }
}

function openEditModal(item) {
  editForm.elements.id.value = item.id;
  editForm.elements.title.value = item.title;
  editForm.elements.category.value = item.category;
  editForm.elements.price.value = item.price;
  editForm.elements.condition.value = item.condition || 'Used';
  editForm.elements.location.value = item.location;
  editForm.elements.description.value = item.description || '';
  editUploader.setImages(item.images || []);
  editModal.showModal();
}

async function toggleAdStatus(item) {
  const nextStatus = (item.status || 'active') === 'active' ? 'sold' : 'active';
  await apiRequest(`/api/listings/${item.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ status: nextStatus }),
  });
  await fetchMyListings();
}

async function deleteAd(id) {
  await apiRequest(`/api/listings/${id}`, { method: 'DELETE' });
  await fetchMyListings();
}

panelTabLogin.addEventListener('click', () => {
  clearPanelAuthFeedback();
  setPanelAuthTab('login');
});

panelTabRegister.addEventListener('click', () => {
  clearPanelAuthFeedback();
  setPanelAuthTab('register');
});

panelOpenForgotBtn.addEventListener('click', () => {
  panelForgotController.open();
});

panelRegisterForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearPanelAuthFeedback();
  const formData = new FormData(panelRegisterForm);
  const email = String(formData.get('email') || '').trim();

  try {
    await registerUser({
      name: formData.get('name'),
      email,
      phone: formData.get('phone'),
      city: formData.get('city'),
      password: formData.get('password'),
    });
    panelRegisterForm.reset();
    setPanelAuthTab('login');
    panelLoginForm.elements.email.value = email;
    panelLoginForm.elements.password.value = '';
    showPanelAuthFeedback('Registration successful! Please log in with your email and password.');
  } catch (err) {
    showPanelAuthFeedback(err.message, true);
  }
});

panelLoginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearPanelAuthFeedback();
  const formData = new FormData(panelLoginForm);

  try {
    currentUser = await loginUser({
      email: formData.get('email'),
      password: formData.get('password'),
    });
    panelLoginForm.reset();
    renderAuthState();
    await fetchMyListings();
  } catch (err) {
    showPanelAuthFeedback(err.message, true);
  }
});

panelLogoutBtn.addEventListener('click', async () => {
  await logoutUser();
  currentUser = null;
  myListings = [];
  renderAuthState();
  setPanelAuthTab('login');
});

profileForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    currentUser = await updateProfile({
      name: profileNameInput.value.trim(),
      phone: profilePhoneInput.value.trim(),
      city: profileCitySelect.value,
    });
    renderAuthState();
    showFeedback(profileFeedback, 'Profile saved!');
  } catch (err) {
    showFeedback(profileFeedback, err.message, true);
  }
});

createAdForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const formData = new FormData(createAdForm);

  try {
    await apiRequest('/api/listings', {
      method: 'POST',
      body: JSON.stringify({
        title: formData.get('title'),
        category: formData.get('category'),
        price: Number(formData.get('price')),
        condition: formData.get('condition'),
        location: formData.get('location'),
        description: formData.get('description'),
        images: createUploader.getImages(),
      }),
    });

    createAdForm.reset();
    createUploader.reset();
    createLocationInput.value = currentUser.city || '';
    showFeedback(postFeedback, 'Post submitted! It will appear on the website after Superadmin approval.');
    await fetchMyListings();
  } catch (err) {
    showFeedback(postFeedback, err.message, true);
  }
});

editForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const formData = new FormData(editForm);
  const id = formData.get('id');

  await apiRequest(`/api/listings/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      title: formData.get('title'),
      category: formData.get('category'),
      price: Number(formData.get('price')),
      condition: formData.get('condition'),
      location: formData.get('location'),
      description: formData.get('description'),
      images: editUploader.getImages(),
    }),
  });

  editModal.close();
  await fetchMyListings();
});

document.getElementById('close-edit-modal').addEventListener('click', () => editModal.close());
document.getElementById('cancel-edit-modal').addEventListener('click', () => editModal.close());

function renderMasterOptions({ categories, cities }) {
  populateSelectOptions(panelRegisterForm.elements.city, cities);
  populateSelectOptions(profileCitySelect, cities, {
    selectedValue: currentUser?.city || profileCitySelect.value,
  });
  populateSelectOptions(createAdForm.elements.category, categories);
  populateSelectOptions(editForm.elements.category, categories);
}

async function init() {
  const [user, masters] = await Promise.all([
    fetchCurrentUser(),
    fetchMasters().catch(() => null),
  ]);
  currentUser = user;
  if (masters) {
    renderMasterOptions(masters);
  }
  renderAuthState();
  if (currentUser) {
    await fetchMyListings();
  }
}

init();
