import { createContext, useContext, useMemo, type ReactNode } from "react";
import { skillMentionRanges } from "../../shared/skill-command";
import { useRoomSlashSkills } from "@/lib/use-slash-skills";
import { LINK_CLASS } from "./ChatLinks";
import type { InlineTextLink } from "./MentionText";
import { SkillReference } from "./SkillReference";

const NO_SKILL_LINKS = new Map<string, string>();
const RoomSkillContext = createContext<ReadonlyMap<string, string>>(NO_SKILL_LINKS);

export function RoomSkillReferences({ groupId, threadId, children }: {
  groupId?: string; threadId: string; children: ReactNode;
}) {
  const skills = useRoomSlashSkills(groupId, threadId, Boolean(groupId));
  const links = useMemo(() => {
    if (!groupId) return NO_SKILL_LINKS;
    const query = new URLSearchParams({ threadId });
    const links = new Map<string, string>();
    for (const { name, choice } of skills) {
      const href = `/api/groups/${groupId}/skills/${encodeURIComponent(name)}/preview?${query}`;
      links.set(name, href);
      if (choice) links.set(`${name}@${choice}`, `${href}&choice=${encodeURIComponent(choice)}`);
    }
    return links;
  }, [groupId, skills, threadId]);
  return <RoomSkillContext.Provider value={links}>{children}</RoomSkillContext.Provider>;
}

export function useRoomSkillTextLinks() {
  const links = useContext(RoomSkillContext);
  if (!links.size) return undefined;
  return (text: string): InlineTextLink[] => skillMentionRanges(text).flatMap(({ name, reference, start, end }) => {
    const href = links.get(reference);
    return href ? [{ start: start - 1, end, node: <SkillReference name={name} href={href} className={LINK_CLASS}>/{name}</SkillReference> }] : [];
  });
}

export function RoomMarkdownSkill({ name, children }: { name: string; children: ReactNode }) {
  const href = useContext(RoomSkillContext).get(name);
  return href ? <SkillReference name={name.split("@", 1)[0]!} href={href} className={LINK_CLASS}>/{name.split("@", 1)[0]}</SkillReference> : children;
}
