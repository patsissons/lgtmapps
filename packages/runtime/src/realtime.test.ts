import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { parseConfig } from "./config.ts";
import {
  canSee,
  EventLog,
  KEEP_EVENTS,
  KEEP_MS,
  type Sql,
} from "./event-log.ts";
import { channelRules } from "./realtime.ts";

function sql(): Sql {
  const db = new DatabaseSync(":memory:");
  return {
    exec: (query, ...bindings) => {
      const statement = db.prepare(query);
      const rows = /^\s*(SELECT|INSERT .* RETURNING)/is.test(query)
        ? (statement.all(...(bindings as never[])) as Record<string, unknown>[])
        : (statement.run(...(bindings as never[])), []);
      return { toArray: () => rows };
    },
  };
}

const everyone = { id: null, ownOnly: false };

test("events get increasing ids and replay after the last one seen", () => {
  const log = new EventLog(sql());
  const a = log.append(
    {
      event: "message",
      data: { text: "one" },
      sender: { id: "u1", name: "Pat" },
    },
    1000,
  );
  const b = log.append({ event: "message", data: "two" }, 1001);
  expect(a.frame).toEqual({
    type: "event",
    id: 1,
    event: "message",
    data: { text: "one" },
    sender: { id: "u1", name: "Pat" },
    at: 1000,
  });
  expect(b.frame.id).toBe(2);
  expect(log.since(0, everyone)).toEqual([a.frame, b.frame]);
  expect(log.since(1, everyone)).toEqual([b.frame]);
  expect(log.since(2, everyone)).toEqual([]);
  expect(log.lastId()).toBe(2);
  expect(new EventLog(sql()).lastId()).toBe(0);
});

test("history is capped by count and by age", () => {
  const log = new EventLog(sql());
  for (let n = 0; n < KEEP_EVENTS + 5; n++)
    log.append({ event: "tick", data: n }, 1000);
  const kept = log.since(0, everyone);
  expect(kept).toHaveLength(KEEP_EVENTS);
  expect(kept[0].id).toBe(6);
  log.append({ event: "late", data: null }, 1000 + KEEP_MS + 1);
  expect(log.since(0, everyone).map((frame) => frame.event)).toEqual(["late"]);
  // Pruning never rewinds the ids.
  expect(log.lastId()).toBe(KEEP_EVENTS + 6);
});

test("bad events are refused", () => {
  const log = new EventLog(sql());
  expect(() => log.append({ event: "", data: 1 })).toThrow(RangeError);
  expect(() => log.append({ event: "has space", data: 1 })).toThrow(RangeError);
  expect(() => log.append({ event: 5 as never, data: 1 })).toThrow(RangeError);
  expect(() =>
    log.append({ event: "big", data: "x".repeat(33 * 1024) }),
  ).toThrow(RangeError);
  expect(log.since(0, everyone)).toEqual([]);
});

test("an own-only subscriber sees only events addressed to them, live and on replay", () => {
  expect(canSee(null, everyone)).toBe(true);
  expect(canSee("u1", everyone)).toBe(true);
  expect(canSee("u1", { id: "u1", ownOnly: true })).toBe(true);
  expect(canSee("u2", { id: "u1", ownOnly: true })).toBe(false);
  expect(canSee(null, { id: "u1", ownOnly: true })).toBe(false);
  expect(canSee(null, { id: null, ownOnly: true })).toBe(false);

  const log = new EventLog(sql());
  log.append({ event: "create", data: 1, to: "u1" });
  log.append({ event: "create", data: 2, to: "u2" });
  log.append({ event: "create", data: 3 });
  expect(log.since(0, { id: "u1", ownOnly: true }).map((f) => f.data)).toEqual([
    1,
  ]);
  expect(log.since(0, everyone).map((f) => f.data)).toEqual([1, 2, 3]);
});

const config = parseConfig({
  name: "a",
  db: { collections: { posts: { read: "public" }, diary: { read: "owner" } } },
  realtime: {
    channels: {
      lobby: { subscribe: "public", publish: "user" },
      "room/*": { subscribe: "user", publish: "user" },
      news: { subscribe: "public" },
    },
  },
});

test("channels exist only if declared, by name or by pattern", () => {
  expect(channelRules(config, "lobby")).toEqual({
    subscribe: "public",
    publish: "user",
  });
  expect(channelRules(config, "room/abc-123")).toEqual({
    subscribe: "user",
    publish: "user",
  });
  expect(channelRules(config, "news")).toEqual({
    subscribe: "public",
    publish: "none",
  });
  for (const name of [
    "nope",
    "room",
    "room/",
    "room/a/b",
    "lobby/x",
    "room/*",
    "Lobby",
    "__proto__",
    "constructor",
    "",
  ]) {
    expect(channelRules(config, name), name).toBeNull();
  }
});

test("a collection's changes go to whoever may read it, and nobody publishes there", () => {
  expect(channelRules(config, "db:posts")).toEqual({
    subscribe: "public",
    publish: "none",
  });
  expect(channelRules(config, "db:diary")).toEqual({
    subscribe: "owner",
    publish: "none",
  });
  expect(channelRules(config, "db:nope")).toBeNull();
  expect(channelRules(config, "db:__proto__")).toBeNull();
  expect(channelRules(parseConfig({ name: "a" }), "db:posts")).toBeNull();
});

test("rejects malformed realtime config", () => {
  for (const bad of [
    { realtime: [] },
    { realtime: { rooms: {} } },
    { realtime: { channels: { "Bad Name": {} } } },
    { realtime: { channels: { "a/b": {} } } },
    { realtime: { channels: { "db:posts": {} } } },
    { realtime: { channels: { chat: { subscribe: "owner" } } } },
    { realtime: { channels: { chat: { publish: "owner" } } } },
    { realtime: { channels: { chat: { listen: "public" } } } },
  ]) {
    expect(
      () => parseConfig({ name: "a", ...bad }),
      JSON.stringify(bad),
    ).toThrow(/lgtm.json/);
  }
});
