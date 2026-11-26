import { verifyMediaToken, jsonResponse } from "../lib/exam-auth.js";

export async function onRequestGet({ request, env }) {
  try {
    const authHeader = request.headers.get("Authorization") || "";
    const mediaToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

    const verified = await verifyMediaToken(mediaToken, env.EXAM_SECRET);
    if (!verified.ok) {
      return jsonResponse({ ok: false, error: verified.error }, verified.status);
    }

    const { examId } = verified.payload;
    const url = new URL(request.url);
    const key = String(url.searchParams.get("key") || "").trim();

    if (!key || !key.startsWith(`exam:${examId}:img:`)) {
      return jsonResponse({ ok: false, error: "Forbidden image key." }, 403);
    }

    // Re-check server time window
    const meta = await env.EXAM_KV.get(`exam:${examId}:meta`, { type: "json" });
    const nowMs = Date.now();
    if (meta) {
      const startMs = Date.parse(meta.startISO || "");
      const endMs = Date.parse(meta.endISO || "");
      if (Number.isFinite(startMs) && nowMs < startMs) {
        return jsonResponse({ ok: false, error: "Exam has not started yet." }, 403);
      }
      if (Number.isFinite(endMs) && nowMs > endMs + 180000) {
        return jsonResponse({ ok: false, error: "Exam window has ended." }, 403);
      }
    }

    const imgBuf = await env.EXAM_KV.get(key, { type: "arrayBuffer" });
    if (!imgBuf) {
      return jsonResponse({ ok: false, error: "Image not found." }, 404);
    }

    const lower = key.toLowerCase();
    let contentType = "image/jpeg";
    if (lower.endsWith(".png")) contentType = "image/png";
    else if (lower.endsWith(".webp")) contentType = "image/webp";
    else if (lower.endsWith(".gif")) contentType = "image/gif";

    return new Response(imgBuf, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, no-store, no-cache, must-revalidate",
        "X-Content-Type-Options": "nosniff"
      }
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: "Image error: " + err.message }, 500);
  }
}
