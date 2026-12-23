import { ConfigError } from "./config-error.ts";

/**
 * An LGTM site's AI policy, from `ai` in lgtm.json. Without it the site has
 * no AI at all. Every limit has a conservative default; a site states only
 * the models it needs and whatever it wants looser or tighter.
 */
export interface AiPolicy {
  /** Model aliases this site may use; the first is the default. */
  models: string[];
  /** Email globs; empty means any signed-in user. Sign-in is always required. */
  allowedUsers: string[];
  /** A system prompt the server adds; with it, callers may not send their own. */
  system?: string;
  /** Per role, a pattern the whole message must match. Roles not listed are refused. */
  messagePatterns?: Record<string, string>;
  maxMessages: number;
  /** Total characters of text across all messages. */
  maxChars: number;
  /** The most output tokens one call may ask for. */
  maxTokens: number;
  maxImages: number;
  maxImageBytes: number;
  /** Seconds a user must wait between calls. */
  rateLimitSeconds: number;
  /** Tokens (input + output) one user may spend per UTC day. */
  dailyTokens: number;
  /**
   * Tokens all users together may spend per UTC day. Signing in is free, so
   * per-user limits alone do not bound someone who makes many accounts.
   */
  siteDailyTokens: number;
}

export const AI_DEFAULTS = {
  maxMessages: 16,
  maxChars: 4000,
  maxTokens: 1000,
  maxImages: 0,
  maxImageBytes: 4 * 1024 * 1024,
  rateLimitSeconds: 10,
  dailyTokens: 50_000,
  siteDailyTokens: 500_000,
} as const;

const HARD_MAX: Record<keyof typeof AI_DEFAULTS, number> = {
  maxMessages: 100,
  maxChars: 200_000,
  maxTokens: 16_000,
  maxImages: 8,
  maxImageBytes: 8 * 1024 * 1024,
  rateLimitSeconds: 86_400,
  dailyTokens: 10_000_000,
  siteDailyTokens: 100_000_000,
};

export const MODEL_ALIAS = /^[a-z0-9][a-z0-9._-]{0,39}$/;
export const ROLES = ["system", "user", "assistant"] as const;

const KEYS = [
  "models",
  "allowedUsers",
  "system",
  "messagePatterns",
  ...Object.keys(AI_DEFAULTS),
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A message matches only if the pattern covers all of it. */
export function wholeMatch(pattern: string): RegExp {
  return new RegExp(`^(?:${pattern})$`, "s");
}

export function parseAi(raw: unknown): AiPolicy {
  if (!isRecord(raw)) throw new ConfigError("ai must be an object");
  for (const key of Object.keys(raw)) {
    if (!KEYS.includes(key))
      throw new ConfigError(`ai has an unknown key "${key}"`);
  }
  const { models } = raw;
  if (
    !Array.isArray(models) ||
    models.length === 0 ||
    models.some(
      (alias) => typeof alias !== "string" || !MODEL_ALIAS.test(alias),
    )
  ) {
    throw new ConfigError("ai.models must list at least one model alias");
  }
  const allowedUsers = raw.allowedUsers ?? [];
  if (
    !Array.isArray(allowedUsers) ||
    allowedUsers.some((item) => typeof item !== "string" || item === "")
  ) {
    throw new ConfigError("ai.allowedUsers must be a list of email patterns");
  }
  const policy: AiPolicy = {
    models: models as string[],
    allowedUsers: allowedUsers as string[],
    ...AI_DEFAULTS,
  };
  for (const key of Object.keys(AI_DEFAULTS) as (keyof typeof AI_DEFAULTS)[]) {
    const value = raw[key];
    if (value === undefined) continue;
    const min = key === "maxImages" || key === "rateLimitSeconds" ? 0 : 1;
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < min ||
      value > HARD_MAX[key]
    ) {
      throw new ConfigError(
        `ai.${key} must be a whole number from ${min} to ${HARD_MAX[key]}`,
      );
    }
    policy[key] = value;
  }
  if (raw.system !== undefined) {
    if (
      typeof raw.system !== "string" ||
      raw.system === "" ||
      raw.system.length > 20_000
    ) {
      throw new ConfigError("ai.system must be a non-empty string");
    }
    policy.system = raw.system;
  }
  if (raw.messagePatterns !== undefined) {
    if (
      !isRecord(raw.messagePatterns) ||
      Object.keys(raw.messagePatterns).length === 0
    ) {
      throw new ConfigError("ai.messagePatterns must map roles to patterns");
    }
    const patterns: Record<string, string> = {};
    for (const [role, pattern] of Object.entries(raw.messagePatterns)) {
      if (!(ROLES as readonly string[]).includes(role)) {
        throw new ConfigError(`ai.messagePatterns: "${role}" is not a role`);
      }
      if (role === "system" && policy.system !== undefined) {
        throw new ConfigError(
          "ai.messagePatterns.system cannot be combined with ai.system",
        );
      }
      if (typeof pattern !== "string" || pattern === "") {
        throw new ConfigError(`ai.messagePatterns.${role} must be a pattern`);
      }
      try {
        wholeMatch(pattern);
      } catch {
        throw new ConfigError(
          `ai.messagePatterns.${role} is not a valid pattern`,
        );
      }
      patterns[role] = pattern;
    }
    policy.messagePatterns = patterns;
  }
  return policy;
}
