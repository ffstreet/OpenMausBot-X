import { tagsEveryone } from "../shared/everyone-mention.ts";
import { departmentMentions, taggableDepartments } from "../shared/department-mention.ts";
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

type RoutingMember = { id: string; name: string; section?: string; hidden?: boolean };

function everyoneMentioned(text: string, members: RoutingMember[]): boolean {
  return tagsEveryone(text, [...members, ...taggableDepartments(members)].map((member) => member.name));
}

export function roomResponders<T extends RoutingMember>(
  text: string,
  members: T[],
  defaultResponder: GroupDefaultResponder,
  picked: readonly string[] = [], everyoneCalls = true,
): T[] {
  const available = members.filter((member) => !member.hidden);
  if (everyoneCalls && everyoneMentioned(text, available)) return available;
  const { bots, ambiguous } = resolveMentions(text, available, picked);
  const named = bots.filter((bot) => !ambiguous.some((sharing) => sharing.includes(bot)));
  const mentioned = [...new Set([...named, ...departmentMentions(text, available)])];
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

export function movedRoomRouting<T extends RoutingMember>(
  move: ConversationMove | undefined, groupDefault: GroupDefaultResponder,
  text: string, members: T[], routable: T[], known: RoutingMember[], picks?: string[],
) {
  const defaultResponder = move && !move.followRoomRules ? { kind: "member" as const, botId: move.botId } : groupDefault;
  if (!move) return { defaultResponder, responders: undefined, unavailable: [] };
  if (everyoneMentioned(text, members)) return { defaultResponder, responders: routable, unavailable: [] };
  const memberNames = new Set(members.map(({ name }) => name.toLowerCase()));
  const peers = [...members, ...known.filter(({ name }) => !memberNames.has(name.toLowerCase()))];
  const { bots, ambiguous } = resolveMentions(text, peers.map(({ id, name }) => ({ id, name })), picks);
  const departments = departmentMentions(text, routable);
  if (!bots.length && !departments.length) return { defaultResponder, responders: undefined, unavailable: [] };
  const named = bots.filter((bot) => !ambiguous.some((sameName) => sameName.includes(bot)));
  const availableIds = new Set(routable.map(({ id }) => id));
  const responders = [...new Set([...named.flatMap(({ id }) => routable.filter((member) => member.id === id)), ...departments])];
  const unavailable = named.filter(({ id }) => !availableIds.has(id) && !members.some((member) => member.id === id && member.hidden));
  return { defaultResponder, responders, unavailable };
}
/** In a room thread on Auto, the bot the person last named on its own keeps the thread: a follow-up that names no one
 * goes back to it, not to whichever bot spoke last (a teammate it handed work to, say). Naming another bot moves it. */
export function lastAddressedBot<Member extends { id: string }>(
  history: readonly { role?: string; kind?: string; text?: string; widgetPress?: unknown }[],
  routableMembers: readonly Member[],
  named: (text: string) => readonly { id: string }[],
): Member | undefined {
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index]!;
    // A widget answer's text is a form value, not someone the person named.
    if (message.role !== "user" || message.kind !== "text" || !message.text || message.widgetPress) continue;
    const bots = named(message.text);
    if (bots.length === 1) return routableMembers.find((member) => member.id === bots[0]!.id);
    if (bots.length > 1) return undefined;
  }
  return undefined;
}

export function roomWidgetAuthor<Member extends { id: string }>(members: readonly Member[], widgetBotId?: string, authorId?: string): Member | undefined {
  if (!widgetBotId) return undefined;
  const author = members.find(member => member.id === widgetBotId);
  if (!author || author.id !== authorId) throw Object.assign(new Error("the card author is unavailable"), { status: 409 });
  return author;
}
