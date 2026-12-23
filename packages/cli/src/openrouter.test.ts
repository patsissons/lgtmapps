import { expect, test } from "vitest";
import {
  deleteKey,
  ensureSiteKey,
  parseLimit,
  parseModels,
  resolveModels,
  type OpenRouter,
} from "./openrouter.ts";

function fakeOpenRouter() {
  const keys: { hash: string; name: string; limit: number }[] = [];
  const log: string[] = [];
  let made = 0;
  const fetcher = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer mgmt");
    const hash = url.pathname.split("/keys/")[1];
    log.push(`${method} ${hash ?? ""}`.trim());
    if (method === "GET") {
      const offset = Number(url.searchParams.get("offset"));
      return Response.json({ data: keys.slice(offset, offset + 2) });
    }
    if (method === "POST") {
      const body = JSON.parse(String(init.body)) as {
        name: string;
        limit: number;
        limit_reset: string;
      };
      expect(body.limit_reset).toBe("monthly");
      const key = { hash: `h${++made}`, name: body.name, limit: body.limit };
      keys.push(key);
      return Response.json({ data: key, key: `sk-or-${key.hash}` });
    }
    const index = keys.findIndex((key) => key.hash === hash);
    if (index < 0)
      return Response.json(
        { error: { message: "no such key" } },
        { status: 404 },
      );
    if (method === "PATCH")
      keys[index].limit = (
        JSON.parse(String(init.body)) as { limit: number }
      ).limit;
    if (method === "DELETE") keys.splice(index, 1);
    return Response.json({ data: {} });
  }) as typeof fetch;
  const account: OpenRouter = { managementKey: "mgmt", fetcher };
  return { account, keys, log };
}

test("a site's key is minted once with its cap, then left alone", async () => {
  const { account, keys, log } = fakeOpenRouter();
  // Other keys fill the first pages, so the lookup has to page.
  for (const name of ["a", "b", "c"])
    await ensureSiteKey(account, name, 1, false);
  expect(await ensureSiteKey(account, "lgtm-site", 5, false)).toBe("sk-or-h4");
  expect(keys.at(-1)).toEqual({ hash: "h4", name: "lgtm-site", limit: 5 });
  log.length = 0;
  expect(await ensureSiteKey(account, "lgtm-site", 5, true)).toBeNull();
  expect(log.filter((line) => !line.startsWith("GET"))).toEqual([]);
});

test("a changed cap is applied to the existing key", async () => {
  const { account, keys } = fakeOpenRouter();
  await ensureSiteKey(account, "lgtm-site", 5, false);
  expect(await ensureSiteKey(account, "lgtm-site", 2, true)).toBeNull();
  expect(keys[0].limit).toBe(2);
});

test("a key whose secret the Worker lost is replaced, not duplicated", async () => {
  const { account, keys } = fakeOpenRouter();
  await ensureSiteKey(account, "lgtm-site", 5, false);
  expect(await ensureSiteKey(account, "lgtm-site", 5, false)).toBe("sk-or-h2");
  expect(keys.map((key) => key.hash)).toEqual(["h2"]);
});

test("deleting removes only the key with that exact name", async () => {
  const { account, keys } = fakeOpenRouter();
  await ensureSiteKey(account, "lgtm-site", 5, false);
  await ensureSiteKey(account, "lgtm-site-pr-1", 1, false);
  expect(await deleteKey(account, "lgtm-site-pr-1")).toBe(true);
  expect(await deleteKey(account, "lgtm-site-pr-1")).toBe(false);
  expect(keys.map((key) => key.name)).toEqual(["lgtm-site"]);
});

test("an API failure says what OpenRouter said", async () => {
  const fetcher = (async () =>
    Response.json(
      { error: { message: "bad management key" } },
      { status: 401 },
    )) as typeof fetch;
  await expect(
    ensureSiteKey({ managementKey: "mgmt", fetcher }, "x", 1, false),
  ).rejects.toThrow("OpenRouter: bad management key");
});

test("model aliases come from the owner's setting, and a site cannot go beyond them", () => {
  const setting = "fast=vendor/small-1, smart = other/big:free ,";
  expect(parseModels(setting)).toEqual({
    fast: "vendor/small-1",
    smart: "other/big:free",
  });
  expect(parseModels(undefined)).toEqual({});
  expect(resolveModels(["smart"], setting)).toEqual({
    smart: "other/big:free",
  });
  expect(() => resolveModels(["fast", "huge"], setting)).toThrow(
    /huge, which LGTM_AI_MODELS does not allow \(allowed: fast, smart\)/,
  );
  expect(() => resolveModels(["fast"], undefined)).toThrow(/allowed: none/);
  expect(() => resolveModels(["__proto__"], setting)).toThrow(/does not allow/);
  for (const bad of ["fast", "=x", "Fast=x", "fast=has space", 'fast=x"y']) {
    expect(() => parseModels(bad), bad).toThrow(/LGTM_AI_MODELS/);
  }
});

test("a spend cap must be a positive amount", () => {
  expect(parseLimit("5", "X")).toBe(5);
  expect(parseLimit("0.5", "X")).toBe(0.5);
  for (const bad of [undefined, "", "0", "-1", "lots", "1e9"])
    expect(() => parseLimit(bad, "X")).toThrow(/X must be/);
});
