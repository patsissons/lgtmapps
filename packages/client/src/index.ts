/** An error from the platform, with a stable machine-readable code. */
export class LgtmError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 0) {
    super(message);
    this.name = "LgtmError";
    this.code = code;
    this.status = status;
  }
}

const API = "/_lgtm/v1";

/** Calls a platform route on the page's own origin. */
export async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    credentials: "same-origin",
    ...init,
  });
  const body = (await res.json().catch(() => null)) as
    (T & { error?: { code: string; message: string } }) | null;
  if (!res.ok || !body) {
    throw new LgtmError(
      body?.error?.code ?? "http_error",
      body?.error?.message ?? `Request failed (${res.status})`,
      res.status,
    );
  }
  return body;
}

const lgtm = { LgtmError, call };

export default lgtm;

(globalThis as { lgtm?: typeof lgtm }).lgtm = lgtm;
