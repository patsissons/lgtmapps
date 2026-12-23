import { expect, test } from "vitest";
import { resolvesPublicly } from "./commands/deploy.ts";

const answer = (body: unknown, status = 200) =>
  (async () => Response.json(body, { status })) as typeof fetch;

test("a host with an address on public DNS resolves", async () => {
  expect(
    await resolvesPublicly(
      "a.lgtm.page",
      answer({ Status: 0, Answer: [{ data: "1.2.3.4" }] }),
    ),
  ).toBe(true);
});

test("no such host, an empty answer or a failed lookup do not", async () => {
  expect(await resolvesPublicly("a.lgtm.page", answer({ Status: 3 }))).toBe(
    false,
  );
  expect(
    await resolvesPublicly("a.lgtm.page", answer({ Status: 0, Answer: [] })),
  ).toBe(false);
  expect(await resolvesPublicly("a.lgtm.page", answer({}, 500))).toBe(false);
  const down = (async () => {
    throw new Error("offline");
  }) as typeof fetch;
  expect(await resolvesPublicly("a.lgtm.page", down)).toBe(false);
});
