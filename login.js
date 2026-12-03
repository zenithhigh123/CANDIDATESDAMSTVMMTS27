/************************************************************
 * login.js - ZENITH NEET CBT (SUPABASE HIGH-SPEED VERSION)
 * - Enforces valid @gmail.com email entry
 * - Persistent Device ID stored in both localStorage + IndexedDB
 * - Clears stale submitted flags on fresh login
 * - Routes login to Supabase RPC (with GAS fallback)
 ************************************************************/
'use strict';

const msgEl = document.getElementById('msg');
const loginBtn = document.getElementById('loginBtn') || document.querySelector('.form > button');
const DEVICE_ID_KEY = 'zenith_cbt_device_id';
const CACHE_VER = String(window.CACHE_VERSION || '20261204a');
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

function openExamDeviceIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('ZenithExamDeviceStore', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('meta');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readExamIdbDeviceId() {
  try {
    const db = await openExamDeviceIdb();
    return await new Promise(res => {
      const tx = db.transaction('meta', 'readonly');
      const r = tx.objectStore('meta').get('did');
      r.onsuccess = () => res(r.result || null);
      r.onerror = () => res(null);
    });
  } catch (e) {
    return null;
  }
}

async function saveExamIdbDeviceId(val) {
  try {
    const db = await openExamDeviceIdb();
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put(val, 'did');
  } catch (e) {}
}

async function getOrCreateDeviceId() {
  let id = '';
  try {
    id = String(localStorage.getItem(DEVICE_ID_KEY) || '').trim();
  } catch (e) {}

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
  location.replace('login.html?v=' + Date.now());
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

async function postLoginRequest(payload, timeoutMs = 30000, maxRetries = 2) {
  const sbUrl = String(window.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const sbKey = String(window.SUPABASE_ANON_KEY || '').trim();
  const useSupabase = window.USE_SUPABASE_LOGIN === true && sbUrl && sbKey;

  if (window.USE_SUPABASE_LOGIN === true) {
    if (!sbUrl || !sbKey || sbUrl.includes('YOUR_PROJECT_ID') || sbKey.includes('YOUR_SUPABASE_')) {
      throw new Error('Supabase URL or Anon Key is not configured in config.js.');
    }
  }

  const gasUrl = String(window.API_URL || window.SCRIPT_URL || '').trim();
  if (!useSupabase && !gasUrl) {
    throw new Error('API_URL is missing. Please check config.js.');
  }

  const url = useSupabase ? `${sbUrl}/rest/v1/rpc/student_login` : gasUrl;
  const headers = useSupabase
    ? buildSupabaseHeaders(sbKey)
    : { 'Content-Type': 'text/plain;charset=utf-8' };

  const bodyObj = useSupabase
    ? {
        p_exam_id: String(window.EXAM_ID || 'MTS03').trim(),
        p_candidate_id: payload.candidateId,
        p_password: payload.password,
        p_name: payload.name,
        p_phone: payload.phone,
        p_email: payload.email,
        p_device_id: payload.deviceId
      }
    : payload;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'follow',
        headers: headers,
        body: JSON.stringify(bodyObj),
        cache: 'no-store',
        signal: ctrl.signal
      });

      const raw = await response.text();
      const data = safeParse(raw);

      if (!data || typeof data !== 'object') {
        if (response.status >= 500 && attempt <= maxRetries) {
          throw new Error('RETRYABLE_SERVER_ERROR');
        }
        throw new Error('Invalid response from login server.');
      }

      if (response.status >= 500 && attempt <= maxRetries) {
        throw new Error('RETRYABLE_SERVER_ERROR');
      }

      return { response, data, useSupabase };
    } catch (err) {
      clearTimeout(timer);
      const isTimeout = err && err.name === 'AbortError';
      const isNetworkOrServer =
        is
