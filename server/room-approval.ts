// A room may carry an approval level of its own: every bot that answers in that topic runs at it. A conversation
// moved into the room asks, because it brought its own history along, unless the room carries a level.
import { isApprovalMode, type ApprovalMode } from "../shared/approval-mode.ts";

/** The levels a room may carry: the three every engine can run. */
export const ROOM_APPROVAL_MODES: ReadonlyArray<ApprovalMode> = ["ask", "auto", "full"];

/** Whether a value names a level a room may carry. */
export function isRoomApprovalMode(value: unknown): value is ApprovalMode {
  return isApprovalMode(value) && ROOM_APPROVAL_MODES.includes(value);
}

export interface RoomApprovalState {
  /** The level the room carries, when a person set one for the topic. Null when it carries none. */
  approvalMode?: ApprovalMode | null;
  /** The room's conversations; a conversation moved into the room is one of them. */
  tasks?: ReadonlyArray<{ threadId: string; conversationMove?: unknown }>;
}

/** The level a bot's turn in a room runs at: the room's own level when it carries one, else the bot's own — and a
 * conversation moved into the room asks, unless the room says otherwise. A level the bot's engine cannot run
 * answers at Ask instead.
 * A turn a guest drives from outside keeps its capped level, whatever the room carries. */
export function roomApprovalMode(
  room: RoomApprovalState | undefined,
  threadId: string,
  own: ApprovalMode,
  supported: (level: ApprovalMode) => boolean = () => true,
  guestDriven: boolean = false,
): ApprovalMode {
  if (guestDriven) return own;
  const level = room?.approvalMode;
  if (level) return supported(level) ? level : "ask";
  if (room?.tasks?.some((task) => task.threadId === threadId && task.conversationMove)) return "ask";
  return own;
}

/** What a room PATCH may do to that level: null clears it. A direct-message chat keeps none, and only ask, auto or
 * full may be set. Throws with the status the route answers. */
export function roomApprovalPatch(
  body: { approvalMode?: unknown },
  patch: { approvalMode?: unknown },
  existing: { dm?: unknown },
): void {
  if (body.approvalMode === undefined) return;
  if (existing.dm) throw Object.assign(new Error("a direct-message chat keeps no level of its own"), { status: 400 });
  if (body.approvalMode === null) patch.approvalMode = undefined;
  else if (!isRoomApprovalMode(body.approvalMode))
    throw Object.assign(new Error("a room's approval level must be ask, auto or full"), { status: 400 });
  else patch.approvalMode = body.approvalMode;
}
