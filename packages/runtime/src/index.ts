import { API_PREFIX, RUNTIME_VERSION } from "./version.ts";

export { API_PREFIX, RUNTIME_VERSION };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/** Answers the platform routes of an LGTM site; null means "not mine". */
export function handlePlatform(request: Request): Response | null {
  const { pathname } = new URL(request.url);
  if (pathname !== API_PREFIX && !pathname.startsWith(`${API_PREFIX}/`)) {
    return null;
  }
  if (pathname === `${API_PREFIX}/health`) {
    return json({ ok: true, runtime: RUNTIME_VERSION });
  }
  return json({ error: { code: "not_found", message: "No such route" } }, 404);
}
