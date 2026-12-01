import type { ConversationMove } from "../shared/wire.ts";
import type { Message } from "./store.ts";

export function roomModelMessages(
  messages: readonly Message[],
  move: ConversationMove | undefined,
  readerBotId?: string,
): readonly Message[] {
  if (!move || move.sharePrivateHistory || readerBotId === move.botId) return messages;
  return messages.filter((message) => message.roomMoveRevision === (move.roomContextId ?? move.revision));
}
