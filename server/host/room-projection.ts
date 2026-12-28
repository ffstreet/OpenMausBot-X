import { toWireGroupTask } from "../task-wire.ts";
import type { WireGroup } from "../../shared/wire.ts";
import type { GroupRecord, Store } from "../store.ts";
import { chiefAbsentFrom } from "./chief-rooms.ts";

interface RoomProjectionDeps {
  store: Pick<Store, "groupTasks" | "groupTopicPause" | "bots">;
  usage(threadId: string): WireGroup["usage"];
  openHandoffs(groupId: string): readonly { threadId: string }[];
  groupThreadIsWorking(groupId: string, threadId: string): boolean;
  groupIsWorking(record: GroupRecord): boolean;
  speaker(threadId: string): { botId: string; since?: number } | undefined;
  steerInstance(groupId: string, threadId: string): string | undefined;
  memberContext(threadId: string): WireGroup["memberContext"];
  queue(record: GroupRecord): WireGroup["queue"];
  farMembers(record: GroupRecord): WireGroup["farMembers"];
}

export function projectRoom(record: GroupRecord, deps: RoomProjectionDeps): WireGroup {
  // The organization library's part hashes stay server-side.
  const { installedPackage: _installedPackage, lastForkNumber: _lastForkNumber, ...group } = record;
  let usage: WireGroup["usage"];
  try { usage = deps.usage(group.threadId); } catch {}
  const openHandoffs = deps.openHandoffs(group.id);
  const tasks = deps.store.groupTasks(record.id).map((task) => {
    const working = deps.groupThreadIsWorking(record.id, task.threadId) || openHandoffs.some(n => n.threadId === task.threadId);
    const speaker = deps.speaker(task.threadId);
    return {
      ...toWireGroupTask(task),
      ...(task.conversationMove ? { conversationMove: { ...task.conversationMove, paused: deps.store.groupTopicPause(record.id, task.threadId) } } : {}),
      working,
      busyBotId: speaker?.botId ?? null,
      steerInstanceId: speaker ? deps.steerInstance(record.id, task.threadId) ?? null : undefined,
    };
  });
  const currentSpeaker = deps.speaker(group.threadId);
  const activeWorking = deps.groupThreadIsWorking(record.id, group.threadId);
  return {
    ...group,
    tasks: record.dm ? undefined : tasks,
    // Always present (null when cleared), so a client's shallow merge clears a stale value.
    description: record.description ?? null,
    approvalMode: record.approvalMode ?? null,
    turnTimeoutMinutes: record.turnTimeoutMinutes ?? null,
    usage: usage ?? null,
    memberContext: deps.memberContext(group.threadId) ?? null,
    busyBotId: currentSpeaker?.botId ?? (activeWorking ? record.busyBotId : null),
    ...(currentSpeaker?.since ? { turnStartedAt: currentSpeaker.since } : {}),
    working: deps.groupIsWorking(record) || openHandoffs.length > 0,
    // Always present, so a frame with nobody waiting clears the last one.
    queue: deps.queue(record), chiefAbsent: chiefAbsentFrom(record, deps.store.bots) ?? null, ...(record.memberIds.some((id) => id.startsWith("link-")) ? { farMembers: deps.farMembers(record) } : {}),
  };
}
