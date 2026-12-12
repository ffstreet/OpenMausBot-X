import { useMemo } from "react";
import { skillMentions } from "../../shared/skill-command";
import { roomRouteForComposer } from "@/lib/group-routing";
import { useRoomSlashSkills, useSlashSkills } from "@/lib/use-slash-skills";
import { isPlaceId } from "@/lib/place-chat";
import type { Bot, Group } from "@/state/store";

export function useComposerSkillLinks({ text, bot, group, members, threadId, menuOpen, picks }: {
  text: string;
  bot?: Bot;
  group?: Group;
  members?: Bot[];
  threadId: string;
  menuOpen: boolean;
  picks: { ids(text: string): string[] };
}) {
  const names = useMemo(() => skillMentions(text), [text]);
  const active = names.length > 0 || menuOpen;
  const botId = !group && !isPlaceId(bot?.id) ? bot?.id : undefined;
  const botSkills = useSlashSkills(botId ? [botId] : [], threadId, active);
  const roomSkills = useRoomSlashSkills(group?.id, threadId, active);
  const skills = group ? roomSkills : botSkills;
  const links = new Map<string, string>();
  const scope = group && !group.dm ? `groups/${group.id}` : botId ? `bots/${botId}` : null;
  if (scope && names.length) {
    const query = new URLSearchParams();
    if (threadId) query.set("threadId", threadId);
    if (group && members) {
      const moved = group.tasks?.find((task) => task.threadId === threadId)?.conversationMove;
      const routing = moved && !moved.followRoomRules ? { defaultResponder: { kind: "member" as const, botId: moved.botId } } : group;
      for (const member of roomRouteForComposer(text, members, routing, picks.ids(text)).responders) query.append("botId", member.id);
    }
    for (const { name, choice } of skills) {
      if (names.includes(name)) links.set(name, `/api/${scope}/skills/${encodeURIComponent(name)}/preview?${query}`);
      const reference = `${name}@${choice}`;
      if (choice && names.includes(reference)) {
        const selected = new URLSearchParams(query);
        selected.set("choice", choice);
        links.set(reference, `/api/${scope}/skills/${encodeURIComponent(name)}/preview?${selected}`);
      }
    }
  }
  return { skills, links };
}
