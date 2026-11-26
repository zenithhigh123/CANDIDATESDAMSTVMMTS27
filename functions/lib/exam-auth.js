export async function signMediaToken(payloadObj, secret) {
  const payloadJson = JSON.stringify(payloadObj);
  const payloadB64 = utf8ToBase64Url(payloadJson);
  const sigB64 = await hmacSha256Base64Url(payloadB64, secret);
  return `${payloadB64}.${sigB64}`;
}

export async function verifyMediaToken(token, secret) {
  if (!token || !secret) return { ok: false, status: 401, error: "Unauthorized" };
  const parts = String(token).split(".");
  if (parts.length !== 2) return { ok: false, status: 401, error: "Malformed session token" };

  const [payloadB64, sigB64] = parts;
  const expectedSig = await hmacSha256Base64Url(payloadB64, secret);
  if (expectedSig !== sigB64) return { ok: false, status: 401, error: "Invalid token signature" };

  let payload;
  try {
    payload = JSON.parse(base64UrlToUtf8(payloadB64));
  } catch {
    return { ok: false, status: 401, error: "Invalid token payload" };
  }

  if (Date.now() > Number(payload.exp || 0)) {
    return { ok: false, status: 401, error: "Exam session expired." };
  }

  return { ok: true, payload };
}

export function shuffleArray(arr) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store, no-cache, must-revalidate"
    }
  });
}

async function hmacSha256Base64Url(message, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return bytesToBase64Url(new Uint8Array(sigBuf));
}

function utf8ToBase64Url(str) {
  return bytesToBase64Url(new TextEncoder().encode(str));
}

function bytesToBase64Url(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToUtf8(b64url) {
  let b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4) b64 += "=";
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
