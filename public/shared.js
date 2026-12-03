export const CATEGORIES = [
  'Mobiles',
  'Vehicles',
  'Property',
  'Electronics',
  'Furniture',
  'Bikes',
];

export const MAX_IMAGES_PER_POST = 6;
const MAX_IMAGE_FILE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

export function formatPrice(amount) {
  return `₹ ${Number(amount).toLocaleString('en-IN')}`;
}

export function safeHexColor(color, fallback = '#e2e8f0') {
  const value = String(color || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
}

export function createEl(tag, className = '', textContent = null) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (textContent !== null) el.textContent = String(textContent);
  return el;
}

export async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || 'Request failed');
    error.status = response.status;
    throw error;
  }
  return data;
}

export async function fetchCurrentUser() {
  try {
    const data = await apiRequest('/api/auth/me');
    return data.user || null;
  } catch (err) {
    if (err.status === 401) return null;
    throw err;
  }
}

export async function registerUser(payload) {
  const data = await apiRequest('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return data.user;
}

export async function loginUser(payload) {
  const data = await apiRequest('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return data.user;
}

export async function logoutUser() {
  await apiRequest('/api/auth/logout', { method: 'POST' });
}

export async function requestPasswordReset(email) {
  return apiRequest('/api/auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
}

export async function resetPassword(payload) {
  return apiRequest('/api/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function createForgotPasswordController({
  requestForm,
  resetForm,
  loginForm,
  resendBtn,
  backButtons = [],
  onShow,
  onBackToLogin,
  onResetSuccess,
  showFeedback,
  clearFeedback,
}) {
  function hide() {
    requestForm.classList.add('hidden');
    resetForm.classList.add('hidden');
  }

  function open(prefillEmail = '') {
    clearFeedback();
    requestForm.reset();
    resetForm.reset();
    requestForm.classList.remove('hidden');
    resetForm.classList.add('hidden');

    const fallbackEmail = String(prefillEmail || loginForm?.elements?.email?.value || '').trim();
    if (fallbackEmail) {
      requestForm.elements.email.value = fallbackEmail;
    }
    onShow?.();
  }

  async function sendCode(email) {
    clearFeedback();
    const data = await requestPasswordReset(email);
    requestForm.classList.add('hidden');
    resetForm.classList.remove('hidden');
    resetForm.elements.email.value = email;
    resetForm.elements.code.value = '';

    if (data.devCode) {
      showFeedback(
        `Verification code (local preview): ${data.devCode}. Valid for ${data.expiresInMinutes || 15} minutes.`,
      );
    } else {
      showFeedback(
        data.message || 'If an account with that email exists, a 6-digit verification code has been sent.',
      );
    }
  }

  requestForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = String(new FormData(requestForm).get('email') || '').trim();
    try {
      await sendCode(email);
    } catch (err) {
      showFeedback(err.message, true);
    }
  });

  if (resendBtn) {
    resendBtn.addEventListener('click', async () => {
      const email = String(resetForm.elements.email.value || '').trim();
      if (!email) {
        open();
        return;
      }
      try {
        await sendCode(email);
      } catch (err) {
        showFeedback(err.message, true);
      }
    });
  }

  resetForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFeedback();
    const formData = new FormData(resetForm);
    const email = String(formData.get('email') || '').trim();
    const code = String(formData.get('code') || '').trim();
    const newPassword = String(formData.get('newPassword') || '');
    const confirmPassword = String(formData.get('confirmPassword') || '');

    if (newPassword !== confirmPassword) {
      showFeedback('New password and confirmation do not match.', true);
      return;
    }

    try {
      const data = await resetPassword({ email, code, newPassword });
      requestForm.reset();
      resetForm.reset();
      hide();
      onResetSuccess?.(
        email,
        data.message || 'Password reset successful! Please log in with your new password.',
      );
    } catch (err) {
      showFeedback(err.message, true);
    }
  });

  for (const btn of backButtons) {
    btn.addEventListener('click', () => {
      clearFeedback();
      hide();
      onBackToLogin?.();
    });
  }

  return { open, hide };
}

export async function updateProfile(payload) {
  const data = await apiRequest('/api/auth/profile', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
  return data.user;
}

export async function fetchMasters() {
  const data = await apiRequest('/api/masters');
  return {
    categories: Array.isArray(data.categories) ? data.categories : [],
    cities: Array.isArray(data.cities) ? data.cities : [],
  };
}

export function populateSelectOptions(
  selectEl,
  items,
  { emptyOptionLabel = '', selectedValue } = {},
) {
  if (!selectEl) return;
  const previousValue = selectedValue !== undefined ? selectedValue : selectEl.value;
  selectEl.innerHTML = '';

  if (emptyOptionLabel) {
    const emptyOpt = document.createElement('option');
    emptyOpt.value = '';
    emptyOpt.textContent = emptyOptionLabel;
    selectEl.appendChild(emptyOpt);
  }

  const names = items.map((item) => (typeof item === 'string' ? item : item.name));
  for (const name of names) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    selectEl.appendChild(opt);
  }

  if (previousValue && names.includes(previousValue)) {
    selectEl.value = previousValue;
  } else if (previousValue && !emptyOptionLabel) {
    const fallbackOpt = document.createElement('option');
    fallbackOpt.value = previousValue;
    fallbackOpt.textContent = previousValue;
    selectEl.appendChild(fallbackOpt);
    selectEl.value = previousValue;
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export function createImageUploader({
  inputEl,
  previewEl,
  errorEl,
  maxImages = MAX_IMAGES_PER_POST,
}) {
  let images = [];

  function setError(message) {
    if (!errorEl) return;
    if (message) {
      errorEl.textContent = message;
      errorEl.classList.remove('hidden');
    } else {
      errorEl.textContent = '';
      errorEl.classList.add('hidden');
    }
  }

  function render() {
    previewEl.innerHTML = '';
    previewEl.classList.toggle('hidden', images.length === 0);

    images.forEach((src, index) => {
      const item = document.createElement('div');
      item.className = 'upload-preview-item';

      const img = document.createElement('img');
      img.src = src;
      img.alt = `Photo ${index + 1}`;

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'upload-remove-btn';
      removeBtn.setAttribute('aria-label', 'Remove image');
      removeBtn.innerHTML = '&times;';
      removeBtn.addEventListener('click', () => {
        images.splice(index, 1);
        setError('');
        render();
      });

      item.appendChild(img);
      item.appendChild(removeBtn);
      previewEl.appendChild(item);
    });
  }

  inputEl.addEventListener('change', async () => {
    setError('');
    const files = Array.from(inputEl.files || []);
    inputEl.value = '';

    for (const file of files) {
      if (images.length >= maxImages) {
        setError(`Maximum ${maxImages} images allowed per post.`);
        break;
      }
      if (!ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase())) {
        setError('Only PNG, JPG, WEBP, or GIF images are supported.');
        continue;
      }
      if (file.size > MAX_IMAGE_FILE_BYTES) {
        setError(`${file.name} is larger than 5 MB.`);
        continue;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        images.push(dataUrl);
      } catch (err) {
        setError(err.message);
      }
    }

    render();
  });

  return {
    getImages() {
      return [...images];
    },
    setImages(nextImages) {
      images = Array.isArray(nextImages) ? [...nextImages] : [];
      setError('');
      render();
    },
    reset() {
      images = [];
      inputEl.value = '';
      setError('');
      render();
    },
  };
}
