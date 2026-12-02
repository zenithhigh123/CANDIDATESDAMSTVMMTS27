// ==============================
// config.js - SECURE KV CBT
// ==============================

window.API_URL =
  "https://script.google.com/macros/s/AKfycbzwgEOh1fYnKiWXXjtYpcX4TS4aPACApijXsh1u5FZIJj-JjMrya9CEM54JqdgjLLW65w/exec";
window.SCRIPT_URL = window.API_URL;

// Set to true for Cloudflare KV secure question delivery (Colab upload)
window.USE_KV_EXAM = true;
window.EXAM_ID = "MTS03"; // <-- Must match EXAM_ID uploaded from Google Colab & CURRENT_EXAM_ID in Code.gs

window.EXAM_DURATION_MIN = 60;
window.EXAM_DURATION_SECONDS = 3600;
window.MARKS_CORRECT = 4;
window.MARKS_WRONG = -1;

// Display schedule (Cloudflare KV server clock enforces actual lock)
window.EXAM_TZ = "Asia/Kolkata";
window.EXAM_START_IST = "2026-12-03T08:50:00+05:30";
window.EXAM_END_IST   = "2026-12-03T10:10:00+05:30";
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

window.CACHE_VERSION = "20261126a";
