// ==============================
// config.js - SECURE KV + SUPABASE CBT
// ==============================

// Supabase High-Speed Login Settings
window.USE_SUPABASE_LOGIN = true;
window.SUPABASE_URL = "https://vjyharojfcojlcgamzgx.supabase.co";
window.SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZqeWhhcm9qZmNvamxjZ2Ftemd4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYzMTc1MzMsImV4cCI6MjExMTg5MzUzM30.d6sj2pWm06CakQFyjlmGNudSIzjtbtMNubEI4MbhV_s";

// Fallback Google Apps Script URL
window.API_URL =
  "https://script.google.com/macros/s/AKfycbzwgEOh1fYnKiWXXjtYpcX4TS4aPACApijXsh1u5FZIJj-JjMrya9CEM54JqdgjLLW65w/exec";
window.SCRIPT_URL = window.API_URL;

// Set to true for Cloudflare KV secure question delivery (Colab upload)
window.USE_KV_EXAM = true;
window.EXAM_ID = "MTS06"; // <-- Must match EXAM_ID uploaded from Google Colab & CURRENT_EXAM_ID in Code.gs

window.EXAM_DURATION_MIN = 60;
window.EXAM_DURATION_SECONDS = 3600;
window.MARKS_CORRECT = 4;
window.MARKS_WRONG = -1;

// Display schedule (Cloudflare KV server clock enforces actual lock)
window.EXAM_TZ = "Asia/Kolkata";
window.EXAM_START_IST = "2026-12-29T08:50:00+05:30";
window.EXAM_END_IST   = "2026-12-29T10:10:00+05:30";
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

window.CACHE_VERSION = "20261204a";

