// ==============================
// config.js - SECURE KV + SUPABASE CBT
// WITH GITHUB MIRROR AUTO-FALLBACK & 8s LOGIN TIMEOUT
// ==============================

// Detect GitHub Pages backup mirror (Cloudflare KV Functions do not exist on github.io)
window.IS_GITHUB_MIRROR = /(^|\.)github\.io$/i.test(window.location.hostname || "");

// Supabase High-Speed Login Settings
window.USE_SUPABASE_LOGIN = true;
window.SUPABASE_URL = "https://vjyharojfcojlcgamzgx.supabase.co";
window.SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZqeWhhcm9qZmNvamxjZ2Ftemd4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYzMTc1MzMsImV4cCI6MjExMTg5MzUzM30.d6sj2pWm06CakQFyjlmGNudSIzjtbtMNubEI4MbhV_s";

// Timeout & Auto-Fallback Settings (prevents "Verifying..." hang on ISP blocks)
window.SUPABASE_LOGIN_TIMEOUT_MS = 8000;    // 8 seconds max wait for Supabase
window.APPS_SCRIPT_TIMEOUT_MS = 18000;      // 18 seconds for Apps Script cold start
window.ENABLE_APPS_SCRIPT_LOGIN_FALLBACK = true;

// Fallback Google Apps Script URL
window.API_URL =
  "https://script.google.com/macros/s/AKfycbzwgEOh1fYnKiWXXjtYpcX4TS4aPACApijXsh1u5FZIJj-JjMrya9CEM54JqdgjLLW65w/exec";
window.SCRIPT_URL = window.API_URL;

// Cloudflare KV runs on Cloudflare Pages/Custom Domain; GitHub Pages mirror uses Apps Script
window.USE_KV_EXAM = !window.IS_GITHUB_MIRROR;
window.EXAM_ID = "MTS06"; // <-- Must match EXAM_ID uploaded from Google Colab & CURRENT_EXAM_ID in Code.gs

window.EXAM_DURATION_MIN = 60;
window.EXAM_DURATION_SECONDS = 3600;
window.MARKS_CORRECT = 4;
window.MARKS_WRONG = -1;

// Display schedule (Cloudflare KV / Apps Script server clock enforces actual lock)
window.EXAM_TZ = "Asia/Kolkata";
window.EXAM_START_IST = "2026-12-29T08:50:00+05:30";
window.EXAM_END_IST   = "2027-01-02T10:10:00+05:30";
window.EXAM_START_MS = Date.parse(window.EXAM_START_IST);
window.EXAM_END_MS = Date.parse(window.EXAM_END_IST);

window.formatIST = function(dateOrMs = Date.now()) {
  const d = typeof dateOrMs === "number" ? new Date(dateOrMs) : dateOrMs;
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: window.EXAM_TZ,
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true
  }).format(d);
};

window.isWithinExamWindow = function(nowMs = Date.now()) {
  return Number.isFinite(window.EXAM_START_MS) &&
         Number.isFinite(window.EXAM_END_MS) &&
         nowMs >= window.EXAM_START_MS &&
         nowMs <= window.EXAM_END_MS;
};

window.getExamStatus = function(nowMs = Date.now()) {
  if (!Number.isFinite(window.EXAM_START_MS) || !Number.isFinite(window.EXAM_END_MS)) {
    return "invalid_schedule";
  }
  if (nowMs < window.EXAM_START_MS) return "not_started";
  if (nowMs > window.EXAM_END_MS) return "closed";
  return "open";
};

// ==============================
// NETWORK TIMEOUT & AUTO-FALLBACK HELPERS
// ==============================

window.fetchWithTimeout = async function(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timerId);
  }
};

window.runWithTimeout = function(asyncFn, timeoutMs = window.SUPABASE_LOGIN_TIMEOUT_MS) {
  const controller = new AbortController();
  let timerId;

  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      controller.abort();
      const err = new Error("REQUEST_TIMEOUT");
      err.name = "AbortError";
      err.isTimeout = true;
      reject(err);
    }, timeoutMs);
  });

  return Promise.race([
    Promise.resolve().then(() => asyncFn(controller.signal)),
    timeoutPromise
  ]).finally(() => clearTimeout(timerId));
};

// CORS-safe POST helper for Google Apps Script (uses text/plain to prevent preflight blocks)
window.postToAppsScript = async function(payload, timeoutMs = window.APPS_SCRIPT_TIMEOUT_MS) {
  const res = await window.fetchWithTimeout(
    window.API_URL,
    {
      method: "POST",
      redirect: "follow",
      cache: "no-store",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload)
    },
    timeoutMs
  );

  if (!res.ok) {
    const err = new Error("Apps Script HTTP " + res.status);
    err.status = res.status;
    throw err;
  }

  const rawText = await res.text();
  try {
    return JSON.parse(rawText);
  } catch (e) {
    throw new Error("Invalid JSON response from backup server");
  }
};

// Primary Supabase login (8s max) -> Automatic Google Apps Script fallback on timeout/network/5xx
window.loginWithFallback = async function(supabaseLoginFn, appsScriptPayload, onStatus) {
  if (window.USE_SUPABASE_LOGIN && !window.IS_GITHUB_MIRROR && typeof supabaseLoginFn === "function") {
    try {
      const primaryResult = await window.runWithTimeout(
        supabaseLoginFn,
        window.SUPABASE_LOGIN_TIMEOUT_MS
      );
      return Object.assign({}, primaryResult, { authSource: "supabase" });
    } catch (err) {
      if (!window.ENABLE_APPS_SCRIPT_LOGIN_FALLBACK) {
        throw err;
      }
      console.warn("Supabase login timed out/blocked, switching to Apps Script fallback:", err);
      if (typeof onStatus === "function") {
        onStatus("Network slow. Connecting via backup server...");
      }
    }
  }

  const fallbackResult = await window.postToAppsScript(
    Object.assign({ action: "login" }, appsScriptPayload),
    window.APPS_SCRIPT_TIMEOUT_MS
  );
  return Object.assign({}, fallbackResult, { authSource: "apps_script" });
};

window.CACHE_VERSION = "20261231a";
