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
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(`lgtm.json: ${message}`);
    this.name = "ConfigError";
  }
}

/** A DNS label short enough to leave room for a preview suffix. */
export const SITE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const SECRET_NAME = /^[A-Z][A-Z0-9_]*$/;
const KNOWN_KEYS = new Set([
  "$schema",
  "name",
  "access",
  "auth",
  "secrets",
  "runtime",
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
  return { name: raw.name, access: parseAccess(raw.access), auth, secrets };
}
