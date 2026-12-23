import type { Access } from "./config.ts";
import type { User } from "./auth.ts";

/** Case-insensitive match where `*` stands for any run of characters. */
export function globMatch(pattern: string, value: string): boolean {
  const source = pattern
    .toLowerCase()
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`).test(value.toLowerCase());
}

/** Whether a user is on an email allowlist. An unverified email never is. */
export function isAllowedUser(
  user: User | null,
  allowedUsers: readonly string[],
): boolean {
  if (!user?.email || user.emailVerified !== true) return false;
  return allowedUsers.some((pattern) => globMatch(pattern, user.email!));
}

export type AccessDecision = "allow" | "sign-in" | "forbidden";

export function checkAccess(access: Access, user: User | null): AccessDecision {
  if (access.mode === "public") return "allow";
  if (!user) return "sign-in";
  if (access.mode === "signed-in") return "allow";
  return isAllowedUser(user, access.allowedUsers) ? "allow" : "forbidden";
}
