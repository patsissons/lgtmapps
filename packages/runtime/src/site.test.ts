import { beforeEach, expect, test } from "vitest";
import { resetAuthCaches, SESSION_COOKIE } from "./auth.ts";
import { sha256Base64Url } from "./crypto.ts";
import { createSite, type RouteContext, type SiteEnv } from "./site.ts";
import {
  applyCookies,
  cookieHeaderFrom,
  ISSUER,
  makeIssuer,
} from "./test-issuer.ts";

const ORIGIN = "https://my-site.lgtm.page";
const execution = { waitUntil: () => {} };

let issuer: Awaited<ReturnType<typeof makeIssuer>>;
beforeEach(async () => {
  resetAuthCaches();
  issuer = await makeIssuer();
});

function env(extra: Partial<SiteEnv> = {}): SiteEnv {
  return {
    ASSETS: {
      fetch: async (request) =>
        new Response(`asset ${new URL(request.url).pathname}`),
    },
    LGTM_SESSION_SECRET: "test-secret-test-secret-test-secret",
    LGTM_AUTH_ISSUER: ISSUER,
    ...extra,
  };
}

function site(config: object = {}, siteEnv = env(), origin = ORIGIN) {
  const worker = createSite({
    config: { name: "my-site", ...config },
    fetcher: issuer.fetcher,
    routes: [
      {
        pattern: "/api/hello/[name]",
        module: {
          GET: (ctx: RouteContext) => ({
            hello: ctx.params.name,
            user: ctx.user?.id ?? null,
          }),
          POST: (ctx: RouteContext) =>
            ctx.json({ made: true }, { status: 201 }),
        },
      },
      {
        pattern: "/api/me",
        module: { default: (ctx: RouteContext) => ctx.requireUser() },
      },
      {
        pattern: "/api/boom",
        module: {
          GET: () => {
            throw new Error("secret detail");
          },
        },
      },
      {
        pattern: "/api/teapot",
        module: {
          GET: (ctx: RouteContext) => ctx.error(418, "teapot", "No coffee"),
        },
      },
      { pattern: "/api/nothing", module: { DELETE: () => undefined } },
    ],
  });
  const jar: Record<string, string> = {};
  return {
    jar,
    async request(path: string, init: RequestInit = {}) {
      const headers = new Headers(init.headers);
      if (Object.keys(jar).length) headers.set("cookie", cookieHeaderFrom(jar));
      const res = await worker.fetch(
        new Request(`${origin}${path}`, { ...init, headers }),
        siteEnv,
        execution,
      );
      applyCookies(jar, res);
      return res;
    },
  };
}

/** Runs a whole sign-in and returns the redirect the callback answers with. */
async function signIn(
  s: ReturnType<typeof site>,
  claims: Record<string, unknown> = {},
  returnTo = "/",
) {
  const start = await s.request(
    `/_lgtm/v1/auth/login?return=${encodeURIComponent(returnTo)}`,
  );
  const authorize = new URL(start.headers.get("location")!);
  issuer.state.idToken = await issuer.sign({
    iss: ISSUER,
    aud: authorize.searchParams.get("client_id"),
    sub: "github:7",
    exp: Math.floor(Date.now() / 1000) + 3600,
    nonce: authorize.searchParams.get("nonce"),
    email: "pat@example.com",
    email_verified: true,
    name: "Pat",
    preferred_username: "pat",
    provider: "github",
    ...claims,
  });
  const res = await s.request(
    `/_lgtm/v1/auth/callback?code=c&state=${authorize.searchParams.get("state")}`,
  );
  return { res, authorize };
}

test("serves static files, API routes and health on a public site", async () => {
  const s = site();
  expect(await (await s.request("/index.html")).text()).toBe(
    "asset /index.html",
  );
  expect(await (await s.request("/api/hello/pat")).json()).toEqual({
    hello: "pat",
    user: null,
  });
  expect((await s.request("/api/hello/pat", { method: "POST" })).status).toBe(
    201,
  );
  expect((await s.request("/api/nothing", { method: "DELETE" })).status).toBe(
    204,
  );
  expect(await (await s.request("/_lgtm/v1/health")).json()).toMatchObject({
    ok: true,
    site: "my-site",
  });
});

test("API errors are JSON with a code, and hide internals", async () => {
  const s = site();
  let res = await s.request("/api/nope");
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({
    error: { code: "not_found", message: "No such route" },
  });
  res = await s.request("/api/hello/pat", { method: "DELETE" });
  expect(res.status).toBe(405);
  expect(res.headers.get("allow")).toBe("GET, POST");
  res = await s.request("/api/boom");
  expect(res.status).toBe(500);
  expect(await res.text()).not.toContain("secret detail");
  res = await s.request("/api/teapot");
  expect(res.status).toBe(418);
  expect(await res.json()).toEqual({
    error: { code: "teapot", message: "No coffee" },
  });
  expect((await s.request("/api/me")).status).toBe(401);
  expect((await s.request("/_lgtm/v1/unknown")).status).toBe(404);
});

test("a write from another origin is refused", async () => {
  const s = site();
  const res = await s.request("/api/hello/pat", {
    method: "POST",
    headers: { origin: "https://evil.example" },
  });
  expect(res.status).toBe(403);
  expect(await res.json()).toMatchObject({ error: { code: "cross_origin" } });
  expect(
    (
      await s.request("/api/hello/pat", {
        method: "POST",
        headers: { origin: ORIGIN },
      })
    ).status,
  ).toBe(201);
  const logout = await s.request("/_lgtm/v1/auth/logout", {
    method: "POST",
    headers: { origin: "https://evil.example" },
  });
  expect(logout.status).toBe(403);
});

test("signs in through the issuer with PKCE and its own origin as client", async () => {
  const s = site();
  const { res, authorize } = await signIn(s, {}, "/notes?tab=2");
  expect(authorize.origin + authorize.pathname).toBe(`${ISSUER}/authorize`);
  expect(authorize.searchParams.get("client_id")).toBe(ORIGIN);
  expect(authorize.searchParams.get("redirect_uri")).toBe(
    `${ORIGIN}/_lgtm/v1/auth/callback`,
  );
  expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
  const sent = issuer.state.tokenRequests[0];
  expect(await sha256Base64Url(sent.get("code_verifier")!)).toBe(
    authorize.searchParams.get("code_challenge"),
  );
  expect(sent.get("client_id")).toBe(ORIGIN);

  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe("/notes?tab=2");
  expect(res.headers.getSetCookie().join("\n")).toContain(
    "HttpOnly; SameSite=Lax",
  );
  expect(res.headers.getSetCookie().join("\n")).toContain("Secure");
  expect(await (await s.request("/_lgtm/v1/auth/me")).json()).toEqual({
    user: {
      id: "github:7",
      provider: "github",
      email: "pat@example.com",
      emailVerified: true,
      name: "Pat",
      username: "pat",
    },
  });
  expect(await (await s.request("/api/me")).json()).toMatchObject({
    id: "github:7",
  });

  const out = await s.request("/_lgtm/v1/auth/logout", { method: "POST" });
  expect(await out.json()).toEqual({
    ok: true,
    redirect: `${ISSUER}/logout?client_id=${encodeURIComponent(ORIGIN)}&post_logout_redirect_uri=${encodeURIComponent(`${ORIGIN}/`)}`,
  });
  expect(await (await s.request("/_lgtm/v1/auth/me")).json()).toEqual({
    user: null,
  });
});

test("uses auth.clientId when the site names one", async () => {
  const { authorize } = await signIn(
    site({ auth: { clientId: "registered" } }),
  );
  expect(authorize.searchParams.get("client_id")).toBe("registered");
});

test.each([
  ["another site's token", { aud: "https://other.lgtm.page" }],
  ["another issuer", { iss: "https://evil.example" }],
  ["an expired token", { exp: 1 }],
  ["a replayed nonce", { nonce: "stale" }],
])("rejects %s", async (_what, claims) => {
  const s = site();
  const { res } = await signIn(s, claims);
  expect(res.headers.get("location")).toBe("/?auth_error=invalid_token");
  expect(s.jar[SESSION_COOKIE]).toBeUndefined();
});

test("rejects a token signed by someone else", async () => {
  const s = site();
  const start = await s.request("/_lgtm/v1/auth/login");
  const authorize = new URL(start.headers.get("location")!);
  const other = await makeIssuer();
  issuer.state.idToken = await other.sign({
    iss: ISSUER,
    aud: ORIGIN,
    sub: "github:1",
    exp: Math.floor(Date.now() / 1000) + 3600,
    nonce: authorize.searchParams.get("nonce"),
  });
  const res = await s.request(
    `/_lgtm/v1/auth/callback?code=c&state=${authorize.searchParams.get("state")}`,
  );
  expect(res.headers.get("location")).toBe("/?auth_error=invalid_token");
});

test("a callback without the matching pending sign-in gets a page, not a session", async () => {
  const s = site();
  let res = await s.request("/_lgtm/v1/auth/callback?code=c&state=forged");
  expect(res.status).toBe(400);
  await s.request("/_lgtm/v1/auth/login");
  res = await s.request("/_lgtm/v1/auth/callback?code=c&state=forged");
  expect(res.status).toBe(400);
  expect(s.jar[SESSION_COOKIE]).toBeUndefined();
});

test("reports an issuer error and a failed exchange to the page", async () => {
  const s = site();
  const start = await s.request("/_lgtm/v1/auth/login?return=/x");
  const state = new URL(start.headers.get("location")!).searchParams.get(
    "state",
  );
  const res = await s.request(
    `/_lgtm/v1/auth/callback?error=access_denied&state=${state}`,
  );
  expect(res.headers.get("location")).toBe("/x?auth_error=access_denied");

  issuer.state.tokenStatus = 400;
  const failed = await signIn(site());
  expect(failed.res.headers.get("location")).toBe(
    "/?auth_error=token_exchange_failed",
  );
});

test("only returns to a path on this site", async () => {
  for (const bad of [
    "https://evil.example/",
    "//evil.example",
    "/\\evil.example",
    "javascript:alert(1)",
  ]) {
    const { res } = await signIn(site(), {}, bad);
    expect(res.headers.get("location")).toBe("/");
  }
});

test("a signed-in site sends pages to sign-in and refuses everything else", async () => {
  const s = site({ access: "signed-in" });
  const nav = await s.request("/secret.html?x=1", {
    headers: { accept: "text/html" },
  });
  expect(nav.status).toBe(302);
  expect(nav.headers.get("location")).toBe(
    "/_lgtm/v1/auth/login?return=%2Fsecret.html%3Fx%3D1",
  );
  expect((await s.request("/app.js")).status).toBe(401);
  expect((await s.request("/api/hello/pat")).status).toBe(401);
  // Health and sign-in itself stay reachable.
  expect((await s.request("/_lgtm/v1/health")).status).toBe(200);
  expect((await s.request("/_lgtm/v1/auth/me")).status).toBe(200);
  await signIn(s);
  expect(await (await s.request("/app.js")).text()).toBe("asset /app.js");
});

test("an allowlist keeps other signed-in users out of pages, assets and routes", async () => {
  const s = site({ access: { allowedUsers: ["*@example.com"] } });
  await signIn(s, { email: "eve@evil.io" });
  const nav = await s.request("/", { headers: { accept: "text/html" } });
  expect(nav.status).toBe(403);
  expect((await s.request("/app.js")).status).toBe(403);
  expect((await s.request("/api/hello/pat")).status).toBe(403);

  const unverified = site({ access: { allowedUsers: ["*@example.com"] } });
  await signIn(unverified, { email_verified: false });
  expect((await unverified.request("/app.js")).status).toBe(403);

  const ok = site({ access: { allowedUsers: ["*@example.com"] } });
  await signIn(ok);
  expect((await ok.request("/app.js")).status).toBe(200);
});

test("a session sealed with another secret, or tampered with, is ignored", async () => {
  const a = site();
  await signIn(a);
  const b = site(
    {},
    env({ LGTM_SESSION_SECRET: "a-different-secret-a-different-secret" }),
  );
  b.jar[SESSION_COOKIE] = a.jar[SESSION_COOKIE];
  expect(await (await b.request("/_lgtm/v1/auth/me")).json()).toEqual({
    user: null,
  });
  a.jar[SESSION_COOKIE] = a.jar[SESSION_COOKIE].slice(0, -2) + "AA";
  expect(await (await a.request("/_lgtm/v1/auth/me")).json()).toEqual({
    user: null,
  });
});

test("without a session secret sign-in is off but the site still serves", async () => {
  const s = site({}, env({ LGTM_SESSION_SECRET: undefined }));
  expect((await s.request("/_lgtm/v1/auth/login")).status).toBe(503);
  expect((await s.request("/index.html")).status).toBe(200);
});

test("the dev stub signs in on loopback under lgtm dev only", async () => {
  const dev = site({}, env({ LGTM_DEV: "1" }), "http://localhost:8787");
  const form = await dev.request("/_lgtm/v1/auth/login?return=/notes");
  expect(form.status).toBe(200);
  expect(await form.text()).toContain('action="/_lgtm/v1/auth/dev"');
  const res = await dev.request("/_lgtm/v1/auth/dev", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "email=Sam%40example.com&name=Sam&return=%2Fnotes",
  });
  expect(res.status).toBe(303);
  expect(res.headers.get("location")).toBe("/notes");
  expect(await (await dev.request("/_lgtm/v1/auth/me")).json()).toEqual({
    user: {
      id: "dev:sam@example.com",
      provider: "dev",
      email: "sam@example.com",
      emailVerified: true,
      name: "Sam",
    },
  });

  const post = {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "email=a%40b.c",
  };
  // The flag on a real host, or loopback without the flag: no stub.
  expect(
    (await site({}, env({ LGTM_DEV: "1" })).request("/_lgtm/v1/auth/dev", post))
      .status,
  ).toBe(404);
  expect(
    (
      await site({}, env(), "http://localhost:8787").request(
        "/_lgtm/v1/auth/dev",
        post,
      )
    ).status,
  ).toBe(404);
  const real = await site({}, env({ LGTM_DEV: "1" })).request(
    "/_lgtm/v1/auth/login",
  );
  expect(real.status).toBe(302);
});

test("a bad lgtm.json stops the Worker from starting", () => {
  expect(() =>
    createSite({ config: { name: "my-site", access: "everyone" } }),
  ).toThrow(/access must be/);
});

test("exported files are public and loadable from any origin, even on a gated site", async () => {
  const s = site({ access: "signed-in", exports: ["lib/*"] });
  const res = await s.request("/lib/chart.js", {
    headers: { origin: "https://other.lgtm.page" },
  });
  expect(await res.text()).toBe("asset /lib/chart.js");
  expect(res.headers.get("access-control-allow-origin")).toBe("*");
  expect(res.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
  // Everything else on the site is still behind sign-in, and gets no CORS.
  const other = await s.request("/app.js");
  expect(other.status).toBe(401);
  expect(other.headers.get("access-control-allow-origin")).toBeNull();
  expect((await s.request("/lib/chart.js", { method: "POST" })).status).toBe(
    401,
  );
  expect(await (await s.request("/_lgtm/v1/exports")).json()).toEqual({
    exports: ["lib/*"],
  });
});

test("a page answers a path that no file serves, and only then", async () => {
  const assets: SiteEnv["ASSETS"] = {
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      return pathname === "/" || pathname === "/style.css"
        ? new Response(`asset ${pathname}`)
        : new Response("the 404 page", { status: 404 });
    },
  };
  const worker = createSite({
    config: { name: "my-site" },
    pages: [
      {
        pattern: "/[name]",
        module: {
          GET: async (ctx: RouteContext) => {
            if (ctx.params.name === "nobody") return undefined;
            const shell = await (await ctx.asset("/")).text();
            return new Response(`${shell} for ${ctx.params.name}`, {
              headers: { "content-type": "text/html" },
            });
          },
        },
      },
      { pattern: "/data/[id]", module: { default: () => ({ ok: true }) } },
    ],
  });
  const get = (path: string, init: RequestInit = {}) =>
    worker.fetch(
      new Request(`${ORIGIN}${path}`, init),
      env({ ASSETS: assets }),
      execution,
    );

  let res = await get("/cabin");
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("asset / for cabin");
  // A file wins over a page that would match its path.
  expect(await (await get("/style.css")).text()).toBe("asset /style.css");
  // A page that answers nothing, or has no handler for the method, leaves the 404 page.
  res = await get("/nobody");
  expect(res.status).toBe(404);
  expect(await res.text()).toBe("the 404 page");
  expect((await get("/cabin", { method: "POST" })).status).toBe(404);
  expect((await get("/a/b/c")).status).toBe(404);
  // HEAD is GET without the body; an object is sent as JSON.
  res = await get("/cabin", { method: "HEAD" });
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("");
  expect(await (await get("/data/7")).json()).toEqual({ ok: true });
});
