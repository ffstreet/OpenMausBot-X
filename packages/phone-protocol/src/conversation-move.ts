import type { WireBot } from "./wire.ts";

export interface ConversationMove {
  botId: string;
  botName: string;
  botColor: WireBot["color"];
  previousOwners: string[];
  revision: string;
  movedFrom: string;
  followRoomRules?: boolean;
  sharePrivateHistory?: boolean;
  roomContextId?: string;
  /** The room topic's original bot cannot answer here. */
  paused?: "left" | "deleted";
}

export interface ConversationMoveTarget { id: string; name: string }

export interface ConversationMovePreview {
  sourceId: string;
  sourceName: string;
  direction: "room" | "private";
  privateAudience: "you" | "admins";
  revision: string | null;
  targets: ConversationMoveTarget[];
  responder?: ConversationMoveTarget;
}

export interface ConversationMoveResult {
  threadId: string;
  ownerId: string;
}
