import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { mergeEnv, parseEnv } from "./env.ts";

export const HOME_ENV = join(homedir(), ".lgtm.env");

export const DEFAULTS = {
  LGTM_DOMAIN: "lgtm.page",
  LGTM_AUTH_ISSUER: "https://auth.lgtm.page",
  LGTM_PLATFORM_URL: "https://apps.lgtm.page",
  LGTM_AI_MONTHLY_LIMIT_USD: "5",
  LGTM_AI_PREVIEW_LIMIT_USD: "1",
};

/** What ~/.lgtm.env starts as. No value in it is a secret yet. */
export const HOME_ENV_TEMPLATE = `# Settings for deploying LGTM sites. Never commit this file.

# Cloudflare API token that can edit Workers scripts, D1, R2, and the zone's
# DNS and Workers routes.
CLOUDFLARE_API_TOKEN=
CLOUDFLARE_ACCOUNT_ID=

# LGTM sites are served at <name>.<LGTM_DOMAIN>.
LGTM_DOMAIN=${DEFAULTS.LGTM_DOMAIN}
LGTM_AUTH_ISSUER=${DEFAULTS.LGTM_AUTH_ISSUER}
LGTM_PLATFORM_URL=${DEFAULTS.LGTM_PLATFORM_URL}

# OpenRouter management key: mints one capped key per LGTM site.
OPENROUTER_MANAGEMENT_KEY=
# The models any LGTM site of yours may use: alias=openrouter/model-id, ...
LGTM_AI_MODELS=
LGTM_AI_MONTHLY_LIMIT_USD=${DEFAULTS.LGTM_AI_MONTHLY_LIMIT_USD}
# The same cap for a preview copy.
LGTM_AI_PREVIEW_LIMIT_USD=${DEFAULTS.LGTM_AI_PREVIEW_LIMIT_USD}
`;

function readEnvFile(path: string): Record<string, string> {
  return existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : {};
}

export interface Settings {
  /** Everything merged: defaults, ~/.lgtm.env, the site's .env, the process. */
  all: Record<string, string>;
  /** Only the site's own .env: where its secrets come from. */
  site: Record<string, string>;
}

export function loadSettings(
  siteDir: string,
  processEnv: NodeJS.ProcessEnv = process.env,
): Settings {
  const site = readEnvFile(join(siteDir, ".env"));
  return {
    all: mergeEnv(DEFAULTS, readEnvFile(HOME_ENV), site, processEnv),
    site,
  };
}

/** The named settings, or an error that says where to put what is missing. */
export function requireSettings<K extends string>(
  settings: Settings,
  names: readonly K[],
): Record<K, string> {
  const missing = names.filter((name) => !settings.all[name]);
  if (missing.length > 0) {
    throw new Error(
      `Missing ${missing.join(", ")}. Set ${missing.length > 1 ? "them" : "it"} in ${HOME_ENV} (run "lgtm setup").`,
    );
  }
  return Object.fromEntries(
    names.map((name) => [name, settings.all[name]]),
  ) as Record<K, string>;
}
