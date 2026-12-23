import { expect, test } from "vitest";
import { checkAccess, globMatch, isAllowedUser } from "./access.ts";
import type { Access } from "./config.ts";

const pat = { id: "github:1", email: "Pat@Example.com", emailVerified: true };

test("globs match whole emails, case-insensitively", () => {
  expect(globMatch("*@example.com", "pat@EXAMPLE.com")).toBe(true);
  expect(globMatch("pat@example.com", "pat@example.com")).toBe(true);
  expect(globMatch("*@example.com", "pat@example.com.evil.io")).toBe(false);
  expect(globMatch("pat@example.com", "xpat@example.com")).toBe(false);
  // A dot is a dot, not "any character".
  expect(globMatch("pat@example.com", "pat@examplexcom")).toBe(false);
  expect(globMatch("p(a|b)t@x.io", "pat@x.io")).toBe(false);
});

test("an unverified or missing email is never on a list", () => {
  expect(isAllowedUser(pat, ["*@example.com"])).toBe(true);
  expect(isAllowedUser({ ...pat, emailVerified: false }, ["*"])).toBe(false);
  expect(isAllowedUser({ id: "github:1" }, ["*"])).toBe(false);
  expect(isAllowedUser(null, ["*"])).toBe(false);
});

test("decides access for each mode", () => {
  expect(checkAccess({ mode: "public" }, null)).toBe("allow");
  expect(checkAccess({ mode: "signed-in" }, null)).toBe("sign-in");
  expect(checkAccess({ mode: "signed-in" }, { id: "x" })).toBe("allow");
  const users: Access = { mode: "users", allowedUsers: ["*@example.com"] };
  expect(checkAccess(users, null)).toBe("sign-in");
  expect(checkAccess(users, pat)).toBe("allow");
  expect(checkAccess(users, { ...pat, email: "eve@evil.io" })).toBe(
    "forbidden",
  );
});
