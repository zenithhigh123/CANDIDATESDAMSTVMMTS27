const SUPABASE_ORIGIN = "https://vjyharojfcojlcgamzgx.supabase.co";

const ALLOWED_PATH_PREFIXES = [
  "/rest/v1/",
  "/auth/v1/",
  "/storage/v1/"
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "apikey, authorization, content-type, x-client-info, prefer, accept, accept-profile, content-profile, range",
  "Access-Control-Max-Age": "86400"
};

export async function onRequest(context) {
  const { request } = context;
  const incomingUrl = new URL(request.url);

  // Strip "/sb" so "/sb/rest/v1/..." becomes "/rest/v1/..."
  const subPath = incomingUrl.pathname.replace(/^\/sb(?=\/|$)/i, "") || "/";

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  // Health check at /sb or /sb/health
  if (subPath === "/" || subPath === "/health") {
    return new Response(
      JSON.stringify({ ok: true, proxy: "active", service: "damstvm-pages-supabase-proxy" }),
      {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS }
      }
    );
  }

  const isAllowedPath = ALLOWED_PATH_PREFIXES.some((prefix) => subPath.startsWith(prefix));
  if (!isAllowedPath) {
    return new Response(JSON.stringify({ ok: false, error: "Not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS }
    });
  }

  const targetUrl = new URL(subPath + incomingUrl.search, SUPABASE_ORIGIN);
  const upstreamHeaders = new Headers(request.headers);
  upstreamHeaders.delete("host");
  upstreamHeaders.delete("cf-connecting-ip");
  upstreamHeaders.delete("cf-ipcountry");
  upstreamHeaders.delete("cf-ray");
  upstreamHeaders.delete("cf-visitor");

  const hasBody = request.method !== "GET" && request.method !== "HEAD";

  try {
    const upstreamResp = await fetch(targetUrl.toString(), {
      method: request.method,
      headers: upstreamHeaders,
      body: hasBody ? request.body : undefined,
      redirect: "manual"
    });

    const respHeaders = new Headers(upstreamResp.headers);
    Object.entries(CORS_HEADERS).forEach(([key, value]) => {
      respHeaders.set(key, value);
    });
    respHeaders.set("Cache-Control", "no-store");

    return new Response(upstreamResp.body, {
      status: upstreamResp.status,
      statusText: upstreamResp.statusText,
      headers: respHeaders
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ ok: false, error: "Upstream Supabase unreachable via proxy." }),
      {
        status: 502,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS }
      }
    );
  }
}
