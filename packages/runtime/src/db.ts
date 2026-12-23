import type { User } from "./auth.ts";
import { fromBase64Url, utf8ToBase64Url } from "./base64.ts";
import type { CollectionRules, SiteConfig } from "./config.ts";
import { errorResponse, HttpError, json } from "./http.ts";
import { applyRule, type Rule } from "./rules.ts";

/** One stored document. `data` is whatever JSON object the site saved. */
export interface Doc {
  id: string;
  /** The user who created it, or null for an anonymous or server-made one. */
  owner: string | null;
  /** Milliseconds since the epoch. */
  created: number;
  updated: number;
  data: Record<string, unknown>;
}

export type Scalar = string | number | boolean | null;

export interface ListOptions {
  /** 1-200, default 50. */
  limit?: number;
  /** `created` or `updated`, oldest first; prefix `-` for newest first. */
  order?: "created" | "-created" | "updated" | "-updated";
  owner?: string;
  /** Field (dots reach into objects) -> the value it must equal. */
  where?: Record<string, Scalar>;
  cursor?: string;
}

export interface ChangeEvent {
  type: "create" | "update" | "delete";
  collection: string;
  doc: Doc;
}

export const MAX_DOC_BYTES = 100 * 1024;
const MAX_LIMIT = 200;
const MAX_WHERE = 8;
const DOC_ID = /^[A-Za-z0-9_-]{1,64}$/;
const FIELD = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*){0,5}$/;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS _lgtm_docs (
    collection TEXT NOT NULL,
    id TEXT NOT NULL,
    owner TEXT,
    data TEXT NOT NULL,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    PRIMARY KEY (collection, id)
  )`,
  `CREATE INDEX IF NOT EXISTS _lgtm_docs_created ON _lgtm_docs (collection, created, id)`,
  `CREATE INDEX IF NOT EXISTS _lgtm_docs_updated ON _lgtm_docs (collection, updated, id)`,
  `CREATE INDEX IF NOT EXISTS _lgtm_docs_owner ON _lgtm_docs (collection, owner)`,
];

interface Row {
  id: string;
  owner: string | null;
  data: string;
  created: number;
  updated: number;
}

function toDoc(row: Row): Doc {
  return {
    id: row.id,
    owner: row.owner,
    created: row.created,
    updated: row.updated,
    data: JSON.parse(row.data) as Record<string, unknown>,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function encodeData(data: unknown): string {
  if (!isPlainObject(data))
    throw new HttpError(400, "invalid_request", "data must be a JSON object");
  const text = JSON.stringify(data);
  if (new TextEncoder().encode(text).length > MAX_DOC_BYTES) {
    throw new HttpError(
      413,
      "too_large",
      `A document may be at most ${MAX_DOC_BYTES} bytes`,
    );
  }
  return text;
}

const ready = new WeakMap<object, Promise<void>>();

/**
 * Documents in the site's D1 database: JSON objects grouped in collections.
 * The store itself applies no access rules; `handleDb` does, for browsers.
 * Server code gets it as `ctx.docs`.
 */
export class DocStore {
  readonly #db: D1Database;
  readonly #onChange?: (event: ChangeEvent) => void;

  constructor(db: D1Database, onChange?: (event: ChangeEvent) => void) {
    this.#db = db;
    this.#onChange = onChange;
  }

  /** Creates the table on first use, once per isolate. */
  #ensure(): Promise<void> {
    let done = ready.get(this.#db);
    if (!done) {
      done = this.#db
        .batch(SCHEMA.map((sql) => this.#db.prepare(sql)))
        .then(() => undefined);
      ready.set(this.#db, done);
      done.catch(() => ready.delete(this.#db));
    }
    return done;
  }

  async get(collection: string, id: string): Promise<Doc | null> {
    await this.#ensure();
    const row = await this.#db
      .prepare(
        "SELECT id, owner, data, created, updated FROM _lgtm_docs WHERE collection = ? AND id = ?",
      )
      .bind(collection, id)
      .first<Row>();
    return row ? toDoc(row) : null;
  }

  async list(
    collection: string,
    options: ListOptions = {},
  ): Promise<{ items: Doc[]; cursor: string | null }> {
    await this.#ensure();
    const limit = Math.min(
      Math.max(Math.trunc(options.limit ?? 50), 1),
      MAX_LIMIT,
    );
    const order = options.order ?? "-created";
    const column = order.endsWith("created") ? "created" : "updated";
    const descending = order.startsWith("-");
    const clauses = ["collection = ?"];
    const binds: Scalar[] = [collection];
    if (options.owner !== undefined) {
      clauses.push("owner = ?");
      binds.push(options.owner);
    }
    const where = Object.entries(options.where ?? {});
    if (where.length > MAX_WHERE)
      throw new HttpError(
        400,
        "invalid_request",
        `where takes at most ${MAX_WHERE} fields`,
      );
    for (const [field, value] of where) {
      if (!FIELD.test(field))
        throw new HttpError(
          400,
          "invalid_request",
          `"${field}" is not a field name`,
        );
      if (value === null) {
        clauses.push("json_extract(data, ?) IS NULL");
        binds.push(`$.${field}`);
      } else if (
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
      ) {
        clauses.push("json_extract(data, ?) = ?");
        binds.push(
          `$.${field}`,
          typeof value === "boolean" ? Number(value) : value,
        );
      } else {
        throw new HttpError(
          400,
          "invalid_request",
          `where.${field} must be a string, number, boolean or null`,
        );
      }
    }
    if (options.cursor !== undefined) {
      const bytes = fromBase64Url(options.cursor);
      let at: unknown;
      try {
        at = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null;
      } catch {
        at = null;
      }
      if (
        !Array.isArray(at) ||
        typeof at[0] !== "number" ||
        typeof at[1] !== "string"
      ) {
        throw new HttpError(400, "invalid_request", "cursor is not valid");
      }
      clauses.push(`(${column}, id) ${descending ? "<" : ">"} (?, ?)`);
      binds.push(at[0], at[1]);
    }
    const direction = descending ? "DESC" : "ASC";
    const { results } = await this.#db
      .prepare(
        `SELECT id, owner, data, created, updated FROM _lgtm_docs WHERE ${clauses.join(" AND ")} ORDER BY ${column} ${direction}, id ${direction} LIMIT ?`,
      )
      .bind(...binds, limit + 1)
      .all<Row>();
    const page = results.slice(0, limit);
    const last = page[page.length - 1];
    const cursor =
      results.length > limit && last
        ? utf8ToBase64Url(JSON.stringify([last[column], last.id]))
        : null;
    return { items: page.map(toDoc), cursor };
  }

  /** Throws 409 `conflict` when the id is taken. */
  async create(
    collection: string,
    data: unknown,
    options: { id?: string; owner?: string | null } = {},
  ): Promise<Doc> {
    await this.#ensure();
    const id = options.id ?? crypto.randomUUID();
    if (!DOC_ID.test(id))
      throw new HttpError(
        400,
        "invalid_request",
        "id must be 1-64 letters, digits, _ or -",
      );
    const now = Date.now();
    const text = encodeData(data);
    const result = await this.#db
      .prepare(
        "INSERT INTO _lgtm_docs (collection, id, owner, data, created, updated) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
      )
      .bind(collection, id, options.owner ?? null, text, now, now)
      .run();
    if (result.meta.changes !== 1)
      throw new HttpError(
        409,
        "conflict",
        "A document with this id already exists",
      );
    const doc: Doc = {
      id,
      owner: options.owner ?? null,
      created: now,
      updated: now,
      data: JSON.parse(text),
    };
    this.#onChange?.({ type: "create", collection, doc });
    return doc;
  }

  /** Replaces the data, or with `merge` overwrites only the given fields. */
  async update(
    collection: string,
    id: string,
    data: unknown,
    options: { merge?: boolean } = {},
  ): Promise<Doc | null> {
    const existing = await this.get(collection, id);
    if (!existing) return null;
    if (!isPlainObject(data))
      throw new HttpError(400, "invalid_request", "data must be a JSON object");
    const text = encodeData(
      options.merge ? { ...existing.data, ...data } : data,
    );
    // Never move time backwards, so `updated` order stays stable.
    const now = Math.max(Date.now(), existing.updated + 1);
    await this.#db
      .prepare(
        "UPDATE _lgtm_docs SET data = ?, updated = ? WHERE collection = ? AND id = ?",
      )
      .bind(text, now, collection, id)
      .run();
    const doc: Doc = { ...existing, updated: now, data: JSON.parse(text) };
    this.#onChange?.({ type: "update", collection, doc });
    return doc;
  }

  async delete(collection: string, id: string): Promise<Doc | null> {
    const existing = await this.get(collection, id);
    if (!existing) return null;
    await this.#db
      .prepare("DELETE FROM _lgtm_docs WHERE collection = ? AND id = ?")
      .bind(collection, id)
      .run();
    this.#onChange?.({ type: "delete", collection, doc: existing });
    return existing;
  }
}

/** Turns a refused rule into the right error; returns whether it is own-only. */
function enforce(rule: Rule, user: User | null): "all" | "own" {
  const result = applyRule(rule, user);
  if (result === "sign-in")
    throw new HttpError(401, "auth_required", "Sign in first");
  if (result === "deny")
    throw new HttpError(403, "forbidden", "This site does not allow that");
  return result;
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > MAX_DOC_BYTES * 2)
    throw new HttpError(413, "too_large", "Request body is too large");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid_request", "Body must be JSON");
  }
  if (!isPlainObject(body))
    throw new HttpError(400, "invalid_request", "Body must be a JSON object");
  return body;
}

function listOptions(url: URL): ListOptions {
  const options: ListOptions = {};
  const limit = url.searchParams.get("limit");
  if (limit !== null) {
    options.limit = Number(limit);
    if (!Number.isInteger(options.limit) || options.limit < 1) {
      throw new HttpError(
        400,
        "invalid_request",
        "limit must be a positive whole number",
      );
    }
  }
  const order = url.searchParams.get("order");
  if (order !== null) {
    if (!["created", "-created", "updated", "-updated"].includes(order)) {
      throw new HttpError(
        400,
        "invalid_request",
        "order must be created, -created, updated or -updated",
      );
    }
    options.order = order as ListOptions["order"];
  }
  const where = url.searchParams.get("where");
  if (where !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(where);
    } catch {
      parsed = null;
    }
    if (!isPlainObject(parsed))
      throw new HttpError(
        400,
        "invalid_request",
        "where must be a JSON object",
      );
    options.where = parsed as Record<string, Scalar>;
  }
  const cursor = url.searchParams.get("cursor");
  if (cursor !== null) options.cursor = cursor;
  return options;
}

/**
 * The browser's database API under `<prefix>/db/`. Only collections declared
 * in lgtm.json exist here, and every call is checked against their rules.
 */
export async function handleDb(
  request: Request,
  url: URL,
  path: string,
  store: DocStore | null,
  config: SiteConfig,
  user: User | null,
): Promise<Response> {
  const [collection, id, extra] = path.split("/");
  const rules: CollectionRules | undefined = Object.hasOwn(
    config.db?.collections ?? {},
    collection,
  )
    ? config.db!.collections[collection]
    : undefined;
  if (!rules || extra !== undefined)
    return errorResponse(404, "not_found", "No such collection");
  if (!store)
    return errorResponse(
      503,
      "db_not_configured",
      "This LGTM site has no database",
    );
  const { method } = request;

  if (id === undefined) {
    if (method === "GET") {
      const options = listOptions(url);
      if (enforce(rules.read, user) === "own") options.owner = user!.id;
      else if (url.searchParams.get("owner") === "me") {
        if (!user) throw new HttpError(401, "auth_required", "Sign in first");
        options.owner = user.id;
      }
      return json(await store.list(collection, options));
    }
    if (method === "POST") {
      enforce(rules.create, user);
      const body = await readBody(request);
      if (body.id !== undefined && typeof body.id !== "string") {
        throw new HttpError(400, "invalid_request", "id must be a string");
      }
      const doc = await store.create(collection, body.data, {
        id: body.id as string | undefined,
        owner: user?.id ?? null,
      });
      return json(doc, { status: 201 });
    }
    return errorResponse(405, "method_not_allowed", "Method not allowed", {
      allow: "GET, POST",
    });
  }

  if (!DOC_ID.test(id))
    return errorResponse(404, "not_found", "No such document");
  const missing = () => errorResponse(404, "not_found", "No such document");

  if (method === "GET") {
    const scope = enforce(rules.read, user);
    const doc = await store.get(collection, id);
    // Someone else's document looks exactly like a missing one.
    if (!doc || (scope === "own" && doc.owner !== user!.id)) return missing();
    return json(doc);
  }
  if (method === "PUT" || method === "PATCH" || method === "DELETE") {
    const scope = enforce(
      method === "DELETE" ? rules.delete : rules.update,
      user,
    );
    const existing = await store.get(collection, id);
    if (!existing) return missing();
    if (scope === "own" && existing.owner !== user!.id) {
      throw new HttpError(
        403,
        "forbidden",
        "Only its owner may change this document",
      );
    }
    if (method === "DELETE") {
      await store.delete(collection, id);
      return json({ ok: true });
    }
    const body = await readBody(request);
    const doc = await store.update(collection, id, body.data, {
      merge: method === "PATCH",
    });
    return doc ? json(doc) : missing();
  }
  return errorResponse(405, "method_not_allowed", "Method not allowed", {
    allow: "GET, PUT, PATCH, DELETE",
  });
}
