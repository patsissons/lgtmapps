import { DatabaseSync } from "node:sqlite";

type Bind = string | number | null;

/** A D1 stand-in on Node's SQLite: enough of the API for the runtime. */
export function fakeD1(): D1Database {
  const db = new DatabaseSync(":memory:");
  const statement = (sql: string, binds: Bind[] = []) => ({
    bind: (...values: Bind[]) => statement(sql, values),
    async first<T>() {
      return ((db.prepare(sql).get(...binds) as T | undefined) ??
        null) as T | null;
    },
    async all<T>() {
      return {
        results: db.prepare(sql).all(...binds) as T[],
        success: true,
        meta: {},
      };
    },
    async run() {
      const result = db.prepare(sql).run(...binds);
      return {
        success: true,
        results: [],
        meta: { changes: Number(result.changes) },
      };
    },
  });
  return {
    prepare: (sql: string) => statement(sql),
    batch: async (statements: { run(): Promise<unknown> }[]) =>
      Promise.all(statements.map((s) => s.run())),
  } as unknown as D1Database;
}

interface Stored {
  body: ArrayBuffer;
  type: string;
  owner?: string;
  uploaded: Date;
  etag: string;
}

/** An R2 stand-in kept in memory. Ignores ranges and conditions. */
export function fakeR2(): R2Bucket & { store: Map<string, Stored> } {
  const store = new Map<string, Stored>();
  let version = 0;
  const describe = (key: string, item: Stored) => ({
    key,
    size: item.body.byteLength,
    uploaded: item.uploaded,
    httpEtag: `"${item.etag}"`,
    httpMetadata: { contentType: item.type },
    customMetadata: item.owner ? { owner: item.owner } : {},
  });
  return {
    store,
    async head(key: string) {
      const item = store.get(key);
      return item ? describe(key, item) : null;
    },
    async get(key: string) {
      const item = store.get(key);
      return item
        ? { ...describe(key, item), body: new Blob([item.body]).stream() }
        : null;
    },
    async put(
      key: string,
      body: ArrayBuffer,
      options: {
        httpMetadata?: { contentType?: string };
        customMetadata?: { owner?: string };
      },
    ) {
      const item: Stored = {
        body,
        type: options.httpMetadata?.contentType ?? "application/octet-stream",
        owner: options.customMetadata?.owner,
        uploaded: new Date(),
        etag: String(++version),
      };
      store.set(key, item);
      return describe(key, item);
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list(options: { prefix?: string }) {
      const objects = [...store.entries()]
        .filter(([key]) => key.startsWith(options.prefix ?? ""))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, item]) => describe(key, item));
      return { objects, truncated: false };
    },
  } as unknown as R2Bucket & { store: Map<string, Stored> };
}
