import { API, call, LgtmError } from "./call.ts";

/** One stored document. */
export interface Doc<T = Record<string, unknown>> {
  id: string;
  /** The id of the user who created it, or null. */
  owner: string | null;
  /** Milliseconds since the epoch. */
  created: number;
  updated: number;
  data: T;
}

export interface ListOptions {
  /** 1-200, default 50. */
  limit?: number;
  /** Default `-created` (newest first). */
  order?: "created" | "-created" | "updated" | "-updated";
  /** Field (dots reach into objects) -> the value it must equal. */
  where?: Record<string, string | number | boolean | null>;
  /** Only the signed-in user's documents. */
  mine?: boolean;
  /** From the previous page's `cursor`. */
  cursor?: string;
}

function body(value: unknown): RequestInit {
  return {
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  };
}

/** A collection declared under `db.collections` in the site's lgtm.json. */
export function collection<T = Record<string, unknown>>(name: string) {
  const base = `/db/${encodeURIComponent(name)}`;
  const one = (id: string) => `${base}/${encodeURIComponent(id)}`;
  return {
    list(
      options: ListOptions = {},
    ): Promise<{ items: Doc<T>[]; cursor: string | null }> {
      const params = new URLSearchParams();
      if (options.limit !== undefined)
        params.set("limit", String(options.limit));
      if (options.order) params.set("order", options.order);
      if (options.where) params.set("where", JSON.stringify(options.where));
      if (options.mine) params.set("owner", "me");
      if (options.cursor) params.set("cursor", options.cursor);
      const query = params.toString();
      return call(`${base}${query ? `?${query}` : ""}`);
    },

    /** The document, or null if there is none (or it is not yours to read). */
    async get(id: string): Promise<Doc<T> | null> {
      try {
        return await call<Doc<T>>(one(id));
      } catch (err) {
        if (err instanceof LgtmError && err.status === 404) return null;
        throw err;
      }
    },

    /** Creates a document owned by the signed-in user. */
    create(data: T, options: { id?: string } = {}): Promise<Doc<T>> {
      return call(base, { method: "POST", ...body({ data, id: options.id }) });
    },

    /** Overwrites the given fields and keeps the rest. */
    update(id: string, data: Partial<T>): Promise<Doc<T>> {
      return call(one(id), { method: "PATCH", ...body({ data }) });
    },

    /** Replaces the whole document. */
    replace(id: string, data: T): Promise<Doc<T>> {
      return call(one(id), { method: "PUT", ...body({ data }) });
    },

    async delete(id: string): Promise<void> {
      await call(one(id), { method: "DELETE" });
    },
  };
}

/** What the platform says about one stored file. */
export interface FileInfo {
  path: string;
  size: number;
  type: string;
  updated: number;
  owner: string | null;
  url: string;
}

function filePath(path: string): string {
  return `/files/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** Files under the prefixes declared in `files.rules` in lgtm.json. */
export const files = {
  /** Uploads a file; a string is stored as text/plain unless `type` says otherwise. */
  put(
    path: string,
    content: Blob | string,
    options: { type?: string } = {},
  ): Promise<FileInfo> {
    const blob =
      typeof content === "string"
        ? new Blob([content], { type: "text/plain" })
        : content;
    return call(filePath(path), {
      method: "PUT",
      headers: {
        "content-type":
          options.type ?? (blob.type || "application/octet-stream"),
      },
      body: blob,
    });
  },

  /** The URL to load the file from, for `<img src>`, `fetch` and links. */
  url(path: string): string {
    return `${API}${filePath(path)}`;
  },

  list(
    prefix = "",
    options: { cursor?: string } = {},
  ): Promise<{ items: FileInfo[]; cursor: string | null }> {
    const params = new URLSearchParams({ prefix });
    if (options.cursor) params.set("cursor", options.cursor);
    return call(`/files?${params}`);
  },

  async delete(path: string): Promise<void> {
    await call(filePath(path), { method: "DELETE" });
  },
};
