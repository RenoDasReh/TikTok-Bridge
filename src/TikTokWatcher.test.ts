import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, mock, test } from "node:test";
import { InvalidUniqueIdError, SignatureRateLimitError, UserOfflineError } from "tiktok-live-connector";
import type { BridgeEvent } from "./protocol";
import { TikTokWatcher, type LiveConnection, type StatusChange } from "./TikTokWatcher";

class FakeConnection extends EventEmitter {
  disconnected = false;
  constructor(private readonly error: Error | undefined) {
    super();
  }
  async connect() {
    if (!this.error) return;
    this.emit("error", this.error);
    throw this.error;
  }
  async disconnect() {
    this.disconnected = true;
    this.emit("disconnected", { code: 1000 });
  }
}

/** One result per connection attempt; every later attempt succeeds. */
function setup(...results: (Error | undefined)[]) {
  const connections: FakeConnection[] = [];
  const events: BridgeEvent[] = [];
  const changes: StatusChange[] = [];
  const watcher = new TikTokWatcher({
    username: "test",
    log: () => {},
    createConnection: () => {
      const connection = new FakeConnection(results.shift());
      connections.push(connection);
      return connection as unknown as LiveConnection;
    },
  });
  watcher.onEvent((event) => events.push(event));
  watcher.onStatus((change) => changes.push(change));
  const statuses = () => changes.map(({ status }) => status);
  return { watcher, connections, events, changes, statuses };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const tiktokUser = {
  id: "7",
  displayId: "miriam",
  nickname: "Miriam",
  avatarThumb: { urlList: ["https://example.com/a.jpg"] },
};
const user = { id: "7", uniqueId: "miriam", nickname: "Miriam", avatarUrl: "https://example.com/a.jpg" };

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

test("translates TikTok messages into protocol events", async () => {
  const { watcher, connections, events } = setup();
  await watcher.start();
  const connection = connections[0]!;
  connection.emit("chat", { user: tiktokUser, content: "Hallo" });
  connection.emit("like", { user: tiktokUser, count: 15, total: "900" });
  connection.emit("like", { user: tiktokUser, count: 2, total: "" });
  connection.emit("member", { user: tiktokUser, action: 1 });
  connection.emit("member", { user: tiktokUser, action: 3 });
  connection.emit("roomUser", { total: "1234" });
  connection.emit("chat", { user: undefined, content: "no user" });
  connection.emit("chat", { user: { id: "9", displayId: "", nickname: "" }, content: "bare" });

  assert.deepEqual(events, [
    { type: "chat", user, text: "Hallo" },
    { type: "like", user, count: 15, total: 900 },
    { type: "like", user, count: 2, total: null },
    { type: "join", user },
    { type: "viewers", count: 1234 },
    { type: "chat", user: { id: "9", uniqueId: "9", nickname: "9", avatarUrl: null }, text: "bare" },
  ]);
});

test("passes every gift step through, streak handling is up to the client", async () => {
  const { watcher, connections, events } = setup();
  await watcher.start();
  const rose = { id: "5655", name: "Rose", diamondCount: 1, type: 1 };
  connections[0]!.emit("gift", { user: tiktokUser, gift: rose, repeatCount: 2, repeatEnd: 0 });
  connections[0]!.emit("gift", { user: tiktokUser, gift: rose, repeatCount: 3, repeatEnd: 1 });
  assert.deepEqual(events, [
    { type: "gift", user, giftId: "5655", name: "Rose", diamonds: 1, giftType: 1, repeatCount: 2, repeatEnd: false },
    { type: "gift", user, giftId: "5655", name: "Rose", diamonds: 1, giftType: 1, repeatCount: 3, repeatEnd: true },
  ]);
});

test("waits until the account goes live", async () => {
  const { watcher, connections, statuses } = setup(new UserOfflineError("offline"));
  await watcher.start();
  assert.equal(watcher.status, "idle");
  mock.timers.tick(60_000);
  await settle();
  assert.equal(connections.length, 2);
  assert.deepEqual(statuses(), ["connecting", "idle", "live"]);
});

test("reconnects after a drop and ignores the old connection", async () => {
  const { watcher, connections, events, statuses } = setup();
  await watcher.start();
  connections[0]!.emit("disconnected", { code: 1006 });
  mock.timers.tick(5_000);
  await settle();
  connections[0]!.emit("chat", { user: tiktokUser, content: "old" });
  connections[1]!.emit("chat", { user: tiktokUser, content: "new" });
  assert.deepEqual(statuses(), ["connecting", "live", "connecting", "live"]);
  assert.equal(events.length, 1);
});

test("reports the end of a stream and keeps it while the account is offline", async () => {
  const { watcher, connections } = setup(undefined, new UserOfflineError("offline"));
  await watcher.start();
  connections[0]!.emit("streamEnd", { action: 3 });
  connections[0]!.emit("disconnected", { code: 1000 });
  mock.timers.tick(60_000);
  await settle();
  assert.equal(connections.length, 2);
  assert.equal(watcher.status, "ended");
});

test("does not retry an invalid username", async () => {
  const { watcher, connections, changes } = setup(new InvalidUniqueIdError("invalid"));
  await watcher.start();
  mock.timers.tick(600_000);
  await settle();
  assert.equal(watcher.status, "error");
  assert.equal(changes.at(-1)?.reason, "invalid_username");
  assert.equal(connections.length, 1);
});

test("waits longer when rate limited", async () => {
  // The real constructor needs an HTTP response; only the class matters here.
  const limit = Object.create(SignatureRateLimitError.prototype) as Error;
  const { watcher, connections, changes } = setup(limit);
  await watcher.start();
  assert.equal(changes.at(-1)?.reason, "rate_limited");
  mock.timers.tick(60_000);
  await settle();
  assert.equal(connections.length, 1);
  mock.timers.tick(240_000);
  await settle();
  assert.equal(connections.length, 2);
});

test("stop() disconnects and prevents further attempts", async () => {
  const { watcher, connections } = setup();
  await watcher.start();
  await watcher.stop();
  mock.timers.tick(600_000);
  await settle();
  assert.ok(connections[0]!.disconnected);
  assert.equal(connections.length, 1);
  assert.equal(watcher.status, "ended");
});
