import { expect, test } from "vitest";
import { handlePlatform, RUNTIME_VERSION } from "./index.ts";

test("health reports the runtime version", async () => {
  const res = handlePlatform(new Request("https://x.test/_lgtm/v1/health"));
  expect(await res?.json()).toEqual({ ok: true, runtime: RUNTIME_VERSION });
});

test("unknown platform routes are a real 404", () => {
  expect(
    handlePlatform(new Request("https://x.test/_lgtm/v1/nope"))?.status,
  ).toBe(404);
});

test("everything else is left to the LGTM site", () => {
  expect(handlePlatform(new Request("https://x.test/_lgtmx"))).toBeNull();
  expect(handlePlatform(new Request("https://x.test/"))).toBeNull();
});
