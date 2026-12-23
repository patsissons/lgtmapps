export const NO_STORE = { "cache-control": "no-store" } as const;

/** An error with a stable code that becomes a JSON error response. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

export function json(
  body: unknown,
  init: { status?: number; headers?: HeadersInit } = {},
): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  if (!headers.has("cache-control")) headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers,
  });
}

/** The one shape every platform error has: `{ error: { code, message } }`. */
export function errorResponse(
  status: number,
  code: string,
  message: string,
  headers?: HeadersInit,
): Response {
  return json({ error: { code, message } }, { status, headers });
}

export function redirect(location: string, headers?: HeadersInit): Response {
  const all = new Headers(headers);
  all.set("location", location);
  all.set("cache-control", "no-store");
  return new Response(null, { status: 302, headers: all });
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** A bare, unstyled-enough page for the few times the platform must show one. */
export function page(
  title: string,
  bodyHtml: string,
  status = 200,
  headers?: HeadersInit,
): Response {
  const all = new Headers(headers);
  all.set("content-type", "text/html; charset=utf-8");
  all.set("cache-control", "no-store");
  all.set("x-frame-options", "DENY");
  all.set(
    "content-security-policy",
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
  );
  const doc = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.25rem;color:#111;background:#fff}@media(prefers-color-scheme:dark){body{color:#eee;background:#111}a{color:#9cf}}input,button{font:inherit;padding:.4rem .6rem;margin:.25rem 0}label{display:block}</style><h1>${escapeHtml(title)}</h1>${bodyHtml}</html>`;
  return new Response(doc, { status, headers: all });
}
