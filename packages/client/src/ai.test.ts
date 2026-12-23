import { afterEach, expect, test, vi } from "vitest";
import { chat, stream } from "./ai.ts";

afterEach(() => vi.unstubAllGlobals());

function sse(events: unknown[], chunk = 9): Response {
  const text = events
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("");
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < text.length; i += chunk)
          controller.enqueue(encoder.encode(text.slice(i, i + chunk)));
        controller.close();
      },
    }),
  );
}

const messages = [{ role: "user" as const, content: "hi" }];

test("chat asks for one reply", async () => {
  let sent: unknown;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent = { url, body: JSON.parse(String(init.body)) };
    return Response.json({
      text: "Hello",
      usage: { input: 1, output: 2 },
      model: "small",
    });
  });
  expect(
    await chat({ messages, model: "small", options: { maxTokens: 5 } }),
  ).toEqual({
    text: "Hello",
    usage: { input: 1, output: 2 },
    model: "small",
  });
  expect(sent).toEqual({
    url: "/_lgtm/v1/ai/chat",
    body: {
      messages,
      model: "small",
      options: { maxTokens: 5 },
      stream: false,
    },
  });
});

test("stream yields text as it arrives, then the whole reply", async () => {
  vi.stubGlobal("fetch", async () =>
    sse([
      { type: "text", text: "Hel" },
      { type: "text", text: "lo" },
      { type: "done", usage: { input: 3, output: 2 }, model: "small" },
    ]),
  );
  const reply = stream({ messages });
  const pieces: string[] = [];
  for await (const text of reply) pieces.push(text);
  expect(pieces).toEqual(["Hel", "lo"]);
  expect(await reply.reply).toEqual({
    text: "Hello",
    usage: { input: 3, output: 2 },
    model: "small",
  });
});

test("a refused request throws its code, from the loop and from .reply", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json(
      { error: { code: "rate_limited", message: "Wait 5s" } },
      { status: 429 },
    ),
  );
  const reply = stream({ messages });
  await expect(
    (async () => {
      for await (const _ of reply) void _;
    })(),
  ).rejects.toMatchObject({ code: "rate_limited", status: 429 });
  await expect(reply.reply).rejects.toMatchObject({ code: "rate_limited" });
});

test("a reply cut short is an error, not a silent partial answer", async () => {
  vi.stubGlobal("fetch", async () =>
    sse([
      { type: "text", text: "Hel" },
      { type: "error", code: "provider_error", message: "cut" },
    ]),
  );
  const seen: string[] = [];
  await expect(
    (async () => {
      for await (const text of stream({ messages })) seen.push(text);
    })(),
  ).rejects.toMatchObject({ code: "provider_error" });
  expect(seen).toEqual(["Hel"]);
  vi.stubGlobal("fetch", async () => sse([{ type: "text", text: "Hel" }]));
  await expect(
    (async () => {
      for await (const _ of stream({ messages })) void _;
    })(),
  ).rejects.toMatchObject({ code: "provider_error" });
});
