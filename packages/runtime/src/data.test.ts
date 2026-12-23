import { beforeEach, expect, test } from "vitest";
import { SESSION_COOKIE, SESSION_TTL } from "./auth.ts";
import { parseConfig } from "./config.ts";
import { seal } from "./crypto.ts";
import { DocStore } from "./db.ts";
import { isValidPath, ruleFor } from "./files.ts";
import { createSite, type RouteContext, type SiteEnv } from "./site.ts";
import { fakeD1, fakeR2 } from "./test-bindings.ts";

const ORIGIN = "https://my-site.lgtm.page";
const SECRET = "test-secret-test-secret-test-secret";
const pat = { id: "github:1", email: "pat@example.com", emailVerified: true };
const sam = { id: "github:2", email: "sam@example.com", emailVerified: true };
const eve = { id: "github:3", email: "eve@evil.io", emailVerified: true };

const CONFIG = {
  name: "my-site",
  db: {
    collections: {
      posts: {
        read: "public",
        create: "user",
        update: "owner",
        delete: "owner",
      },
      diary: {
        read: "owner",
        create: "user",
        update: "owner",
        delete: "owner",
      },
      guestbook: { read: "public", create: "public" },
      staff: {
        read: { allowedUsers: ["*@example.com"] },
        create: { allowedUsers: ["*@example.com"] },
      },
      wiki: { read: "user", create: "user", update: "user", delete: "user" },
      audit: {},
    },
  },
  files: {
    rules: {
      "": { read: "owner", write: "owner" },
      "public/": {
        read: "public",
        write: "user",
        maxBytes: 20,
        types: ["image/*", "text/plain"],
      },
      "public/locked/": { read: "public" },
    },
  },
};

let env: SiteEnv;
beforeEach(() => {
  env = {
    ASSETS: { fetch: async () => new Response("asset") },
    LGTM_SESSION_SECRET: SECRET,
    DB: fakeD1(),
    FILES: fakeR2(),
  };
});

type Who = typeof pat | null;

async function call(
  who: Who,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const worker = createSite({
    config: CONFIG,
    routes: [
      {
        pattern: "/api/audit",
        module: {
          POST: async (ctx: RouteContext) =>
            ctx.docs!.create("audit", { by: ctx.requireUser().id }),
          GET: async (ctx: RouteContext) =>
            (await ctx
              .db!.prepare("SELECT count(*) AS n FROM _lgtm_docs")
              .first())!,
        },
      },
    ],
  });
  const all = new Headers(headers);
  if (who) {
    const session = await seal(SECRET, "session", {
      ...who,
      exp: Math.floor(Date.now() / 1000) + SESSION_TTL,
    });
    all.set("cookie", `${SESSION_COOKIE}=${session}`);
  }
  const init: RequestInit = { method, headers: all };
  if (body instanceof Uint8Array || typeof body === "string") {
    init.body = body;
    all.set(
      "content-length",
      String(
        typeof body === "string"
          ? new TextEncoder().encode(body).length
          : body.length,
      ),
    );
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), env, {
    waitUntil: () => {},
  });
}

const db = (who: Who, method: string, path: string, body?: unknown) =>
  call(who, method, `/_lgtm/v1/db/${path}`, body);
const files = (
  who: Who,
  method: string,
  path: string,
  body?: Uint8Array | string,
  type = "text/plain",
) =>
  call(
    who,
    method,
    `/_lgtm/v1/files${path}`,
    body,
    body === undefined ? {} : { "content-type": type },
  );

async function code(
  res: Response | Promise<Response>,
): Promise<[number, string | undefined]> {
  const r = await res;
  const body = (await r.json().catch(() => null)) as {
    error?: { code: string };
  } | null;
  return [r.status, body?.error?.code];
}

test("creates, reads, replaces, merges and deletes a document", async () => {
  let res = await db(pat, "POST", "posts", {
    data: { title: "Hi", tags: ["a"] },
  });
  expect(res.status).toBe(201);
  const made = (await res.json()) as {
    id: string;
    owner: string;
    created: number;
    updated: number;
  };
  expect(made).toMatchObject({
    owner: "github:1",
    data: { title: "Hi", tags: ["a"] },
  });
  expect(made.created).toBe(made.updated);

  expect(
    await (await db(null, "GET", `posts/${made.id}`)).json(),
  ).toMatchObject({ id: made.id, data: { title: "Hi" } });
  res = await db(pat, "PATCH", `posts/${made.id}`, { data: { body: "text" } });
  const patched = (await res.json()) as { updated: number; data: unknown };
  expect(patched.data).toEqual({ title: "Hi", tags: ["a"], body: "text" });
  expect(patched.updated).toBeGreaterThan(made.updated);
  res = await db(pat, "PUT", `posts/${made.id}`, { data: { title: "New" } });
  expect(((await res.json()) as { data: unknown }).data).toEqual({
    title: "New",
  });
  expect((await db(pat, "DELETE", `posts/${made.id}`)).status).toBe(200);
  expect(await code(db(null, "GET", `posts/${made.id}`))).toEqual([
    404,
    "not_found",
  ]);
});

test("a chosen id is kept, and taken ids conflict", async () => {
  expect(
    (await db(pat, "POST", "posts", { id: "first", data: {} })).status,
  ).toBe(201);
  expect(
    await code(db(sam, "POST", "posts", { id: "first", data: {} })),
  ).toEqual([409, "conflict"]);
  expect(
    await code(db(pat, "POST", "posts", { id: "bad id", data: {} })),
  ).toEqual([400, "invalid_request"]);
  // The same id in another collection is a different document.
  expect(
    (await db(pat, "POST", "wiki", { id: "first", data: {} })).status,
  ).toBe(201);
});

test("create needs whoever the rule says; the caller cannot choose the owner", async () => {
  expect(await code(db(null, "POST", "posts", { data: {} }))).toEqual([
    401,
    "auth_required",
  ]);
  const res = await db(pat, "POST", "posts", { data: {}, owner: "github:2" });
  expect(((await res.json()) as { owner: string }).owner).toBe("github:1");
  const anon = await db(null, "POST", "guestbook", { data: { note: "hi" } });
  expect(anon.status).toBe(201);
  expect(((await anon.json()) as { owner: null }).owner).toBeNull();
});

test("only the owner may update or delete under an owner rule", async () => {
  const { id } = (await (
    await db(pat, "POST", "posts", { data: { n: 1 } })
  ).json()) as { id: string };
  expect(await code(db(sam, "PUT", `posts/${id}`, { data: { n: 2 } }))).toEqual(
    [403, "forbidden"],
  );
  expect(await code(db(sam, "DELETE", `posts/${id}`))).toEqual([
    403,
    "forbidden",
  ]);
  expect(await code(db(null, "DELETE", `posts/${id}`))).toEqual([
    401,
    "auth_required",
  ]);
  expect(await (await db(null, "GET", `posts/${id}`)).json()).toMatchObject({
    data: { n: 1 },
  });
  // A "user" rule lets any signed-in user change it.
  const wiki = (await (await db(pat, "POST", "wiki", { data: {} })).json()) as {
    id: string;
  };
  expect(
    (await db(sam, "PATCH", `wiki/${wiki.id}`, { data: { by: "sam" } })).status,
  ).toBe(200);
});

test("an owner read rule shows each user only their own documents", async () => {
  const mine = (await (
    await db(pat, "POST", "diary", { data: { day: 1 } })
  ).json()) as { id: string };
  await db(sam, "POST", "diary", { data: { day: 2 } });
  const list = (await (await db(pat, "GET", "diary")).json()) as {
    items: { id: string }[];
  };
  expect(list.items.map((item) => item.id)).toEqual([mine.id]);
  expect(await code(db(sam, "GET", `diary/${mine.id}`))).toEqual([
    404,
    "not_found",
  ]);
  expect(await code(db(null, "GET", "diary"))).toEqual([401, "auth_required"]);
});

test("allowlist, missing rules and undeclared collections", async () => {
  expect((await db(pat, "POST", "staff", { data: {} })).status).toBe(201);
  expect(await code(db(eve, "GET", "staff"))).toEqual([403, "forbidden"]);
  expect(
    await code(db({ ...pat, emailVerified: false }, "GET", "staff")),
  ).toEqual([403, "forbidden"]);
  // guestbook has no update or delete rule: nobody may.
  const { id } = (await (
    await db(null, "POST", "guestbook", { data: {} })
  ).json()) as { id: string };
  expect(await code(db(pat, "DELETE", `guestbook/${id}`))).toEqual([
    403,
    "forbidden",
  ]);
  // audit has no rules at all; only server code reaches it.
  expect(await code(db(pat, "GET", "audit"))).toEqual([403, "forbidden"]);
  expect(await code(db(pat, "GET", "nope"))).toEqual([404, "not_found"]);
  expect(await code(db(pat, "GET", "__proto__"))).toEqual([404, "not_found"]);
  expect(await code(db(pat, "GET", "_lgtm_docs"))).toEqual([404, "not_found"]);
});

test("server code reaches the store and raw SQL without rules", async () => {
  expect((await call(pat, "POST", "/api/audit")).status).toBe(200);
  expect(await (await call(null, "GET", "/api/audit")).json()).toEqual({
    n: 1,
  });
});

test("lists with order, limit, cursor, where and owner=me", async () => {
  const store = new DocStore(env.DB!);
  for (let n = 1; n <= 5; n++) {
    await store.create(
      "posts",
      { n, even: n % 2 === 0, meta: { kind: n < 3 ? "a" : "b" } },
      { id: `p${n}`, owner: n === 5 ? sam.id : pat.id },
    );
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  const ids = async (query: string, who: Who = null) =>
    (
      (await (await db(who, "GET", `posts${query}`)).json()) as {
        items: { id: string }[];
      }
    ).items.map((i) => i.id);
  expect(await ids("")).toEqual(["p5", "p4", "p3", "p2", "p1"]);
  expect(await ids("?order=created")).toEqual(["p1", "p2", "p3", "p4", "p5"]);
  expect(await ids(`?where=${encodeURIComponent('{"even":true}')}`)).toEqual([
    "p4",
    "p2",
  ]);
  expect(
    await ids(`?where=${encodeURIComponent('{"meta.kind":"a","n":2}')}`),
  ).toEqual(["p2"]);
  expect(
    await ids(`?where=${encodeURIComponent('{"missing":null}')}`),
  ).toHaveLength(5);
  expect(await ids("?owner=me", sam)).toEqual(["p5"]);
  expect(await code(db(null, "GET", "posts?owner=me"))).toEqual([
    401,
    "auth_required",
  ]);

  const first = (await (await db(null, "GET", "posts?limit=2")).json()) as {
    items: { id: string }[];
    cursor: string;
  };
  expect(first.items.map((i) => i.id)).toEqual(["p5", "p4"]);
  const second = (await (
    await db(null, "GET", `posts?limit=2&cursor=${first.cursor}`)
  ).json()) as typeof first;
  expect(second.items.map((i) => i.id)).toEqual(["p3", "p2"]);
  const third = (await (
    await db(null, "GET", `posts?limit=2&cursor=${second.cursor}`)
  ).json()) as typeof first;
  expect(third.items.map((i) => i.id)).toEqual(["p1"]);
  expect(third.cursor).toBeNull();

  await store.update("posts", "p1", { n: 1 });
  expect((await ids("?order=-updated"))[0]).toBe("p1");
});

test("bad queries and bodies are refused, and SQL cannot be smuggled in", async () => {
  for (const query of [
    "?limit=0",
    "?limit=x",
    "?order=name",
    "?where=nope",
    "?where=[]",
    "?cursor=zzz",
    `?where=${encodeURIComponent('{"a) OR 1=1 --":1}')}`,
    `?where=${encodeURIComponent('{"a":{"b":1}}')}`,
  ]) {
    expect(await code(db(null, "GET", `posts${query}`)), query).toEqual([
      400,
      "invalid_request",
    ]);
  }
  await db(pat, "POST", "posts", { id: "x", data: { title: "safe" } });
  const tricky = `?where=${encodeURIComponent(JSON.stringify({ title: "' OR '1'='1" }))}`;
  expect(
    (
      (await (await db(null, "GET", `posts${tricky}`)).json()) as {
        items: unknown[];
      }
    ).items,
  ).toEqual([]);
  expect(await code(db(pat, "POST", "posts", { data: [1] }))).toEqual([
    400,
    "invalid_request",
  ]);
  expect(await code(db(pat, "POST", "posts", {}))).toEqual([
    400,
    "invalid_request",
  ]);
  expect(
    await code(call(pat, "POST", "/_lgtm/v1/db/posts", "not json")),
  ).toEqual([400, "invalid_request"]);
  expect(
    await code(
      db(pat, "POST", "posts", { data: { big: "x".repeat(101 * 1024) } }),
    ),
  ).toEqual([413, "too_large"]);
  expect(await code(db(pat, "PUT", "posts/x", { data: "no" }))).toEqual([
    400,
    "invalid_request",
  ]);
  expect(await code(db(pat, "POST", "posts/x", { data: {} }))).toEqual([
    405,
    "method_not_allowed",
  ]);
});

test("without a database binding the API says so", async () => {
  env.DB = undefined;
  expect(await code(db(pat, "GET", "posts"))).toEqual([
    503,
    "db_not_configured",
  ]);
});

test("file paths and rule matching", () => {
  for (const good of ["a.png", "a/b/c.txt", "A-1_2.x"])
    expect(isValidPath(good)).toBe(true);
  for (const bad of [
    "",
    "/a",
    "a/",
    "a//b",
    "../a",
    "a/../b",
    "a/./b",
    "a b",
    "a%2Fb",
    "a\\b",
    "x".repeat(513),
  ]) {
    expect(isValidPath(bad), bad).toBe(false);
  }
  const { rules } = parseConfig(CONFIG).files!;
  expect(ruleFor(rules, "public/locked/x")!.prefix).toBe("public/locked/");
  expect(ruleFor(rules, "public/x")!.prefix).toBe("public/");
  expect(ruleFor(rules, "publicity")!.prefix).toBe("");
  expect(ruleFor([], "x")).toBeNull();
});

test("uploads, serves, lists and deletes a file", async () => {
  let res = await files(pat, "PUT", "/public/a.txt", "hello");
  expect(res.status).toBe(201);
  expect(await res.json()).toMatchObject({
    path: "public/a.txt",
    size: 5,
    type: "text/plain",
    owner: "github:1",
    url: "/_lgtm/v1/files/public/a.txt",
  });
  res = await files(null, "GET", "/public/a.txt");
  expect(await res.text()).toBe("hello");
  expect(res.headers.get("content-type")).toBe("text/plain");
  expect(res.headers.get("content-disposition")).toBe("inline");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("cache-control")).toContain("public");
  expect((await files(sam, "PUT", "/public/a.txt", "again")).status).toBe(200);
  const list = (await (await files(null, "GET", "?prefix=public/")).json()) as {
    items: { path: string }[];
  };
  expect(list.items.map((item) => item.path)).toEqual(["public/a.txt"]);
  expect((await files(sam, "DELETE", "/public/a.txt")).status).toBe(200);
  expect(await code(files(null, "GET", "/public/a.txt"))).toEqual([
    404,
    "not_found",
  ]);
  expect(await code(files(sam, "DELETE", "/public/a.txt"))).toEqual([
    404,
    "not_found",
  ]);
});

test("a file that could run script is only ever a download", async () => {
  for (const [name, type] of [
    ["x.svg", "image/svg+xml"],
    ["x.html", "text/html"],
    ["x.xml", "application/xml"],
    ["x.js", "text/javascript"],
  ]) {
    await files(pat, "PUT", `/${name}`, "<script>alert(1)</script>", type);
    const res = await files(pat, "GET", `/${name}`);
    expect(res.headers.get("content-disposition"), type).toBe("attachment");
    expect(res.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox",
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  }
});

test("size, type and length limits on upload", async () => {
  expect(
    await code(files(pat, "PUT", "/public/big.txt", "x".repeat(21))),
  ).toEqual([413, "too_large"]);
  expect(
    await code(files(pat, "PUT", "/public/a.pdf", "x", "application/pdf")),
  ).toEqual([415, "type_not_allowed"]);
  expect(
    (await files(pat, "PUT", "/public/a.png", "x", "image/png; charset=binary"))
      .status,
  ).toBe(201);
  const noBody = await call(
    pat,
    "PUT",
    "/_lgtm/v1/files/public/none.txt",
    undefined,
    {
      "content-type": "text/plain",
    },
  );
  expect(noBody.status).toBe(411);
  expect(await code(files(pat, "PUT", "/bad path.txt", "x"))).toEqual([
    400,
    "invalid_request",
  ]);
  expect(await code(files(pat, "PUT", "/a%2Fb.txt", "x"))).toEqual([
    400,
    "invalid_request",
  ]);
});

test("owner rules keep each user's files private to them", async () => {
  expect(await code(files(null, "PUT", "/notes.txt", "x"))).toEqual([
    401,
    "auth_required",
  ]);
  await files(pat, "PUT", "/notes.txt", "pat's");
  await files(sam, "PUT", "/sam.txt", "sam's");
  expect(await code(files(sam, "GET", "/notes.txt"))).toEqual([
    404,
    "not_found",
  ]);
  expect(await code(files(sam, "PUT", "/notes.txt", "mine now"))).toEqual([
    403,
    "forbidden",
  ]);
  expect(await code(files(sam, "DELETE", "/notes.txt"))).toEqual([
    403,
    "forbidden",
  ]);
  expect(await (await files(pat, "GET", "/notes.txt")).text()).toBe("pat's");
  expect(await code(files(null, "GET", "/notes.txt"))).toEqual([
    401,
    "auth_required",
  ]);
});

test("a prefix with no write rule is read-only, and a listing shows only what the caller may read", async () => {
  expect(await code(files(pat, "PUT", "/public/locked/x.txt", "x"))).toEqual([
    403,
    "forbidden",
  ]);
  await files(pat, "PUT", "/mine.txt", "x");
  await files(sam, "PUT", "/theirs.txt", "x");
  await files(sam, "PUT", "/public/shared.txt", "x");
  const paths = async (who: Who, query = "") =>
    (
      (await (await files(who, "GET", query)).json()) as {
        items: { path: string }[];
      }
    ).items.map((item) => item.path);
  expect(await paths(pat)).toEqual(["mine.txt", "public/shared.txt"]);
  expect(await paths(sam)).toEqual(["public/shared.txt", "theirs.txt"]);
  expect(await paths(null)).toEqual(["public/shared.txt"]);
  expect(await paths(pat, "?prefix=public/")).toEqual(["public/shared.txt"]);
  expect(await code(files(pat, "GET", "?prefix=../"))).toEqual([
    400,
    "invalid_request",
  ]);
});

test("a site without files or a bucket has no file API", async () => {
  env.FILES = undefined;
  expect(await code(files(pat, "GET", "/x.txt"))).toEqual([
    503,
    "files_not_configured",
  ]);
});

test("rejects malformed db and files config", () => {
  for (const bad of [
    { db: [] },
    { db: { tables: {} } },
    { db: { collections: { "Bad-Name": {} } } },
    { db: { collections: { posts: { read: "anyone" } } } },
    { db: { collections: { posts: { list: "public" } } } },
    { db: { collections: { posts: { read: { allowedUsers: [] } } } } },
    { files: { rules: { "no-slash": {} } } },
    { files: { rules: { "../": {} } } },
    { files: { rules: { "a/": { maxBytes: 0 } } } },
    { files: { rules: { "a/": { maxBytes: 1e12 } } } },
    { files: { rules: { "a/": { types: "image/*" } } } },
    { files: { rules: { "a/": { list: "public" } } } },
  ]) {
    expect(
      () => parseConfig({ name: "a", ...bad }),
      JSON.stringify(bad),
    ).toThrow(/lgtm.json/);
  }
  expect(
    parseConfig({
      name: "a",
      db: { collections: { posts: { create: "owner" } } },
    }).db!.collections.posts,
  ).toEqual({
    read: "none",
    create: "user",
    update: "none",
    delete: "none",
  });
});
