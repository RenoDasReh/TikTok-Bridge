import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { PROTOCOL_VERSION, type BridgeMessage } from "./protocol";
import type { TikTokWatcher } from "./TikTokWatcher";

export interface BridgeServerOptions {
  watcher: TikTokWatcher;
  username: string;
  /**
   * Browser origins allowed to connect, for overlays. Clients without an Origin
   * header (other programs) are always allowed; browsers always send one, so
   * random websites cannot read the stream through this port.
   */
  allowedOrigins?: string[];
  now?: () => number;
}

/** Serves GET /health and the WebSocket /events on 127.0.0.1 only. */
export class BridgeServer {
  private readonly http: Server;
  private readonly sockets: WebSocketServer;
  private readonly now: () => number;

  constructor(private readonly options: BridgeServerOptions) {
    this.now = options.now ?? Date.now;
    this.http = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            protocol: PROTOCOL_VERSION,
            username: options.username,
            status: options.watcher.status,
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    const allowed = new Set(options.allowedOrigins ?? []);
    this.sockets = new WebSocketServer({
      server: this.http,
      path: "/events",
      verifyClient: ({ origin }: { origin?: string }) => !origin || allowed.has(origin),
    });
    this.sockets.on("connection", (socket) => this.greet(socket));

    options.watcher.onEvent((event) => this.broadcast({ ...event, timestamp: this.now() }));
    options.watcher.onStatus((change) =>
      this.broadcast({ type: "status", ...change, timestamp: this.now() }),
    );
  }

  /** Port 0 picks a free one; the real port is returned. */
  listen(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(port, "127.0.0.1", () => {
        this.http.off("error", reject);
        resolve((this.http.address() as AddressInfo).port);
      });
    });
  }

  async close(): Promise<void> {
    for (const socket of this.sockets.clients) socket.terminate();
    await new Promise<void>((resolve) => this.sockets.close(() => resolve()));
    await new Promise<void>((resolve) => this.http.close(() => resolve()));
  }

  private greet(socket: WebSocket): void {
    this.send(socket, {
      type: "hello",
      protocol: PROTOCOL_VERSION,
      username: this.options.username,
      status: this.options.watcher.status,
      timestamp: this.now(),
    });
  }

  private broadcast(message: BridgeMessage): void {
    for (const socket of this.sockets.clients) this.send(socket, message);
  }

  private send(socket: WebSocket, message: BridgeMessage): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  }
}
