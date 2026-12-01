import type { ConversationMove, GroupTask } from "../shared/wire.ts";
import { newId } from "./contracts.ts";
import { mirrorActiveGroupTask, refreshGroupUnread } from "./group-task-state.ts";
import type { BotRecord, GroupRecord, Message, TaskRecord } from "./store.ts";
import { nextOpenThread } from "../shared/wire.ts";
import { prepared } from "./message-db.ts";
import { ensureTaskWorkspace, ensureWorkspace } from "./workspace.ts";
import { buildTask } from "./task-record.ts";
import { UNTITLED_TASK } from "./thread-title.ts";

type MoveBot = Pick<ConversationMove, "botId" | "botName" | "botColor">;

function moveBot(bot: Pick<BotRecord, "id" | "name" | "color">): MoveBot {
  return { botId: bot.id, botName: bot.name, botColor: bot.color };
}

function moveRecord(bot: MoveBot, sourceId: string, prior: ConversationMove | undefined, revision: string): ConversationMove {
  return { ...bot, revision, movedFrom: sourceId, previousOwners: [...new Set([...(prior?.previousOwners ?? []), sourceId])] };
}

function copyTopic(task: TaskRecord | GroupTask, conversationMove: ConversationMove) {
  const { threadId, title, createdAt, updatedAt, lastThreadOrderAt, unread, lastReadMessageId, origin,
    pinned, pinnedMessageId, nextCwd, archivedAt, titleFromFirstMessage, modelSelection, surface, remoteDesktopId } = task;
  return { threadId, title, createdAt, updatedAt, lastThreadOrderAt, unread, lastReadMessageId, origin,
    pinned, pinnedMessageId, nextCwd, archivedAt, titleFromFirstMessage, modelSelection, surface, remoteDesktopId, conversationMove };
}

function removeRoomTopic(group: GroupRecord, threadId: string): void {
  const kept = group.tasks?.filter((task) => task.threadId !== threadId) ?? [];
  if (!kept.length) {
    const now = Date.now();
    kept.push({ threadId: newId(), title: UNTITLED_TASK, createdAt: now, updatedAt: now });
  }
  group.tasks = kept;
  if (group.threadId === threadId) mirrorActiveGroupTask(group, kept[0]!);
  refreshGroupUnread(group);
}

function directToRoom(task: TaskRecord, bot: BotRecord, cwd: string | null, revision: string, sharePrivateHistory = false): GroupTask {
  const move: ConversationMove = { ...moveRecord(moveBot(bot), bot.id, task.conversationMove, revision), roomContextId: newId() };
  if (sharePrivateHistory) move.sharePrivateHistory = true;
  return { ...copyTopic(task, move), pinnedCwd: cwd };
}

function roomToDirect(task: GroupTask, group: GroupRecord, bot: BotRecord, cwd: string | null, revision: string): TaskRecord {
  return { ...buildTask(bot), ...copyTopic(task, moveRecord(moveBot(bot), group.id, task.conversationMove, revision)),
    cwd, rewound: true };
}

export function archiveMovedConversations(bot: BotRecord): GroupRecord[] {
  return (bot.tasks ?? []).flatMap((task) => {
    if (!task.conversationMove) return [];
    const history = directToRoom(task, bot, task.cwd ?? null, newId());
    return [{
      id: newId(), historyArchive: true, name: task.title, threadId: task.threadId, tasks: [history], memberIds: [],
      defaultResponder: { kind: "mentions" }, bulletin: "", unread: Boolean(task.unread), createdAt: task.createdAt,
      setupCompletedAt: task.createdAt, audienceFloor: bot.visibility, pinnedCwd: history.pinnedCwd,
      pinnedMessageId: task.pinnedMessageId, section: bot.section,
    }];
  });
}

export function changeConversationOwner(
  task: TaskRecord | GroupTask, bot: BotRecord, group: GroupRecord,
  direction: "room" | "private", cwd: string | null, revision: string,
  mirrorBotTask: (bot: BotRecord, task: TaskRecord) => void, sharePrivateHistory = false,
): { nextBot: BotRecord; nextGroup: GroupRecord } {
  const nextBot = { ...bot }, nextGroup = { ...group };
  if (direction === "room") {
    const topic = directToRoom(task as TaskRecord, bot, cwd, revision, sharePrivateHistory);
    nextGroup.tasks = [topic, ...(group.tasks ?? [])];
    refreshGroupUnread(nextGroup);
    const kept = (bot.tasks ?? []).filter((item) => item.threadId !== task.threadId);
    const fallback = nextOpenThread(kept) ?? buildTask(bot);
    nextBot.tasks = kept.includes(fallback) ? kept : [fallback, ...kept];
    if (bot.threadId === task.threadId) mirrorBotTask(nextBot, fallback);
  } else {
    nextBot.tasks = [roomToDirect(task as GroupTask, group, bot, cwd, revision), ...(bot.tasks ?? [])];
    removeRoomTopic(nextGroup, task.threadId);
  }
  return { nextBot, nextGroup };
}

export function groupTopicPause(group: GroupRecord | undefined, threadId: string, botExists: (id: string) => boolean): "left" | "deleted" | undefined {
  const bound = group?.tasks?.find((task) => task.threadId === threadId)?.conversationMove?.botId;
  if (!bound) return undefined;
  if (!botExists(bound) || group?.historyArchive) return "deleted";
  if (!group?.memberIds.includes(bound)) return "left";
  return undefined;
}

export function conversationCwd(task: TaskRecord | GroupTask, bot: BotRecord, group: GroupRecord,
  intoRoom: boolean, language: string | (() => string)): { current: string | null; history: string | null } {
  if (intoRoom) {
    const { cwd } = task as TaskRecord;
    const current = cwd === undefined ? bot.cwd ?? ensureTaskWorkspace(bot.id, task.threadId) : cwd;
    return { current, history: current };
  }
  const { pinnedCwd } = task as GroupTask;
  const history = pinnedCwd === undefined ? group.cwd ?? null : pinnedCwd;
  const current = task.conversationMove && pinnedCwd === null ? null
    : history ?? ensureWorkspace(bot.id, typeof language === "function" ? language() : language);
  return { current, history };
}

export function fillDirectMessageAuthors(messages: readonly Message[], threadId: string, bot: BotRecord): void {
  const from = { botId: bot.id, name: bot.name, color: bot.color };
  prepared("UPDATE messages SET json = json_set(json, '$.from', json(?)) WHERE thread_id = ? AND role = 'bot' AND kind = 'text' AND json_type(json, '$.from') IS NULL")
    .run(JSON.stringify(from), threadId);
  for (const line of messages) {
    if (line.role === "bot" && line.kind === "text" && !line.from) line.from = from;
  }
}
