import { roomModelMessages } from "./room-model-context.ts";
import { newId } from "./contracts.ts";
import * as mdb from "./message-db.ts";
import type { BotRecord, GroupTaskRecord, Message, TaskRecord } from "./store.ts";
import { buildTask } from "./task-record.ts";
import { groupForkTitle, titleFromMessage } from "./thread-title.ts";
import type { ApprovalMode } from "../shared/approval-mode.ts";

function forkHistory(path: Message[], sourceMessageId: string | undefined) {
  const anchor = path.findLastIndex((message) => message.kind === "text" && (message.role === "user" || message.role === "bot")
    && (sourceMessageId === undefined || message.id === sourceMessageId));
  if (anchor < 0) return null;
  return { history: structuredClone(path.slice(0, anchor + 1)), messageId: path[anchor]!.id };
}

function registerImportedFork<T extends { threadId: string }>(task: T, history: Message[], messageId: string,
  register: (task: T) => void): void {
  mdb.importThread(task.threadId, history, messageId);
  try {
    register(task);
  } catch (error) {
    try { mdb.deleteThread(task.threadId); } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "could not roll back the imported fork");
    }
    throw error;
  }
}

export function createGroupFork(source: GroupTaskRecord, path: Message[], sourceMessageId: string | undefined, forkNumber: number,
  register: (task: GroupTaskRecord & { forkNumber: number }) => void): GroupTaskRecord | null {
  const shared = roomModelMessages(path, source.conversationMove);
  const fork = forkHistory([...shared], sourceMessageId);
  if (!fork) return null;
  const { history, messageId } = fork;
  if (shared !== path) {
    const included = new Set(history.map(({ id }) => id));
    for (const [index, row] of history.entries()) {
      if (row.parentId && !included.has(row.parentId)) row.parentId = history[index - 1]?.id ?? null;
      if (row.replyToId && !included.has(row.replyToId)) delete row.replyToId;
    }
  }
  const createdAt = Date.now();
  const task: GroupTaskRecord & { forkNumber: number } = {
    threadId: newId(),
    title: groupForkTitle(titleFromMessage(history.at(-1)?.text ?? ""), forkNumber),
    forkNumber,
    createdAt,
    updatedAt: createdAt,
    origin: { threadId: source.threadId, messageId },
    lastReadMessageId: messageId,
    ...(source.pinnedCwd !== undefined ? { pinnedCwd: source.pinnedCwd } : {}),
    ...(source.modelSelection ? { modelSelection: { ...source.modelSelection } } : {}),
    ...(source.surface ? { surface: source.surface } : {}),
    ...(source.remoteDesktopId ? { remoteDesktopId: source.remoteDesktopId } : {}),
  };
  registerImportedFork(task, history, messageId, register);
  return task;
}

export function createBotFork(bot: BotRecord, source: TaskRecord, path: Message[], sourceMessageId: string | undefined,
  approval: { mode: ApprovalMode; alwaysAllow: string[] },
  register: (task: TaskRecord) => void): TaskRecord | null {
  const fork = forkHistory(path, sourceMessageId);
  if (!fork) return null;
  const { history, messageId } = fork;
  const task = buildTask(bot, titleFromMessage(history.at(-1)?.text ?? ""), source.projectId, undefined,
    undefined, source.modelSelection, source.cwd);
  // A fork starts with the source's effective permissions, including an Ask mask for an unconfirmed grant.
  task.approvalMode = approval.mode;
  task.autoApprove = approval.mode === "auto";
  task.alwaysAllow = structuredClone(approval.alwaysAllow);
  task.outside = source.outside;
  task.botApi = source.botApi;
  if (source.botApiPlatform) task.botApiPlatform = true;
  if (source.botApiAsOwner) task.botApiAsOwner = true;
  if (source.surface && source.surfaceSource !== "auto") {
    task.surface = source.surface;
    if (source.surfaceSource) task.surfaceSource = source.surfaceSource;
  }
  task.origin = { threadId: source.threadId, messageId };
  task.lastReadMessageId = messageId;
  registerImportedFork(task, history, messageId, register);
  return task;
}
