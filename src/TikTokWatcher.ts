import {
  ControlEvent,
  InvalidUniqueIdError,
  MemberMessageAction,
  SignatureRateLimitError,
  TikTokLiveConnection,
  UserOfflineError,
  WebcastEvent,
  type ClientEventMap,
} from "tiktok-live-connector";
import type { BridgeEvent, BridgeStatus, BridgeStatusReason, BridgeUser } from "./protocol";

/** Do not check more often, or TikTok blocks the address. */
const OFFLINE_RETRY_MS = 60_000;
const RATE_LIMIT_RETRY_MS = 5 * 60_000;
const FIRST_RECONNECT_MS = 5_000;
const MAX_RECONNECT_MS = 60_000;

type Payload<K extends keyof ClientEventMap> = Parameters<ClientEventMap[K]>[0];
type TikTokUser = NonNullable<Payload<WebcastEvent.CHAT>["user"]>;

/** The part of TikTokLiveConnection in use, replaceable in tests. */
export interface LiveConnection {
  connect(): Promise<unknown>;
  disconnect(): Promise<void>;
  on<K extends keyof ClientEventMap>(event: K, listener: ClientEventMap[K]): unknown;
}

export interface StatusChange {
  status: BridgeStatus;
  reason?: BridgeStatusReason;
  message?: string;
}

export interface TikTokWatcherOptions {
  username: string;
  /** Optional Euler Stream key, raises the connection limit. */
  apiKey?: string | undefined;
  createConnection?: () => LiveConnection;
  log?: (message: string) => void;
}

/**
 * Watches one public TikTok LIVE. Waits until the account goes live and
 * reconnects after drops until stop() is called.
 */
export class TikTokWatcher {
  private readonly username: string;
  private readonly createConnection: () => LiveConnection;
  private readonly log: (message: string) => void;
  private readonly eventListeners = new Set<(event: BridgeEvent) => void>();
  private readonly statusListeners = new Set<(change: StatusChange) => void>();

  private currentStatus: BridgeStatus = "idle";
  private running = false;
  private connection: LiveConnection | null = null;
  private retryTimer: NodeJS.Timeout | undefined;
  private reconnectDelay = FIRST_RECONNECT_MS;

  constructor({ username, apiKey, createConnection, log }: TikTokWatcherOptions) {
    this.username = username;
    this.log = log ?? console.log;
    this.createConnection =
      createConnection ??
      (() =>
        new TikTokLiveConnection(username, {
          // Messages from before connecting would skew live rates.
          processInitialData: false,
          ...(apiKey ? { apiKey } : {}),
        }));
  }

  get status(): BridgeStatus {
    return this.currentStatus;
  }

  /** Returns after the first attempt; further attempts run in the background. */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.setStatus({ status: "connecting" });
    await this.connect();
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    clearTimeout(this.retryTimer);
    const connection = this.connection;
    this.connection = null;
    this.setStatus({ status: "ended" });
    await connection?.disconnect();
  }

  onEvent(listener: (event: BridgeEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onStatus(listener: (change: StatusChange) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private async connect(): Promise<void> {
    if (!this.running) return;
    // A new connection per attempt, so no listener is attached twice.
    const connection = this.createConnection();
    this.connection = connection;
    this.subscribe(connection);
    try {
      await connection.connect();
      if (this.connection !== connection) return;
      this.reconnectDelay = FIRST_RECONNECT_MS;
      this.log(`Connected to the LIVE of @${this.username}`);
      this.setStatus({ status: "live" });
    } catch (error) {
      if (this.connection === connection) this.handleConnectError(error);
    }
  }

  private handleConnectError(error: unknown): void {
    this.connection = null;
    if (error instanceof InvalidUniqueIdError) {
      this.log(`Invalid TikTok username: ${this.username}`);
      this.setStatus({ status: "error", reason: "invalid_username" });
      return;
    }
    if (error instanceof UserOfflineError) {
      // After a stream ended, "ended" stays until the next one starts.
      if (this.currentStatus !== "ended") this.setStatus({ status: "idle" });
      this.retryIn(OFFLINE_RETRY_MS);
      return;
    }
    const rateLimited = error instanceof SignatureRateLimitError;
    const message = error instanceof Error ? error.message : String(error);
    this.log(`Connecting to @${this.username} failed: ${message}`);
    this.setStatus({
      status: "error",
      reason: rateLimited ? "rate_limited" : "connection_failed",
      message,
    });
    this.retryIn(rateLimited ? RATE_LIMIT_RETRY_MS : this.nextReconnectDelay());
  }

  private nextReconnectDelay(): number {
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(delay * 2, MAX_RECONNECT_MS);
    return delay;
  }

  private retryIn(delay: number): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.connect(), delay);
  }

  private subscribe(connection: LiveConnection): void {
    /** Ignores stragglers of a replaced connection. */
    const whenCurrent =
      <T>(handler: (data: T) => void) =>
      (data: T) => {
        if (this.connection === connection) handler(data);
      };

    connection.on(
      WebcastEvent.CHAT,
      whenCurrent(({ user, content }: Payload<WebcastEvent.CHAT>) => {
        if (user && content) this.emit({ type: "chat", user: toUser(user), text: content });
      }),
    );
    connection.on(
      WebcastEvent.LIKE,
      whenCurrent(({ user, count, total }: Payload<WebcastEvent.LIKE>) => {
        const sum = Number(total);
        if (user) {
          this.emit({
            type: "like",
            user: toUser(user),
            count,
            total: Number.isFinite(sum) && sum > 0 ? sum : null,
          });
        }
      }),
    );
    connection.on(
      WebcastEvent.GIFT,
      whenCurrent(({ user, gift, giftId, repeatCount, repeatEnd }: Payload<WebcastEvent.GIFT>) => {
        if (!user || !gift) return;
        this.emit({
          type: "gift",
          user: toUser(user),
          giftId: gift.id || giftId,
          name: gift.name,
          diamonds: gift.diamondCount,
          giftType: gift.type,
          repeatCount,
          repeatEnd: Boolean(repeatEnd),
        });
      }),
    );
    connection.on(
      WebcastEvent.MEMBER,
      whenCurrent(({ user, action }: Payload<WebcastEvent.MEMBER>) => {
        if (user && action === MemberMessageAction.MEMBER_MESSAGE_ACTION_JOINED) {
          this.emit({ type: "join", user: toUser(user) });
        }
      }),
    );
    connection.on(
      WebcastEvent.ROOM_USER,
      whenCurrent(({ total }: Payload<WebcastEvent.ROOM_USER>) => {
        const count = Number(total);
        if (Number.isFinite(count)) this.emit({ type: "viewers", count });
      }),
    );

    // Ended or paused; the library disconnects on its own afterwards.
    connection.on(
      WebcastEvent.STREAM_END,
      whenCurrent(() => {
        this.connection = null;
        this.setStatus({ status: "ended" });
        this.retryIn(OFFLINE_RETRY_MS);
      }),
    );
    connection.on(
      ControlEvent.DISCONNECTED,
      whenCurrent(() => {
        // While connecting, connect() reports the error.
        if (this.currentStatus !== "live") return;
        this.connection = null;
        this.setStatus({ status: "connecting" });
        this.retryIn(this.nextReconnectDelay());
      }),
    );
    // Without a listener a single unreadable packet would end the process.
    connection.on(ControlEvent.ERROR, (error: unknown) => {
      if (this.currentStatus === "live") this.log(`TikTok error: ${String(error)}`);
    });
  }

  private emit(event: BridgeEvent): void {
    for (const listener of this.eventListeners) listener(event);
  }

  private setStatus(change: StatusChange): void {
    if (change.status === this.currentStatus && change.status !== "error") return;
    this.currentStatus = change.status;
    for (const listener of this.statusListeners) listener(change);
  }
}

/** displayId is the @name. */
function toUser({ id, displayId, nickname, avatarThumb }: TikTokUser): BridgeUser {
  return {
    id,
    uniqueId: displayId || id,
    nickname: nickname || displayId || id,
    avatarUrl: avatarThumb?.urlList?.[0] ?? null,
  };
}
