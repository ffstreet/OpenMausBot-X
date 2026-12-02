// probe
// A room may carry an approval level of its own: every bot that answers in that topic runs at it. A conversation
// moved into the room asks, because it brought its own history along, unless the room carries a level.
import type { ApprovalMode } from "../shared/approval-mode.ts";

export interface RoomApprovalState {
  /** The level the room carries, when a person set one for the topic. Null when it carries none. */
  approvalMode?: ApprovalMode | null;
  /** The room's conversations; a conversation moved into the room is one of them. */
  tasks?: ReadonlyArray<{ threadId: string; conversationMove?: unknown }>;
}

/** The level a bot's turn in a room runs at: the room's own level when it carries one, else the bot's own — and a
 * conversation moved into the room asks, unless the room says otherwise. A level the bot's engine cannot run
 * answers at Ask instead. */
export function roomApprovalMode(
  room: RoomApprovalState | undefined,
  threadId: string,
  own: ApprovalMode,
  supported: (level: ApprovalMode) => boolean = () => true,
): ApprovalMode {
  const level = room?.approvalMode;
  if (level) return supported(level) ? level : "ask";
  if (room?.tasks?.some((task) => task.threadId === threadId && task.conversationMove)) return "ask";
  return own;
}
