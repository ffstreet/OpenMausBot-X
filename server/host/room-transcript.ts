import type { ConversationMove } from "../../shared/wire.ts";
import { roomModelMessages } from "../room-model-context.ts";
import { DRAIN_COALESCE_MAX_ITEMS } from "../admission.ts";
import { reportedQueueFailure } from "../channel-queue.ts";
import { digestPromptLine } from "../digest.ts";
import { escapeNotes, peerProvenanceNote, webhookPostNote } from "../peer-provenance.ts";
import { lineNote } from "../provenance-label.ts";
import { peerName } from "../peer-roster.ts";
import { roomReactionNote } from "../reactions.ts";
import { speakerOf, transcriptText, type PersonName } from "../replies.ts";
import { roomTurnNarrationIds } from "../room-reply.ts";
import type { Message, Store } from "../store.ts";

export const GROUP_CONTEXT_MESSAGES = DRAIN_COALESCE_MAX_ITEMS;

/** A card answer whose queued start failed stays visible, but the card reopened, so the reader must not count it as an answer. */
const UNSENT_ANSWER_NOTE = "[this answer never reached a bot: it could not start, so the card took a new answer]";

export interface RoomLine {
  id: string;
  text: string;
}

export interface RoomWindow {
  text: string;
  lines: RoomLine[];
  order: string[];
  readable: string[];
}

export function isRoomContextMessage(m: Pick<Message, "kind" | "text" | "digest" | "roomRequest">): boolean {
  return Boolean((m.kind === "text" && m.text) || (m.kind === "digest" && m.digest) || m.roomRequest?.phase === "result");
}

export interface RoomTranscriptDeps {
  store: Pick<Store, "messagesFor" | "activePath" | "groupByThread">;
  moveForThread?(threadId: string): ConversationMove | undefined;
  teammateReportContext(requestId: string, readerBotId?: string): string;
}

export function createRoomTranscript({ store, moveForThread, teammateReportContext }: RoomTranscriptDeps) {
  function window(
    threadId: string,
    userName: PersonName,
    textOverrides?: ReadonlyArray<{ messageId: string; text: string }>,
    readerBotId?: string,
  ): RoomWindow {
    const move = moveForThread?.(threadId);
    const messages = roomModelMessages(store.activePath(threadId), move, readerBotId);
    const botIds = store.groupByThread(threadId)?.memberIds ?? [];
    const messagesById = new Map(roomModelMessages(store.messagesFor(threadId), move, readerBotId).map((message) => [message.id, message]));
    const overrides = new Map(textOverrides?.map((override) => [override.messageId, override.text]));
    const narration = roomTurnNarrationIds(messages);
    const context = messages.filter(isRoomContextMessage);
    const readable = context.filter((m) => !narration.has(m.id));
    const shown = readable.slice(-GROUP_CONTEXT_MESSAGES);
    const texts = shown
      .map((m) => {
        if (m.kind === "digest" && m.digest) {
          return digestPromptLine(m.digest, m.from ? peerName(m.from.name) : "a bot");
        }
        if (m.roomRequest?.phase === "result") {
          return teammateReportContext(m.roomRequest.id, readerBotId);
        }
        const overridden = overrides.get(m.id);
        const rendered = overridden !== undefined ? { ...m, text: overridden } : m;
        const person = speakerOf(userName, m);
        const felt = readerBotId && m.from?.botId === readerBotId ? "" : roomReactionNote(m, userName, botIds);
        const speaker = m.role === "user" ? person : m.from ? peerName(m.from.name) : "Bot";
        const unsent = m.widgetPress && m.queueId && reportedQueueFailure(messages, m.queueId) ? `${UNSENT_ANSWER_NOTE}\n` : "";
        const body = escapeNotes(`${unsent}${transcriptText(rendered, messagesById, userName)}`);
        // An outside app chose these words: the bot it is shown as reads the note too, and one JSON string cannot start a line of its own.
        if (m.webhookPost && m.role === "bot") return `${webhookPostNote(m.from?.name ?? "Bot")}\n${speaker}: ${JSON.stringify(body)}`;
        const note = lineNote(m, { shared: false, name: () => person });
        if (note) return `${note}\n${speaker}: ${JSON.stringify(body)}${felt}`;
        const line = `${speaker}: ${body}${felt}`;
        if (!m.peerPost || !m.from || m.from.botId === readerBotId) return line;
        return `${peerProvenanceNote({ botName: m.from.name, delivery: "post_to_room", unattended: m.peerPost.unattended })}\n${line}`;
      });
    return {
      text: texts.join("\n"),
      lines: shown.map((m, index) => ({ id: m.id, text: texts[index]! })),
      order: context.map((m) => m.id),
      readable: readable.map((m) => m.id),
    };
  }

  return { window };
}

export function heldReplayFor(store: Pick<Store, "group" | "messagesFor">, groupId: string, threadId: string, botId: string, userName: PersonName, roomContext: string, move?: ConversationMove): { block: string; messageIds: string[] } {
  const entries = (store.group(groupId)?.heldMessages?.[botId] ?? []).filter((entry) => entry.threadId === threadId);
  if (!entries.length) return { block: "", messageIds: [] };
  const messages = roomModelMessages(store.messagesFor(threadId), move, botId);
  const byId = new Map(messages.map((message) => [message.id, message]));
  const lines = entries.flatMap((entry) => {
    const message = byId.get(entry.messageId);
    if (!message?.text) return [];
    const speaker = message.role === "user" ? speakerOf(userName, message) : message.from ? peerName(message.from.name) : "Bot";
    const heldNote = lineNote(message, { shared: false, name: () => speaker }), line = `${heldNote ? `${heldNote}\n` : ""}${speaker}: ${escapeNotes(transcriptText(message, byId, userName)).slice(0, 1_000)}`;
    return roomContext.includes(line) ? [`${speaker}: (in the conversation above) ${escapeNotes(message.text).slice(0, 120)}`] : [line];
  });
  return {
    block: lines.length
      ? `\n\nYou were stopped (held) in this room and have just been brought back. While you were held, these messages were addressed to you:\n${lines.join("\n")}`
      : "",
    messageIds: entries.map((entry) => entry.messageId),
  };
}
