import { expect, test } from "vitest";
import { ConfigError, parseConfig } from "./config.ts";

test("a name is all an LGTM site needs; it is public by default", () => {
  expect(parseConfig({ name: "my-site" })).toEqual({
    name: "my-site",
    access: { mode: "public" },
    auth: {},
    secrets: [],
  });
});

test("reads access, auth and secrets", () => {
  expect(parseConfig({ name: "a", access: "signed-in" }).access).toEqual({
    mode: "signed-in",
  });
  expect(
    parseConfig({ name: "a", access: { allowedUsers: ["*@x.dev"] } }).access,
  ).toEqual({
    mode: "users",
    allowedUsers: ["*@x.dev"],
  });
  expect(
    parseConfig({ name: "a", auth: { clientId: "a" }, secrets: ["API_KEY"] }),
  ).toMatchObject({
    auth: { clientId: "a" },
    secrets: ["API_KEY"],
  });
});

test.each([
  [null],
  [[]],
  [{}],
  [{ name: "Bad_Name" }],
  [{ name: "-a" }],
  [{ name: "a".repeat(41) }],
  [{ name: "a", acess: "public" }],
  [{ name: "a", access: "private" }],
  [{ name: "a", access: { allowedUsers: [] } }],
  [{ name: "a", access: { allowedUsers: ["x"], extra: 1 } }],
  [{ name: "a", access: { allowedUsers: [""] } }],
  [{ name: "a", auth: { secret: "x" } }],
  [{ name: "a", auth: { clientId: "" } }],
  [{ name: "a", secrets: ["lower"] }],
  [{ name: "a", secrets: ["LGTM_SESSION_SECRET"] }],
  [{ name: "a", secrets: ["CLOUDFLARE_API_TOKEN"] }],
])("rejects %j", (raw) => {
  expect(() => parseConfig(raw)).toThrow(ConfigError);
});
