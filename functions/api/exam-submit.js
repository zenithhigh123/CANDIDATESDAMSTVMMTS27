import { verifyMediaToken, jsonResponse } from "../lib/exam-auth.js";

function buildSupabaseHeaders(apiKey) {
  const headers = {
    "Content-Type": "application/json",
    "apikey": apiKey
  };
  if (String(apiKey || "").startsWith("eyJ")) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }
  return headers;
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json().catch(() => ({}));
    const token = String(body.token || "").trim();
    const mediaToken = String(body.mediaToken || "").trim();
    const candidateId = String(body.candidateId || "").trim();
    const examId = String(body.examId || "").trim();

    const verified = await verifyMediaToken(mediaToken, env.EXAM_SECRET);
    if (!verified.ok || verified.payload.cid !== candidateId || verified.payload.examId !== examId) {
      return jsonResponse({ ok: false, error: "Unauthorized exam submission." }, 401);
    }

    const attemptKey = `attempt:${examId}:${candidateId}`;
    const attempt = await env.EXAM_KV.get(attemptKey, { type: "json" });
    if (!attempt) {
      return jsonResponse({ ok: false, error: "No active exam attempt found." }, 400);
    }

    if (attempt.status === "SUBMITTED" && attempt.result) {
      return jsonResponse(Object.assign({ ok: true, alreadySubmitted: true }, attempt.result), 200);
    }

    const nowMs = Date.now();
    const startedMs = Date.parse(attempt.startedAtISO);
    const endsMs = Date.parse(attempt.endsAtISO);
    const graceMs = 900000; // 15-minute network grace window

    if (Number.isFinite(endsMs) && nowMs > endsMs + graceMs) {
      return jsonResponse({ ok: false, error: "Submission window expired. Contact the administrator." }, 403);
    }

    const [meta, secretAnswers] = await Promise.all([
      env.EXAM_KV.get(`exam:${examId}:meta`, { type: "json" }),
      env.EXAM_KV.get(`exam:${examId}:answers`, { type: "json" })
    ]);

    if (!secretAnswers) {
      return jsonResponse({ ok: false, error: "Secret answer key missing on server." }, 500);
    }

    const marksCorrect = Number(meta?.marksCorrect ?? 4);
    const marksWrong = Number(meta?.marksWrong ?? -1);
    const rawAnswers = body.answers && typeof body.answers === "object" ? body.answers : {};
    const cleanAnswers = {};

    let correct = 0;
    let wrong = 0;
    let unattempted = 0;

    for (const qid of attempt.questionOrder) {
      const picked = String(rawAnswers[qid] || "").trim().toUpperCase();
      if (!picked || !["A", "B", "C", "D"].includes(picked)) {
        unattempted++;
        continue;
      }
      cleanAnswers[qid] = picked;
      const expected = String(secretAnswers[qid] || "").trim().toUpperCase();
      if (picked === expected) correct++;
      else wrong++;
    }

    const totalQuestions = attempt.questionOrder.length;
    const score = correct * marksCorrect + wrong * marksWrong;
    const timeTakenSec = Math.max(
      0,
      Math.min(
        Math.floor((nowMs - startedMs) / 1000),
        Math.floor((endsMs - startedMs) / 1000)
      )
    );
    const violations = Math.max(0, Number(body.violations || attempt.violationCount || 0));

    const resultPayload = {
      token,
      candidateId,
      examId,
      score,
      correct,
      wrong,
      unattempted,
      totalQuestions,
      timeTakenSec,
      violations,
      answersJson: JSON.stringify(cleanAnswers),
      markedJson: JSON.stringify(body.marked || {}),
      qOrderJson: JSON.stringify(attempt.questionOrder),
      startedAtISO: attempt.startedAtISO,
      submittedAtISO: new Date(nowMs).toISOString(),
      userAgent: String(body.userAgent || ""),
      reason: String(body.reason || "SUBMIT").slice(0, 100),
      isAuto: body.isAuto === true
    };

    // Save final scored result to Supabase (instant, handles mass auto-submit at exam end)
    const supabaseUrl = String(env.SUPABASE_URL || "").replace(/\/+$/, "");
    const supabaseKey = String(env.SUPABASE_SERVICE_KEY || "").trim();
    const useSupabase = Boolean(supabaseUrl && supabaseKey);

    let saveRes;
    let saveData = {};

    if (useSupabase) {
      saveRes = await fetch(`${supabaseUrl}/rest/v1/rpc/record_kv_result`, {
        method: "POST",
        headers: buildSupabaseHeaders(supabaseKey),
        body: JSON.stringify({ p_body: resultPayload })
      });
      saveData = await saveRes.json().catch(() => ({}));
      if (!saveRes.ok || !saveData || saveData.ok === false) {
        return jsonResponse({
          ok: false,
          error: saveData?.error || saveData?.message || "Could not save result to Supabase."
        }, 500);
      }
    } else {
      // Fallback to Apps Script if Supabase env vars are not set
      saveRes = await fetch(env.EXAM_GAS_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(Object.assign({
          action: "recordKvResult",
          secret: env.EXAM_SECRET
        }, resultPayload)),
        redirect: "follow"
      });
      saveData = await saveRes.json().catch(() => ({}));
      if (!saveRes.ok || saveData.ok === false) {
        return jsonResponse({
          ok: false,
          error: saveData.error || "Could not save result to Google Sheet."
        }, 500);
      }
    }

    const finalResult = {
      candidateId,
      name: saveData.name || "",
      phone: saveData.phone || "",
      email: saveData.email || "",
      score,
      correct,
      wrong,
      unattempted,
      totalQuestions,
      timeTakenSec,
      violations,
      violationCount: violations,
      startedAt: saveData.startedAt || attempt.startedAtISO,
      endedAt: saveData.endedAt || new Date(nowMs).toISOString()
    };

    // Mark KV attempt as SUBMITTED permanently
    attempt.status = "SUBMITTED";
    attempt.submittedAtISO = new Date(nowMs).toISOString();
    attempt.result = finalResult;
    await env.EXAM_KV.put(attemptKey, JSON.stringify(attempt), {
      expirationTtl: 60 * 60 * 24 * 30
    });

    return jsonResponse(Object.assign({ ok: true, status: "success" }, finalResult), 200);
  } catch (err) {
    return jsonResponse({ ok: false, error: "Submission error: " + err.message }, 500);
  }
}
