/************************************************************
- login.js - ZENITH NEET CBT
- - Primary: Supabase High-Speed Login (8s AbortController timeout)
- - Auto-Fallback: Google Apps Script on timeout / ISP block / 408 / 429 / 5xx
- - GitHub Pages Mirror: Direct Apps Script login + separate mirrorDeviceId origin
- - Safe IndexedDB timeout + automatic SERVER_BUSY retry + clear Retry Login state
 ************************************************************/
'use strict';

const msgEl = document.getElementById('msg');
const loginBtn = document.getElementById('loginBtn') || document.querySelector('.form > button');
const DEVICE_ID_KEY = 'zenith_cbt_device_id';
const CACHE_VER = String(window.CACHE_VERSION || '20270101a');

const SUPABASE_TIMEOUT_MS = Number(window.SUPABASE_LOGIN_TIMEOUT_MS) || 8000;
const GAS_TIMEOUT_MS = Number(window.APPS_SCRIPT_TIMEOUT_MS) || 18000;
const ENABLE_GAS_FALLBACK = window.ENABLE_APPS_SCRIPT_LOGIN_FALLBACK !== false;
const IS_GITHUB_MIRROR =
  window.IS_GITHUB_MIRROR === true || /(^|\.)github\.io$/i.test(window.location.hostname || '');

let isLoggingIn = false;

function setMsg(message, ok = false) {
  if (!msgEl) return;
  msgEl.textContent = String(message || '');
  msgEl.style.color = ok ? '#1b5e20' : '#c62828';
}

function safeParse(value) {
  try { return JSON.parse(value); } catch (e) { return null; }
}

function isValidGmail(email) {
  return /^[a-z0-9._%+-]+@gmail\.com$/.test(String(email || '').trim().toLowerCase());
}

function generateDeviceId() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const arr = new Uint8Array(24);
    crypto.getRandomValues(arr);
    return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
  }
  return 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12);
}

function withPromiseTimeout(promise, ms, fallbackValue = null) {
  let timer;
  return Promise.race([
    promise,
    new Promise(resolve => {
      timer = setTimeout(() => resolve(fallbackValue), ms);
    })
  ]).finally(() => clearTimeout(timer));
}

function openExamDeviceIdb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open('ZenithExamDeviceStore', 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('meta')) {
        req.result.createObjectStore('meta');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
}

async function readExamIdbDeviceId() {
  try {
    return await withPromiseTimeout(
      (async () => {
        const db = await openExamDeviceIdb();
        try {
          return await new Promise(res => {
            const tx = db.transaction('meta', 'readonly');
            const r = tx.objectStore('meta').get('did');
            r.onsuccess = () => res(r.result || null);
            r.onerror = () => res(null);
          });
        } finally {
          try { db.close(); } catch (e) {}
        }
      })(),
      1500,
      null
    );
  } catch (e) {
    return null;
  }
}

async function saveExamIdbDeviceId(val) {
  try {
    await withPromiseTimeout(
      (async () => {
        const db = await openExamDeviceIdb();
        try {
          await new Promise(res => {
            const tx = db.transaction('meta', 'readwrite');
            tx.objectStore('meta').put(val, 'did');
            tx.oncomplete = () => res(true);
            tx.onerror = () => res(false);
            tx.onabort = () => res(false);
          });
        } finally {
          try { db.close(); } catch (e) {}
        }
      })(),
      1500,
      false
    );
  } catch (e) {}
}

async function getOrCreateDeviceId() {
  let id = '';
  try { id = String(localStorage.getItem(DEVICE_ID_KEY) || '').trim(); } catch (e) {}

  const idbId = await readExamIdbDeviceId();
  if (!id && idbId) {
    id = String(idbId).trim();
    try { localStorage.setItem(DEVICE_ID_KEY, id); } catch (e) {}
  }

  if (!id) {
    id = generateDeviceId();
    try { localStorage.setItem(DEVICE_ID_KEY, id); } catch (e) {}
    await saveExamIdbDeviceId(id);
  } else if (!idbId) {
    await saveExamIdbDeviceId(id);
  }
  return id;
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
    'neet_candidate', 'neet_submitted', 'neet_result',
    'candidateId', 'token', 'candidateName',
    'candidatePhone', 'candidateEmail', 'neet_pending_submission'
  ].forEach(key => {
    try { localStorage.removeItem(key); } catch (e) {}
  });

  try {
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith('neet_submitted_') || k.startsWith('neet_result_')) {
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
  location.replace('./login.html?v=' + Date.now());
}

function buildSupabaseHeaders(apiKey) {
  const headers = {
    'Content-Type': 'application/json',
    'apikey': apiKey
  };
  if (String(apiKey || '').startsWith('eyJ')) {
    headers['Authorization'] = 'Bearer ' + apiKey;
  }
  return headers;
}

async function fetchWithAbortTimeout(url, options, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, Object.assign({}, options, { signal: ctrl.signal }));
  } finally {
    clearTimeout(timer);
  }
}

async function loginViaSupabase(payload, timeoutMs = SUPABASE_TIMEOUT_MS) {
  const sbUrl = String(window.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const sbKey = String(window.SUPABASE_ANON_KEY || '').trim();

  if (!sbUrl || !sbKey || sbUrl.includes('YOUR_PROJECT_ID') || sbKey.includes('YOUR_SUPABASE_')) {
    const cfgErr = new Error('Supabase URL or Anon Key is not configured in config.js.');
    cfgErr.shouldFallback = true;
    throw cfgErr;
  }

  const url = `${sbUrl}/rest/v1/rpc/student_login`;
  const bodyObj = {
    p_exam_id: String(window.EXAM_ID || 'MTS06').trim(),
    p_candidate_id: payload.candidateId,
    p_password: payload.password,
    p_name: payload.name,
    p_phone: payload.phone,
    p_email: payload.email,
    p_device_id: payload.deviceId
  };

  try {
    const response = await fetchWithAbortTimeout(
      url,
      {
        method: 'POST',
        redirect: 'follow',
        headers: buildSupabaseHeaders(sbKey),
        body: JSON.stringify(bodyObj),
        cache: 'no-store'
      },
      timeoutMs
    );

    const raw = await response.text();
    const data = safeParse(raw);

    // Non-JSON (e.g. ISP block HTML page), timeout/rate-limit, or 5xx error -> trigger fallback
    if (
      !data ||
      typeof data !== 'object' ||
      response.status === 408 ||
      response.status === 429 ||
      response.status >= 500
    ) {
      const srvErr = new Error('Primary login server unavailable (HTTP ' + response.status + ').');
      srvErr.shouldFallback = true;
      throw srvErr;
    }

    // Valid business-logic response (success OR wrong password / already attempted)
    return { response, data, authSource: 'supabase' };
  } catch (err) {
    if (err && err.shouldFallback) throw err;
    const isTimeout = err && err.name === 'AbortError';
    const netErr = new Error(
      isTimeout
        ? 'Primary login server timed out after ' + Math.round(timeoutMs / 1000) + 's.'
        : (err && err.message ? err.message : 'Primary login network error.')
    );
    netErr.shouldFallback = true;
    netErr.isTimeout = isTimeout;
    throw netErr;
  }
}

async function loginViaAppsScript(payload, timeoutMs = GAS_TIMEOUT_MS, maxRetries = 1) {
  const gasUrl = String(window.API_URL || window.SCRIPT_URL || '').trim();
  if (!gasUrl) {
    throw new Error('Backup login URL (API_URL) is missing in config.js.');
  }

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    try {
      const response = await fetchWithAbortTimeout(
        gasUrl,
        {
          method: 'POST',
          redirect: 'follow',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(payload),
          cache: 'no-store'
        },
        timeoutMs
      );

      const raw = await response.text();
      const data = safeParse(raw);

      if (!data || typeof data !== 'object') {
        if (attempt <= maxRetries) {
          await new Promise(r => setTimeout(r, 700));
          continue;
        }
        throw new Error('Invalid response from backup login server.');
      }

      // Guard against occasional GAS 302 GET redirect
      if (response.ok && data.message === 'Secure NEET CBT API running' && !data.token) {
        if (attempt <= maxRetries) {
          await new Promise(r => setTimeout(r, 600));
          continue;
        }
        throw new Error('Login request was redirected as GET. Please verify API_URL in config.js.');
      }

      // Auto-retry once if Apps Script ScriptLock is briefly busy during mass fallback logins
      if (data.code === 'SERVER_BUSY' && attempt <= maxRetries) {
        setMsg('Backup server busy. Retrying automatically...', true);
        await new Promise(r => setTimeout(r, 1500));
        continue;
      }

      if (response.status >= 500 && attempt <= maxRetries) {
        await new Promise(r => setTimeout(r, 900));
        continue;
      }

      return { response, data, authSource: 'apps_script' };
    } catch (err) {
      const isTimeout = err && err.name === 'AbortError';
      const isRetryable = isTimeout || (err && err.name === 'TypeError');

      if (isRetryable && attempt <= maxRetries) {
        await new Promise(r => setTimeout(r, 800));
        continue;
      }

      if (isTimeout) {
        throw new Error('Connection timed out. Please check your internet and tap Retry Login.');
      }
      throw err;
    }
  }
}

async function performLoginWithFallback(payload) {
  // On GitHub Pages backup mirror (or when KV exam is off), use Apps Script directly
  // so the issued token matches Google Sheets Tokens for startExam/submit.
  const canUseSupabase =
    window.USE_SUPABASE_LOGIN === true &&
    !IS_GITHUB_MIRROR &&
    window.USE_KV_EXAM !== false;

  if (canUseSupabase) {
    try {
      return await loginViaSupabase(payload, SUPABASE_TIMEOUT_MS);
    } catch (primaryErr) {
      if (!ENABLE_GAS_FALLBACK || !primaryErr || !primaryErr.shouldFallback) {
        throw primaryErr;
      }
      console.warn('Supabase login failed/timed out, switching to Apps Script fallback:', primaryErr);
      if (loginBtn) loginBtn.textContent = 'BACKUP LOGIN...';
      setMsg('Network slow. Connecting via backup server...', true);
    }
  }

  return await loginViaAppsScript(payload, GAS_TIMEOUT_MS, 1);
}

async function login() {
  if (isLoggingIn) return;

  const fullName = String(document.getElementById('fullName')?.value || '').trim();
  const phone = String(document.getElementById('phone')?.value || '').trim();
  const email = String(document.getElementById('email')?.value || '').trim().toLowerCase();
  const candidateId = String(document.getElementById('cid')?.value || '').trim();
  const password = String(document.getElementById('pwd')?.value || '').trim();

  if (!fullName || !phone || !email || !candidateId || !password) {
    setMsg('Please fill in all fields.');
    return;
  }

  if (!isValidGmail(email)) {
    setMsg('Please enter a valid @gmail.com address. Entering a wrong email will permanently block access to your Results & Answer Keys.');
    return;
  }

  isLoggingIn = true;
  if (loginBtn) {
    loginBtn.disabled = true;
    loginBtn.textContent = 'VERIFYING...';
  }
  setMsg('Verifying candidate details...', true);

  try {
    const deviceId = await getOrCreateDeviceId();
    const originType = IS_GITHUB_MIRROR ? 'mirror' : 'primary';

    const payload = {
      action: 'login',
      name: fullName,
      phone: phone,
      email: email,
      candidateId: candidateId,
      password: password,
      deviceId: deviceId,
      originType: originType
    };

    const { response, data, authSource } = await performLoginWithFallback(payload);

    if (!response.ok || data.ok === false || !data.token) {
      throw new Error(data.error || data.message || 'Login failed.');
    }

    const verifiedCandidateId = String(data.candidateId || candidateId).trim();
    if (verifiedCandidateId !== candidateId) {
      throw new Error('Candidate ID returned by server does not match the entered ID.');
    }

    // Clear stale flags only after login is verified so pending offline submissions are never lost on failed login
    clearStaleSubmittedFlags(verifiedCandidateId);

    const candidateSession = {
      token: String(data.token),
      candidateId: verifiedCandidateId,
      name: String(data.name || fullName),
      phone: String(data.phone || phone),
      email: String(data.email || email).toLowerCase(),
      deviceId: deviceId,
      originType: originType,
      authSource: authSource
    };

    sessionStorage.setItem('neet_candidate', JSON.stringify(candidateSession));

    setMsg('Login successful. Opening instructions...', true);
    location.replace('./instructions.html?v=' + encodeURIComponent(CACHE_VER));
  } catch (error) {
    try { sessionStorage.removeItem('neet_candidate'); } catch (e) {}
    setMsg(error && error.message ? error.message : 'Login failed. Please tap Retry Login.');
    isLoggingIn = false;
    if (loginBtn) {
      loginBtn.disabled = false;
      loginBtn.textContent = 'RETRY LOGIN';
    }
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
