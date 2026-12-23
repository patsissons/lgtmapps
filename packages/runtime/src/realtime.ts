import type { User } from "./auth.ts";
import type { SiteConfig } from "./config.ts";
import {
  canSee,
  EventLog,
  MAX_EVENT_BYTES,
  type Frame,
  type Publication,
  type Sender,
} from "./event-log.ts";
import { errorResponse, HttpError, json } from "./http.ts";
import { applyRule, type Rule } from "./rules.ts";

/** Who may listen to and send on a channel. */
export interface ChannelRules {
  subscribe: Rule;
  publish: Rule;
}

/** What the Worker tells the channel about a subscriber it has let in. */
interface Subscription {
  user: Sender | null;
  canPublish: boolean;
  /** Only events addressed to this user (owner-read collection changes). */
  ownOnly: boolean;
}

/** `chat`, or `room/abc` for a pattern declared as `room/*`. */
export const CHANNEL_NAME =
  /^[a-z0-9][a-z0-9_-]{0,39}(?:\/[A-Za-z0-9_-]{1,64})?$/;
const DB_CHANNEL = /^db:([a-z][a-z0-9_]{0,39})$/;

/**
 * The rules for a channel name. Channels are declared in lgtm.json, either
 * by exact name or as `name/*`; `db:<collection>` carries that collection's
 * changes to whoever may read it and nobody may publish to it.
 */
export function channelRules(
  config: SiteConfig,
  channel: string,
): ChannelRules | null {
  const db = DB_CHANNEL.exec(channel);
  if (db) {
    const collections = config.db?.collections ?? {};
    return Object.hasOwn(collections, db[1])
      ? { subscribe: collections[db[1]].read, publish: "none" }
      : null;
  }
  if (!CHANNEL_NAME.test(channel)) return null;
  const channels = config.realtime?.channels ?? {};
  if (Object.hasOwn(channels, channel)) return channels[channel];
  const slash = channel.indexOf("/");
  const pattern = slash > 0 ? `${channel.slice(0, slash)}/*` : null;
  return pattern && Object.hasOwn(channels, pattern) ? channels[pattern] : null;
}

interface Namespace {
  idFromName(name: string): unknown;
  get(id: never): { fetch(request: Request): Promise<Response> };
}

function stub(namespace: Namespace, channel: string) {
  return namespace.get(namespace.idFromName(channel) as never);
}

function sender(user: User | null): Sender | null {
  if (!user) return null;
  const who: Sender = { id: user.id };
  if (user.name) who.name = user.name;
  if (user.picture) who.picture = user.picture;
  return who;
}

/** Publishes from server code: no rule applies. */
export async function publish(
  namespace: Namespace,
  channel: string,
  publication: Publication,
): Promise<void> {
  const res = await stub(namespace, channel).fetch(
    new Request("https://channel/publish", {
      method: "POST",
      body: JSON.stringify(publication),
    }),
  );
  if (!res.ok)
    throw new HttpError(res.status, "invalid_request", await res.text());
}

/**
 * `<prefix>/rt/<channel>`: GET subscribes (a WebSocket upgrade, or
 * `Accept: text/event-stream` for SSE) and POST publishes one event.
 */
export async function handleRealtime(
  request: Request,
  url: URL,
  channel: string,
  namespace: Namespace | null,
  config: SiteConfig,
  user: User | null,
): Promise<Response> {
  const rules = channelRules(config, channel);
  if (!rules) return errorResponse(404, "not_found", "No such channel");
  if (!namespace)
    return errorResponse(
      503,
      "realtime_not_configured",
      "This LGTM site has no realtime",
    );

  const check = (rule: Rule) => {
    const result = applyRule(rule, user);
    if (result === "sign-in")
      throw new HttpError(401, "auth_required", "Sign in first");
    if (result === "deny")
      throw new HttpError(403, "forbidden", "This site does not allow that");
    return result;
  };
  const who = sender(user);

  if (request.method === "POST") {
    check(rules.publish);
    const text = await request.text();
    if (text.length > MAX_EVENT_BYTES * 2)
      throw new HttpError(413, "too_large", "Event is too large");
    let body: { event?: unknown; data?: unknown };
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      throw new HttpError(400, "invalid_request", "Body must be JSON");
    }
    await publish(namespace, channel, {
      event: body?.event as string,
      data: body?.data,
      sender: who,
    });
    return json({ ok: true });
  }
  if (request.method !== "GET") {
    return errorResponse(405, "method_not_allowed", "Method not allowed", {
      allow: "GET, POST",
    });
  }

  const scope = check(rules.subscribe);
  const publishScope = applyRule(rules.publish, user);
  const subscription: Subscription = {
    user: who,
    canPublish: publishScope === "all" || publishScope === "own",
    ownOnly: scope === "own",
  };
  const forward = new Request(
    `https://channel/subscribe${url.search}`,
    request,
  );
  forward.headers.set(
    "x-lgtm-subscription",
    encodeURIComponent(JSON.stringify(subscription)),
  );
  return stub(namespace, channel).fetch(forward);
}

interface SseClient {
  subscription: Subscription;
  send(text: string): void;
  close(): void;
}

/**
 * One channel: a Durable Object that fans events out to its WebSocket and
 * SSE subscribers and keeps a short history for those that reconnect.
 * WebSockets hibernate, so an idle channel costs nothing.
 */
export class LgtmRealtime {
  readonly #state: DurableObjectState;
  readonly #log: EventLog;
  readonly #sse = new Set<SseClient>();

  constructor(state: DurableObjectState) {
    this.#state = state;
    this.#log = new EventLog(state.storage.sql as never);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/publish") {
      try {
        this.#publish((await request.json()) as Publication);
      } catch (err) {
        if (err instanceof RangeError)
          return new Response(err.message, { status: 400 });
        throw err;
      }
      return new Response(null, { status: 204 });
    }

    const subscription = JSON.parse(
      decodeURIComponent(request.headers.get("x-lgtm-subscription") ?? "null"),
    ) as Subscription | null;
    if (!subscription) return new Response("no subscription", { status: 400 });
    const last = Number(
      url.searchParams.get("last") ??
        request.headers.get("last-event-id") ??
        NaN,
    );
    const viewer = {
      id: subscription.user?.id ?? null,
      ownOnly: subscription.ownOnly,
    };
    // Without a last id a subscriber starts from now, not from history.
    const missed = Number.isFinite(last) ? this.#log.since(last, viewer) : [];

    // Tells the subscriber where the channel is now, so a reconnect can ask
    // for what it missed even if it never received an event.
    const hello = { type: "hello", last: this.#log.lastId() };

    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      this.#state.acceptWebSocket(pair[1]);
      pair[1].serializeAttachment(subscription);
      pair[1].send(JSON.stringify(hello));
      for (const frame of missed) pair[1].send(JSON.stringify(frame));
      this.#presence();
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    const encoder = new TextEncoder();
    const { readable, writable } = new TransformStream<
      Uint8Array,
      Uint8Array
    >();
    const writer = writable.getWriter();
    const client: SseClient = {
      subscription,
      send: (text) =>
        void writer.write(encoder.encode(text)).catch(() => drop()),
      close: () => void writer.close().catch(() => {}),
    };
    const ping = setInterval(() => client.send(": ping\n\n"), 25_000);
    const drop = () => {
      if (!this.#sse.delete(client)) return;
      clearInterval(ping);
      client.close();
      this.#presence();
    };
    request.signal.addEventListener("abort", drop);
    this.#sse.add(client);
    client.send("retry: 2000\n\n");
    client.send(`event: hello\ndata: ${JSON.stringify(hello)}\n\n`);
    for (const frame of missed) client.send(sseEvent(frame));
    this.#presence();
    return new Response(readable, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        "x-accel-buffering": "no",
      },
    });
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    const subscription = socket.deserializeAttachment() as Subscription;
    const refuse = (code: string, text: string) =>
      socket.send(JSON.stringify({ type: "error", code, message: text }));
    if (typeof message !== "string" || message.length > MAX_EVENT_BYTES * 2) {
      return refuse("too_large", "Message is too large");
    }
    let body: { type?: unknown; event?: unknown; data?: unknown };
    try {
      body = JSON.parse(message) as typeof body;
    } catch {
      return refuse("invalid_request", "Messages must be JSON");
    }
    if (body?.type === "ping") return socket.send('{"type":"pong"}');
    if (body?.type !== "publish")
      return refuse("invalid_request", "Unknown message type");
    if (!subscription.canPublish)
      return refuse("forbidden", "You may not publish here");
    try {
      this.#publish({
        event: body.event as string,
        data: body.data,
        sender: subscription.user,
      });
    } catch (err) {
      if (err instanceof RangeError)
        return refuse("invalid_request", err.message);
      throw err;
    }
  }

  webSocketClose(socket: WebSocket): void {
    try {
      socket.close();
    } catch {
      // Already closed.
    }
    this.#presence(socket);
  }

  webSocketError(socket: WebSocket): void {
    this.#presence(socket);
  }

  #publish(publication: Publication): void {
    const { frame, to } = this.#log.append(publication);
    const text = JSON.stringify(frame);
    for (const socket of this.#state.getWebSockets()) {
      const subscription = socket.deserializeAttachment() as Subscription;
      if (
        !canSee(to, {
          id: subscription.user?.id ?? null,
          ownOnly: subscription.ownOnly,
        })
      )
        continue;
      try {
        socket.send(text);
      } catch {
        // A socket that is going away; its close handler tidies up.
      }
    }
    for (const client of this.#sse) {
      const { subscription } = client;
      if (
        canSee(to, {
          id: subscription.user?.id ?? null,
          ownOnly: subscription.ownOnly,
        })
      ) {
        client.send(sseEvent(frame));
      }
    }
  }

  /** Tells everyone who is here now; `leaving` is a socket on its way out. */
  #presence(leaving?: WebSocket): void {
    const sockets = this.#state
      .getWebSockets()
      .filter((socket) => socket !== leaving);
    const subscriptions = [
      ...sockets.map(
        (socket) => socket.deserializeAttachment() as Subscription,
      ),
      ...[...this.#sse].map((client) => client.subscription),
    ];
    const members = new Map<string, Sender>();
    let anonymous = 0;
    for (const { user } of subscriptions) {
      if (user) members.set(user.id, user);
      else anonymous++;
    }
    const frame = {
      type: "presence",
      members: [...members.values()],
      anonymous,
    };
    const text = JSON.stringify(frame);
    for (const socket of sockets) {
      try {
        socket.send(text);
      } catch {
        // Going away.
      }
    }
    for (const client of this.#sse)
      client.send(`event: presence\ndata: ${text}\n\n`);
  }
}

function sseEvent(frame: Frame): string {
  return `id: ${frame.id}\ndata: ${JSON.stringify(frame)}\n\n`;
}
