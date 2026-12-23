import { afterEach, expect, test, vi } from "vitest";
import { call, LgtmError } from "./index.ts";

afterEach(() => vi.unstubAllGlobals());

test("a platform error becomes an LgtmError with its code", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json(
      { error: { code: "auth_required", message: "Sign in" } },
      { status: 401 },
    ),
  );
  const err = await call("/ai/chat").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LgtmError);
  expect(err).toMatchObject({ code: "auth_required", status: 401 });
});

test("a successful call returns the body", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ ok: true }));
  expect(await call("/health")).toEqual({ ok: true });
});
