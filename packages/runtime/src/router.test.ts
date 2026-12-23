import { expect, test } from "vitest";
import { createRouter } from "./router.ts";

const match = createRouter([
  { pattern: "/api/todos/[id]", target: "one" },
  { pattern: "/api/todos/new", target: "new" },
  { pattern: "/api/todos", target: "list" },
  { pattern: "/api/files/[...path]", target: "files" },
  { pattern: "/api/a.b", target: "dot" },
]);

test("matches static, param and rest segments", () => {
  expect(match("/api/todos")).toEqual({ target: "list", params: {} });
  expect(match("/api/todos/")).toEqual({ target: "list", params: {} });
  expect(match("/api/todos/42")).toEqual({
    target: "one",
    params: { id: "42" },
  });
  expect(match("/api/files/a/b%20c.txt")).toEqual({
    target: "files",
    params: { path: "a/b c.txt" },
  });
});

test("a static segment beats a param", () => {
  expect(match("/api/todos/new")?.target).toBe("new");
});

test("no match, a literal dot, and bad encoding", () => {
  expect(match("/api/nope")).toBeNull();
  expect(match("/api/todos/1/2")).toBeNull();
  expect(match("/api/axb")).toBeNull();
  expect(match("/api/todos/%E0%A4%A")).toBeNull();
});
