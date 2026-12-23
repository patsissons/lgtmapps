import { API, call, LgtmError } from "./call.ts";

export type Part =
  { type: "text"; text: string } | { type: "image"; data: string };

export interface Message {
  role: "system" | "user" | "assistant";
  content: string | Part[];
}

export interface ChatRequest {
  messages: Message[];
  /** One of the model aliases in the site's lgtm.json; default: the first. */
  model?: string;
  options?: { maxTokens?: number; temperature?: number };
}

export interface ChatReply {
  text: string;
  usage: { input: number; output: number };
  model: string;
}

function post(request: ChatRequest, stream: boolean): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...request, stream }),
  };
}

/**
 * Asks the model and yields the reply as it is written. After the loop,
 * `.reply` holds the whole text and the usage.
 *
 *   const stream = lgtm.ai.stream({ messages });
 *   for await (const text of stream) output.textContent += text;
 */
export function stream(
  request: ChatRequest,
): AsyncIterable<string> & { reply: Promise<ChatReply> } {
  let settle: (reply: ChatReply) => void;
  let fail: (error: unknown) => void;
  const reply = new Promise<ChatReply>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  // Nobody has to await `.reply`; an unread failure must not be "unhandled".
  reply.catch(() => {});

  async function* run(): AsyncGenerator<string> {
    try {
      const res = await fetch(`${API}/ai/chat`, {
        credentials: "same-origin",
        ...post(request, true),
      });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as {
          error?: { code: string; message: string };
        } | null;
        throw new LgtmError(
          body?.error?.code ?? "http_error",
          body?.error?.message ?? `Request failed (${res.status})`,
          res.status,
        );
      }
      const decoder = new TextDecoder();
      let buffer = "";
      let text = "";
      let done: ChatReply | null = null;
      const reader = res.body.getReader();
      for (;;) {
        const { value, done: ended } = await reader.read();
        if (ended) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf("\n\n")) >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          if (!line.startsWith("data: ")) continue;
          const event = JSON.parse(line.slice(6)) as {
            type: string;
            text?: string;
            usage?: ChatReply["usage"];
            model?: string;
            code?: string;
            message?: string;
          };
          if (event.type === "text" && event.text) {
            text += event.text;
            yield event.text;
          } else if (event.type === "done") {
            done = {
              text,
              usage: event.usage ?? { input: 0, output: 0 },
              model: event.model ?? "",
            };
          } else if (event.type === "error") {
            throw new LgtmError(
              event.code ?? "provider_error",
              event.message ?? "The reply was cut short",
            );
          }
        }
      }
      if (!done)
        throw new LgtmError("provider_error", "The reply was cut short");
      settle(done);
    } catch (err) {
      fail(err);
      throw err;
    }
  }
  return Object.assign(run(), { reply });
}

/** Asks the model and resolves with the whole reply. */
export function chat(request: ChatRequest): Promise<ChatReply> {
  return call("/ai/chat", post(request, false));
}

/**
 * Turns an image file into a message part, scaled down so it fits the
 * site's limits. Use it in a user message's `content` list.
 */
export async function imagePart(
  file: Blob,
  options: { maxEdge?: number; quality?: number } = {},
): Promise<Part> {
  const { maxEdge = 1600, quality = 0.85 } = options;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return { type: "image", data: canvas.toDataURL("image/jpeg", quality) };
}
