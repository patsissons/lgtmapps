import { expect, test } from "vitest";
import { parseConfig } from "../../runtime/src/config.ts";
import {
  storageNeeds,
  target,
  workerSource,
  wranglerConfig,
} from "./generate.ts";

const config = parseConfig({ name: "my-site" });

test("a site deploys to its own Worker and host; a suffix makes a copy", () => {
  expect(target(config, "lgtm.page")).toEqual({
    worker: "lgtm-my-site",
    host: "my-site.lgtm.page",
  });
  expect(target(config, "example.dev", "pr-12")).toEqual({
    worker: "lgtm-my-site-pr-12",
    host: "my-site-pr-12.example.dev",
  });
  expect(() => target(config, "lgtm.page", "a.b")).toThrow(/preview name/);
  expect(() => target(config, "lgtm.page", "")).toThrow(/preview name/);
});

test("the Worker entry imports the runtime, lgtm.json and each API file", () => {
  const source = workerSource([
    { pattern: "/api/hello", file: "api/hello.js" },
    { pattern: "/api/todos/[id]", file: "api/todos/[id].js" },
  ]);
  expect(source).toContain('import config from "../lgtm.json";');
  expect(source).toContain('import * as route1 from "../api/todos/[id].js";');
  expect(source).toContain('{ pattern: "/api/todos/[id]", module: route1 },');
});

test("the Worker entry lists pages apart from API routes", () => {
  const source = workerSource(
    [{ pattern: "/api/hello", file: "api/hello.js" }],
    [{ pattern: "/[name]", file: "pages/[name].js" }],
  );
  expect(source).toContain('import * as page0 from "../pages/[name].js";');
  expect(source).toContain("  pages: [");
  expect(source).toContain('{ pattern: "/[name]", module: page0 },');
  expect(workerSource([])).not.toContain("pages:");
});

test("a public site with pages runs the Worker for every path", () => {
  const withPages = wranglerConfig({
    config,
    target: target(config, "lgtm.page"),
    authIssuer: "https://auth.lgtm.page",
    pages: true,
  }) as { assets: { run_worker_first: unknown } };
  expect(withPages.assets.run_worker_first).toBe(true);
});

test("a public site's files skip the Worker; a gated site's never do", () => {
  const options = {
    target: target(config, "lgtm.page"),
    authIssuer: "https://auth.lgtm.page",
  };
  const open = wranglerConfig({ ...options, config }) as {
    assets: { run_worker_first: unknown };
  };
  expect(open.assets.run_worker_first).toEqual(["/_lgtm/*", "/api", "/api/*"]);
  for (const access of ["signed-in", { allowedUsers: ["a@b.c"] }]) {
    const gated = wranglerConfig({
      ...options,
      config: parseConfig({ name: "my-site", access }),
    }) as {
      assets: { run_worker_first: unknown };
    };
    expect(gated.assets.run_worker_first).toBe(true);
  }
});

test("production gets its custom domain and no dev flag; dev the reverse", () => {
  const options = {
    config,
    target: target(config, "lgtm.page"),
    authIssuer: "https://auth.lgtm.page",
  };
  const live = wranglerConfig(options);
  expect(live.routes).toEqual([
    { pattern: "my-site.lgtm.page", custom_domain: true },
  ]);
  expect(live.vars).toEqual({ LGTM_AUTH_ISSUER: "https://auth.lgtm.page" });
  expect(live.workers_dev).toBe(false);
  const local = wranglerConfig({ ...options, dev: true });
  expect(local.routes).toBeUndefined();
  expect(local.vars).toMatchObject({ LGTM_DEV: "1" });
});

test("storage is bound only when the site asks for it", () => {
  expect(storageNeeds(config, false)).toEqual({ d1: false, r2: false });
  expect(storageNeeds(config, true)).toEqual({ d1: true, r2: false });
  const full = parseConfig({ name: "my-site", db: {}, files: {} });
  expect(storageNeeds(full, false)).toEqual({ d1: true, r2: true });

  const options = {
    config: full,
    target: target(full, "lgtm.page"),
    authIssuer: "https://auth.lgtm.page",
  };
  const bare = wranglerConfig(options);
  expect(bare.d1_databases).toBeUndefined();
  expect(bare.r2_buckets).toBeUndefined();
  const bound = wranglerConfig({
    ...options,
    d1: { name: "lgtm-my-site", id: "abc", migrations: true },
    r2: { bucket: "lgtm-my-site" },
  });
  expect(bound.d1_databases).toEqual([
    {
      binding: "DB",
      database_name: "lgtm-my-site",
      database_id: "abc",
      migrations_dir: "../migrations",
    },
  ]);
  expect(bound.r2_buckets).toEqual([
    { binding: "FILES", bucket_name: "lgtm-my-site" },
  ]);
});
