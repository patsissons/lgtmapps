import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseConfig, type SiteConfig } from "../../runtime/src/config.ts";

export interface ApiRoute {
  /** `/api/todos/[id]` */
  pattern: string;
  /** Path of the file, relative to the site's folder, with `/` separators. */
  file: string;
}

export interface Project {
  dir: string;
  config: SiteConfig;
  routes: ApiRoute[];
  /** `pages/[name].js` -> `/[name]`: handlers for paths no file serves. */
  pages: ApiRoute[];
  /** Whether the site has a `migrations/` folder of D1 SQL files. */
  hasMigrations: boolean;
}

const ROUTE_FILE = /\.(?:js|mjs|ts)$/;

/** `api/todos/[id].js` -> `/api/todos/[id]`; `index` names its folder. */
export function routePattern(file: string): string {
  const segments = file.replace(ROUTE_FILE, "").split("/");
  if (segments[segments.length - 1] === "index") segments.pop();
  return `/${segments.join("/")}`;
}

function walk(dir: string, relative: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    // `_helpers.js` and `_lib/` are the site's own modules, not routes.
    if (entry.name.startsWith("_") || entry.name.startsWith(".")) continue;
    const path = `${relative}/${entry.name}`;
    if (entry.isDirectory()) walk(join(dir, entry.name), path, out);
    else if (ROUTE_FILE.test(entry.name) && !/\.test\.[a-z]+$/.test(entry.name))
      out.push(path);
  }
}

/** Paths the platform and `api/` own; a page may not sit on them. */
const TAKEN = /^\/(?:api|_lgtm)(?:\/|$)/;

function unique(routes: ApiRoute[]): ApiRoute[] {
  const seen = new Map<string, string>();
  for (const route of routes) {
    const other = seen.get(route.pattern);
    if (other)
      throw new Error(`${other} and ${route.file} both serve ${route.pattern}`);
    seen.set(route.pattern, route.file);
  }
  return routes;
}

export function findRoutes(siteDir: string): ApiRoute[] {
  const files: string[] = [];
  if (existsSync(join(siteDir, "api")))
    walk(join(siteDir, "api"), "api", files);
  return unique(
    files.sort().map((file) => ({ pattern: routePattern(file), file })),
  );
}

/** `pages/[name].js` -> `/[name]`, `pages/index.js` -> `/`. */
export function findPages(siteDir: string): ApiRoute[] {
  const files: string[] = [];
  if (existsSync(join(siteDir, "pages")))
    walk(join(siteDir, "pages"), "pages", files);
  const pages = files.sort().map((file) => ({
    pattern: routePattern(file.slice("pages/".length)),
    file,
  }));
  for (const page of pages) {
    if (TAKEN.test(page.pattern)) {
      throw new Error(
        `${page.file} would serve ${page.pattern}, which belongs to the platform. Put API routes in api/.`,
      );
    }
  }
  return unique(pages);
}

export function loadProject(dir: string): Project {
  const path = join(dir, "lgtm.json");
  if (!existsSync(path)) {
    throw new Error(
      `No lgtm.json in ${dir}. Run this inside an LGTM site, or "lgtm new <name>" to make one.`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`lgtm.json is not valid JSON: ${(err as Error).message}`, {
      cause: err,
    });
  }
  if (!existsSync(join(dir, "site")))
    throw new Error(`No site/ folder in ${dir}.`);
  const migrations = join(dir, "migrations");
  const hasMigrations =
    existsSync(migrations) &&
    readdirSync(migrations).some((file) => file.endsWith(".sql"));
  return {
    dir,
    config: parseConfig(raw),
    routes: findRoutes(dir),
    pages: findPages(dir),
    hasMigrations,
  };
}
