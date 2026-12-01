import { isMentionBoundary, isMentionNameContinuation } from "../shared/mention-boundary.ts";
import { resolveMentions } from "../shared/room-mentions.ts";
import type { ConversationMove, GroupDefaultResponder } from "../shared/wire.ts";

export function roomTurnMembers<Member extends { id: string; hidden?: boolean; home?: { gone?: unknown } }>(
  members: readonly Member[],
  heldInRoom: (member: Member) => boolean,
  botHeld: (member: Member) => boolean,
) {
  const availableMembers = members.filter((member) => !member.hidden);
  const present = availableMembers.filter((member) => !heldInRoom(member));
  // A member that lives in another of the person's places (`home`) answers in the room; it does not lead a team run here.
  const goalMembers = present.filter((member) => !member.home);
  // One that cannot be reached now (its link is off, or its place no longer has it) stays a member and is picked by nobody but the person naming it.
  const routableMembers = present.filter((member) => !botHeld(member) && !member.home?.gone);
  return { availableMembers, goalMembers, routableMembers };
}

export function autoRoomDefault(
  responder: GroupDefaultResponder,
  routableMembers: readonly { id: string }[],
  replyBot?: { id: string },
): GroupDefaultResponder {
  if (responder.kind !== "auto") return responder;
  const lead = replyBot ?? routableMembers.find((member) => member.id === responder.fallbackBotId) ?? routableMembers[0];
  return lead ? { kind: "member", botId: lead.id } : responder;
}

export function mentionedBots<T extends { id?: string; name: string; hidden?: boolean }>(text: string, peers: T[], picked: readonly string[] = []): T[] {
  return resolveMentions(text, peers, picked).bots;
}

export function normalizeGroupDefaultResponder(
  value: unknown,
  memberIds: string[],
  dm = false,
): GroupDefaultResponder {
  if (dm) return { kind: "mentions" };
  if (value && typeof value === "object") {
    const candidate = value as { kind?: unknown; botId?: unknown; fallbackBotId?: unknown };
    if (candidate.kind === "everyone") return { kind: "everyone" };
    if (candidate.kind === "mentions") return { kind: "mentions" };
    if (candidate.kind === "auto") {
      return typeof candidate.fallbackBotId === "string" && memberIds.includes(candidate.fallbackBotId)
        ? { kind: "auto", fallbackBotId: candidate.fallbackBotId }
        : { kind: "auto" };
    }
    if (
      candidate.kind === "member" &&
      typeof candidate.botId === "string" &&
      memberIds.includes(candidate.botId)
    ) {
      return { kind: "member", botId: candidate.botId };
    }
  }
  if (memberIds.length === 0) return { kind: "mentions" };
  return { kind: "member", botId: memberIds[0] };
}

export function everyoneMentioned(text: string): boolean {
  const everyone = "everyone";
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    const candidate = text.slice(at + 1, at + 1 + everyone.length);
    if (
      isMentionBoundary(text, at) &&
      candidate.toLocaleLowerCase() === everyone &&
      !isMentionNameContinuation(text.slice(at + 1 + everyone.length))
    ) {
      return true;
    }
  }
  return false;
}

export function roomResponders<T extends { id: string; name: string; hidden?: boolean }>(
  text: string,
  members: T[],
  defaultResponder: GroupDefaultResponder,
  picked: readonly string[] = [],
): T[] {
  const available = members.filter((member) => !member.hidden);
  if (everyoneMentioned(text)) return available;
  const { bots, ambiguous } = resolveMentions(text, available, picked);
  const mentioned = bots.filter((bot) => !ambiguous.some((sharing) => sharing.includes(bot)));
  if (mentioned.length) return mentioned;
  if (defaultResponder.kind === "everyone") return available;
  if (defaultResponder.kind === "member") {
    const lead = available.find((member) => member.id === defaultResponder.botId);
    return lead ? [lead] : [];
  }
  if (defaultResponder.kind === "auto") {
    const fallback = available.find((member) => member.id === defaultResponder.fallbackBotId) ?? available[0];
    return fallback ? [fallback] : [];
  }
  return [];
}

type RoutingMember = { id: string; name: string; hidden?: boolean };

export function movedRoomRouting<T extends RoutingMember>(
  move: ConversationMove | undefined, groupDefault: GroupDefaultResponder,
  text: string, members: T[], routable: T[], known: RoutingMember[], picks?: string[],
) {
  const defaultResponder = move && !move.followRoomRules ? { kind: "member" as const, botId: move.botId } : groupDefault;
  if (!move) return { defaultResponder, responders: undefined, unavailable: [] };
  if (everyoneMentioned(text)) return { defaultResponder, responders: routable, unavailable: [] };
  const memberNames = new Set(members.map(({ name }) => name.toLowerCase()));
  const peers = [...members, ...known.filter(({ name }) => !memberNames.has(name.toLowerCase()))];
  const { bots, ambiguous } = resolveMentions(text, peers.map(({ id, name }) => ({ id, name })), picks);
  if (!bots.length) return { defaultResponder, responders: undefined, unavailable: [] };
  const named = bots.filter((bot) => !ambiguous.some((sameName) => sameName.includes(bot)));
  const availableIds = new Set(routable.map(({ id }) => id));
  const responders = named.flatMap(({ id }) => routable.filter((member) => member.id === id));
  const unavailable = named.filter(({ id }) => !availableIds.has(id) && !members.some((member) => member.id === id && member.hidden));
  return { defaultResponder, responders, unavailable };
}
