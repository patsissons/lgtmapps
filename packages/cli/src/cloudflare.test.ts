import { expect, test } from "vitest";
import {
  deleteD1,
  deleteR2,
  ensureD1,
  ensureR2,
  workerSecretNames,
  type Cloudflare,
} from "./cloudflare.ts";

/** A pretend Cloudflare API holding D1 databases and R2 buckets. */
function fakeCloudflare() {
  const d1 = new Map<string, string>();
  const r2 = new Map<string, string[]>();
  const log: string[] = [];
  const ok = (result: unknown) => Response.json({ success: true, result });
  const missing = () =>
    Response.json(
      { success: false, errors: [{ code: 1, message: "not found" }] },
      { status: 404 },
    );
  const fetcher = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const path = url.pathname.replace("/client/v4/accounts/acct", "");
    log.push(`${method} ${path}`);
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer tok");
    if (path === "/d1/database" && method === "GET") {
      // Like the real API, the name filter is a substring match.
      const q = url.searchParams.get("name")!;
      return ok(
        [...d1]
          .filter(([name]) => name.includes(q))
          .map(([name, uuid]) => ({ name, uuid })),
      );
    }
    if (path === "/d1/database" && method === "POST") {
      const { name } = JSON.parse(String(init.body)) as { name: string };
      d1.set(name, `id-${name}`);
      return ok({ uuid: `id-${name}` });
    }
    const d1Delete = /^\/d1\/database\/id-(.+)$/.exec(path);
    if (d1Delete && method === "DELETE")
      return d1.delete(d1Delete[1]) ? ok(null) : missing();
    if (path === "/r2/buckets" && method === "POST") {
      r2.set((JSON.parse(String(init.body)) as { name: string }).name, []);
      return ok({});
    }
    const bucket = /^\/r2\/buckets\/([^/]+)(\/objects(?:\/(.+))?)?$/.exec(path);
    if (bucket) {
      const objects = r2.get(bucket[1]);
      if (!objects) return missing();
      if (!bucket[2]) {
        if (method === "DELETE") {
          if (objects.length > 0)
            return Response.json(
              { success: false, errors: [{ code: 2, message: "not empty" }] },
              { status: 409 },
            );
          r2.delete(bucket[1]);
        }
        return ok({});
      }
      if (method === "GET")
        return ok(objects.slice(0, 2).map((key) => ({ key })));
      objects.splice(objects.indexOf(decodeURIComponent(bucket[3])), 1);
      return ok({});
    }
    if (path === "/workers/scripts/lgtm-a/secrets")
      return ok([{ name: "LGTM_SESSION_SECRET" }]);
    return missing();
  }) as typeof fetch;
  const account: Cloudflare = { token: "tok", accountId: "acct", fetcher };
  return { account, d1, r2, log };
}

test("a database is created once and then found by its exact name", async () => {
  const { account, d1, log } = fakeCloudflare();
  d1.set("lgtm-site-pr-1", "id-other");
  expect(await ensureD1(account, "lgtm-site")).toBe("id-lgtm-site");
  expect(await ensureD1(account, "lgtm-site")).toBe("id-lgtm-site");
  expect(log.filter((line) => line.startsWith("POST"))).toHaveLength(1);
  expect(await deleteD1(account, "lgtm-site")).toBe(true);
  expect(await deleteD1(account, "lgtm-site")).toBe(false);
  // The preview's database, whose name merely contains this one, is untouched.
  expect([...d1.keys()]).toEqual(["lgtm-site-pr-1"]);
});

test("a bucket is created once, and emptied before it is deleted", async () => {
  const { account, r2, log } = fakeCloudflare();
  await ensureR2(account, "lgtm-site");
  await ensureR2(account, "lgtm-site");
  expect(log.filter((line) => line.startsWith("POST"))).toHaveLength(1);
  r2.get("lgtm-site")!.push("a.txt", "dir/b c.txt", "d.txt");
  expect(await deleteR2(account, "lgtm-site")).toBe(true);
  expect(r2.has("lgtm-site")).toBe(false);
  expect(await deleteR2(account, "lgtm-site")).toBe(false);
});

test("a Worker that does not exist yet has no secrets", async () => {
  const { account } = fakeCloudflare();
  expect(await workerSecretNames(account, "lgtm-a")).toEqual([
    "LGTM_SESSION_SECRET",
  ]);
  expect(await workerSecretNames(account, "lgtm-new")).toEqual([]);
});

test("an API failure says what Cloudflare said", async () => {
  const { account } = fakeCloudflare();
  await expect(
    ensureR2(
      {
        ...account,
        fetcher: (async () =>
          Response.json(
            {
              success: false,
              errors: [{ code: 9, message: "token lacks R2" }],
            },
            { status: 403 },
          )) as typeof fetch,
      },
      "x",
    ),
  ).rejects.toThrow("Cloudflare: token lacks R2");
});
