import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { parseArgs } from "./args.ts";
import { findPages, findRoutes, loadProject, routePattern } from "./project.ts";
import { templateFiles } from "./template.ts";

function site(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "lgtm-test-"));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
  return dir;
}

test("file names become route patterns", () => {
  expect(routePattern("api/hello.js")).toBe("/api/hello");
  expect(routePattern("api/index.js")).toBe("/api");
  expect(routePattern("api/todos/index.ts")).toBe("/api/todos");
  expect(routePattern("api/todos/[id].mjs")).toBe("/api/todos/[id]");
});

test("finds route files and skips helpers, tests and other files", () => {
  const dir = site({
    "api/hello.js": "",
    "api/todos/[id].js": "",
    "api/_lib/db.js": "",
    "api/_util.js": "",
    "api/hello.test.js": "",
    "api/notes.md": "",
  });
  expect(findRoutes(dir)).toEqual([
    { pattern: "/api/hello", file: "api/hello.js" },
    { pattern: "/api/todos/[id]", file: "api/todos/[id].js" },
  ]);
  expect(findRoutes(site({}))).toEqual([]);
});

test("finds pages and maps them to paths outside /api", () => {
  const dir = site({
    "pages/[name].js": "",
    "pages/index.js": "",
    "pages/docs/[...rest].ts": "",
    "pages/_shell.js": "",
  });
  expect(findPages(dir)).toEqual([
    { pattern: "/[name]", file: "pages/[name].js" },
    { pattern: "/docs/[...rest]", file: "pages/docs/[...rest].ts" },
    { pattern: "/", file: "pages/index.js" },
  ]);
  expect(findPages(site({}))).toEqual([]);
  expect(() => findPages(site({ "pages/api/x.js": "" }))).toThrow(
    /belongs to the platform/,
  );
});

test("two files for one route is an error", () => {
  expect(() =>
    findRoutes(site({ "api/todos.js": "", "api/todos/index.js": "" })),
  ).toThrow(/both serve \/api\/todos/);
});

test("the starter template is a valid LGTM site", () => {
  const project = loadProject(
    site(templateFiles("my-site", "https://apps.lgtm.page")),
  );
  expect(project.config.name).toBe("my-site");
  expect(project.routes).toEqual([
    { pattern: "/api/hello", file: "api/hello.js" },
  ]);
});

test("explains a missing or broken lgtm.json", () => {
  expect(() => loadProject(site({}))).toThrow(/No lgtm.json/);
  expect(() =>
    loadProject(site({ "lgtm.json": "{", "site/index.html": "" })),
  ).toThrow(/not valid JSON/);
  expect(() => loadProject(site({ "lgtm.json": '{"name":"a"}' }))).toThrow(
    /No site\/ folder/,
  );
  expect(() =>
    loadProject(
      site({ "lgtm.json": '{"name":"a","nope":1}', "site/index.html": "" }),
    ),
  ).toThrow(/unknown key/);
});

test("parses flags and positionals", () => {
  expect(
    parseArgs(
      ["a", "--name", "pr-1", "--yes", "b", "--port=9000", "--no-wait"],
      ["yes"],
    ),
  ).toEqual({
    positional: ["a", "b"],
    flags: { name: "pr-1", yes: true, port: "9000", "no-wait": true },
  });
});
