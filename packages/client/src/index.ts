import { chat, imagePart, stream } from "./ai.ts";
import { API, call, LgtmError } from "./call.ts";
import { collection, files } from "./data.ts";
import { channel } from "./realtime.ts";

export { call, LgtmError };
export type { ChatReply, ChatRequest, Message, Part } from "./ai.ts";
export type { Doc, FileInfo, ListOptions } from "./data.ts";
export type { Channel, ChannelEvent, Presence, Sender } from "./realtime.ts";

/** The signed-in user. Key your data on `id`. */
export interface User {
  id: string;
  provider?: string;
  email?: string;
  emailVerified?: boolean;
  name?: string;
  picture?: string;
  username?: string;
}

type Listener = (user: User | null) => void;

let user: User | null = null;
let settled = false;
const listeners = new Set<Listener>();

function setUser(next: User | null): void {
  user = next;
  settled = true;
  for (const listener of listeners) listener(user);
}

const auth = {
  /**
   * Sends the browser to sign in and back to `returnTo` (default: this
   * page). A failed sign-in comes back with `?auth_error=<code>`.
   */
  login(options: { provider?: string; returnTo?: string } = {}): void {
    const params = new URLSearchParams({
      return:
        options.returnTo ?? location.pathname + location.search + location.hash,
    });
    if (options.provider) params.set("provider", options.provider);
    location.assign(`${API}/auth/login?${params}`);
  },

  /** Signs out of this site and of the identity provider's session. */
  async logout(): Promise<void> {
    const { redirect } = await call<{ redirect: string }>("/auth/logout", {
      method: "POST",
    });
    setUser(null);
    location.assign(redirect);
  },

  /**
   * Calls `listener` with the user now (once known) and on every change.
   * Returns a function that stops it.
   */
  onChange(listener: Listener): () => void {
    listeners.add(listener);
    if (settled) listener(user);
    return () => listeners.delete(listener);
  },
};

/** Resolves once the platform knows who, if anyone, is signed in. */
const ready: Promise<void> = call<{ user: User | null }>("/auth/me").then(
  (body) => setUser(body.user),
  () => setUser(null),
);

const lgtm = {
  LgtmError,
  call,
  ready,
  auth,
  /** Documents: `lgtm.db.collection("posts").list()`. */
  db: { collection },
  files,
  /** AI, if the site allows it: `lgtm.ai.chat({ messages })`. */
  ai: { chat, stream, imagePart },
  /** Realtime: `lgtm.realtime.channel("chat").on("message", fn)`. */
  realtime: { channel },
  /** The signed-in user, or null. Read it after `await lgtm.ready`. */
  get user(): User | null {
    return user;
  },
};

export default lgtm;
export { auth, ready };

(globalThis as { lgtm?: typeof lgtm }).lgtm = lgtm;
