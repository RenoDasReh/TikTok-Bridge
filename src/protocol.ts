/**
 * The wire format of the bridge. Every WebSocket message on /events is one
 * JSON object of type BridgeMessage. This file is the whole contract: clients
 * need nothing else from this package.
 */

export const PROTOCOL_VERSION = 1;

export type BridgeStatus = "idle" | "connecting" | "live" | "ended" | "error";

/** Why the status changed, where it is not obvious from the status itself. */
export type BridgeStatusReason = "invalid_username" | "rate_limited" | "connection_failed";

export interface BridgeUser {
  id: string;
  /** The @name, without the @. */
  uniqueId: string;
  nickname: string;
  avatarUrl: string | null;
}

export type BridgeEvent =
  | { type: "chat"; user: BridgeUser; text: string }
  /** total is TikTok's running like count for the room, if it sent one. */
  | { type: "like"; user: BridgeUser; count: number; total: number | null }
  /**
   * Gifts of giftType 1 arrive as a streak: one message per step with a growing
   * repeatCount, the last one with repeatEnd true. Other gifts arrive once.
   */
  | {
      type: "gift";
      user: BridgeUser;
      giftId: string;
      name: string;
      diamonds: number;
      giftType: number;
      repeatCount: number;
      repeatEnd: boolean;
    }
  | { type: "join"; user: BridgeUser }
  | { type: "viewers"; count: number };

export type BridgeMessage =
  | (BridgeEvent & { timestamp: number })
  | {
      type: "status";
      status: BridgeStatus;
      reason?: BridgeStatusReason;
      message?: string;
      timestamp: number;
    }
  /** Sent once to every client right after it connects. */
  | {
      type: "hello";
      protocol: typeof PROTOCOL_VERSION;
      username: string;
      status: BridgeStatus;
      timestamp: number;
    };
