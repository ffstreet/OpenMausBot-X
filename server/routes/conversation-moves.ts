import type { ConversationMovePreview, ConversationMoveResult } from "../../shared/wire.ts";
import type { VisibleSet } from "../bot-visibility.ts";
import { isPassText, roomTurnNarrationIds } from "../room-reply.ts";
import type { RequestAuth } from "../request-auth.ts";
import { ownerOrAdmin } from "../request-auth.ts";
import type { BotRecord, Store } from "../store.ts";
import { PASS, type RouteHandler } from "./table.ts";

interface MoveDeps {
  store: Store;
  privateAudience: ConversationMovePreview["privateAudience"];
  visible(auth: RequestAuth): VisibleSet;
  refusal(auth: RequestAuth, threadId: string): string | undefined | null;
  busy(threadId: string): boolean;
  changed(threadId: string): void;
}

const target = (item: { id: string; name: string }) => ({ id: item.id, name: item.name });

export function createConversationMoveRoutes({ store, privateAudience, visible, refusal, busy, changed }: MoveDeps): RouteHandler {
  return async ({ path, method, auth, req, res, readBody, json }) => {
    const threadId = /^\/api\/threads\/([\w-]+)\/move$/.exec(path)?.[1];
    if (!threadId || (method !== "GET" && method !== "POST")) return PASS;
    if (!ownerOrAdmin(auth)) return json(res, 403, { error: "Moving a conversation requires owner or admin access." });
    const body = method === "POST" ? await readBody(req) : null;
    const sees = visible(auth);
    const bot = store.botByThread(threadId), room = store.groupByThread(threadId);
    const direct = bot && store.taskByThread(bot.id, threadId);
    const topic = room && store.groupTaskByThread(room.id, threadId);
    const item = direct || topic;
    const source = bot ?? room;
    if (!item || !source || !sees.thread(threadId)) return json(res, 404, { error: "No such conversation." });
    const denied = refusal(auth, threadId);
    if (denied) return json(res, 403, { error: denied });

    const previous = item.conversationMove;
    if (body && previous && previous.revision === body.operationId && previous.movedFrom === body.sourceId && source.id === body.targetId) {
      return json(res, 200, { threadId, ownerId: source.id } satisfies ConversationMoveResult);
    }
    if (room?.historyArchive || (direct && (direct.sharedChat || direct.outside || direct.botApi || direct.routineRunId ||
      direct.shared || direct.setupRequest || direct.openedBy?.kind === "work"))) {
      return json(res, 409, { error: "This conversation cannot be moved." });
    }
    if (busy(threadId) || topic?.activity === "waiting-on-you" || direct?.activity === "waiting-on-you") {
      return json(res, 409, { error: "Wait until the conversation is idle before moving it." });
    }

    const local = (candidate: BotRecord | null | undefined): candidate is BotRecord =>
      Boolean(candidate && !candidate.home && !candidate.hidden && !candidate.id.startsWith("link-") && sees.bot(candidate.id));
    const history = topic && !previous ? store.messagesFor(threadId) : [];
    const inherited = topic && topic.origin ? history.findIndex((message) => message.id === topic.origin?.messageId) : -1;
    const narration = roomTurnNarrationIds(history);
    const first = history.find((message, index) => index > inherited && message.role === "bot" && message.kind === "text" && message.from &&
      !isPassText(message.text) && !message.webhookPost && !message.sentInTurn && !narration.has(message.id));
    const replyId = previous?.botId ?? (first ? first.from?.botId : undefined);
    const replyBot = replyId ? store.bot(replyId) : null;
    const candidates = room && !replyId ? room.memberIds.map((id) => store.bot(id)).filter(local) : [];
    const preview: ConversationMovePreview = {
      sourceId: source.id, sourceName: source.name, direction: bot ? "room" : "private", privateAudience, revision: previous?.revision ?? null,
      targets: bot ? store.groups.filter((group) =>
        !group.dm && !group.historyArchive && group.memberIds.includes(bot.id) && sees.group(group.id) && local(bot)).map(target)
        : local(replyBot) ? [target(replyBot)] : candidates.map(target),
      ...(bot ? { responder: target(bot) } : local(replyBot) ? { responder: target(replyBot) } : {}),
    };
    if (method === "GET") return json(res, 200, preview);
    if (!body || typeof body.operationId !== "string" || !/^[\w-]{1,80}$/.test(body.operationId) ||
      typeof body.sourceId !== "string" || typeof body.targetId !== "string" || !Object.hasOwn(body, "revision") ||
      (body.sharePrivateHistory !== undefined && (typeof body.sharePrivateHistory !== "boolean" || !bot))) {
      return json(res, 400, { error: "Confirm a move from the current conversation to a destination." });
    }
    if (body.sourceId !== source.id || body.revision !== preview.revision) {
      return json(res, 409, { error: "The conversation moved. Reopen the move panel." });
    }
    const destination = preview.targets.find((choice) => choice.id === body.targetId);
    if (!destination) return json(res, 409, { error: "That destination is no longer available." });
    const bound = bot ?? store.bot(destination.id)!;
    const group = room ?? store.group(destination.id)!;
    store.moveConversation(threadId, bound, group, Boolean(bot), body.operationId, body.sharePrivateHistory === true);
    changed(threadId);
    return json(res, 200, { threadId, ownerId: destination.id } satisfies ConversationMoveResult);
  };
}
