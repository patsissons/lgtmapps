import { isAllowedUser } from "./access.ts";
import { wholeMatch, ROLES, type AiPolicy } from "./ai-config.ts";
import type { User } from "./auth.ts";
import { errorResponse, HttpError, json } from "./http.ts";

/**
 * The AI route of an LGTM site: `POST <prefix>/ai/chat`. The site's Worker
 * holds an OpenRouter key capped for this site alone, and nothing reaches
 * the provider unless the policy in the deployed lgtm.json allows it. The
 * caller chooses only messages, one of the allowed models and a token count
 * within the limit; everything else is set here.
 */

export interface AiEnv {
  /** Secret: this site's own OpenRouter key, minted by the CLI with a spend cap. */
  LGTM_OPENROUTER_KEY?: string;
  /** JSON object: model alias -> OpenRouter model id, fixed at deploy. */
  LGTM_AI_MODELS?: string;
  LGTM_DEV?: string;
  DB?: D1Database;
}

type Part =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

interface Message {
  role: string;
  content: string | Part[];
}

export interface ChatRequest {
  model: string;
  messages: Message[];
  maxTokens: number;
  temperature?: number;
  stream: boolean;
  /** Characters of text sent, for the token reservation. */
  chars: number;
}

const IMAGE_URL =
  /^data:image\/(?:png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/;
const PROVIDER_URL = "https://openrouter.ai/api/v1/chat/completions";
const PROVIDER_TIMEOUT_MS = 120_000;

function bad(message: string): never {
  throw new HttpError(400, "invalid_request", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Checks a caller's body against the policy and rebuilds it from scratch,
 * so nothing the caller sent goes to the provider unexamined.
 */
export function buildRequest(body: unknown, policy: AiPolicy): ChatRequest {
  if (!isRecord(body)) bad("Body must be a JSON object");
  const model = body.model ?? policy.models[0];
  if (typeof model !== "string" || !policy.models.includes(model)) {
    throw new HttpError(
      403,
      "model_not_allowed",
      "This site does not allow that model",
    );
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0)
    bad("messages must be a non-empty list");
  if (body.messages.length > policy.maxMessages) {
    throw new HttpError(
      413,
      "too_many_messages",
      `At most ${policy.maxMessages} messages`,
    );
  }

  const patterns = policy.messagePatterns;
  let chars = 0;
  let images = 0;
  const messages: Message[] = [];
  for (const raw of body.messages as unknown[]) {
    if (
      !isRecord(raw) ||
      typeof raw.role !== "string" ||
      !(ROLES as readonly string[]).includes(raw.role)
    ) {
      bad("Each message needs a role of system, user or assistant");
    }
    const { role } = raw;
    if (role === "system" && policy.system !== undefined) {
      throw new HttpError(
        403,
        "message_not_allowed",
        "This site sets its own system prompt",
      );
    }
    const parts: Part[] = [];
    let text = "";
    if (typeof raw.content === "string") {
      text = raw.content;
    } else if (Array.isArray(raw.content)) {
      for (const part of raw.content as unknown[]) {
        if (
          isRecord(part) &&
          part.type === "text" &&
          typeof part.text === "string"
        ) {
          text += part.text;
          parts.push({ type: "text", text: part.text });
        } else if (
          isRecord(part) &&
          part.type === "image" &&
          typeof part.data === "string"
        ) {
          if (role !== "user") bad("Only user messages may carry images");
          // Never a remote URL: the provider would fetch whatever it named.
          const match = IMAGE_URL.exec(part.data);
          if (!match)
            bad(
              "An image must be a base64 data URL of a png, jpeg, webp or gif",
            );
          if (++images > policy.maxImages) {
            throw new HttpError(
              413,
              "too_many_images",
              `At most ${policy.maxImages} images`,
            );
          }
          if ((match[1].length * 3) / 4 > policy.maxImageBytes) {
            throw new HttpError(
              413,
              "image_too_large",
              `Images may be at most ${policy.maxImageBytes} bytes`,
            );
          }
          parts.push({ type: "image_url", image_url: { url: part.data } });
        } else {
          bad(
            "A content part must be { type: 'text', text } or { type: 'image', data }",
          );
        }
      }
    } else {
      bad("content must be a string or a list of parts");
    }
    chars += text.length;
    if (chars > policy.maxChars) {
      throw new HttpError(
        413,
        "too_long",
        `At most ${policy.maxChars} characters in all`,
      );
    }
    if (patterns) {
      // Once any pattern is declared, a role without one is not allowed.
      if (
        !Object.hasOwn(patterns, role) ||
        !wholeMatch(patterns[role]).test(text)
      ) {
        throw new HttpError(
          403,
          "message_not_allowed",
          `This site does not allow that ${role} message`,
        );
      }
    }
    messages.push({
      role,
      content: parts.some((part) => part.type === "image_url") ? parts : text,
    });
  }
  if (policy.system !== undefined)
    messages.unshift({ role: "system", content: policy.system });

  const options = isRecord(body.options) ? body.options : {};
  let maxTokens = policy.maxTokens;
  if (options.maxTokens !== undefined) {
    if (
      typeof options.maxTokens !== "number" ||
      !Number.isInteger(options.maxTokens) ||
      options.maxTokens < 1
    ) {
      bad("options.maxTokens must be a positive whole number");
    }
    maxTokens = Math.min(options.maxTokens, policy.maxTokens);
  }
  const request: ChatRequest = {
    model,
    messages,
    maxTokens,
    stream: body.stream !== false,
    chars,
  };
  if (options.temperature !== undefined) {
    if (
      typeof options.temperature !== "number" ||
      options.temperature < 0 ||
      options.temperature > 2
    ) {
      bad("options.temperature must be from 0 to 2");
    }
    request.temperature = options.temperature;
  }
  return request;
}

const USAGE_SCHEMA = `CREATE TABLE IF NOT EXISTS _lgtm_ai_usage (
  user TEXT NOT NULL,
  day TEXT NOT NULL,
  last INTEGER NOT NULL,
  requests INTEGER NOT NULL,
  tokens INTEGER NOT NULL,
  PRIMARY KEY (user, day)
)`;
const schemaReady = new WeakMap<object, Promise<unknown>>();

function ensureUsage(db: D1Database): Promise<unknown> {
  let ready = schemaReady.get(db);
  if (!ready) {
    ready = db.prepare(USAGE_SCHEMA).run();
    schemaReady.set(db, ready);
    ready.catch(() => schemaReady.delete(db));
  }
  return ready;
}

/** The usage row that counts every user of the site together. */
const SITE_ROW = "*";

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * Takes the user's turn and reserves its tokens in one conditional write,
 * before the provider is called: two requests racing cannot both pass, and
 * a call that then fails has still used its turn. Throws 429 otherwise.
 * The same tokens are then reserved against the whole site's day, which is
 * what bounds a caller who signs in with many accounts; that throws 503.
 */
export async function claim(
  db: D1Database,
  user: string,
  reserve: number,
  policy: AiPolicy,
  now = Date.now(),
): Promise<void> {
  await ensureUsage(db);
  const day = utcDay(now);
  const cutoff = now - policy.rateLimitSeconds * 1000;
  if (reserve <= policy.dailyTokens) {
    const result = await db
      .prepare(
        `INSERT INTO _lgtm_ai_usage (user, day, last, requests, tokens) VALUES (?1, ?2, ?3, 1, ?4)
         ON CONFLICT (user, day) DO UPDATE SET last = ?3, requests = requests + 1, tokens = tokens + ?4
         WHERE last <= ?5 AND tokens + ?4 <= ?6`,
      )
      .bind(user, day, now, reserve, cutoff, policy.dailyTokens)
      .run();
    if (result.meta.changes === 1) {
      if (reserve <= policy.siteDailyTokens) {
        const site = await db
          .prepare(
            `INSERT INTO _lgtm_ai_usage (user, day, last, requests, tokens) VALUES (?1, ?2, ?3, 1, ?4)
             ON CONFLICT (user, day) DO UPDATE SET last = ?3, requests = requests + 1, tokens = tokens + ?4
             WHERE tokens + ?4 <= ?5`,
          )
          .bind(SITE_ROW, day, now, reserve, policy.siteDailyTokens)
          .run();
        if (site.meta.changes === 1) return;
      }
      // The turn stays used; the tokens it reserved go back to the user.
      await db
        .prepare(
          "UPDATE _lgtm_ai_usage SET tokens = MAX(0, tokens - ?1) WHERE user = ?2 AND day = ?3",
        )
        .bind(reserve, user, day)
        .run();
      throw new HttpError(
        503,
        "site_budget_exceeded",
        "This site has used today's AI allowance",
      );
    }
  }
  const row = await db
    .prepare(
      "SELECT last, tokens FROM _lgtm_ai_usage WHERE user = ? AND day = ?",
    )
    .bind(user, day)
    .first<{ last: number; tokens: number }>();
  if (row && row.last > cutoff) {
    const wait = Math.max(1, Math.ceil((row.last - cutoff) / 1000));
    throw new RateLimited(
      "rate_limited",
      `Wait ${wait}s before the next request`,
      wait,
    );
  }
  throw new RateLimited(
    "budget_exceeded",
    "You have used today's AI allowance on this site",
    3600,
  );
}

export class RateLimited extends HttpError {
  readonly retryAfter: number;

  constructor(code: string, message: string, retryAfter: number) {
    super(429, code, message);
    this.retryAfter = retryAfter;
  }
}

/** Replaces a reservation with what the call really used, for the user and the site. */
export async function settle(
  db: D1Database,
  user: string,
  reserve: number,
  used: number,
  now = Date.now(),
): Promise<void> {
  await db
    .prepare(
      "UPDATE _lgtm_ai_usage SET tokens = MAX(0, tokens - ?1 + ?2) WHERE user IN (?3, ?4) AND day = ?5",
    )
    .bind(reserve, used, user, SITE_ROW, utcDay(now))
    .run();
}

export interface Usage {
  input: number;
  output: number;
}

/**
 * Reads the provider's SSE stream, hands each piece of text to `onText` and
 * resolves with the usage it reported (zeros if it reported none).
 */
export async function readProviderStream(
  body: ReadableStream<Uint8Array>,
  onText: (text: string) => void,
): Promise<Usage> {
  const usage: Usage = { input: 0, output: 0 };
  const decoder = new TextDecoder();
  let buffer = "";
  const line = (text: string) => {
    if (!text.startsWith("data:")) return;
    const data = text.slice(5).trim();
    if (data === "" || data === "[DONE]") return;
    let chunk: {
      choices?: { delta?: { content?: unknown } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      error?: { message?: string };
    };
    try {
      chunk = JSON.parse(data) as typeof chunk;
    } catch {
      return;
    }
    if (chunk.error)
      throw new HttpError(
        502,
        "provider_error",
        "The model provider reported an error",
      );
    const piece = chunk.choices?.[0]?.delta?.content;
    if (typeof piece === "string" && piece !== "") onText(piece);
    if (chunk.usage) {
      usage.input = Number(chunk.usage.prompt_tokens) || 0;
      usage.output = Number(chunk.usage.completion_tokens) || 0;
    }
  };
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      line(buffer.slice(0, index).trimEnd());
      buffer = buffer.slice(index + 1);
    }
  }
  line(buffer.trimEnd());
  return usage;
}

export interface AiDeps {
  fetcher?: typeof fetch;
  waitUntil(promise: Promise<unknown>): void;
  now?: () => number;
}

function modelMap(env: AiEnv): Record<string, string> {
  try {
    const parsed = JSON.parse(env.LGTM_AI_MODELS ?? "{}") as unknown;
    return isRecord(parsed) ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

const sse = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

export async function handleAi(
  request: Request,
  url: URL,
  path: string,
  env: AiEnv,
  site: { name: string; ai?: AiPolicy },
  user: User | null,
  deps: AiDeps,
): Promise<Response> {
  const policy = site.ai;
  // A site without an ai policy has no AI route at all.
  if (!policy || path !== "chat")
    return errorResponse(404, "not_found", "No such route");
  if (request.method !== "POST")
    return errorResponse(405, "method_not_allowed", "Method not allowed", {
      allow: "POST",
    });

  // 1. Who: always a signed-in user, and on the list if there is one.
  if (!user)
    throw new HttpError(401, "auth_required", "Sign in to use AI on this site");
  if (
    policy.allowedUsers.length > 0 &&
    !isAllowedUser(user, policy.allowedUsers)
  ) {
    throw new HttpError(
      403,
      "user_not_allowed",
      "Your account may not use AI on this site",
    );
  }

  // 2. What: model, messages and options, against the deployed policy.
  const text = await request.text();
  const maxBody =
    policy.maxChars * 4 +
    policy.maxImages * policy.maxImageBytes * 1.4 +
    65_536;
  if (text.length > maxBody)
    throw new HttpError(413, "too_large", "Request body is too large");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid_request", "Body must be JSON");
  }
  const chat = buildRequest(body, policy);

  const dev =
    env.LGTM_DEV === "1" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const providerModel = modelMap(env)[chat.model];
  const stubbed = dev && !env.LGTM_OPENROUTER_KEY;
  if (!stubbed && (!env.LGTM_OPENROUTER_KEY || !providerModel)) {
    return errorResponse(
      503,
      "ai_not_configured",
      "AI is not set up for this LGTM site",
    );
  }
  if (!env.DB)
    return errorResponse(
      503,
      "ai_not_configured",
      "AI needs the site's database",
    );

  // 3. How much: the turn and its tokens are taken before the provider is called.
  // One instant for the claim and its settlement, so both name the same day.
  const at = (deps.now ?? Date.now)();
  const reserve =
    chat.maxTokens + Math.ceil(chat.chars / 3) + 1000 * countImages(chat);
  try {
    await claim(env.DB, user.id, reserve, policy, at);
  } catch (err) {
    if (err instanceof RateLimited) {
      return errorResponse(429, err.code, err.message, {
        "retry-after": String(err.retryAfter),
      });
    }
    throw err;
  }
  const db = env.DB;
  const finish = (usage: Usage) =>
    deps.waitUntil(
      settle(
        db,
        user.id,
        reserve,
        usage.input + usage.output || reserve,
        at,
      ).catch((err: unknown) =>
        console.warn("lgtm ai: usage not settled", err),
      ),
    );

  // 4. The provider.
  let upstream: ReadableStream<Uint8Array>;
  if (stubbed) {
    upstream = devStream(chat);
  } else {
    let res: Response;
    try {
      res = await (deps.fetcher ?? fetch)(PROVIDER_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.LGTM_OPENROUTER_KEY}`,
          "content-type": "application/json",
          "http-referer": url.origin,
          "x-title": `LGTM site: ${site.name}`,
        },
        body: JSON.stringify({
          model: providerModel,
          messages: chat.messages,
          max_tokens: chat.maxTokens,
          ...(chat.temperature !== undefined
            ? { temperature: chat.temperature }
            : {}),
          stream: true,
          usage: { include: true },
          // Ties the provider's own abuse tracking to the person, not the site.
          user: user.id,
        }),
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
    } catch (err) {
      console.warn("lgtm ai: provider unreachable", err);
      finish({ input: 0, output: 0 });
      return errorResponse(
        502,
        "provider_error",
        "The model provider could not be reached",
      );
    }
    if (!res.ok || !res.body) {
      console.warn("lgtm ai: provider refused", res.status);
      finish({ input: 0, output: 0 });
      // 402/403 from OpenRouter mean this site's key has hit its spend cap.
      return res.status === 402 || res.status === 403
        ? errorResponse(
            503,
            "site_budget_exceeded",
            "This site has used its AI budget",
          )
        : errorResponse(
            502,
            "provider_error",
            "The model provider reported an error",
          );
    }
    upstream = res.body;
  }

  if (!chat.stream) {
    let out = "";
    try {
      const usage = await readProviderStream(
        upstream,
        (piece) => (out += piece),
      );
      finish(usage);
      return json({ text: out, usage, model: chat.model });
    } catch (err) {
      finish({ input: 0, output: 0 });
      throw err;
    }
  }

  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const write = (value: unknown) => writer.write(encoder.encode(sse(value)));
  deps.waitUntil(
    (async () => {
      try {
        const usage = await readProviderStream(
          upstream,
          (piece) => void write({ type: "text", text: piece }).catch(() => {}),
        );
        finish(usage);
        await write({ type: "done", usage, model: chat.model });
      } catch (err) {
        finish({ input: 0, output: 0 });
        console.warn("lgtm ai: stream failed", err);
        await write({
          type: "error",
          code: "provider_error",
          message: "The reply was cut short",
        }).catch(() => {});
      } finally {
        await writer.close().catch(() => {});
      }
    })(),
  );
  return new Response(readable, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    },
  });
}

function countImages(chat: ChatRequest): number {
  let count = 0;
  for (const message of chat.messages) {
    if (Array.isArray(message.content))
      count += message.content.filter(
        (part) => part.type === "image_url",
      ).length;
  }
  return count;
}

/** Under `lgtm dev` with no key, a canned reply in the provider's format. */
function devStream(chat: ChatRequest): ReadableStream<Uint8Array> {
  const last = chat.messages
    .filter((message) => message.role === "user")
    .at(-1);
  const said = typeof last?.content === "string" ? last.content : "(an image)";
  const words = `[dev stub: no model was called] You said: ${said}`.split(
    /(?<= )/,
  );
  const encoder = new TextEncoder();
  const chunks = [
    ...words.map((word) => ({ choices: [{ delta: { content: word } }] })),
    {
      choices: [],
      usage: {
        prompt_tokens: Math.ceil(chat.chars / 4),
        completion_tokens: words.length,
      },
    },
  ];
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks)
        controller.enqueue(encoder.encode(sse(chunk)));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
}
