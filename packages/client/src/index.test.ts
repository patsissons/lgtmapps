import { afterEach, beforeEach, expect, test, vi } from "vitest";

const pat = { id: "github:7", name: "Pat" };
let assigned: string[];

async function load(responses: Record<string, () => Response>) {
  vi.resetModules();
  assigned = [];
  vi.stubGlobal("location", {
    pathname: "/notes",
    search: "?tab=2",
    hash: "#top",
    assign: (url: string) => assigned.push(url),
  });
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return (responses[url] ?? (() => new Response("nope", { status: 404 })))();
  });
  const mod = await import("./index.ts");
  return { lgtm: mod.default, LgtmError: mod.LgtmError, calls };
}

beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

test("ready resolves with the signed-in user, and onChange hears it", async () => {
  const { lgtm } = await load({
    "/_lgtm/v1/auth/me": () => Response.json({ user: pat }),
  });
  const heard: unknown[] = [];
  lgtm.auth.onChange((user) => heard.push(user));
  await lgtm.ready;
  expect(lgtm.user).toEqual(pat);
  expect(heard).toEqual([pat]);
  // A late listener is told at once.
  lgtm.auth.onChange((user) => heard.push(user));
  expect(heard).toEqual([pat, pat]);
});

test("ready still resolves when the platform cannot be reached", async () => {
  const { lgtm } = await load({});
  await lgtm.ready;
  expect(lgtm.user).toBeNull();
});

test("login navigates to the site's sign-in and back to this page", async () => {
  const { lgtm } = await load({
    "/_lgtm/v1/auth/me": () => Response.json({ user: null }),
  });
  lgtm.auth.login();
  lgtm.auth.login({ provider: "github", returnTo: "/home" });
  expect(assigned).toEqual([
    "/_lgtm/v1/auth/login?return=%2Fnotes%3Ftab%3D2%23top",
    "/_lgtm/v1/auth/login?return=%2Fhome&provider=github",
  ]);
});

test("logout posts, clears the user and follows the redirect", async () => {
  const { lgtm, calls } = await load({
    "/_lgtm/v1/auth/me": () => Response.json({ user: pat }),
    "/_lgtm/v1/auth/logout": () =>
      Response.json({ ok: true, redirect: "https://auth.test/logout" }),
  });
  await lgtm.ready;
  const heard: unknown[] = [];
  const stop = lgtm.auth.onChange((user) => heard.push(user));
  await lgtm.auth.logout();
  expect(calls.at(-1)).toMatchObject({
    url: "/_lgtm/v1/auth/logout",
    init: { method: "POST" },
  });
  expect(lgtm.user).toBeNull();
  expect(heard).toEqual([pat, null]);
  expect(assigned).toEqual(["https://auth.test/logout"]);
  stop();
});

test("a platform error becomes an LgtmError with its code", async () => {
  const { lgtm, LgtmError } = await load({
    "/_lgtm/v1/ai/chat": () =>
      Response.json(
        { error: { code: "auth_required", message: "Sign in" } },
        { status: 401 },
      ),
  });
  const err = await lgtm.call("/ai/chat").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LgtmError);
  expect(err).toMatchObject({ code: "auth_required", status: 401 });
});
