import { parseAi, type AiPolicy } from "./ai-config.ts";
import { ConfigError } from "./config-error.ts";
import { parseRule, type Rule } from "./rules.ts";

export { ConfigError };

/** Who may open an LGTM site at all: its pages, assets and API routes. */
export type Access =
  | { mode: "public" }
  | { mode: "signed-in" }
  /** Signed-in users whose verified email matches one of the globs. */
  | { mode: "users"; allowedUsers: string[] };

/** `lgtm.json`, validated. It is bundled into the Worker and never served. */
export interface SiteConfig {
  name: string;
  access: Access;
  auth: {
    /** Overrides the OIDC client id; the default is the site's own origin. */
    clientId?: string;
  };
  /** Names of `.env` values the CLI pushes as Worker secrets. */
  secrets: string[];
  /** Document collections a browser may use; absent means no database. */
  db?: { collections: Record<string, CollectionRules> };
  /** File prefixes a browser may use; absent means no file storage. */
  files?: { rules: FileRule[] };
  /**
   * Files under `site/` that other sites may load as scripts or styles:
   * exact paths (`lgtm.js`) or folders (`lib/*`). They are served to anyone,
   * from any origin, even when the site itself needs sign-in.
   */
  exports: string[];
  /** The AI policy; absent means the site has no AI. */
  ai?: AiPolicy;
  /** Realtime channels a browser may use, by name or `name/*`. */
  realtime?: { channels: Record<string, { subscribe: Rule; publish: Rule }> };
}

export interface CollectionRules {
  read: Rule;
  create: Rule;
  update: Rule;
  delete: Rule;
}

export interface FileRule {
  /** `avatars/`, or `""` for every path. The longest matching prefix wins. */
  prefix: string;
  read: Rule;
  write: Rule;
  maxBytes: number;
  /** Content-type globs such as `image/*`; empty means any type. */
  types: string[];
}

export const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
/** One request body on Workers may not be larger than this. */
export const HARD_MAX_FILE_BYTES = 100 * 1024 * 1024;
export const COLLECTION_NAME = /^[a-z][a-z0-9_]{0,39}$/;

/** A DNS label short enough to leave room for a preview suffix. */
export const SITE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const SECRET_NAME = /^[A-Z][A-Z0-9_]*$/;
const KNOWN_KEYS = new Set([
  "$schema",
  "name",
  "access",
  "auth",
  "secrets",
  "db",
  "files",
  "realtime",
  "ai",
  "exports",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown, what: string): string[] {
  if (
    !Array.isArray(value) ||
    value.some((item) => typeof item !== "string" || item === "")
  ) {
    throw new ConfigError(`${what} must be a list of non-empty strings`);
  }
  return value as string[];
}

function parseAccess(value: unknown): Access {
  if (value === undefined || value === "public") return { mode: "public" };
  if (value === "signed-in") return { mode: "signed-in" };
  if (
    isRecord(value) &&
    Object.keys(value).length === 1 &&
    "allowedUsers" in value
  ) {
    const allowedUsers = stringList(value.allowedUsers, "access.allowedUsers");
    if (allowedUsers.length === 0) {
      throw new ConfigError(
        'access.allowedUsers is empty; use "signed-in" to allow any signed-in user',
      );
    }
    return { mode: "users", allowedUsers };
  }
  throw new ConfigError(
    'access must be "public", "signed-in" or { "allowedUsers": [...] }',
  );
}

/**
 * Validates `lgtm.json`. Anything malformed or unknown is an error: a typo
 * in a rule must stop the deploy, never silently fall back to a default.
 */
export function parseConfig(raw: unknown): SiteConfig {
  if (!isRecord(raw)) throw new ConfigError("must be a JSON object");
  for (const key of Object.keys(raw)) {
    if (!KNOWN_KEYS.has(key)) throw new ConfigError(`unknown key "${key}"`);
  }
  if (typeof raw.name !== "string" || !SITE_NAME.test(raw.name)) {
    throw new ConfigError(
      "name must be 1-40 lowercase letters, digits or hyphens",
    );
  }
  const auth: SiteConfig["auth"] = {};
  if (raw.auth !== undefined) {
    if (
      !isRecord(raw.auth) ||
      Object.keys(raw.auth).some((key) => key !== "clientId")
    ) {
      throw new ConfigError("auth may only hold clientId");
    }
    if (raw.auth.clientId !== undefined) {
      if (typeof raw.auth.clientId !== "string" || raw.auth.clientId === "") {
        throw new ConfigError("auth.clientId must be a non-empty string");
      }
      auth.clientId = raw.auth.clientId;
    }
  }
  const secrets =
    raw.secrets === undefined ? [] : stringList(raw.secrets, "secrets");
  for (const name of secrets) {
    if (!SECRET_NAME.test(name))
      throw new ConfigError(`secret "${name}" must be UPPER_SNAKE_CASE`);
    if (name.startsWith("LGTM_") || name.startsWith("CLOUDFLARE_")) {
      throw new ConfigError(`secret "${name}" uses a reserved prefix`);
    }
  }
  const config: SiteConfig = {
    name: raw.name,
    access: parseAccess(raw.access),
    auth,
    secrets,
    exports: parseExports(raw.exports),
  };
  if (raw.db !== undefined) config.db = parseDb(raw.db);
  if (raw.files !== undefined) config.files = parseFiles(raw.files);
  if (raw.realtime !== undefined) config.realtime = parseRealtime(raw.realtime);
  if (raw.ai !== undefined) config.ai = parseAi(raw.ai);
  return config;
}

function onlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  what: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key))
      throw new ConfigError(`${what} has an unknown key "${key}"`);
  }
}

function parseDb(raw: unknown): NonNullable<SiteConfig["db"]> {
  if (!isRecord(raw)) throw new ConfigError("db must be an object");
  onlyKeys(raw, ["collections"], "db");
  const collections: Record<string, CollectionRules> = {};
  if (raw.collections !== undefined) {
    if (!isRecord(raw.collections))
      throw new ConfigError("db.collections must be an object");
    for (const [name, rules] of Object.entries(raw.collections)) {
      const what = `db.collections.${name}`;
      if (!COLLECTION_NAME.test(name)) {
        throw new ConfigError(
          `${what}: a collection name is lowercase letters, digits and underscores`,
        );
      }
      if (!isRecord(rules)) throw new ConfigError(`${what} must be an object`);
      onlyKeys(rules, ["read", "create", "update", "delete"], what);
      const create = parseRule(rules.create, `${what}.create`);
      collections[name] = {
        read: parseRule(rules.read, `${what}.read`),
        // Whoever creates an item owns it, so "owner" here means "user".
        create: create === "owner" ? "user" : create,
        update: parseRule(rules.update, `${what}.update`),
        delete: parseRule(rules.delete, `${what}.delete`),
      };
    }
  }
  return { collections };
}

function parseFiles(raw: unknown): NonNullable<SiteConfig["files"]> {
  if (!isRecord(raw)) throw new ConfigError("files must be an object");
  onlyKeys(raw, ["rules"], "files");
  const rules: FileRule[] = [];
  if (raw.rules !== undefined) {
    if (!isRecord(raw.rules))
      throw new ConfigError(
        "files.rules must be an object keyed by path prefix",
      );
    for (const [prefix, rule] of Object.entries(raw.rules)) {
      const what = `files.rules["${prefix}"]`;
      const folders = prefix.split("/").slice(0, -1);
      if (
        prefix !== "" &&
        (!/^(?:[A-Za-z0-9._-]+\/)+$/.test(prefix) ||
          folders.some((part) => part === "." || part === ".."))
      ) {
        throw new ConfigError(
          `${what}: a prefix is "" or folder names each ending in "/"`,
        );
      }
      if (!isRecord(rule)) throw new ConfigError(`${what} must be an object`);
      onlyKeys(rule, ["read", "write", "maxBytes", "types"], what);
      const maxBytes = rule.maxBytes ?? DEFAULT_MAX_FILE_BYTES;
      if (
        typeof maxBytes !== "number" ||
        !Number.isInteger(maxBytes) ||
        maxBytes < 1 ||
        maxBytes > HARD_MAX_FILE_BYTES
      ) {
        throw new ConfigError(
          `${what}.maxBytes must be a whole number from 1 to ${HARD_MAX_FILE_BYTES}`,
        );
      }
      rules.push({
        prefix,
        read: parseRule(rule.read, `${what}.read`),
        write: parseRule(rule.write, `${what}.write`),
        maxBytes,
        types:
          rule.types === undefined
            ? []
            : stringList(rule.types, `${what}.types`),
      });
    }
  }
  // Longest prefix first, so the first match is the most specific.
  rules.sort((a, b) => b.prefix.length - a.prefix.length);
  return { rules };
}

const CHANNEL_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}(?:\/\*)?$/;

function parseRealtime(raw: unknown): NonNullable<SiteConfig["realtime"]> {
  if (!isRecord(raw)) throw new ConfigError("realtime must be an object");
  onlyKeys(raw, ["channels"], "realtime");
  const channels: NonNullable<SiteConfig["realtime"]>["channels"] = {};
  if (raw.channels !== undefined) {
    if (!isRecord(raw.channels)) {
      throw new ConfigError("realtime.channels must be an object");
    }
    for (const [name, rules] of Object.entries(raw.channels)) {
      const what = `realtime.channels["${name}"]`;
      if (!CHANNEL_PATTERN.test(name)) {
        throw new ConfigError(
          `${what}: a channel is a lowercase name, optionally ending in "/*"`,
        );
      }
      if (!isRecord(rules)) throw new ConfigError(`${what} must be an object`);
      onlyKeys(rules, ["subscribe", "publish"], what);
      const subscribe = parseRule(rules.subscribe, `${what}.subscribe`);
      const publish = parseRule(rules.publish, `${what}.publish`);
      // An event has no owner to compare with.
      if (subscribe === "owner" || publish === "owner") {
        throw new ConfigError(`${what}: "owner" does not apply to channels`);
      }
      channels[name] = { subscribe, publish };
    }
  }
  return { channels };
}

const EXPORT_PATH = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*(?:\/\*)?$/;

function parseExports(raw: unknown): string[] {
  if (raw === undefined) return [];
  const exports = stringList(raw, "exports");
  for (const path of exports) {
    const parts = path.replace(/\/\*$/, "").split("/");
    if (
      !EXPORT_PATH.test(path) ||
      parts.some((part) => part === "." || part === "..")
    ) {
      throw new ConfigError(
        `exports: "${path}" must be a path under site/, such as "lib/chart.js" or "lib/*"`,
      );
    }
  }
  return exports;
}

/** Whether a request path is one of the site's exported files. */
export function isExported(
  exports: readonly string[],
  pathname: string,
): boolean {
  const path = pathname.slice(1);
  return exports.some((entry) =>
    entry.endsWith("/*")
      ? path.startsWith(entry.slice(0, -1)) && path.length > entry.length - 1
      : path === entry,
  );
}
