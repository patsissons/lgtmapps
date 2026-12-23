import { afterEach, expect, test, vi } from "vitest";
import { collection, files } from "./data.ts";

afterEach(() => vi.unstubAllGlobals());

function stub(respond: () => Response = () => Response.json({ ok: true })) {
  const calls: {
    url: string;
    method: string;
    body?: unknown;
    type?: string | null;
  }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    calls.push({
      url,
      method: init.method ?? "GET",
      body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
      type: new Headers(init.headers).get("content-type"),
    });
    return respond();
  });
  return calls;
}

test("collection calls map onto the database API", async () => {
  const calls = stub();
  const posts = collection("posts");
  await posts.list();
  await posts.list({
    limit: 5,
    order: "updated",
    where: { tag: "a" },
    mine: true,
    cursor: "c",
  });
  await posts.create({ title: "Hi" }, { id: "p1" });
  await posts.update("p 1", { title: "Yo" });
  await posts.replace("p1", { title: "Yo" });
  await posts.delete("p1");
  expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
    "GET /_lgtm/v1/db/posts",
    "GET /_lgtm/v1/db/posts?limit=5&order=updated&where=%7B%22tag%22%3A%22a%22%7D&owner=me&cursor=c",
    "POST /_lgtm/v1/db/posts",
    "PATCH /_lgtm/v1/db/posts/p%201",
    "PUT /_lgtm/v1/db/posts/p1",
    "DELETE /_lgtm/v1/db/posts/p1",
  ]);
  expect(calls[2].body).toEqual({ data: { title: "Hi" }, id: "p1" });
  expect(calls[3].body).toEqual({ data: { title: "Yo" } });
});

test("get returns null for a missing document and throws anything else", async () => {
  stub(() =>
    Response.json(
      { error: { code: "not_found", message: "x" } },
      { status: 404 },
    ),
  );
  expect(await collection("posts").get("nope")).toBeNull();
  stub(() =>
    Response.json(
      { error: { code: "forbidden", message: "x" } },
      { status: 403 },
    ),
  );
  await expect(collection("posts").get("x")).rejects.toMatchObject({
    code: "forbidden",
  });
});

test("file calls map onto the files API", async () => {
  const calls = stub();
  await files.put("notes/a b.txt", "hello");
  await files.put("pics/a.png", new Blob(["x"], { type: "image/png" }));
  await files.put("raw.bin", new Blob(["x"]), { type: "application/x-thing" });
  await files.list("pics/");
  await files.delete("pics/a.png");
  expect(
    calls.map((c) => `${c.method} ${c.url} ${c.type ?? ""}`.trim()),
  ).toEqual([
    "PUT /_lgtm/v1/files/notes/a%20b.txt text/plain",
    "PUT /_lgtm/v1/files/pics/a.png image/png",
    "PUT /_lgtm/v1/files/raw.bin application/x-thing",
    "GET /_lgtm/v1/files?prefix=pics%2F",
    "DELETE /_lgtm/v1/files/pics/a.png",
  ]);
  expect(files.url("pics/a b.png")).toBe("/_lgtm/v1/files/pics/a%20b.png");
});
