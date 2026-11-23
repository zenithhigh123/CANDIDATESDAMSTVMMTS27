/************************************************************
 * login.js - ZENITH NEET CBT
 * Candidate session isolation + same-device re-login support.
 *
 * - Always show login form; do not auto-route using an old session.
 * - Persist a browser-level deviceId in localStorage so same-browser
 *   re-login/refresh can safely resume while other devices are blocked.
 * - Keep the currently signed-in candidate in sessionStorage
 *   (isolated per browser tab).
 * - Keep submitted/result data candidate + exam-window scoped
 *   in localStorage.
 * - Never delete another candidate's saved attempt or result.
 ************************************************************/
'use strict';

const msgEl = document.getElementById('msg');
const loginBtn = document.getElementById('loginBtn') || document.querySelector('.form > button');
const DEVICE_ID_KEY = 'zenith_cbt_device_id';
let isLoggingIn = false;

function setMsg(message, ok = false) {
  if (!msgEl) return;
  msgEl.textContent = String(message || '');
  msgEl.style.color = ok ? '#1b5e20' : '#c62828';
}

function safeParse(value) {
  try {
    return JSON.parse(value);
  } catch (e) {
    return null;
  }
}

function generateDeviceId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12);
}

function getOrCreateDeviceId() {
  try {
    let id = String(localStorage.getItem(DEVICE_ID_KEY) || '').trim();
    if (!id) {
      id = generateDeviceId();
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  } catch (e) {
    try {
      let id = String(sessionStorage.getItem(DEVICE_ID_KEY) || '').trim();
      if (!id) {
        id = generateDeviceId();
        sessionStorage.setItem(DEVICE_ID_KEY, id);
      }
      return id;
    } catch (err) {
      return generateDeviceId();
    }
  }
}

function togglePassword() {
  const field = document.getElementById('pwd');

  if (!field) return;

  field.type = field.type === 'password' ? 'text' : 'password';
}

function clearLegacyGlobalSessionKeys() {
  // Compatibility cleanup only.
  // Do not clear candidate-scoped keys or DEVICE_ID_KEY.

  [
    'neet_candidate',
    'neet_submitted',
    'neet_result',
    'candidateId',
    'token',
    'candidateName',
    'candidatePhone',
    'candidateEmail',
    'neet_pending_submission'
  ].forEach(key => {
    try {
      localStorage.removeItem(key);
    } catch (e) {}
  });
}

// Kept for compatibility with any existing page that calls this function.
// This only logs out the current tab.
// It does not erase server attempts, candidate-specific results,
// or other candidates' saved exam states.

function startNewAttempt() {
  sessionStorage.removeItem('neet_candidate');

  clearLegacyGlobalSessionKeys();

  location.replace('login.html?v=' + Date.now());
}

async function postLoginRequest(apiUrl, payload, timeoutMs = 25000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const response = await fetch(apiUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8'
      },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: ctrl.signal
    });

    const raw = await response.text();
    const data = safeParse(raw);

    if (!data || typeof data !== 'object') {
      throw new Error('Invalid response from login server.');
    }

    return { response, data };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('Server took too long to respond. Please check your connection and try again.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function login() {
  if (isLoggingIn) return;

  const fullName = String(
    document.getElementById('fullName')?.value || ''
  ).trim();

  const phone = String(
    document.getElementById('phone')?.value || ''
  ).trim();

  const email = String(
    document.getElementById('email')?.value || ''
  ).trim();

  const candidateId = String(
    document.getElementById('cid')?.value || ''
  ).trim();

  const password = String(
    document.getElementById('pwd')?.value || ''
  ).trim();

  const apiUrl = String(
    window.API_URL || window.SCRIPT_URL || ''
  ).trim();

  if (!fullName || !phone || !email || !candidateId || !password) {
    setMsg('Please fill in all fields.');
    return;
  }

  if (!apiUrl) {
    setMsg('API_URL is missing. Please check config.js.');
    return;
  }

  isLoggingIn = true;

  if (loginBtn) {
    loginBtn.disabled = true;
  }

  setMsg('Verifying candidate details...', true);

  try {
    const deviceId = getOrCreateDeviceId();

    const payload = {
      action: 'login',
      name: fullName,
      phone: phone,
      email: email,
      candidateId: candidateId,
      password: password,
      deviceId: deviceId
    };

    let { response, data } = await postLoginRequest(apiUrl, payload);

    // Retry once if a transient redirect returned the GET health-check payload.
    if (response.ok && data && data.message === 'Secure NEET CBT API running' && !data.token) {
      await new Promise(resolve => setTimeout(resolve, 500));
      ({ response, data } = await postLoginRequest(apiUrl, payload));
    }

    if (!response.ok || data.ok === false || !data.token) {
      if (data && data.message === 'Secure NEET CBT API running' && !data.token) {
        throw new Error(
          'Login request was redirected as GET. Please check the deployed Apps Script URL in config.js.'
        );
      }

      throw new Error(
        data.error || data.message || 'Login failed.'
      );
    }

    const verifiedCandidateId = String(
      data.candidateId || candidateId
    ).trim();

    if (verifiedCandidateId !== candidateId) {
      throw new Error(
        'Candidate ID returned by server does not match the entered ID.'
      );
    }

    // Remove obsolete shared flags from the old implementation.
    // Candidate-specific keys and deviceId are intentionally retained.

    clearLegacyGlobalSessionKeys();

    const candidateSession = {
      token: String(data.token),
      candidateId: verifiedCandidateId,
      name: String(data.name || fullName),
      phone: String(data.phone || phone),
      email: String(data.email || email),
      deviceId: deviceId
    };

    // sessionStorage is scoped to this browser tab,
    // unlike localStorage.

    sessionStorage.setItem(
      'neet_candidate',
      JSON.stringify(candidateSession)
    );

    setMsg(
      'Login successful. Opening instructions...',
      true
    );

    location.replace('instructions.html?v=20261123a');

  } catch (error) {
    setMsg(
      error && error.message
        ? error.message
        : 'Login failed. Please try again.'
    );

    isLoggingIn = false;

    if (loginBtn) {
      loginBtn.disabled = false;
    }
  }
}

// Allow pressing Enter inside any login input to trigger login.
document.querySelectorAll('.form input').forEach(input => {
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      login();
    }
  });
});
