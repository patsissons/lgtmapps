import { API, call } from "./call.ts";

/** Who published an event. */
export interface Sender {
  id: string;
  name?: string;
  picture?: string;
}

/** One event on a channel. */
export interface ChannelEvent<T = unknown> {
  id: number;
  event: string;
  data: T;
  /** Null for events from the site's server code or anonymous visitors. */
  sender: Sender | null;
  /** Milliseconds since the epoch. */
  at: number;
}

/** Who is subscribed right now. */
export interface Presence {
  members: Sender[];
  anonymous: number;
}

export interface ChannelOptions {
  /** `ws` (default) is two-way; `sse` only receives and publishes by POST. */
  transport?: "ws" | "sse";
}

type Handler = (event: ChannelEvent) => void;

interface Frame {
  type: string;
  last?: number;
  id?: number;
  members?: Sender[];
  anonymous?: number;
  code?: string;
  message?: string;
}

const RETRY_MS = [500, 1000, 2000, 5000, 10000];

/**
 * Subscribes to a channel declared under `realtime.channels` in lgtm.json
 * (or `db:<collection>` for a collection's changes). It reconnects by
 * itself and asks for the events it missed while away.
 */
export function channel(name: string, options: ChannelOptions = {}) {
  const path = `/rt/${name.split("/").map(encodeURIComponent).join("/")}`;
  const handlers = new Map<string, Set<Handler>>();
  const presenceHandlers = new Set<(presence: Presence) => void>();
  const errorHandlers = new Set<
    (error: { code: string; message: string }) => void
  >();
  let last: number | null = null;
  let closed = false;
  let attempts = 0;
  let socket: WebSocket | null = null;
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let presence: Presence = { members: [], anonymous: 0 };
  let opened: () => void;
  const ready = new Promise<void>((resolve) => (opened = resolve));

  function receive(frame: Frame): void {
    if (frame.type === "hello") {
      // Only the first hello sets the position; later ones follow a replay.
      last ??= frame.last ?? 0;
      attempts = 0;
      opened();
    } else if (frame.type === "event") {
      const event = frame as unknown as ChannelEvent & { type: string };
      // A replay can overlap what already arrived.
      if (last !== null && event.id <= last) return;
      last = event.id;
      for (const key of [event.event, "*"]) {
        for (const handler of handlers.get(key) ?? []) handler(event);
      }
    } else if (frame.type === "presence") {
      presence = {
        members: frame.members ?? [],
        anonymous: frame.anonymous ?? 0,
      };
      for (const handler of presenceHandlers) handler(presence);
    } else if (frame.type === "error") {
      const error = {
        code: frame.code ?? "error",
        message: frame.message ?? "",
      };
      for (const handler of errorHandlers) handler(error);
    }
  }

  function parse(text: string): void {
    try {
      receive(JSON.parse(text) as Frame);
    } catch {
      // Not ours to understand; a newer runtime may send more.
    }
  }

  function query(): string {
    return last === null ? "" : `?last=${last}`;
  }

  function retry(): void {
    if (closed) return;
    const delay = RETRY_MS[Math.min(attempts++, RETRY_MS.length - 1)];
    timer = setTimeout(connect, delay);
  }

  function connect(): void {
    if (closed) return;
    if (options.transport === "sse") {
      // EventSource reconnects by itself, but only resumes from an event it
      // received; reopening with ?last= covers a quiet channel too.
      source = new EventSource(`${API}${path}${query()}`);
      source.onmessage = (message) => parse(String(message.data));
      source.addEventListener("hello", (message) =>
        parse(String((message as MessageEvent).data)),
      );
      source.addEventListener("presence", (message) =>
        parse(String((message as MessageEvent).data)),
      );
      source.onerror = () => {
        source?.close();
        source = null;
        retry();
      };
      return;
    }
    const url = new URL(`${API}${path}${query()}`, location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    socket = new WebSocket(url);
    socket.onmessage = (message) => parse(String(message.data));
    socket.onclose = () => {
      socket = null;
      retry();
    };
  }

  connect();

  return {
    name,
    /** Resolves when the first connection is up. */
    ready,
    /** Who is here, as of the latest update. */
    get presence(): Presence {
      return presence;
    },

    /** Calls `handler` for each event named `event`, or every one for `*`. Returns a function that stops it. */
    on<T = unknown>(
      event: string,
      handler: (event: ChannelEvent<T>) => void,
    ): () => void {
      let set = handlers.get(event);
      if (!set) handlers.set(event, (set = new Set()));
      set.add(handler as Handler);
      return () => set.delete(handler as Handler);
    },

    onPresence(handler: (presence: Presence) => void): () => void {
      presenceHandlers.add(handler);
      return () => presenceHandlers.delete(handler);
    },

    /** Hears about a publish the channel refused. */
    onError(
      handler: (error: { code: string; message: string }) => void,
    ): () => void {
      errorHandlers.add(handler);
      return () => errorHandlers.delete(handler);
    },

    /** Sends an event to everyone on the channel, yourself included. */
    async publish(event: string, data?: unknown): Promise<void> {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "publish", event, data }));
        return;
      }
      await call(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event, data }),
      });
    },

    close(): void {
      closed = true;
      clearTimeout(timer);
      socket?.close();
      source?.close();
    },
  };
}

export type Channel = ReturnType<typeof channel>;
