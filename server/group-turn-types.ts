import type { HostTurnResult } from "./coordinator.ts";
import type { StoppedContinuation } from "./host/stopped-continuation.ts";
import type { MessageOrigin, ResolvedSender } from "../shared/wire.ts";
import type { ContextRequest } from "./context-command.ts";
import type { UsageTrigger } from "./usage-ledger.ts";
import type { GoalStepOutcome } from "./group-goal-run.ts";
import type { LiveGoalRun } from "./host/goal-cards.ts";
import type { ChannelQueueItem } from "./channel-queue.ts";
import type { MeetingPlanner } from "./meeting-host.ts";
import type { RoomPick } from "./room-pointed.ts";
import type { RoomRoundLine } from "./host/room-jobs.ts";
import type { Message } from "./store.ts";
import type { roomExecutionSettings } from "./host/room-execution.ts";
import type { HandedRun } from "./host/acting-person.ts";

export type GroupTurnOperation = {
  contextRequest?: ContextRequest;
  id: string;
  threadId: string;
  botIds: Set<string>;
  cancelled: boolean;
  cancellation: AbortController;
  providerHandshakePending: boolean;
  queuedQueueIds?: string[];
  newConversationTurn?: boolean;
  line?: RoomRoundLine;
  /** The person's room line this run answers (its member turns, mentions included, act for whoever wrote it), or the handed-on work it does. */
  requestMessageId?: string; roomSourceId?: string; handedFor?: HandedRun; /** Whether a person's own line started this run, or the work handed on to it traces to one (usage-caps.ts). */ personStarted?: boolean; /** A coordinated run that already started carries on: no usage cap refuses it. */ continuesRun?: boolean; /** Started by what a far member of the room wrote: the key of that member's place (server/bot-link/far-side.ts). */ farSide?: string;
  stoppedContinuation?: StoppedContinuation; execution?: ReturnType<typeof roomExecutionSettings>;
  goalRun?: LiveGoalRun; routineRunId?: string; routineFailure?: string; /** What the person pointed at in a member's page; taken once by the page's bot (takeRoomPick). */ pick?: RoomPick; /** A line spoken in a room meeting started this run. */ meeting?: string[]; meetingIdle?: string[]; meetingParts?: Map<string, string[]>; /** The meeting's director answered the line; this turn only answers the question put to its bot. */ meetingConsult?: boolean;
};

export type GroupMemberTurnOutcome = GoalStepOutcome;
export type GroupTurnOrchestration = {
  roomHandoffId?: string;
  resumed?: boolean;
  contextRequest?: ContextRequest;
  systemInstructions: string;
  turnInstructions?: string;
  liveRoster?: string;
  turnNote?: string;
  turnRestartNote?: string;
  followMentions: boolean;
  result: { replyText?: string; outcome?: GroupMemberTurnOutcome; stopReason?: string | null; approvalAsk?: string };
  onClaimed?: () => void;
  onTurnStarted?: (turnId: string) => void;
  coordination?: { id: string; settle: (outcome: HostTurnResult) => void };
  goalRunId?: string;
};

export type StartGroupTurnOptions = {
  threadId?: string; widgetBotId?: string; /** The card answer this turn's own line carries; never taken from the reply target, which may be an earlier answer. */ widgetPress?: Message["widgetPress"];
  goalCoordinatorBotId?: string;
  goalRunId?: string; routineRunId?: string; mentions?: string[];
  via?: "api";
  sender?: ResolvedSender;
  trigger?: UsageTrigger; origin?: MessageOrigin;
  /** Calendar calls and scheduled room goals: nobody typed this now. */
  scheduled?: true;
  editedMessageId?: string;
  queuedGroup?: ChannelQueueItem[]; /** What the person pointed at in a member's page: the page's bot reads it on its turn, and the line shows the chips. */ pointed?: RoomPick;
  /** Spoken in this room meeting (meeting-host.ts plans who answers). */ meetingId?: string; /** Who answers it, where that is not for the meeting's director to say. */ meetingPlan?: MeetingPlanner; /** Exactly these bots answer, once each, with no routing: work a meeting handed out, its recap. */ responderIds?: string[];
};
