import {
  apiRequest,
  createForgotPasswordController,
  createImageUploader,
  fetchCurrentUser,
  fetchMasters,
  formatPrice,
  loginUser,
  logoutUser,
  populateSelectOptions,
  registerUser,
} from './shared.js';

const grid = document.getElementById('listings-grid');
const emptyState = document.getElementById('empty-state');
const resultsCount = document.getElementById('results-count');
const resultsHeading = document.getElementById('results-heading');
const searchForm = document.getElementById('search-form');
const searchInput = document.getElementById('search-input');
const locationSelect = document.getElementById('location-select');
const categoryTabs = document.getElementById('category-tabs');

const navUserPill = document.getElementById('nav-user-pill');
const openAuthModalBtn = document.getElementById('open-auth-modal');
const navPanelLink = document.getElementById('nav-panel-link');
const navAdminLink = document.getElementById('nav-admin-link');
const logoutBtn = document.getElementById('logout-btn');
const homeNotice = document.getElementById('home-notice');

const authModal = document.getElementById('auth-modal');
const authModalTitle = document.getElementById('auth-modal-title');
const authNotice = document.getElementById('auth-notice');
const authFeedback = document.getElementById('auth-feedback');
const tabLogin = document.getElementById('tab-login');
const tabRegister = document.getElementById('tab-register');
const loginForm = document.getElementById('login-form');
const registerForm = document.getElementById('register-form');
const openForgotBtn = document.getElementById('open-forgot-btn');
const forgotRequestForm = document.getElementById('forgot-request-form');
const forgotResetForm = document.getElementById('forgot-reset-form');
const forgotResendBtn = document.getElementById('forgot-resend-btn');

const sellModal = document.getElementById('sell-modal');
const sellForm = document.getElementById('sell-form');
const sellSellerInfo = document.getElementById('sell-seller-info');
const sellFeedback = document.getElementById('sell-feedback');
const detailModal = document.getElementById('detail-modal');
const detailGallery = document.getElementById('detail-gallery');

const sellUploader = createImageUploader({
  inputEl: document.getElementById('sell-images-input'),
  previewEl: document.getElementById('sell-images-preview'),
  errorEl: document.getElementById('sell-images-error'),
});

const state = {
  category: 'All',
  query: '',
  location: '',
  favorites: new Set(),
  user: null,
  pendingSellAfterLogin: false,
};

function renderAuthNav() {
  if (state.user) {
    const isAdmin = state.user.role === 'superadmin';
    navUserPill.textContent = `Hi, ${state.user.name}`;
    navUserPill.classList.remove('hidden');
    openAuthModalBtn.classList.add('hidden');
    navPanelLink.classList.toggle('hidden', isAdmin);
    navAdminLink.classList.toggle('hidden', !isAdmin);
    logoutBtn.classList.remove('hidden');
  } else {
    navUserPill.classList.add('hidden');
    openAuthModalBtn.classList.remove('hidden');
    navPanelLink.classList.add('hidden');
    navAdminLink.classList.add('hidden');
    logoutBtn.classList.add('hidden');
  }
}

function setAuthTab(tab) {
  forgotController.hide();
  const isLogin = tab === 'login';
  tabLogin.classList.toggle('active', isLogin);
  tabRegister.classList.toggle('active', !isLogin);
  loginForm.classList.toggle('hidden', !isLogin);
  registerForm.classList.toggle('hidden', isLogin);
  authModalTitle.textContent = isLogin ? 'Login to BazaarHub' : 'Register New Account';
}

function showAuthFeedback(message, isError = false) {
  authFeedback.textContent = message;
  authFeedback.classList.toggle('error', isError);
  authFeedback.classList.remove('hidden');
}

function clearAuthFeedback() {
  authFeedback.textContent = '';
  authFeedback.classList.add('hidden');
  authFeedback.classList.remove('error');
}

const forgotController = createForgotPasswordController({
  requestForm: forgotRequestForm,
  resetForm: forgotResetForm,
  loginForm,
  resendBtn: forgotResendBtn,
  backButtons: Array.from(authModal.querySelectorAll('.forgot-back-btn')),
  onShow: () => {
    tabLogin.classList.remove('active');
    tabRegister.classList.remove('active');
    loginForm.classList.add('hidden');
    registerForm.classList.add('hidden');
    authModalTitle.textContent = 'Reset Password';
  },
  onBackToLogin: () => setAuthTab('login'),
  onResetSuccess: (email, message) => {
    setAuthTab('login');
    loginForm.elements.email.value = email;
    loginForm.elements.password.value = '';
    showAuthFeedback(message);
  },
  showFeedback: showAuthFeedback,
  clearFeedback: clearAuthFeedback,
});

function openAuthModal({ tab = 'login', notice = '' } = {}) {
  clearAuthFeedback();
  setAuthTab(tab);
  if (notice) {
    authNotice.textContent = notice;
    authNotice.classList.remove('hidden');
  } else {
    authNotice.textContent = '';
    authNotice.classList.add('hidden');
  }
  authModal.showModal();
}

function openSellModal() {
  if (!state.user) {
    state.pendingSellAfterLogin = true;
    openAuthModal({
      tab: 'register',
      notice: 'Please register first, then log in to post your ad.',
    });
    return;
  }

  sellFeedback.classList.add('hidden');
  sellSellerInfo.textContent = `Posting as ${state.user.name} (${state.user.email})`;
  if (!sellForm.elements.location.value && state.user.city) {
    sellForm.elements.location.value = state.user.city;
  }
  sellModal.showModal();
}

async function fetchListings() {
  const params = new URLSearchParams();
  params.set('status', 'active');

  if (state.category && state.category !== 'All') {
    params.set('category', state.category);
  }
  if (state.query) {
    params.set('q', state.query);
  }
  if (state.location) {
    params.set('location', state.location);
  }

  const data = await apiRequest(`/api/listings?${params.toString()}`);
  renderListings(data.listings || []);
}

function renderListings(listings) {
  grid.innerHTML = '';
  resultsCount.textContent = `${listings.length} ${listings.length === 1 ? 'ad' : 'ads'}`;
  resultsHeading.textContent =
    state.category === 'All' ? 'Fresh Recommendations' : `${state.category} Ads`;

  if (listings.length === 0) {
    emptyState.classList.remove('hidden');
    return;
  }

  emptyState.classList.add('hidden');

  for (const item of listings) {
    const card = document.createElement('article');
    card.className = 'card';
    card.tabIndex = 0;

    const isFav = state.favorites.has(item.id);
    const images = Array.isArray(item.images) ? item.images : [];
    card.innerHTML = `
      <div class="card-thumb" style="background:${item.color || '#e2e8f0'}">
        ${item.badge ? `<span class="badge">${item.badge}</span>` : '<span></span>'}
        <button type="button" class="fav-btn ${isFav ? 'active' : ''}" aria-label="Save ad">
          ${isFav ? '♥' : '♡'}
        </button>
        <span class="card-thumb-label">${item.category}</span>
      </div>
      <div class="card-body">
        <p class="card-price">${formatPrice(item.price)}</p>
        <h3 class="card-title"></h3>
        <div class="card-meta">
          <span class="card-location"></span>
          <span>${item.postedAt}</span>
        </div>
      </div>
    `;

    const thumbEl = card.querySelector('.card-thumb');
    if (images.length > 0) {
      const img = document.createElement('img');
      img.className = 'card-thumb-img';
      img.src = images[0];
      img.alt = item.title;
      thumbEl.prepend(img);
      const label = thumbEl.querySelector('.card-thumb-label');
      if (label) label.remove();

      if (images.length > 1) {
        const countBadge = document.createElement('span');
        countBadge.className = 'photo-count-badge';
        countBadge.textContent = `${images.length} photos`;
        thumbEl.appendChild(countBadge);
      }
    }

    card.querySelector('.card-title').textContent = item.title;
    card.querySelector('.card-location').textContent = item.location;

    const favBtn = card.querySelector('.fav-btn');
    favBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (state.favorites.has(item.id)) {
        state.favorites.delete(item.id);
      } else {
        state.favorites.add(item.id);
      }
      renderListings(listings);
    });

    card.addEventListener('click', () => openDetail(item));
    grid.appendChild(card);
  }
}

function openDetail(item) {
  document.getElementById('detail-category').textContent = item.category;
  const thumb = document.getElementById('detail-thumb');
  const images = Array.isArray(item.images) ? item.images : [];

  thumb.innerHTML = '';
  detailGallery.innerHTML = '';

  if (images.length > 0) {
    thumb.style.background = '#0f172a';
    const mainImg = document.createElement('img');
    mainImg.className = 'detail-main-img';
    mainImg.src = images[0];
    mainImg.alt = item.title;
    thumb.appendChild(mainImg);

    if (images.length > 1) {
      detailGallery.classList.remove('hidden');
      images.forEach((src, index) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `detail-thumb-btn ${index === 0 ? 'active' : ''}`;
        const tImg = document.createElement('img');
        tImg.src = src;
        tImg.alt = `${item.title} photo ${index + 1}`;
        btn.appendChild(tImg);
        btn.addEventListener('click', () => {
          mainImg.src = src;
          for (const el of detailGallery.querySelectorAll('.detail-thumb-btn')) {
            el.classList.remove('active');
          }
          btn.classList.add('active');
        });
        detailGallery.appendChild(btn);
      });
    } else {
      detailGallery.classList.add('hidden');
    }
  } else {
    detailGallery.classList.add('hidden');
    thumb.style.background = item.color || '#e2e8f0';
    thumb.textContent = `${item.category}${item.condition ? ` • ${item.condition}` : ''}`;
  }

  document.getElementById('detail-price').textContent = formatPrice(item.price);
  document.getElementById('detail-title').textContent = item.title;
  document.getElementById('detail-meta').textContent = `${item.location} • ${item.postedAt}`;
  const sellerParts = [item.sellerName, item.sellerPhone].filter(Boolean);
  document.getElementById('detail-seller').textContent = sellerParts.length
    ? `Seller: ${sellerParts.join(' • ')}`
    : '';
  document.getElementById('detail-description').textContent =
    item.description || 'No additional description provided.';
  detailModal.showModal();
}

categoryTabs.addEventListener('click', (event) => {
  const button = event.target.closest('.cat-chip');
  if (!button) return;

  for (const chip of categoryTabs.querySelectorAll('.cat-chip')) {
    chip.classList.remove('active');
  }
  button.classList.add('active');
  state.category = button.dataset.category;
  fetchListings();
});

searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  state.query = searchInput.value.trim();
  state.location = locationSelect.value;
  fetchListings();
});

locationSelect.addEventListener('change', () => {
  state.location = locationSelect.value;
  fetchListings();
});

openAuthModalBtn.addEventListener('click', () => openAuthModal({ tab: 'login' }));
document.getElementById('close-auth-modal').addEventListener('click', () => {
  state.pendingSellAfterLogin = false;
  authModal.close();
});
tabLogin.addEventListener('click', () => {
  clearAuthFeedback();
  setAuthTab('login');
});
tabRegister.addEventListener('click', () => {
  clearAuthFeedback();
  setAuthTab('register');
});
openForgotBtn.addEventListener('click', () => {
  forgotController.open();
});

logoutBtn.addEventListener('click', async () => {
  await logoutUser();
  state.user = null;
  renderAuthNav();
});

registerForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearAuthFeedback();
  const formData = new FormData(registerForm);
  const email = String(formData.get('email') || '').trim();

  try {
    await registerUser({
      name: formData.get('name'),
      email,
      phone: formData.get('phone'),
      city: formData.get('city'),
      password: formData.get('password'),
    });
    registerForm.reset();
    setAuthTab('login');
    loginForm.elements.email.value = email;
    loginForm.elements.password.value = '';
    showAuthFeedback('Registration successful! Please log in with your email and password.');
  } catch (err) {
    showAuthFeedback(err.message, true);
  }
});

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearAuthFeedback();
  const formData = new FormData(loginForm);

  try {
    state.user = await loginUser({
      email: formData.get('email'),
      password: formData.get('password'),
    });
    loginForm.reset();
    authModal.close();
    renderAuthNav();

    if (state.pendingSellAfterLogin) {
      state.pendingSellAfterLogin = false;
      openSellModal();
    }
  } catch (err) {
    showAuthFeedback(err.message, true);
  }
});

document.getElementById('hero-sell-btn').addEventListener('click', openSellModal);
document.getElementById('close-sell-modal').addEventListener('click', () => sellModal.close());
document.getElementById('cancel-sell-modal').addEventListener('click', () => sellModal.close());
document.getElementById('close-detail-modal').addEventListener('click', () => detailModal.close());

sellForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  sellFeedback.classList.add('hidden');
  const formData = new FormData(sellForm);
  const payload = {
    title: formData.get('title'),
    category: formData.get('category'),
    condition: formData.get('condition'),
    price: Number(formData.get('price')),
    location: formData.get('location'),
    description: formData.get('description'),
    images: sellUploader.getImages(),
  };

  try {
    await apiRequest('/api/listings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    sellForm.reset();
    sellUploader.reset();
    sellModal.close();
    homeNotice.textContent =
      'Post submitted! It will appear on the website after Superadmin approval.';
    homeNotice.classList.remove('hidden');
    setTimeout(() => homeNotice.classList.add('hidden'), 6000);
    await fetchListings();
  } catch (err) {
    if (err.status === 401) {
      state.user = null;
      renderAuthNav();
      sellModal.close();
      state.pendingSellAfterLogin = true;
      openAuthModal({
        tab: 'login',
        notice: 'Session expired. Please login again to publish your ad.',
      });
      return;
    }
    sellFeedback.textContent = err.message;
    sellFeedback.classList.remove('hidden');
  }
});

function renderMasterOptions({ categories, cities }) {
  categoryTabs.innerHTML = '';
  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = `cat-chip ${state.category === 'All' ? 'active' : ''}`;
  allBtn.dataset.category = 'All';
  allBtn.textContent = 'All Categories';
  categoryTabs.appendChild(allBtn);

  for (const cat of categories) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cat-chip ${state.category === cat.name ? 'active' : ''}`;
    btn.dataset.category = cat.name;
    btn.textContent = cat.name;
    categoryTabs.appendChild(btn);
  }

  populateSelectOptions(locationSelect, cities, {
    emptyOptionLabel: 'All India',
    selectedValue: state.location,
  });
  populateSelectOptions(registerForm.elements.city, cities);
  populateSelectOptions(sellForm.elements.category, categories);
}

async function init() {
  const [user, masters] = await Promise.all([
    fetchCurrentUser(),
    fetchMasters().catch(() => null),
  ]);
  state.user = user;
  if (masters) {
    renderMasterOptions(masters);
  }
  renderAuthNav();
  await fetchListings();
}

init();
