/** The slice of Durable Object SQL storage the event log needs. */
export interface Sql {
  exec(
    query: string,
    ...bindings: unknown[]
  ): { toArray(): Record<string, unknown>[] };
}

/** Who published an event, as subscribers see them. */
export interface Sender {
  id: string;
  name?: string;
  picture?: string;
}

/** One event on a channel, as stored and as sent to subscribers. */
export interface Frame {
  type: "event";
  /** Increases by one per event on the channel; use it to resume. */
  id: number;
  event: string;
  data: unknown;
  sender: Sender | null;
  /** Milliseconds since the epoch. */
  at: number;
}

export interface Publication {
  event: string;
  data: unknown;
  sender?: Sender | null;
  /** Deliver only to this user id, and to subscribers not limited to their own. */
  to?: string | null;
}

export const MAX_EVENT_BYTES = 32 * 1024;
export const EVENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
/** How much history a channel keeps for subscribers that reconnect. */
export const KEEP_EVENTS = 200;
export const KEEP_MS = 10 * 60 * 1000;

/**
 * A channel's recent events, in the Durable Object's SQLite storage. A
 * subscriber that reconnects asks for everything after the last id it saw.
 */
export class EventLog {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(
      `CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event TEXT NOT NULL,
        data TEXT NOT NULL,
        sender TEXT,
        recipient TEXT,
        at INTEGER NOT NULL
      )`,
    );
  }

  /** Stores an event and returns it with its id. Throws on a bad one. */
  append(
    publication: Publication,
    now = Date.now(),
  ): { frame: Frame; to: string | null } {
    if (
      typeof publication.event !== "string" ||
      !EVENT_NAME.test(publication.event)
    ) {
      throw new RangeError(
        "event must be a short name of letters, digits, . _ : or -",
      );
    }
    const data = JSON.stringify(publication.data ?? null);
    if (new TextEncoder().encode(data).length > MAX_EVENT_BYTES) {
      throw new RangeError(
        `An event may carry at most ${MAX_EVENT_BYTES} bytes`,
      );
    }
    const sender = publication.sender ?? null;
    const to = publication.to ?? null;
    const [row] = this.#sql
      .exec(
        "INSERT INTO events (event, data, sender, recipient, at) VALUES (?, ?, ?, ?, ?) RETURNING id",
        publication.event,
        data,
        sender ? JSON.stringify(sender) : null,
        to,
        now,
      )
      .toArray();
    const id = Number(row.id);
    this.#sql.exec(
      "DELETE FROM events WHERE id <= ? OR at < ?",
      id - KEEP_EVENTS,
      now - KEEP_MS,
    );
    return {
      frame: {
        type: "event",
        id,
        event: publication.event,
        data: JSON.parse(data),
        sender,
        at: now,
      },
      to,
    };
  }

  /** The id of the newest event ever stored here; 0 for a new channel. */
  lastId(): number {
    const [row] = this.#sql
      .exec("SELECT seq FROM sqlite_sequence WHERE name = 'events'")
      .toArray();
    return row ? Number(row.seq) : 0;
  }

  /** Events after `lastId` that this subscriber may see, oldest first. */
  since(
    lastId: number,
    viewer: { id: string | null; ownOnly: boolean },
  ): Frame[] {
    return this.#sql
      .exec(
        "SELECT id, event, data, sender, recipient, at FROM events WHERE id > ? ORDER BY id",
        lastId,
      )
      .toArray()
      .filter((row) => canSee(row.recipient as string | null, viewer))
      .map((row) => ({
        type: "event" as const,
        id: Number(row.id),
        event: String(row.event),
        data: JSON.parse(String(row.data)),
        sender: row.sender ? (JSON.parse(String(row.sender)) as Sender) : null,
        at: Number(row.at),
      }));
  }
}

/**
 * A subscriber limited to their own (an owner-read collection's changes)
 * sees only events addressed to them; anyone else sees everything.
 */
export function canSee(
  to: string | null,
  viewer: { id: string | null; ownOnly: boolean },
): boolean {
  return !viewer.ownOnly || (to !== null && to === viewer.id);
}
