/************************************************************
 * login.js - ZENITH NEET CBT
 * - Always clears stale browser submitted/result flags on fresh login
 * - Server (Google Sheet) is the single source of truth
 * - Persists browser deviceId and isolates active session in sessionStorage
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

function clearStaleSubmittedFlags(candidateId) {
  const cid = String(candidateId || '').trim();
  const encodedCid = encodeURIComponent(cid);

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
    try { localStorage.removeItem(key); } catch (e) {}
  });

  try {
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (
        k.startsWith('neet_submitted_') ||
        k.startsWith('neet_result_')
      ) {
        if (!cid || k.includes('_' + encodedCid + '_') || k.includes('_' + cid + '_')) {
          keysToRemove.push(k);
        }
      }
    }
    keysToRemove.forEach(k => localStorage.removeItem(k));
  } catch (e) {}
}

function startNewAttempt() {
  try { sessionStorage.removeItem('neet_candidate'); } catch (e) {}
  clearStaleSubmittedFlags('');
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

  const fullName = String(document.getElementById('fullName')?.value || '').trim();
  const phone = String(document.getElementById('phone')?.value || '').trim();
  const email = String(document.getElementById('email')?.value || '').trim();
  const candidateId = String(document.getElementById('cid')?.value || '').trim();
  const password = String(document.getElementById('pwd')?.value || '').trim();
  const apiUrl = String(window.API_URL || window.SCRIPT_URL || '').trim();

  if (!fullName || !phone || !email || !candidateId || !password) {
    setMsg('Please fill in all fields.');
    return;
  }

  if (!apiUrl) {
    setMsg('API_URL is missing. Please check config.js.');
    return;
  }

  // Clear any leftover browser submitted flags for this candidate before login
  clearStaleSubmittedFlags(candidateId);

  isLoggingIn = true;
  if (loginBtn) loginBtn.disabled = true;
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

    if (response.ok && data && data.message === 'Secure NEET CBT API running' && !data.token) {
      await new Promise(resolve => setTimeout(resolve, 500));
      ({ response, data } = await postLoginRequest(apiUrl, payload));
    }

    if (!response.ok || data.ok === false || !data.token) {
      if (data && data.message === 'Secure NEET CBT API running' && !data.token) {
        throw new Error('Login request was redirected as GET. Please check the deployed Apps Script URL in config.js.');
      }
      throw new Error(data.error || data.message || 'Login failed.');
    }

    const verifiedCandidateId = String(data.candidateId || candidateId).trim();
    if (verifiedCandidateId !== candidateId) {
      throw new Error('Candidate ID returned by server does not match the entered ID.');
    }

    clearStaleSubmittedFlags(verifiedCandidateId);

    const candidateSession = {
      token: String(data.token),
      candidateId: verifiedCandidateId,
      name: String(data.name || fullName),
      phone: String(data.phone || phone),
      email: String(data.email || email),
      deviceId: deviceId
    };

    sessionStorage.setItem('neet_candidate', JSON.stringify(candidateSession));

    setMsg('Login successful. Opening instructions...', true);
    location.replace('instructions.html?v=20261124b');

  } catch (error) {
    try { sessionStorage.removeItem('neet_candidate'); } catch (e) {}
    setMsg(error && error.message ? error.message : 'Login failed. Please try again.');
    isLoggingIn = false;
    if (loginBtn) loginBtn.disabled = false;
  }
}

document.querySelectorAll('.form input').forEach(input => {
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      login();
    }
  });
});
