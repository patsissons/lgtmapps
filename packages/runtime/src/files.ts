import { globMatch } from "./access.ts";
import type { User } from "./auth.ts";
import type { FileRule, SiteConfig } from "./config.ts";
import { errorResponse, HttpError, json } from "./http.ts";
import { applyRule } from "./rules.ts";

/** What the files API says about one stored file. */
export interface FileInfo {
  path: string;
  size: number;
  type: string;
  /** Milliseconds since the epoch. */
  updated: number;
  owner: string | null;
  /** Where a browser can load it from, on this site. */
  url: string;
}

const PATH = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const MAX_PATH = 512;

/**
 * Types a browser may show in place. Everything else, and above all SVG,
 * HTML and XML, which can run script on the site's origin, is a download.
 */
const INLINE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "audio/*",
  "video/*",
  "application/pdf",
  "application/json",
  "text/plain",
  "text/csv",
  "text/markdown",
];

export function isValidPath(path: string): boolean {
  return (
    path.length <= MAX_PATH &&
    PATH.test(path) &&
    !path.split("/").some((part) => part === "." || part === "..")
  );
}

/** The most specific rule covering a path; rules are sorted longest first. */
export function ruleFor(
  rules: readonly FileRule[],
  path: string,
): FileRule | null {
  return rules.find((rule) => path.startsWith(rule.prefix)) ?? null;
}

function baseType(header: string | null): string {
  return (
    (header ?? "application/octet-stream").split(";")[0].trim().toLowerCase() ||
    "application/octet-stream"
  );
}

function info(object: R2Object, prefix: string): FileInfo {
  return {
    path: object.key,
    size: object.size,
    type: object.httpMetadata?.contentType ?? "application/octet-stream",
    updated: object.uploaded.getTime(),
    owner: object.customMetadata?.owner ?? null,
    url: `${prefix}/files/${object.key}`,
  };
}

function refuse(result: "sign-in" | "deny"): never {
  if (result === "sign-in")
    throw new HttpError(401, "auth_required", "Sign in first");
  throw new HttpError(403, "forbidden", "This site does not allow that");
}

/**
 * The browser's file API under `<prefix>/files/`, backed by the site's R2
 * bucket. Only prefixes with a rule in lgtm.json exist here.
 */
export async function handleFiles(
  request: Request,
  url: URL,
  path: string,
  prefix: string,
  bucket: R2Bucket | null,
  config: SiteConfig,
  user: User | null,
): Promise<Response> {
  const rules = config.files?.rules ?? [];
  if (!config.files) return errorResponse(404, "not_found", "No such route");
  if (!bucket)
    return errorResponse(
      503,
      "files_not_configured",
      "This LGTM site has no file storage",
    );
  const { method } = request;

  if (path === "") {
    if (method !== "GET")
      return errorResponse(405, "method_not_allowed", "Method not allowed", {
        allow: "GET",
      });
    const listPrefix = url.searchParams.get("prefix") ?? "";
    if (listPrefix !== "" && !isValidPath(listPrefix.replace(/\/$/, ""))) {
      throw new HttpError(400, "invalid_request", "prefix is not a valid path");
    }
    const listed = await bucket.list({
      prefix: listPrefix,
      limit: 200,
      cursor: url.searchParams.get("cursor") ?? undefined,
      include: ["httpMetadata", "customMetadata"],
    });
    // Each file is checked against its own rule, so a listing that spans
    // several rules shows exactly what the caller could fetch one by one.
    const items = listed.objects
      .filter((object) => {
        const rule = ruleFor(rules, object.key);
        const scope = rule ? applyRule(rule.read, user) : "deny";
        return (
          scope === "all" ||
          (scope === "own" && object.customMetadata?.owner === user!.id)
        );
      })
      .map((object) => info(object, prefix));
    return json({ items, cursor: listed.truncated ? listed.cursor : null });
  }

  if (!isValidPath(path))
    throw new HttpError(400, "invalid_request", "Not a valid file path");
  const rule = ruleFor(rules, path);
  if (!rule)
    throw new HttpError(403, "forbidden", "No files rule covers this path");

  if (method === "GET" || method === "HEAD") {
    const scope = applyRule(rule.read, user);
    if (scope === "sign-in" || scope === "deny") refuse(scope);
    const object = await bucket.get(path, {
      range: request.headers,
      onlyIf: request.headers,
    });
    if (
      !object ||
      (scope === "own" && object.customMetadata?.owner !== user!.id)
    ) {
      return errorResponse(404, "not_found", "No such file");
    }
    const type = object.httpMetadata?.contentType ?? "application/octet-stream";
    const inline = INLINE_TYPES.some((pattern) => globMatch(pattern, type));
    const headers = new Headers({
      "content-type": type,
      etag: object.httpEtag,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "content-disposition": inline ? "inline" : "attachment",
      "accept-ranges": "bytes",
      "cache-control":
        rule.read === "public" ? "public, max-age=60" : "private, no-store",
    });
    // A conditional request that matched comes back without a body.
    if (!("body" in object) || !object.body)
      return new Response(null, { status: 304, headers });
    const range = object.range as
      { offset?: number; length?: number } | undefined;
    if (
      request.headers.has("range") &&
      range &&
      range.offset !== undefined &&
      range.length !== undefined
    ) {
      headers.set(
        "content-range",
        `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`,
      );
      headers.set("content-length", String(range.length));
      return new Response(method === "HEAD" ? null : object.body, {
        status: 206,
        headers,
      });
    }
    headers.set("content-length", String(object.size));
    return new Response(method === "HEAD" ? null : object.body, { headers });
  }

  if (method === "PUT" || method === "DELETE") {
    const scope = applyRule(rule.write, user);
    if (scope === "sign-in" || scope === "deny") refuse(scope);
    const existing = await bucket.head(path);
    if (
      existing &&
      scope === "own" &&
      existing.customMetadata?.owner !== user!.id
    ) {
      throw new HttpError(
        403,
        "forbidden",
        "Only its owner may change this file",
      );
    }
    if (method === "DELETE") {
      if (!existing) return errorResponse(404, "not_found", "No such file");
      await bucket.delete(path);
      return json({ ok: true });
    }
    const type = baseType(request.headers.get("content-type"));
    if (
      rule.types.length > 0 &&
      !rule.types.some((pattern) => globMatch(pattern, type))
    ) {
      throw new HttpError(
        415,
        "type_not_allowed",
        `Files here must be ${rule.types.join(" or ")}`,
      );
    }
    const length = Number(request.headers.get("content-length"));
    if (!request.body || !Number.isInteger(length) || length < 0) {
      throw new HttpError(
        411,
        "length_required",
        "Send the file with a Content-Length",
      );
    }
    if (length > rule.maxBytes) {
      throw new HttpError(
        413,
        "too_large",
        `Files here may be at most ${rule.maxBytes} bytes`,
      );
    }
    const body = await request.arrayBuffer();
    if (body.byteLength > rule.maxBytes) {
      throw new HttpError(
        413,
        "too_large",
        `Files here may be at most ${rule.maxBytes} bytes`,
      );
    }
    const stored = await bucket.put(path, body, {
      httpMetadata: { contentType: type },
      customMetadata: user ? { owner: user.id } : {},
    });
    return json(info(stored, prefix), { status: existing ? 200 : 201 });
  }
  return errorResponse(405, "method_not_allowed", "Method not allowed", {
    allow: "GET, HEAD, PUT, DELETE",
  });
}
