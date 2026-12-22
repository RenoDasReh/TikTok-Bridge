// Entry point: reads its settings from environment variables, see README.md.
import { existsSync } from "node:fs";
import { BridgeServer } from "./BridgeServer";
import { TikTokWatcher } from "./TikTokWatcher";

// A .env in the working directory; variables already set take precedence.
if (existsSync(".env")) process.loadEnvFile(".env");

const username = process.env.TIKTOK_USERNAME?.trim().replace(/^@/, "");
if (!username) {
  console.error("TIKTOK_USERNAME is required");
  process.exit(1);
}
const port = Number(process.env.BRIDGE_PORT ?? 0);
if (!Number.isInteger(port) || port < 0 || port > 65_535) {
  console.error(`Invalid BRIDGE_PORT: ${process.env.BRIDGE_PORT}`);
  process.exit(1);
}
const allowedOrigins = (process.env.BRIDGE_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const watcher = new TikTokWatcher({
  username,
  apiKey: process.env.EULER_API_KEY || undefined,
});
const server = new BridgeServer({ watcher, username, allowedOrigins });

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await watcher.stop();
  await server.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

/** Present when a parent process (e.g. Electron's utilityProcess) started the bridge. */
const { parentPort } = process as unknown as {
  parentPort?: { on(event: "message", listener: (message: { data: unknown }) => void): void };
};
parentPort?.on("message", ({ data }) => {
  if ((data as { type?: unknown } | null)?.type === "shutdown") void shutdown();
});

const actualPort = await server.listen(port);
console.log(`tiktok-bridge for @${username} listening on http://127.0.0.1:${actualPort}`);
await watcher.start();
