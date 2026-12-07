import { markGroupThreadUnreadAfterTurn } from "../group-task-state.ts";
import type { RoomMemberLock } from "../room-member-lock.ts";
import type { GroupRecord, Store } from "../store.ts";
import type { StoppedContinuation } from "./stopped-continuation.ts";

type Speaker = { botId: string; name: string; color: string; since?: number };
type Operation = { threadId: string; cancelled: boolean; botIds: ReadonlySet<string> };

export function roomWorkState(
  store: Pick<Store, "groups" | "groupByThread" | "group" | "groupTasks" | "patchGroup" | "markGroupThreadUnread" | "groupTaskByThread" | "patchGroupTask" | "setRoomActivity">,
  speakers: Map<string, Speaker>,
  operations: ReadonlyMap<string, ReadonlySet<Operation>>,
  lock: Pick<RoomMemberLock, "threads">,
) {
  function groupThreadIsWorking(groupId: string, threadId: string): boolean {
    if (speakers.has(threadId)) return true;
    for (const operation of operations.get(groupId) ?? []) {
      if (!operation.cancelled && operation.threadId === threadId) return true;
    }
    return false;
  }

  function activeGroupSpeaker(groupId: string): Speaker | undefined {
    const group = store.group(groupId);
    if (!group) return undefined;
    const activeSpeaker = speakers.get(group.threadId);
    if (activeSpeaker) return activeSpeaker;
    for (const task of store.groupTasks(groupId)) {
      const speaker = speakers.get(task.threadId);
      if (speaker) return speaker;
    }
    return undefined;
  }

  function groupIsWorking(group: GroupRecord): boolean {
    return Boolean(group.busyBotId) || Boolean(operations.get(group.id)?.size);
  }

  function roomMemberThreads(botId: string): Set<string> {
    const threads = new Set(lock.threads(botId));
    for (const [threadId, speaker] of speakers) {
      if (speaker.botId === botId) threads.add(threadId);
    }
    return threads;
  }

  function* activeGroupTurnsForBot(botId: string): Generator<{ group: GroupRecord; threadId: string }> {
    const seen = new Set<string>();
    for (const threadId of roomMemberThreads(botId)) {
      const group = store.groupByThread(threadId);
      if (!group) continue;
      seen.add(threadId);
      yield { group, threadId };
    }
    for (const group of store.groups) {
      for (const operation of operations.get(group.id) ?? []) {
        if (operation.cancelled || !operation.botIds.has(botId) || seen.has(operation.threadId)) continue;
        seen.add(operation.threadId);
        yield { group, threadId: operation.threadId };
      }
    }
  }

  function settleRoomSpeaker(groupId: string | undefined, threadId: string, speaker?: { botId: string }): void {
    if (!speaker || speakers.get(threadId) !== speaker) return;
    speakers.delete(threadId);
    if (groupId) markGroupThreadUnreadAfterTurn(store, groupId, threadId, activeGroupSpeaker(groupId)?.botId ?? null);
    store.setRoomActivity(speaker.botId, threadId, "idle");
  }

  return { groupThreadIsWorking, activeGroupSpeaker, groupIsWorking, roomMemberThreads, activeGroupTurnsForBot, settleRoomSpeaker };
}

export function queueStoppedRoomTurn<Operation extends { requestMessageId?: string }>(
  checkpoint: StoppedContinuation,
  queues: Map<string, Promise<void>>,
  deps: {
    begin(): Operation;
    run(operation: Operation): Promise<unknown>;
    settle(operation: Operation): void;
    failed(error: unknown): void;
  },
): void {
  const { threadId, requestMessageId } = checkpoint;
  const previous = queues.get(threadId) ?? Promise.resolve();
  const operation = deps.begin();
  Object.assign(operation, { continuesRun: true, personStarted: true, requestMessageId, stoppedContinuation: checkpoint });
  const next = previous.then(async () => { await deps.run(operation); })
    .catch(deps.failed)
    .finally(() => deps.settle(operation));
  queues.set(threadId, next.catch(() => {}));
}
