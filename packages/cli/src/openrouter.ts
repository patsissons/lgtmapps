/**
 * Per-site OpenRouter keys. The management key in ~/.lgtm.env can make and
 * remove keys but cannot call a model, and it never leaves this machine (or
 * CI). Each LGTM site gets a key of its own with a monthly spend cap, so a
 * site that is abused or leaks its key costs at most that cap.
 */
export interface OpenRouter {
  managementKey: string;
  fetcher?: typeof fetch;
}

interface KeyInfo {
  hash: string;
  name: string;
  limit: number | null;
  disabled?: boolean;
}

const BASE = "https://openrouter.ai/api/v1/keys";

async function request<T>(
  account: OpenRouter,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await (account.fetcher ?? fetch)(`${BASE}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${account.managementKey}`,
      "content-type": "application/json",
    },
  });
  const body = (await res.json().catch(() => null)) as
    (T & { error?: { message?: string } }) | null;
  if (!res.ok || !body) {
    throw new Error(
      `OpenRouter: ${body?.error?.message ?? `HTTP ${res.status}`}`,
    );
  }
  return body;
}

export async function findKey(
  account: OpenRouter,
  name: string,
): Promise<KeyInfo | null> {
  for (let offset = 0; ;) {
    const { data } = await request<{ data: KeyInfo[] }>(
      account,
      `?offset=${offset}`,
    );
    const found = data.find((key) => key.name === name);
    if (found) return found;
    if (data.length === 0) return null;
    offset += data.length;
  }
}

/** Makes a key and returns its secret, which OpenRouter shows only once. */
export async function createKey(
  account: OpenRouter,
  name: string,
  monthlyLimitUsd: number,
): Promise<string> {
  const { key } = await request<{ key: string }>(account, "", {
    method: "POST",
    body: JSON.stringify({
      name,
      limit: monthlyLimitUsd,
      limit_reset: "monthly",
    }),
  });
  if (!key) throw new Error("OpenRouter: no key in the response");
  return key;
}

export async function setKeyLimit(
  account: OpenRouter,
  hash: string,
  monthlyLimitUsd: number,
): Promise<void> {
  await request(account, `/${hash}`, {
    method: "PATCH",
    body: JSON.stringify({ limit: monthlyLimitUsd, limit_reset: "monthly" }),
  });
}

export async function deleteKey(
  account: OpenRouter,
  name: string,
): Promise<boolean> {
  const key = await findKey(account, name);
  if (!key) return false;
  await request(account, `/${key.hash}`, { method: "DELETE" });
  return true;
}

/**
 * Makes sure the site has a capped key. Returns the secret to store on the
 * Worker when a new key was made, or null when the Worker already holds a
 * good one (whose cap is brought in line with the setting).
 */
export async function ensureSiteKey(
  account: OpenRouter,
  name: string,
  monthlyLimitUsd: number,
  workerHasSecret: boolean,
): Promise<string | null> {
  const existing = await findKey(account, name);
  if (existing && workerHasSecret) {
    if (existing.limit !== monthlyLimitUsd)
      await setKeyLimit(account, existing.hash, monthlyLimitUsd);
    return null;
  }
  // A key whose secret the Worker has lost cannot be read again: replace it.
  if (existing)
    await request(account, `/${existing.hash}`, { method: "DELETE" });
  return createKey(account, name, monthlyLimitUsd);
}

/** `fast=vendor/model-a, smart=vendor/model-b` -> alias -> model id. */
export function parseModels(
  setting: string | undefined,
): Record<string, string> {
  const models: Record<string, string> = {};
  for (const entry of (setting ?? "").split(",")) {
    const text = entry.trim();
    if (!text) continue;
    const eq = text.indexOf("=");
    const alias = text.slice(0, eq).trim();
    const id = text.slice(eq + 1).trim();
    if (
      eq < 1 ||
      !/^[a-z0-9][a-z0-9._-]{0,39}$/.test(alias) ||
      !/^[A-Za-z0-9._:/-]+$/.test(id)
    ) {
      throw new Error(`LGTM_AI_MODELS: "${text}" is not alias=provider/model`);
    }
    models[alias] = id;
  }
  return models;
}

/** The site's aliases resolved against what the owner allows; throws on any other. */
export function resolveModels(
  aliases: readonly string[],
  setting: string | undefined,
): Record<string, string> {
  const allowed = parseModels(setting);
  const unknown = aliases.filter((alias) => !Object.hasOwn(allowed, alias));
  if (unknown.length > 0) {
    const known = Object.keys(allowed).join(", ") || "none";
    throw new Error(
      `lgtm.json asks for the AI model${unknown.length > 1 ? "s" : ""} ${unknown.join(", ")}, which LGTM_AI_MODELS does not allow (allowed: ${known}).`,
    );
  }
  return Object.fromEntries(aliases.map((alias) => [alias, allowed[alias]]));
}

export function parseLimit(value: string | undefined, name: string): number {
  const limit = Number(value);
  if (!Number.isFinite(limit) || limit <= 0 || limit > 10_000) {
    throw new Error(`${name} must be a dollar amount above 0.`);
  }
  return limit;
}
