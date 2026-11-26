import { signMediaToken, shuffleArray, jsonResponse } from "../lib/exam-auth.js";

export async function onRequestPost({ request, env }) {
  try {
    if (!env.EXAM_KV || !env.EXAM_GAS_URL || !env.EXAM_SECRET) {
      return jsonResponse({ ok: false, error: "Server configuration missing (EXAM_KV / EXAM_GAS_URL / EXAM_SECRET)." }, 500);
    }

    const body = await request.json().catch(() => ({}));
    const token = String(body.token || "").trim();
    const candidateId = String(body.candidateId || "").trim();
    const examId = String(body.examId || "").trim();

    if (!token || !candidateId || !examId) {
      return jsonResponse({ ok: false, error: "Missing login token, candidateId, or examId." }, 401);
    }

    // 1. Validate login token directly against Exam Apps Script
    const gasRes = await fetch(env.EXAM_GAS_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "validate", token }),
      redirect: "follow"
    });
    const gasData = await gasRes.json().catch(() => ({}));
    if (!gasData.ok || String(gasData.candidateId || "").trim() !== candidateId) {
      return jsonResponse({ ok: false, error: gasData.error || "Invalid or expired login token." }, 401);
    }

    // 2. Load Exam Metadata & Enforce Server Clock Schedule
    const meta = await env.EXAM_KV.get(`exam:${examId}:meta`, { type: "json" });
    if (!meta) {
      return jsonResponse({ ok: false, error: `Exam ${examId} is not published in secure storage yet.` }, 404);
    }

    const nowMs = Date.now();
    const startMs = Date.parse(meta.startISO || "");
    const endMs = Date.parse(meta.endISO || "");

    if (Number.isFinite(startMs) && nowMs < startMs) {
      return jsonResponse({ ok: false, error: "Exam has not started yet." }, 403);
    }

    // 3. Check Existing Attempt for this Candidate
    const attemptKey = `attempt:${examId}:${candidateId}`;
    let attempt = await env.EXAM_KV.get(attemptKey, { type: "json" });

    if (attempt && attempt.status === "SUBMITTED") {
      return jsonResponse(Object.assign({ ok: true, alreadySubmitted: true }, attempt.result || {}), 200);
    }

    if (!attempt && Number.isFinite(endMs) && nowMs > endMs) {
      return jsonResponse({ ok: false, error: "Exam window has ended." }, 403);
    }

    // 4. Load Public Questions (Zero Answer Keys Included)
    const rawQuestions = await env.EXAM_KV.get(`exam:${examId}:questions`, { type: "json" });
    if (!Array.isArray(rawQuestions) || !rawQuestions.length) {
      return jsonResponse({ ok: false, error: "Question bank is empty." }, 500);
    }

    const qById = {};
    for (const q of rawQuestions) qById[String(q.id)] = q;

    // 5. Create Shuffled Attempt Record if First Time Starting
    if (!attempt) {
      const durationMin = Math.max(1, Number(meta.durationMin || 60));
      const proposedEndMs = nowMs + durationMin * 60000;
      const finalEndMs = (Number.isFinite(endMs) && endMs < proposedEndMs) ? endMs : proposedEndMs;

      const questionOrder = shuffleArray(rawQuestions.map(q => String(q.id)));
      const optionOrder = {};
      for (const qid of questionOrder) {
        optionOrder[qid] = shuffleArray(["A", "B", "C", "D"]);
      }

      attempt = {
        examId,
        candidateId,
        status: "IN_PROGRESS",
        startedAtISO: new Date(nowMs).toISOString(),
        endsAtISO: new Date(finalEndMs).toISOString(),
        questionOrder,
        optionOrder,
        violationCount: 0
      };

      await env.EXAM_KV.put(attemptKey, JSON.stringify(attempt), {
        expirationTtl: 60 * 60 * 24 * 30
      });
    }

    // 6. Build Ordered Questions Array (Without Correct Answers)
    const orderedQuestions = attempt.questionOrder
      .map(qid => {
        const q = qById[qid];
        if (!q) return null;
        const optIds = attempt.optionOrder[qid] || ["A", "B", "C", "D"];
        const optsObj = q.options || {};
        return {
          id: q.id,
          question: q.question || "",
          imageKey: q.imageKey || "",
          options: optIds.map(id => ({ id, text: String(optsObj[id] || "") }))
        };
      })
      .filter(Boolean);

    const endsAtMs = Date.parse(attempt.endsAtISO);
    const mediaToken = await signMediaToken(
      { cid: candidateId, examId, exp: endsAtMs + 180000 },
      env.EXAM_SECRET
    );

    return jsonResponse({
      ok: true,
      candidateId,
      examId,
      mediaToken,
      serverNowISO: new Date(nowMs).toISOString(),
      startedAtISO: attempt.startedAtISO,
      endsAtISO: attempt.endsAtISO,
      violationCount: Number(attempt.violationCount || 0),
      questions: orderedQuestions
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: "Could not start exam: " + err.message }, 500);
  }
}
