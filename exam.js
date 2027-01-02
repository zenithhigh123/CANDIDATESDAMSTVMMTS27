/***********************
- exam.js - SECURE CLOUDFLARE KV + AUTO APPS SCRIPT MIRROR/FALLBACK VERSION
- - Primary (Cloudflare + Supabase login): /api/exam-start, /api/exam-image, /api/exam-submit
- - Auto-Fallback (GitHub Pages Mirror OR Apps Script Fallback Login): Google Apps Script API
- - Auto-retry with jittered backoff on mobile glitches & Apps Script lock contention
- - Safe offline auto-submit recovery (online + iOS Safari return-to-tab + clickable banner Retry)
- - Immediate option lock at 00:00:00 with full 15-minute grace-window retry support
- - Blocks right-click, copy, save, print, and DevTools shortcuts
- - Scores server-side & syncs to Google Sheets
 ***********************/

'use strict';

/* Anti-Copy / Anti-Save Lock */
document.addEventListener('contextmenu', e => e.preventDefault());
document.addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && ['c', 's', 'p', 'u', 'a'].includes(k)) e.preventDefault();
  if (e.key === 'F12' || ((e.ctrlKey || e.metaKey) && e.shiftKey && ['i', 'j', 'c'].includes(k))) e.preventDefault();
});

function safeParse(s) {
  try { return JSON.parse(s); } catch (e) { return null; }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const CACHE_VER = String(window.CACHE_VERSION || '20270101a');
const cand = safeParse(sessionStorage.getItem('neet_candidate') || '');
const activeCandidateId = String(cand?.candidateId || cand?.id || '').trim();

const IS_GITHUB_MIRROR =
  window.IS_GITHUB_MIRROR === true || /(^|\.)github\.io$/i.test(window.location.hostname || '');
const LOGGED_IN_VIA_GAS = String(cand?.authSource || '').toLowerCase() === 'apps_script';

// Use Cloudflare KV only when running on Cloudflare AND logged in via Supabase.
// On GitHub Pages mirror or Apps Script fallback login, use Apps Script seamlessly.
const USE_KV_EXAM =
  window.USE_KV_EXAM === true && !IS_GITHUB_MIRROR && !LOGGED_IN_VIA_GAS;

const ACTIVE_EXAM_ID = String(window.EXAM_ID || 'MTS06').trim();

function candidateWindowStorageKey(prefix, candidateId) {
  const cid = encodeURIComponent(String(candidateId || '').trim());
  const startMs = Number.isFinite(window.EXAM_START_MS) ? window.EXAM_START_MS : 0;
  const endMs = Number.isFinite(window.EXAM_END_MS) ? window.EXAM_END_MS : 0;
  return `${prefix}_${cid}_${startMs}_${endMs}`;
}

const SUBMITTED_KEY = candidateWindowStorageKey('neet_submitted', activeCandidateId);
const RESULT_KEY = candidateWindowStorageKey('neet_result', activeCandidateId);

if (!cand || !cand.token || !activeCandidateId) {
  location.replace('./login.html?v=' + encodeURIComponent(CACHE_VER));
  throw new Error('Candidate session missing; redirecting to login.');
}

let Q = [];
let totalQ = 0;
let state = null;
let submitted = false;
let isSubmitting = false;
let deadlineExpired = false;
let pendingSubmitContext = null;
let mediaToken = '';
const IMG_CACHE = new Map();

let serverEndsAtMs = 0;
let serverStartedAtMs = 0;
let serverClockOffsetMs = 0;

let attemptReady = false;
let suppressVioUntil = 0;
let lastViolationAt = 0;
let authoritativeViolationCount = 0;
let timerIntervalId = null;

function suppressViolations(ms = 2500) { suppressVioUntil = Date.now() + ms; }
function canCountViolation() { return Date.now() > suppressVioUntil; }
const IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);

function formatIndianTime(dateOrMs = Date.now()) {
  const d = typeof dateOrMs === 'number' ? new Date(dateOrMs) : dateOrMs;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true
  }).formatToParts(d);
  const get = t => parts.find(p => p.type === t)?.value || '';
  return `${get('day')}-${get('month')}-${get('year')} ${get('hour')}:${get('minute')}:${get('second')} ${(get('dayPeriod') || '').toUpperCase()}`;
}

const istClock = document.getElementById('istClock');
const examStartEl = document.getElementById('examStartIST');
const examEndEl = document.getElementById('examEndIST');

if (istClock) {
  const tick = () => {
    istClock.textContent = window.formatIST ? window.formatIST(Date.now()) : formatIndianTime(Date.now());
  };
  tick();
  setInterval(tick, 1000);
}

if (examStartEl) {
  examStartEl.textContent = Number.isFinite(window.EXAM_START_MS)
    ? (window.formatIST ? window.formatIST(window.EXAM_START_MS) : formatIndianTime(window.EXAM_START_MS))
    : '--';
}

if (examEndEl) {
  examEndEl.textContent = Number.isFinite(window.EXAM_END_MS)
    ? (window.formatIST ? window.formatIST(window.EXAM_END_MS) : formatIndianTime(window.EXAM_END_MS))
    : '--';
}

const elTime = document.getElementById('timeLeft');
const elVio = document.getElementById('vio');
const pal = document.getElementById('pal');
const qTitle = document.getElementById('qTitle');
const qText = document.getElementById('qText');
const qImgWrap = document.getElementById('qImgWrap');
const opts = document.getElementById('opts');

const prevBtn = document.getElementById('prevBtn');
const nextBtn = document.getElementById('nextBtn');
const clearBtn = document.getElementById('clearBtn');
const markBtn = document.getElementById('markBtn');
const submitBtn = document.getElementById('submitBtn');
const defaultSubmitLabel = submitBtn ? submitBtn.textContent : 'Submit';

const imgModal = document.getElementById('imgModal');
const imgModalPic = document.getElementById('imgModalPic');
const imgCloseBtn = document.getElementById('imgCloseBtn');
const imgFullBtn = document.getElementById('imgFullBtn');

function buildStateKey() {
  const cid = String(cand?.candidateId || cand?.id || 'guest');
  const startMs = Number.isFinite(window.EXAM_START_MS) ? window.EXAM_START_MS : 0;
  const endMs = Number.isFinite(window.EXAM_END_MS) ? window.EXAM_END_MS : 0;
  return `neet_exam_state_${ACTIVE_EXAM_ID}_${cid}_${startMs}_${endMs}`;
}

const KEY = buildStateKey();
const LEGACY_KEY = 'neet_exam_state';

function defaultState() {
  return {
    examId: ACTIVE_EXAM_ID,
    startedAt: serverStartedAtMs,
    current: 0,
    answers: {},
    marked: {},
    violations: 0
  };
}

function save() {
  if (!state) return;
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
}

function pad2(n) { return String(n).padStart(2, '0'); }

function showStatusBanner(message, isError = false, onRetryClick = null) {
  let banner = document.getElementById('cbtNetBanner');
  if (!message) {
    if (banner) banner.remove();
    return;
  }
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'cbtNetBanner';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');
    banner.style.cssText =
      'position:fixed;bottom:14px;left:50%;transform:translateX(-50%);z-index:9999;' +
      'max-width:92vw;padding:12px 18px;border-radius:10px;font-weight:700;font-size:14px;' +
      'box-shadow:0 8px 24px rgba(0,0,0,0.28);text-align:center;line-height:1.45;';
    document.body.appendChild(banner);
  }
  banner.style.background = isError ? '#b91c1c' : '#1b2852';
  banner.style.color = '#ffffff';
  banner.innerHTML = '';

  const textSpan = document.createElement('div');
  textSpan.textContent = message;
  banner.appendChild(textSpan);

  if (typeof onRetryClick === 'function') {
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.textContent = 'Retry Submit Now';
    retryBtn.style.cssText =
      'margin-top:8px;padding:8px 16px;border:none;border-radius:8px;background:#ffffff;' +
      'color:#b91c1c;font-weight:800;font-size:14px;cursor:pointer;';
    retryBtn.addEventListener('click', onRetryClick);
    banner.appendChild(retryBtn);
  }
}

function isRetryableGasPayload(data) {
  if (!data || typeof data !== 'object') return false;
  if (String(data.code || '').toUpperCase() === 'SERVER_BUSY') return true;
  const msg = String(data.error || data.message || '');
  return /lock|busy|simultaneous|timed out|timeout|service invoked too many times|try again/i.test(msg);
}

async function postJson(url, payload, options = {}) {
  const timeoutMs = Number(options.timeoutMs) || 30000;
  const maxRetries = Number.isFinite(options.maxRetries) ? Math.max(0, options.maxRetries) : 2;
  const isGas = options.isGas === true;
  const onRetry = typeof options.onRetry === 'function' ? options.onRetry : null;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const jitterMs = Math.floor(Math.random() * 700);

    try {
      const fetchOptions = {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': options.contentType || 'application/json' },
        body: JSON.stringify(payload),
        cache: 'no-store',
        signal: ctrl.signal
      };
      if (options.keepalive === true) fetchOptions.keepalive = true;

      const res = await fetch(url, fetchOptions);
      const txt = await res.text();
      const data = safeParse(txt);

      const isRetryableHttp = res.status >= 500 || res.status === 408 || res.status === 429;
      if (!data || typeof data !== 'object') {
        if (attempt <= maxRetries) {
          if (onRetry) onRetry(attempt + 1, maxRetries + 1);
          await sleep(800 * attempt + jitterMs);
          continue;
        }
        throw new Error('Server returned an invalid response. Please check your connection and retry.');
      }

      // Guard against occasional Google Apps Script 302 GET redirect returning health-check JSON
      if (isGas && data.message === 'Secure NEET CBT API running' && payload && payload.action !== 'ping') {
        if (attempt <= maxRetries) {
          if (onRetry) onRetry(attempt + 1, maxRetries + 1);
          await sleep(700 * attempt + jitterMs);
          continue;
        }
        throw new Error('Request was redirected by backup server. Please tap Retry.');
      }

      // Retry transient Apps Script lock contention / busy responses even when HTTP status is 200
      if (isGas && data.ok === false && isRetryableGasPayload(data) && attempt <= maxRetries) {
        if (onRetry) onRetry(attempt + 1, maxRetries + 1);
        await sleep(1000 * attempt + jitterMs);
        continue;
      }

      if (isRetryableHttp && attempt <= maxRetries) {
        if (onRetry) onRetry(attempt + 1, maxRetries + 1);
        await sleep(900 * attempt + jitterMs);
        continue;
      }

      if (!res.ok || data.ok === false) {
        const err = new Error(data.error || data.message || ('HTTP ' + res.status));
        err.noRetry = !isRetryableHttp && !(isGas && isRetryableGasPayload(data));
        throw err;
      }

      return data;
    } catch (err) {
      if (err && err.noRetry) throw err;

      const isTimeout = err && err.name === 'AbortError';
      const isNetworkErr = err && (err.name === 'TypeError' || /failed to fetch|networkerror|load failed/i.test(String(err.message || '')));

      if ((isTimeout || isNetworkErr) && attempt <= maxRetries) {
        if (onRetry) onRetry(attempt + 1, maxRetries + 1);
        await sleep(900 * attempt + jitterMs);
        continue;
      }

      if (isTimeout) {
        throw new Error('The server took too long to respond. Please check your internet connection and retry.');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}

async function postGAS(payload, options = {}) {
  const API_URL = window.API_URL || window.SCRIPT_URL || window.EXAM_API_URL || '';
  if (!API_URL) throw new Error('API_URL not set in config.js');
  return postJson(
    API_URL,
    payload,
    Object.assign({ contentType: 'text/plain;charset=utf-8', isGas: true }, options)
  );
}

function loadLocalState() {
  let loaded = safeParse(localStorage.getItem(KEY) || '');

  // Only reset saved local answers if missing, corrupt, or from a different exam/day (>12h apart).
  // Never wipe answers on minor server clock drift during resume.
  const isStaleSession =
    loaded &&
    Number.isFinite(loaded.startedAt) &&
    Number.isFinite(serverStartedAtMs) &&
    Math.abs(loaded.startedAt - serverStartedAtMs) > 12 * 60 * 60 * 1000;

  if (!loaded || typeof loaded !== 'object' || isStaleSession) {
    loaded = defaultState();
  }

  if (!loaded.answers || typeof loaded.answers !== 'object') loaded.answers = {};
  if (!loaded.marked || typeof loaded.marked !== 'object') loaded.marked = {};
  if (!Number.isFinite(loaded.current) || loaded.current < 0) loaded.current = 0;
  if (loaded.current >= totalQ) loaded.current = Math.max(0, totalQ - 1);
  if (!Number.isFinite(loaded.violations)) loaded.violations = 0;

  loaded.examId = ACTIVE_EXAM_ID;
  loaded.startedAt = serverStartedAtMs;

  const allowedIds = new Set(Q.map(q => String(q.id)));
  Object.keys(loaded.answers).forEach(id => {
    if (!allowedIds.has(String(id)) || !['A', 'B', 'C', 'D'].includes(String(loaded.answers[id]).toUpperCase())) {
      delete loaded.answers[id];
    } else {
      loaded.answers[id] = String(loaded.answers[id]).toUpperCase();
    }
  });

  Object.keys(loaded.marked).forEach(id => {
    if (!allowedIds.has(String(id))) delete loaded.marked[id];
    else loaded.marked[id] = loaded.marked[id] === true;
  });

  state = loaded;
  save();
  try { localStorage.removeItem(LEGACY_KEY); } catch (e) {}
}

function palClass(qid) {
  const a = state.answers[qid];
  const m = !!state.marked[qid];
  if (a === undefined && !m) return 'pbtn unanswered';
  if (a !== undefined && !m) return 'pbtn answered';
  if (a === undefined && m) return 'pbtn review';
  return 'pbtn ansreview';
}

function scrollToQuestionTop() {
  if (!qTitle) return;
  requestAnimationFrame(() => {
    const topbar = document.querySelector('.topbar');
    const stickyOffset = topbar ? topbar.getBoundingClientRect().height : 0;
    const targetY = window.scrollY + qTitle.getBoundingClientRect().top - stickyOffset - 12;
    window.scrollTo({ top: Math.max(0, targetY), behavior: 'smooth' });
  });
}

function renderPalette() {
  if (!pal || !state) return;
  pal.innerHTML = '';
  Q.forEach((q, idx) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = idx + 1;
    b.className = palClass(q.id) + (idx === state.current ? ' current' : '');
    b.disabled = deadlineExpired || isSubmitting || submitted;
    b.addEventListener('click', () => {
      if (deadlineExpired || isSubmitting || submitted) return;
      state.current = idx;
      save();
      render();
      scrollToQuestionTop();
    });
    pal.appendChild(b);
  });
}

function openImgModal(src) {
  if (!imgModal || !imgModalPic) return;
  suppressViolations(1500);
  imgModalPic.src = src;
  imgModal.classList.add('show');
  imgModal.setAttribute('aria-hidden', 'false');
}

function closeImgModal() {
  if (!imgModal) return;
  imgModal.classList.remove('show');
  imgModal.setAttribute('aria-hidden', 'true');
  if (imgModalPic) imgModalPic.removeAttribute('src');
}

if (imgCloseBtn) imgCloseBtn.addEventListener('click', closeImgModal);
if (imgModal) imgModal.addEventListener('click', e => { if (e.target === imgModal) closeImgModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeImgModal(); });

if (imgFullBtn) {
  imgFullBtn.addEventListener('click', async () => {
    suppressViolations(4000);
    try {
      if (imgModalPic && imgModalPic.requestFullscreen) await imgModalPic.requestFullscreen();
      else if (imgModal && imgModal.requestFullscreen) await imgModal.requestFullscreen();
      else alert('Fullscreen not supported on this device/browser.');
    } catch (err) {
      alert('Fullscreen blocked: ' + err.message);
    }
  });
}

async function fetchProtectedImageDataUrl(imageKey, maxRetries = 2) {
  if (IMG_CACHE.has(imageKey)) return IMG_CACHE.get(imageKey);

  let lastErr = null;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(`/api/exam-image?key=${encodeURIComponent(imageKey)}`, {
        headers: { 'Authorization': 'Bearer ' + mediaToken },
        cache: 'no-store',
        signal: ctrl.signal
      });
      if (!res.ok) {
        if (res.status >= 500 && attempt <= maxRetries) {
          await sleep(700 * attempt);
          continue;
        }
        throw new Error('Image unavailable (HTTP ' + res.status + ')');
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);

      return await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0);

          const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
          URL.revokeObjectURL(objUrl);
          IMG_CACHE.set(imageKey, dataUrl);
          resolve(dataUrl);
        };
        img.onerror = () => {
          URL.revokeObjectURL(objUrl);
          reject(new Error('Image decode failed'));
        };
        img.src = objUrl;
      });
    } catch (err) {
      lastErr = err;
      if (attempt <= maxRetries) {
        await sleep(700 * attempt);
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('Image unavailable');
}

async function renderQuestionImage(q) {
  if (!qImgWrap) return;
  qImgWrap.innerHTML = '';

  const imgKey = String(q.imageKey || '').trim();
  const legacyImg = String(q.image || '').trim();

  if (USE_KV_EXAM && imgKey) {
    const status = document.createElement('div');
    status.className = 'media-status';
    status.style.display = 'block';
    status.textContent = 'Loading protected clinical image...';
    qImgWrap.appendChild(status);

    try {
      const dataUrl = await fetchProtectedImageDataUrl(imgKey, 2);
      if (!Q[state.current] || String(Q[state.current].id) !== String(q.id)) return;
      qImgWrap.innerHTML = '';
      const img = document.createElement('img');
      img.alt = 'Question image';
      img.title = 'Tap to zoom';
      img.draggable = false;
      img.src = dataUrl;
      img.addEventListener('click', () => openImgModal(dataUrl));
      qImgWrap.appendChild(img);
    } catch {
      if (!Q[state.current] || String(Q[state.current].id) !== String(q.id)) return;
      status.textContent = 'Question image could not be loaded. ';
      const retryImgBtn = document.createElement('button');
      retryImgBtn.type = 'button';
      retryImgBtn.textContent = 'Tap to Reload Image';
      retryImgBtn.style.marginLeft = '8px';
      retryImgBtn.addEventListener('click', () => renderQuestionImage(q));
      status.appendChild(retryImgBtn);
    }
  } else if (legacyImg) {
    const img = document.createElement('img');
    img.alt = 'Question image';
    img.title = 'Tap to zoom';
    img.src = legacyImg;
    img.addEventListener('click', () => openImgModal(legacyImg));
    qImgWrap.appendChild(img);
  }
}

function preloadNextQuestionImage() {
  if (!USE_KV_EXAM || !state || !Q.length) return;
  const next = Q[state.current + 1];
  if (next && next.imageKey && !IMG_CACHE.has(next.imageKey)) {
    fetchProtectedImageDataUrl(next.imageKey, 1).catch(() => {});
  }
}

function setAnswer(qid, optionId) {
  if (!state || deadlineExpired || isSubmitting || submitted) return;
  state.answers[qid] = String(optionId).toUpperCase();
  save();
  renderPalette();
}

function clearAnswer(qid) {
  if (!state || deadlineExpired || isSubmitting || submitted) return;
  delete state.answers[qid];
  save();
  renderPalette();
}

function toggleMark(qid) {
  if (!state || deadlineExpired || isSubmitting || submitted) return;
  state.marked[qid] = !state.marked[qid];
  save();
  renderPalette();
}

function render() {
  if (!state) return;
  const q = Q[state.current];
  if (!q) return;

  if (qTitle) qTitle.textContent = `Question ${state.current + 1} of ${totalQ}`;
  if (qText) qText.textContent = q.question || '';

  renderQuestionImage(q);

  if (opts) {
    opts.innerHTML = '';
    const picked = state.answers[q.id];
    (q.options || []).forEach(option => {
      const row = document.createElement('label');
      row.className = 'opt';
      row.classList.toggle('selected', picked === option.id);

      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'opt';
      radio.value = option.id;
      radio.checked = picked === option.id;
      radio.disabled = deadlineExpired || isSubmitting || submitted;
      radio.setAttribute('aria-label', option.text || `Option ${option.id}`);

      const span = document.createElement('span');
      span.className = 'optText';
      span.textContent = option.text;

      radio.addEventListener('change', () => {
        if (radio.checked && !deadlineExpired && !isSubmitting && !submitted) {
          setAnswer(q.id, option.id);
          opts.querySelectorAll('.opt').forEach(el => el.classList.remove('selected'));
          row.classList.add('selected');
        }
      });

      row.appendChild(radio);
      row.appendChild(span);
      opts.appendChild(row);
    });
  }

  if (elVio) elVio.textContent = String(state.violations || 0);
  if (prevBtn) prevBtn.disabled = deadlineExpired || isSubmitting || submitted || state.current <= 0;
  if (nextBtn) nextBtn.disabled = deadlineExpired || isSubmitting || submitted || state.current >= totalQ - 1;
  if (clearBtn) clearBtn.disabled = deadlineExpired || isSubmitting || submitted;
  if (markBtn) {
    markBtn.disabled = deadlineExpired || isSubmitting || submitted;
    markBtn.textContent = state.marked[q.id] ? 'Unmark' : 'Mark for Review';
  }
  if (submitBtn) submitBtn.disabled = isSubmitting || submitted;

  renderPalette();
  preloadNextQuestionImage();
}

if (prevBtn) {
  prevBtn.addEventListener('click', () => {
    if (state && !deadlineExpired && !isSubmitting && state.current > 0) {
      state.current--;
      save();
      render();
      scrollToQuestionTop();
    }
  });
}

if (nextBtn) {
  nextBtn.addEventListener('click', () => {
    if (state && !deadlineExpired && !isSubmitting && state.current < totalQ - 1) {
      state.current++;
      save();
      render();
      scrollToQuestionTop();
    }
  });
}

if (clearBtn) {
  clearBtn.addEventListener('click', () => {
    const q = Q[state?.current];
    if (q && !deadlineExpired && !isSubmitting) { clearAnswer(q.id); render(); }
  });
}

if (markBtn) {
  markBtn.addEventListener('click', () => {
    const q = Q[state?.current];
    if (q && !deadlineExpired && !isSubmitting) { toggleMark(q.id); render(); }
  });
}

if (submitBtn) {
  submitBtn.addEventListener('click', () => {
    if (isSubmitting || submitted) return;
    if (pendingSubmitContext) {
      submitExam(pendingSubmitContext.isAuto, pendingSubmitContext.reason);
      return;
    }
    suppressViolations(3000);
    if (confirm('Submit exam now?')) submitExam(false, 'MANUAL_SUBMIT');
  });
}

function addViolation(reason) {
  if (!canCountViolation() || !state || !attemptReady || submitted || deadlineExpired) return;
  const now = Date.now();
  if (now - lastViolationAt < 2000) return;
  lastViolationAt = now;

  state.violations = Math.max(Number(state.violations) || 0, authoritativeViolationCount) + 1;
  save();
  if (elVio) elVio.textContent = String(state.violations);

  if (!USE_KV_EXAM) {
    postGAS({
      action: 'violation',
      token: cand.token,
      candidateId: activeCandidateId,
      type: reason,
      details: `Local count=${state.violations}`
    }, { timeoutMs: 12000, maxRetries: 0, keepalive: true }).catch(() => {});
  }
}

function triggerPendingAutoRetry(statusText) {
  if (pendingSubmitContext && !submitted && !isSubmitting && attemptReady && navigator.onLine !== false) {
    showStatusBanner(statusText || 'Internet reconnected! Automatically submitting your saved answers...', false);
    submitExam(pendingSubmitContext.isAuto, pendingSubmitContext.reason);
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    addViolation('TAB_SWITCH');
  } else if (document.visibilityState === 'visible') {
    // Immediately refresh timer on wake-up and retry any pending offline submission (catches missed iOS online events)
    updateTimer();
    triggerPendingAutoRetry('Connection detected! Automatically retrying your saved exam submission...');
  }
});

window.addEventListener('blur', () => {
  if (!IS_IOS && document.visibilityState === 'visible') addViolation('WINDOW_BLUR');
});

function updateTimer() {
  if (submitted || isSubmitting || !attemptReady || deadlineExpired) return;
  const estimatedServerNow = Date.now() + serverClockOffsetMs;
  const left = Math.max(0, serverEndsAtMs - estimatedServerNow);
  const secs = Math.floor(left / 1000);
  const hh = Math.floor(secs / 3600);
  const mm = Math.floor((secs % 3600) / 60);
  const ss = secs % 60;
  if (elTime) elTime.textContent = `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
  if (left <= 0) {
    deadlineExpired = true;
    if (timerIntervalId) {
      clearInterval(timerIntervalId);
      timerIntervalId = null;
    }
    submitExam(true, 'SERVER_DEADLINE_REACHED');
  }
}

async function submitExam(isAuto = false, reason = 'SUBMIT') {
  if (submitted || isSubmitting || !attemptReady || !state) return;

  isSubmitting = true;
  pendingSubmitContext = { isAuto: !!isAuto, reason: String(reason || 'SUBMIT') };
  if (isAuto) {
    deadlineExpired = true;
    render(); // Visually lock all options immediately at 00:00:00
  }

  [submitBtn, prevBtn, nextBtn, clearBtn, markBtn].forEach(b => { if (b) b.disabled = true; });
  if (submitBtn) submitBtn.textContent = 'Submitting...';
  showStatusBanner('Submitting your exam answers. Please do not close this tab...', false);

  const onRetry = (nextAttempt, totalAttempts) => {
    const label = `Retrying (${nextAttempt}/${totalAttempts})...`;
    if (submitBtn) submitBtn.textContent = label;
    showStatusBanner(`Network slow. Retrying exam submission (${nextAttempt}/${totalAttempts})...`, false);
  };

  try {
    let data;
    if (USE_KV_EXAM) {
      data = await postJson('/api/exam-submit', {
        token: cand.token,
        mediaToken: mediaToken,
        candidateId: activeCandidateId,
        examId: ACTIVE_EXAM_ID,
        answers: state.answers || {},
        marked: state.marked || {},
        violations: state.violations || 0,
        reason: reason,
        isAuto: !!isAuto,
        userAgent: navigator.userAgent || ''
      }, { timeoutMs: 25000, maxRetries: 3, onRetry });
    } else {
      data = await postGAS({
        action: 'submit',
        token: cand.token,
        candidateId: activeCandidateId,
        answers: state.answers || {},
        marked: state.marked || {},
        reason: reason,
        isAuto: !!isAuto,
        userAgent: navigator.userAgent || ''
      }, { timeoutMs: 28000, maxRetries: 3, onRetry });
    }

    // Confirm real submission response (guard against empty/redirected responses)
    if (typeof data.score !== 'number' && !data.alreadySubmitted) {
      throw new Error('Submission response was incomplete. Please tap Retry Submit.');
    }

    submitted = true;
    isSubmitting = false;
    pendingSubmitContext = null;
    if (timerIntervalId) {
      clearInterval(timerIntervalId);
      timerIntervalId = null;
    }

    const result = {
      name: data.name || cand.name || '',
      email: data.email || cand.email || '',
      phone: data.phone || cand.phone || '',
      candidateId: data.candidateId || activeCandidateId,
      score: data.score,
      correct: data.correct,
      wrong: data.wrong,
      unattempted: data.unattempted,
      totalQuestions: data.totalQuestions,
      timeTakenSec: data.timeTakenSec,
      violations: data.violations !== undefined ? data.violations : (state.violations || 0),
      startedAt: data.startedAt || formatIndianTime(serverStartedAtMs),
      endedAt: data.endedAt || formatIndianTime(Date.now())
    };

    localStorage.setItem(SUBMITTED_KEY, 'yes');
    localStorage.setItem(RESULT_KEY, JSON.stringify(result));
    localStorage.setItem('neet_result', JSON.stringify(result));

    try { localStorage.removeItem(KEY); } catch (e) {}
    try { localStorage.removeItem(LEGACY_KEY); } catch (e) {}

    showStatusBanner('Exam submitted successfully! Opening result...', false);
    location.replace('./result.html?v=' + encodeURIComponent(CACHE_VER));
  } catch (err) {
    isSubmitting = false;
    const errMsg = (err && err.message) ? err.message : String(err || 'Network error');
    save(); // Keep all answers safely stored in localStorage

    const retryHandler = () => {
      if (pendingSubmitContext && !submitted && !isSubmitting) {
        submitExam(pendingSubmitContext.isAuto, pendingSubmitContext.reason);
      }
    };

    showStatusBanner(
      'Submission failed (' + errMsg + '). Your answers are SAFE. Check internet or switch Wi-Fi/Mobile Data, then tap Retry.',
      true,
      retryHandler
    );

    render();
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Retry Submit';
    }

    if (!deadlineExpired) {
      suppressViolations(3000);
      alert(
        'Submission failed: ' + errMsg +
        '\n\nYour answers are safely saved. Please turn Airplane Mode ON/OFF (or switch Wi-Fi) and tap "Retry Submit".'
      );
    }
  }
}

// If a submission failed while offline, automatically submit when internet reconnects
window.addEventListener('online', () => {
  triggerPendingAutoRetry('Internet reconnected! Automatically submitting your saved answers...');
});

async function init() {
  if (qTitle) qTitle.textContent = 'Loading questions…';
  if (qText) qText.textContent = 'Please wait. Your secure examination is being prepared.';
  if (opts) opts.innerHTML = '';
  [submitBtn, prevBtn, nextBtn, clearBtn, markBtn].forEach(b => { if (b) b.disabled = true; });
  showStatusBanner('');

  const onStartRetry = (nextAttempt, totalAttempts) => {
    if (qText) {
      qText.textContent = `Network slow. Retrying to load exam (${nextAttempt}/${totalAttempts})...`;
    }
  };

  try {
    let data;
    if (USE_KV_EXAM) {
      data = await postJson('/api/exam-start', {
        token: cand.token,
        candidateId: activeCandidateId,
        examId: ACTIVE_EXAM_ID
      }, { timeoutMs: 25000, maxRetries: 2, onRetry: onStartRetry });
    } else {
      data = await postGAS({
        action: 'startExam',
        token: cand.token,
        candidateId: activeCandidateId
      }, { timeoutMs: 30000, maxRetries: 2, onRetry: onStartRetry });
    }

    if (data.alreadySubmitted) {
      const priorResult = Object.assign({}, data, {
        candidateId: data.candidateId || activeCandidateId,
        name: data.name || cand.name || '',
        email: data.email || cand.email || '',
        phone: data.phone || cand.phone || ''
      });
      localStorage.setItem(SUBMITTED_KEY, 'yes');
      localStorage.setItem(RESULT_KEY, JSON.stringify(priorResult));
      localStorage.setItem('neet_result', JSON.stringify(priorResult));
      location.replace('./result.html?v=' + encodeURIComponent(CACHE_VER));
      return;
    }

    if (!Array.isArray(data.questions) || !data.questions.length) {
      throw new Error('No questions were returned by the secure question service.');
    }

    mediaToken = String(data.mediaToken || '');
    Q = data.questions;
    totalQ = Q.length;

    serverStartedAtMs = new Date(data.startedAtISO).getTime();
    serverClockOffsetMs = data.serverNowISO
      ? new Date(data.serverNowISO).getTime() - Date.now()
      : 0;
    serverEndsAtMs = new Date(data.endsAtISO).getTime();

    if (!Number.isFinite(serverStartedAtMs) || !Number.isFinite(serverEndsAtMs) || serverEndsAtMs <= serverStartedAtMs) {
      throw new Error('Invalid exam timing received from server.');
    }

    authoritativeViolationCount = Math.max(0, Number(data.violationCount) || 0);
    loadLocalState();
    state.violations = Math.max(Number(state.violations) || 0, authoritativeViolationCount);

    attemptReady = true;
    if (submitBtn) submitBtn.textContent = defaultSubmitLabel;
    [submitBtn, clearBtn, markBtn].forEach(b => { if (b) b.disabled = false; });
    save();

    // Render UI first so any immediate grace-period auto-submit sees a painted screen
    render();
    updateTimer();

    if (timerIntervalId) clearInterval(timerIntervalId);
    if (!deadlineExpired && !submitted) {
      timerIntervalId = setInterval(updateTimer, 1000);
    }
  } catch (err) {
    console.error('Exam initialization failed:', err);
    const errMsg = String(err && err.message ? err.message : err);

    if (/invalid token|expired|revoked|session is no longer active/i.test(errMsg)) {
      try { sessionStorage.removeItem('neet_candidate'); } catch (e) {}
      location.replace('./login.html?v=' + encodeURIComponent(CACHE_VER));
      return;
    }

    if (qTitle) qTitle.textContent = 'Unable to load examination';
    if (qText) qText.textContent = errMsg || 'Please refresh or contact the administrator.';
    if (opts) {
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.textContent = 'Retry Loading Exam';
      retryBtn.addEventListener('click', () => init());
      opts.innerHTML = '';
      opts.appendChild(retryBtn);
    }
    [submitBtn, prevBtn, nextBtn, clearBtn, markBtn].forEach(b => { if (b) b.disabled = true; });
  }
}

init();
