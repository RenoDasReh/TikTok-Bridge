import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { afterEach, test } from "node:test";
import { WebSocket } from "ws";
import { BridgeServer } from "./BridgeServer";
import type { BridgeMessage } from "./protocol";
import { TikTokWatcher, type LiveConnection } from "./TikTokWatcher";

class FakeConnection extends EventEmitter {
  async connect() {}
  async disconnect() {}
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

async function setup(allowedOrigins?: string[]) {
  const connection = new FakeConnection();
  const watcher = new TikTokWatcher({
    username: "miriam",
    log: () => {},
    createConnection: () => connection as unknown as LiveConnection,
  });
  const server = new BridgeServer({ watcher, username: "miriam", allowedOrigins, now: () => 1 });
  const port = await server.listen(0);
  cleanup.push(() => watcher.stop(), () => server.close());
  return { connection, watcher, port };
}

/** Collects messages until count arrived. */
function receive(socket: WebSocket, count: number): Promise<BridgeMessage[]> {
  const messages: BridgeMessage[] = [];
  return new Promise((resolve, reject) => {
    socket.on("error", reject);
    socket.on("message", (data) => {
      messages.push(JSON.parse(String(data)) as BridgeMessage);
      if (messages.length === count) resolve(messages);
    });
  });
}

test("answers /health", async () => {
  const { port } = await setup();
  const response = await fetch(`http://127.0.0.1:${port}/health`);
  assert.deepEqual(await response.json(), {
    ok: true,
    protocol: 1,
    username: "miriam",
    status: "idle",
  });
  assert.equal((await fetch(`http://127.0.0.1:${port}/other`)).status, 404);
});

test("greets clients and forwards status and events", async () => {
  const { connection, watcher, port } = await setup();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/events`);
  cleanup.push(async () => socket.close());
  const messages = receive(socket, 4);
  await new Promise((resolve) => socket.once("open", resolve));
  await watcher.start();
  connection.emit("chat", { user: { id: "7", displayId: "x", nickname: "X" }, content: "Hi" });

  assert.deepEqual(await messages, [
    { type: "hello", protocol: 1, username: "miriam", status: "idle", timestamp: 1 },
    { type: "status", status: "connecting", timestamp: 1 },
    { type: "status", status: "live", timestamp: 1 },
    {
      type: "chat",
      user: { id: "7", uniqueId: "x", nickname: "X", avatarUrl: null },
      text: "Hi",
      timestamp: 1,
    },
  ]);
});

test("rejects browsers from origins that are not allowed", async () => {
  const { port } = await setup(["http://localhost:5173"]);
  const refused = new WebSocket(`ws://127.0.0.1:${port}/events`, { origin: "https://evil.example" });
  await assert.rejects(
    new Promise((resolve, reject) => {
      refused.once("open", resolve);
      refused.once("error", reject);
    }),
  );
  const allowed = new WebSocket(`ws://127.0.0.1:${port}/events`, { origin: "http://localhost:5173" });
  cleanup.push(async () => allowed.close());
  await new Promise((resolve) => allowed.once("open", resolve));
});
