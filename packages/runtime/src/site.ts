import { checkAccess } from "./access.ts";
import { handleAi } from "./ai.ts";
import { currentUser, handleAuth, type AuthEnv, type User } from "./auth.ts";
import { isExported, parseConfig, type SiteConfig } from "./config.ts";
import { DocStore, handleDb } from "./db.ts";
import { handleFiles } from "./files.ts";
import type { Publication } from "./event-log.ts";
import { handleRealtime, publish } from "./realtime.ts";
import { errorResponse, HttpError, json, page, redirect } from "./http.ts";
import { createRouter, type Params } from "./router.ts";
import { API_PREFIX, RUNTIME_VERSION } from "./version.ts";

/** The bindings every LGTM site has; its own secrets sit beside them. */
export interface SiteEnv extends AuthEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
  /** The site's D1 database, when lgtm.json has `db` or there are migrations. */
  DB?: D1Database;
  /** The site's R2 bucket, when lgtm.json has `files`. */
  FILES?: R2Bucket;
  /** The Durable Object namespace behind realtime channels. */
  REALTIME?: DurableObjectNamespace;
  [binding: string]: unknown;
}

/** What an API route handler receives. */
export interface RouteContext {
  request: Request;
  url: URL;
  /** `[id]` and `[...rest]` segments of the route's file name. */
  params: Params;
  /** The signed-in user, or null. */
  user: User | null;
  /** Bindings and secrets of this LGTM site. */
  env: SiteEnv;
  /** The site's D1 database for raw SQL; null if the site has none. */
  db: D1Database | null;
  /** The document store behind `lgtm.db`, without its access rules. */
  docs: DocStore | null;
  /** The site's R2 bucket; null if the site has none. */
  files: R2Bucket | null;
  /** Publishes to a realtime channel from server code; no rule applies. */
  realtime: {
    publish(channel: string, event: string, data?: unknown): Promise<void>;
  };
  /** The signed-in user; answers 401 `auth_required` when there is none. */
  requireUser(): User;
  json(
    body: unknown,
    init?: { status?: number; headers?: HeadersInit },
  ): Response;
  /** Stops the handler with `{ error: { code, message } }`. */
  error(status: number, code: string, message: string): never;
  waitUntil(promise: Promise<unknown>): void;
  /** A file from `site/` by its path, e.g. `/` for index.html. */
  asset(path: string): Promise<Response>;
}

export type RouteHandler = (ctx: RouteContext) => unknown;

/** An `api/*.js` file: a handler per HTTP method, or `default` for all. */
export type RouteModule = Partial<Record<string, unknown>>;

export interface SiteDefinition {
  /** The parsed contents of lgtm.json. */
  config: unknown;
  /** One entry per file under `api/`, made by the CLI. */
  routes?: { pattern: string; module: RouteModule }[];
  /**
   * One entry per file under `pages/`: handlers for paths outside `/api`
   * that no file in `site/` serves.
   */
  pages?: { pattern: string; module: RouteModule }[];
  fetcher?: typeof fetch;
}

interface Execution {
  waitUntil(promise: Promise<unknown>): void;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

function wantsHtml(request: Request): boolean {
  return (
    request.method === "GET" &&
    (request.headers.get("accept") ?? "").includes("text/html")
  );
}

function fail(status: number, code: string, message: string): never {
  throw new HttpError(status, code, message);
}

/** Builds the Worker of an LGTM site from its config and API routes. */
export function createSite(definition: SiteDefinition) {
  const config: SiteConfig = parseConfig(definition.config);
  const match = createRouter(
    (definition.routes ?? []).map((route) => ({
      pattern: route.pattern,
      target: route.module,
    })),
  );
  const pages = definition.pages ?? [];
  const matchPage =
    pages.length > 0
      ? createRouter(
          pages.map((route) => ({
            pattern: route.pattern,
            target: route.module,
          })),
        )
      : null;
  const authOptions = {
    clientId: config.auth.clientId,
    fetcher: definition.fetcher,
  };

  async function handle(
    request: Request,
    env: SiteEnv,
    execution: Execution,
  ): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const platform =
      pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`);

    // A cookie-authenticated write must come from the site's own pages.
    if (!SAFE_METHODS.has(request.method)) {
      const origin = request.headers.get("origin");
      if (origin !== null && origin !== url.origin) {
        return errorResponse(
          403,
          "cross_origin",
          "Writes must come from this site",
        );
      }
    }

    if (platform) {
      const path = pathname.slice(API_PREFIX.length + 1);
      if (path === "health")
        return json({ ok: true, runtime: RUNTIME_VERSION, site: config.name });
      if (path.startsWith("auth/")) {
        return handleAuth(
          request,
          env,
          url,
          path.slice("auth/".length),
          API_PREFIX,
          authOptions,
        );
      }
    }

    // Exported files are for other sites to load, so they are public and
    // readable from any origin, whatever this site's own access rule says.
    if (
      (request.method === "GET" || request.method === "HEAD") &&
      isExported(config.exports, pathname)
    ) {
      const asset = await env.ASSETS.fetch(request);
      const headers = new Headers(asset.headers);
      headers.set("access-control-allow-origin", "*");
      headers.set("cross-origin-resource-policy", "cross-origin");
      return new Response(asset.body, { status: asset.status, headers });
    }
    if (platform && pathname === `${API_PREFIX}/exports`) {
      return json(
        { exports: config.exports },
        { headers: { "access-control-allow-origin": "*" } },
      );
    }

    const user = await currentUser(request, env);
    const decision = checkAccess(config.access, user);
    if (decision === "sign-in") {
      if (wantsHtml(request)) {
        const back = encodeURIComponent(pathname + url.search);
        return redirect(`${API_PREFIX}/auth/login?return=${back}`);
      }
      return errorResponse(401, "auth_required", "Sign in to use this site");
    }
    if (decision === "forbidden") {
      if (wantsHtml(request)) {
        return page(
          "No access",
          "<p>Your account is not on this site's list.</p>",
          403,
        );
      }
      return errorResponse(
        403,
        "user_not_allowed",
        "Your account may not use this site",
      );
    }

    const realtime = (env.REALTIME ?? null) as
      Parameters<typeof publish>[0] | null;
    const send = async (channel: string, publication: Publication) => {
      if (!realtime)
        throw new HttpError(
          503,
          "realtime_not_configured",
          "This LGTM site has no realtime",
        );
      await publish(realtime, channel, publication);
    };
    // Every change to a document is announced on its collection's channel.
    const docs = env.DB
      ? new DocStore(env.DB, (change) => {
          if (!realtime) return;
          const announced = send(`db:${change.collection}`, {
            event: change.type,
            data: change.doc,
            to: change.doc.owner,
          }).catch((err: unknown) =>
            console.warn("lgtm: change not announced", err),
          );
          execution.waitUntil(announced);
        })
      : null;
    if (platform) {
      const path = pathname.slice(API_PREFIX.length + 1);
      if (path.startsWith("db/")) {
        return handleDb(
          request,
          url,
          path.slice("db/".length),
          docs,
          config,
          user,
        );
      }
      if (path.startsWith("ai/")) {
        return handleAi(
          request,
          url,
          path.slice("ai/".length),
          env as never,
          config,
          user,
          {
            fetcher: definition.fetcher,
            waitUntil: (promise) => execution.waitUntil(promise),
          },
        );
      }
      if (path.startsWith("rt/")) {
        return handleRealtime(
          request,
          url,
          decodeURIComponent(path.slice("rt/".length)),
          realtime,
          config,
          user,
        );
      }
      if (path === "files" || path.startsWith("files/")) {
        return handleFiles(
          request,
          url,
          path.slice("files/".length),
          API_PREFIX,
          env.FILES ?? null,
          config,
          user,
        );
      }
      return errorResponse(404, "not_found", "No such route");
    }

    const context = (params: Params): RouteContext => ({
      request,
      url,
      params,
      user,
      env,
      db: env.DB ?? null,
      docs,
      files: env.FILES ?? null,
      realtime: {
        publish: (channel, event, data) => send(channel, { event, data }),
      },
      requireUser: () => user ?? fail(401, "auth_required", "Sign in first"),
      json,
      error: fail,
      waitUntil: (promise) => execution.waitUntil(promise),
      asset: (path) => env.ASSETS.fetch(new Request(new URL(path, url.origin))),
    });

    if (pathname === "/api" || pathname.startsWith("/api/")) {
      const found = match(pathname);
      if (!found) return errorResponse(404, "not_found", "No such route");
      const handler = found.target[request.method] ?? found.target.default;
      if (typeof handler !== "function") {
        const allow = METHODS.filter(
          (method) => typeof found.target[method] === "function",
        );
        return errorResponse(405, "method_not_allowed", "Method not allowed", {
          allow: allow.join(", "),
        });
      }
      const result = await (handler as RouteHandler)(context(found.params));
      if (result instanceof Response) return result;
      if (result === undefined) return new Response(null, { status: 204 });
      return json(result);
    }

    const asset = await env.ASSETS.fetch(request);
    // A file in site/ always wins; a page only answers where there is none.
    if (asset.status !== 404 || !matchPage) return asset;
    const found = matchPage(pathname);
    const head = request.method === "HEAD";
    const handler =
      found &&
      (found.target[request.method] ??
        (head ? found.target.GET : undefined) ??
        found.target.default);
    if (!found || typeof handler !== "function") return asset;
    const result = await (handler as RouteHandler)(context(found.params));
    // A page that answers nothing leaves the path to the 404 page.
    if (result === undefined || result === null) return asset;
    const response = result instanceof Response ? result : json(result);
    return head ? new Response(null, response) : response;
  }

  return {
    config,
    async fetch(
      request: Request,
      env: SiteEnv,
      execution: Execution,
    ): Promise<Response> {
      try {
        return await handle(request, env, execution);
      } catch (err) {
        if (err instanceof HttpError)
          return errorResponse(err.status, err.code, err.message);
        console.error("lgtm: unhandled error", err);
        return errorResponse(500, "internal_error", "Something went wrong");
      }
    },
  };
}
