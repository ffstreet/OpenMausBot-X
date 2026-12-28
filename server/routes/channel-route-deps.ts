import type { Actor, RouteRunOwners } from "../host/run-owner.ts";
import type { ResolvedSender, RoomExecutionSettings, WireGroup } from "../../shared/wire.ts";
import type { ChannelQueueDrainResult } from "../channel-queue.ts";
import type { AppConfig } from "../config.ts";
import type { ProviderInstance } from "../contracts.ts";
import type { RoomThreadOwner } from "../../shared/room-threads.ts";
import type { RoomPick } from "../room-pointed.ts";
import type { PhoneSecretSubmissionRegistry } from "../phone-secret.ts";
import type { PersonName } from "../replies.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { RoomContextTracker } from "../room-context.ts";
import type { RoutineManager } from "../routines.ts";
import type { SendSequencer } from "../send-idempotency.ts";
import type { SkillReview } from "../skill-review.ts";
import type { BotRecord, GroupRecord, Message, Store } from "../store.ts";
import type { ThreadStarters } from "../thread-starters.ts";
import type { UsageTrigger } from "../usage-ledger.ts";
import type { MeetingLineHandlers } from "./room-meeting.ts";
import type { NotificationListed } from "./notifications.ts";

export type MessagePage = { messages: Array<Message | Record<string, unknown>>; hasMore?: boolean; activeLeafId: string | null };

export interface ChannelRouteDeps extends MeetingLineHandlers {
  pairedDesktop?: boolean;
  admitSpeech?: import("./speech-approvals.ts").AdmitSpeech; ownCloudSpeech?: import("../own-cloud-speech.ts").OwnCloudSpeech;
  sessionLive?(sessionId: string): boolean;
  /** Whoever asked owns the run, where several people write. */
  runOwners?: RouteRunOwners;
  runActor?(auth: RequestAuth): Actor;
  store: Pick<Store,
    | "patchMessage" | "group" | "groupTopicPause" | "groupTaskByThread" | "bot" | "switchGroupTask" | "patchGroupTask" | "patchGroup" | "markGroupThreadUnread" | "messagesFor" | "groupTasks" | "deleteGroupTasks" | "deleteGroup"
    | "createGroupTask" | "forkGroupTask" | "appendMessage" | "activePath" | "setActiveLeaf">;
  cfg: Pick<AppConfig, "budgets">;
  userName(threadId: string): PersonName;
  /** The desktop app owns this server, so a loopback caller is its owner. */
  desktopManaged: boolean;
  /** Why no new room thread starts now (an update is restarting this server), or null. */
  restarting?(): string | null;
  routines(): Pick<RoutineManager, "disableForGroup"> | null;
  broadcast(payload: Record<string, unknown>): void;
  notificationListed: NotificationListed;
  actorKey(auth: RequestAuth & { kind: "session" }): string;
  threadStarters: Pick<ThreadStarters, "set">;
  phoneSecretSubmissions: Pick<PhoneSecretSubmissionRegistry, "hasGroup" | "hasThread">;
  sendSequencer: Pick<SendSequencer, "run">;
  roomMemberContexts: Pick<RoomContextTracker, "request">;
  skillReview: Pick<SkillReview, "dropThread">;
  groupSpeakers: ReadonlyMap<string, { botId: string }>;
  groupTurnOperations: ReadonlyMap<string, ReadonlySet<{ threadId: string; cancelled: boolean }>>;
  lastReply: Pick<Map<string, string>, "delete">;
  cloudThreadRefusal(auth: RequestAuth, threadId: string): string | null;
  /** Resolves a thread owner pick against the team's people list when on Team Cloud. */
  resolveThreadOwner?(input: { id: string; name?: string; email?: string }): RoomThreadOwner | null;
  /** A Team Cloud: the people who can see a room thread, the only ones who may own it. */
  threadOwnerChoices?(threadId: string): Array<{ key: string; email: string; name: string }>;
  /** A Team Cloud: a thread's owner or closed state changed; tells whoever it concerns (team-messages.ts threadChanged). */
  threadChanged?(actor: ResolvedSender | undefined, threadId: string, before: { owner?: RoomThreadOwner; closedAt?: number }, after: { owner?: RoomThreadOwner; closedAt?: number }): void;
  messageSender(auth: RequestAuth): ResolvedSender | undefined;
  usageTriggerFor(auth: RequestAuth): UsageTrigger;
  publicGroupState(record: GroupRecord): WireGroup;
  groupWithThread(group: GroupRecord): WireGroup;
  updateChannel(groupId: string, value: unknown, options?: { liveBulletinEdit?: boolean }): GroupRecord;
  groupIsWorking(group: GroupRecord): boolean;
  groupThreadIsWorking(groupId: string, threadId: string): boolean;
  readCursor(threadId: string): { lastReadMessageId?: string };
  prepareArchiveRead?(auth: RequestAuth, threadId: string): import("../host/archive-read.ts").ArchiveCommit | undefined;
  /** A person opened this room (a Team Cloud's Needs you lines for them there are done). */
  threadRead?(auth: RequestAuth, threadId: string): void;
  /** A Team Cloud: marks the room read or unread for this person alone and answers the room as they see it; null where a
   * room is read once for everyone. */
  personMarkRoom?(auth: RequestAuth, room: GroupRecord, unread: boolean, threadId?: string): WireGroup | null;
  /** A Team Cloud: who may manage the group they made. */ groupMakers?: Pick<import("../host/group-makers.ts").GroupMakers, "manages" | "patchRefusal" | "othersGroup">;
  /** A room as this person has read it (a Team Cloud); the room itself anywhere else. */
  groupFor?(auth: RequestAuth, group: WireGroup): WireGroup;
  /** Whether this person may read the conversation; a room's threads all show where nobody's reading is narrowed. */
  threadShown?(auth: RequestAuth, threadId: string): boolean;
  conversationFolderRefusal?(threadId: string): string | null;
  pageSize(raw: string | null): number | null | undefined;
  messagePage(threadId: string, limit: number | undefined): MessagePage;
  resolveReplyTarget(threadId: string, value: unknown): Message | undefined;
  runningTurnInstance(bot: BotRecord | null | undefined, threadId: string): ProviderInstance | null;
  engineSteersImages(instance: ProviderInstance | null | undefined): boolean;
  startGroupTurn(
    groupId: string,
    text: string,
    replyTo: Message | undefined,
    sendId: string | undefined,
    channelMode: "chat" | "goal",
    queueId: undefined,
    options: { widgetBotId?: string; widgetPress?: Message["widgetPress"]; via?: "api"; sender?: ResolvedSender; trigger?: UsageTrigger; threadId?: string; mentions?: string[]; pointed?: RoomPick; editedMessageId?: string; meetingId?: string },
  ): Message;
  applyRoomHoldsFromMessage(groupId: string, text: string, mentions?: readonly string[]): void;
  /** A person's chat line in a thread whose board item waits on a person: the line addressed to the bot that asked, and
   * the move that takes the item back to work once it is sent. Null for every other thread (board/wiring.ts). */
  boardReply?(groupId: string, threadId: string, text: string): { text: string; botId: string; resume(): void } | null;
  /** What a resent line may have been saved as by `boardReply`. */
  boardAddressed?(groupId: string, threadId: string, text: string): string | null;
  cancelGroupTurnOperations(groupId: string, threadId: string): void;
  markRoomStopped?(threadId: string, botId: string, by: ResolvedSender | undefined): void;
  /** Whether this bot's live turn in the thread is a job another bot handed it. */
  speakerOnHandedWork(threadId: string, botId: string): boolean;
  roomSteerInstance?(groupId: string, threadId: string, queued?: RoomExecutionSettings): ProviderInstance | null | undefined;
  drainQueuedChannelSends(threadId?: string): ChannelQueueDrainResult | undefined;
  clearTurnDigestState(threadId: string): void;
  closeOpenApprovals(threadId: string): void;
  revokeInternalCapabilitiesForThread(threadId: string): void;
  stagedSkillCleanupsForThread(threadId: string): Array<{ botId: string; stagedId: string }>;
  rejectDeletedThreadSkillStages(cleanups: Array<{ botId: string; stagedId: string }>): void;
}
