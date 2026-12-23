import { isAllowedUser } from "./access.ts";
import type { User } from "./auth.ts";
import { ConfigError } from "./config-error.ts";

/**
 * Who may do one thing to a collection or a file prefix.
 * - `none`: nobody from a browser (server code still can). The default.
 * - `public`: anyone, signed in or not.
 * - `user`: any signed-in user.
 * - `owner`: the signed-in user who created the item.
 * - `{ allowedUsers }`: signed-in users whose verified email matches a glob.
 */
export type Rule =
  "none" | "public" | "user" | "owner" | { allowedUsers: string[] };

export function parseRule(value: unknown, what: string): Rule {
  if (value === undefined) return "none";
  if (
    value === "none" ||
    value === "public" ||
    value === "user" ||
    value === "owner"
  )
    return value;
  if (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).length === 1 &&
    Array.isArray((value as { allowedUsers?: unknown }).allowedUsers)
  ) {
    const allowedUsers = (value as { allowedUsers: unknown[] }).allowedUsers;
    if (
      allowedUsers.length > 0 &&
      allowedUsers.every((item) => typeof item === "string" && item !== "")
    ) {
      return { allowedUsers: allowedUsers as string[] };
    }
  }
  throw new ConfigError(
    `${what} must be "none", "public", "user", "owner" or { "allowedUsers": [...] }`,
  );
}

export type RuleResult =
  /** Allowed for every item. */
  | "all"
  /** Allowed only for items the user owns. */
  | "own"
  /** Refused: nobody is signed in and the rule needs someone. */
  | "sign-in"
  /** Refused. */
  | "deny";

export function applyRule(rule: Rule, user: User | null): RuleResult {
  if (rule === "none") return "deny";
  if (rule === "public") return "all";
  if (!user) return "sign-in";
  if (rule === "user") return "all";
  if (rule === "owner") return "own";
  return isAllowedUser(user, rule.allowedUsers) ? "all" : "deny";
}
