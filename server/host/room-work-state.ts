import type { GroupRecord, Store } from "../store.ts";
import type { StoppedContinuation } from "./stopped-continuation.ts";

type Speaker = { botId: string; name: string; color: string; since?: number };
type Operation = { threadId: string; cancelled: boolean };

export function roomWorkState(
  store: Pick<Store, "group" | "groupTasks">,
  speakers: ReadonlyMap<string, Speaker>,
  operations: ReadonlyMap<string, ReadonlySet<Operation>>,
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

  return { groupThreadIsWorking, activeGroupSpeaker, groupIsWorking };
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
