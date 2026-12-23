import { clearCookieHeader, cookieHeader, parseCookies } from "./cookies.ts";
import {
  nowSeconds,
  open,
  randomToken,
  seal,
  sha256Base64Url,
} from "./crypto.ts";
import { errorResponse, escapeHtml, json, page, redirect } from "./http.ts";
import { verifyIdToken, type Jwk } from "./jwt.ts";

/**
 * Sign-in for an LGTM site. The site is a public OpenID Connect client of
 * the configured issuer (code + PKCE); the signed-in user is kept in a
 * sealed, HttpOnly cookie on the site's own origin.
 */

export const LOGIN_COOKIE = "lgtm_site_login";
export const SESSION_COOKIE = "lgtm_site_session";
/** How long the user may spend at the issuer. */
export const LOGIN_TTL = 10 * 60;
/** How long the site remembers the user; not sliding. */
export const SESSION_TTL = 30 * 24 * 3600;

/** The signed-in user, as API routes and `lgtm.js` see them. */
export interface User {
  /** Stable id from the issuer, e.g. `github:123`. Key your data on this. */
  id: string;
  provider?: string;
  email?: string;
  emailVerified?: boolean;
  name?: string;
  picture?: string;
  username?: string;
}

interface Session extends User {
  exp: number;
}

interface Login {
  state: string;
  verifier: string;
  nonce: string;
  returnTo: string;
  exp: number;
}

export interface AuthEnv {
  /** Secret: seals the site's cookies. The CLI generates it on first deploy. */
  LGTM_SESSION_SECRET?: string;
  /** The OpenID Connect issuer, e.g. https://auth.lgtm.page */
  LGTM_AUTH_ISSUER?: string;
  /** "1" only under `lgtm dev`: enables the sign-in stub on loopback. */
  LGTM_DEV?: string;
}

export interface AuthOptions {
  /** `auth.clientId` from lgtm.json; the default is the site's origin. */
  clientId?: string;
  fetcher?: typeof fetch;
}

interface Discovery {
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
}

const discoveries = new Map<string, Promise<Discovery>>();
const keySets = new Map<string, Promise<Jwk[]>>();

function discover(issuer: string, fetcher: typeof fetch): Promise<Discovery> {
  let doc = discoveries.get(issuer);
  if (!doc) {
    doc = fetcher(`${issuer}/.well-known/openid-configuration`).then(
      async (res) => {
        if (!res.ok) throw new Error(`discovery failed (${res.status})`);
        return (await res.json()) as Discovery;
      },
    );
    discoveries.set(issuer, doc);
    doc.catch(() => discoveries.delete(issuer));
  }
  return doc;
}

function loadKeys(
  uri: string,
  fetcher: typeof fetch,
  fresh = false,
): Promise<Jwk[]> {
  let keys = fresh ? undefined : keySets.get(uri);
  if (!keys) {
    keys = fetcher(uri).then(async (res) => {
      if (!res.ok) throw new Error(`jwks failed (${res.status})`);
      return ((await res.json()) as { keys: Jwk[] }).keys;
    });
    keySets.set(uri, keys);
    keys.catch(() => keySets.delete(uri));
  }
  return keys;
}

/** Forgets cached issuer metadata; for tests. */
export function resetAuthCaches(): void {
  discoveries.clear();
  keySets.clear();
}

export function isLoopback(hostname: string): boolean {
  return (
    hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"
  );
}

/** The dev stub needs both the flag `lgtm dev` sets and a loopback host. */
export function isDevStub(env: AuthEnv, url: URL): boolean {
  return env.LGTM_DEV === "1" && isLoopback(url.hostname);
}

/** A path on this site to return to; anything else becomes `/`. */
export function safeReturnTo(value: string | null): string {
  if (
    !value ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\")
  )
    return "/";
  return value;
}

function withAuthError(returnTo: string, code: string): string {
  const [path, hash = ""] = returnTo.split("#", 2);
  const joined = `${path}${path.includes("?") ? "&" : "?"}auth_error=${encodeURIComponent(code)}`;
  return hash ? `${joined}#${hash}` : joined;
}

function toUser(session: Session): User {
  const { exp: _exp, ...user } = session;
  return user;
}

/** Who is signed in, from the request's session cookie. */
export async function currentUser(
  request: Request,
  env: AuthEnv,
  now = nowSeconds(),
): Promise<User | null> {
  if (!env.LGTM_SESSION_SECRET) return null;
  const cookies = parseCookies(request.headers.get("cookie"));
  const value = (await open(
    env.LGTM_SESSION_SECRET,
    "session",
    cookies[SESSION_COOKIE],
  )) as Partial<Session> | null;
  if (
    !value ||
    typeof value.id !== "string" ||
    typeof value.exp !== "number" ||
    value.exp <= now
  ) {
    return null;
  }
  return toUser(value as Session);
}

async function sessionCookie(
  env: AuthEnv,
  user: User,
  secure: boolean,
  now: number,
): Promise<string> {
  const session: Session = { ...user, exp: now + SESSION_TTL };
  return cookieHeader(
    SESSION_COOKIE,
    await seal(env.LGTM_SESSION_SECRET!, "session", session),
    {
      maxAge: SESSION_TTL,
      secure,
    },
  );
}

/** Routes under `<prefix>/auth/`. `path` is what follows that. */
export async function handleAuth(
  request: Request,
  env: AuthEnv,
  url: URL,
  path: string,
  prefix: string,
  options: AuthOptions = {},
): Promise<Response> {
  if (!env.LGTM_SESSION_SECRET) {
    return errorResponse(
      503,
      "auth_not_configured",
      "This LGTM site has no session secret",
    );
  }
  const { method } = request;
  if (path === "me" && method === "GET") {
    return json({ user: await currentUser(request, env) });
  }
  if (path === "login" && method === "GET")
    return login(env, url, prefix, options);
  if (path === "callback" && method === "GET")
    return callback(request, env, url, prefix, options);
  if (path === "dev" && method === "POST") return devSignIn(request, env, url);
  if (path === "logout" && method === "POST") return logout(env, url, options);
  if (["me", "login", "callback", "dev", "logout"].includes(path)) {
    return errorResponse(405, "method_not_allowed", "Method not allowed");
  }
  return errorResponse(404, "not_found", "No such route");
}

function clientId(url: URL, options: AuthOptions): string {
  return options.clientId ?? url.origin;
}

async function login(
  env: AuthEnv,
  url: URL,
  prefix: string,
  options: AuthOptions,
): Promise<Response> {
  const returnTo = safeReturnTo(url.searchParams.get("return"));
  if (isDevStub(env, url)) {
    return page(
      "Dev sign-in",
      `<p>Local development only: sign in as anyone.</p><form method="post" action="${prefix}/auth/dev"><input type="hidden" name="return" value="${escapeHtml(returnTo)}"><label>Email <input name="email" type="email" value="dev@example.com" required></label><label>Name <input name="name" value="Dev User"></label><button>Sign in</button></form>`,
    );
  }
  if (!env.LGTM_AUTH_ISSUER) {
    return errorResponse(
      503,
      "auth_not_configured",
      "This LGTM site has no auth issuer",
    );
  }
  const doc = await discover(env.LGTM_AUTH_ISSUER, options.fetcher ?? fetch);
  const now = nowSeconds();
  const pending: Login = {
    state: randomToken(),
    verifier: randomToken(32),
    nonce: randomToken(),
    returnTo,
    exp: now + LOGIN_TTL,
  };
  const target = new URL(doc.authorization_endpoint);
  target.searchParams.set("client_id", clientId(url, options));
  target.searchParams.set(
    "redirect_uri",
    `${url.origin}${prefix}/auth/callback`,
  );
  target.searchParams.set("response_type", "code");
  target.searchParams.set("scope", "openid email profile");
  target.searchParams.set("state", pending.state);
  target.searchParams.set("nonce", pending.nonce);
  target.searchParams.set(
    "code_challenge",
    await sha256Base64Url(pending.verifier),
  );
  target.searchParams.set("code_challenge_method", "S256");
  const provider = url.searchParams.get("provider");
  if (provider && /^[a-z0-9_-]{1,32}$/.test(provider))
    target.searchParams.set("provider", provider);
  return redirect(target.href, {
    "set-cookie": cookieHeader(
      LOGIN_COOKIE,
      await seal(env.LGTM_SESSION_SECRET!, "login", pending),
      {
        maxAge: LOGIN_TTL,
        secure: url.protocol === "https:",
      },
    ),
  });
}

async function callback(
  request: Request,
  env: AuthEnv,
  url: URL,
  prefix: string,
  options: AuthOptions,
): Promise<Response> {
  const now = nowSeconds();
  const secure = url.protocol === "https:";
  const clearLogin = clearCookieHeader(LOGIN_COOKIE, secure);
  const cookies = parseCookies(request.headers.get("cookie"));
  const pending = (await open(
    env.LGTM_SESSION_SECRET!,
    "login",
    cookies[LOGIN_COOKIE],
  )) as Partial<Login> | null;
  if (
    !pending ||
    typeof pending.state !== "string" ||
    typeof pending.verifier !== "string" ||
    typeof pending.nonce !== "string" ||
    typeof pending.exp !== "number" ||
    pending.exp <= now ||
    pending.state !== url.searchParams.get("state")
  ) {
    return page(
      "Sign-in expired",
      `<p>This sign-in took too long or was started in another browser. <a href="/">Go back</a> and try again.</p>`,
      400,
      { "set-cookie": clearLogin },
    );
  }
  const returnTo = safeReturnTo(pending.returnTo ?? null);
  const fail = (code: string) =>
    redirect(withAuthError(returnTo, code), { "set-cookie": clearLogin });

  const error = url.searchParams.get("error");
  if (error) return fail(/^[a-z_]{1,40}$/.test(error) ? error : "server_error");
  const code = url.searchParams.get("code");
  if (!code || !env.LGTM_AUTH_ISSUER) return fail("invalid_request");

  const fetcher = options.fetcher ?? fetch;
  const id = clientId(url, options);
  let claims;
  try {
    const doc = await discover(env.LGTM_AUTH_ISSUER, fetcher);
    const tokenRes = await fetcher(doc.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: `${url.origin}${prefix}/auth/callback`,
        client_id: id,
        code_verifier: pending.verifier,
      }),
    });
    if (!tokenRes.ok) {
      console.warn("lgtm auth: token exchange failed", tokenRes.status);
      return fail("token_exchange_failed");
    }
    const { id_token } = (await tokenRes.json()) as { id_token?: string };
    if (!id_token) return fail("invalid_token");
    const expected = { issuer: env.LGTM_AUTH_ISSUER, audience: id, now };
    claims = await verifyIdToken(
      id_token,
      await loadKeys(doc.jwks_uri, fetcher),
      expected,
    );
    // The issuer may have rotated its keys since they were cached.
    claims ??= await verifyIdToken(
      id_token,
      await loadKeys(doc.jwks_uri, fetcher, true),
      expected,
    );
  } catch (err) {
    console.warn("lgtm auth: issuer unreachable", err);
    return fail("server_error");
  }
  if (!claims || claims.nonce !== pending.nonce) return fail("invalid_token");

  const user: User = { id: claims.sub };
  if (typeof claims.provider === "string") user.provider = claims.provider;
  if (typeof claims.email === "string") user.email = claims.email;
  if (typeof claims.email_verified === "boolean")
    user.emailVerified = claims.email_verified;
  if (typeof claims.name === "string") user.name = claims.name;
  if (typeof claims.picture === "string") user.picture = claims.picture;
  if (typeof claims.preferred_username === "string")
    user.username = claims.preferred_username;

  const headers = new Headers();
  headers.append("set-cookie", clearLogin);
  headers.append("set-cookie", await sessionCookie(env, user, secure, now));
  return redirect(returnTo, headers);
}

/** POST <prefix>/auth/dev: the `lgtm dev` stand-in for the issuer. */
async function devSignIn(
  request: Request,
  env: AuthEnv,
  url: URL,
): Promise<Response> {
  if (!isDevStub(env, url))
    return errorResponse(404, "not_found", "No such route");
  const form = await request.formData();
  const email = String(form.get("email") ?? "")
    .trim()
    .toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(email))
    return errorResponse(400, "invalid_request", "email is required");
  const name = String(form.get("name") ?? "").trim();
  const user: User = {
    id: `dev:${email}`,
    provider: "dev",
    email,
    emailVerified: true,
  };
  if (name) user.name = name;
  return new Response(null, {
    status: 303,
    headers: {
      location: safeReturnTo(String(form.get("return") ?? "/")),
      "set-cookie": await sessionCookie(env, user, false, nowSeconds()),
      "cache-control": "no-store",
    },
  });
}

/**
 * POST <prefix>/auth/logout. Clears the site's cookie and tells the page
 * where to go to end the issuer's session too; without that hop the next
 * sign-in would be silent.
 */
async function logout(
  env: AuthEnv,
  url: URL,
  options: AuthOptions,
): Promise<Response> {
  let next = `${url.origin}/`;
  if (!isDevStub(env, url) && env.LGTM_AUTH_ISSUER) {
    try {
      const doc = await discover(
        env.LGTM_AUTH_ISSUER,
        options.fetcher ?? fetch,
      );
      if (doc.end_session_endpoint) {
        const target = new URL(doc.end_session_endpoint);
        target.searchParams.set("client_id", clientId(url, options));
        target.searchParams.set("post_logout_redirect_uri", `${url.origin}/`);
        next = target.href;
      }
    } catch {
      // Signing out of the site still works without the issuer.
    }
  }
  return json(
    { ok: true, redirect: next },
    {
      headers: {
        "set-cookie": clearCookieHeader(
          SESSION_COOKIE,
          url.protocol === "https:",
        ),
      },
    },
  );
}
