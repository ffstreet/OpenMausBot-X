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
    return new Map(skills.map(({ name }) =>
      [name, `/api/groups/${groupId}/skills/${encodeURIComponent(name)}/preview?${query}`]));
  }, [groupId, skills, threadId]);
  return <RoomSkillContext.Provider value={links}>{children}</RoomSkillContext.Provider>;
}

export function useRoomSkillTextLinks() {
  const links = useContext(RoomSkillContext);
  if (!links.size) return undefined;
  return (text: string): InlineTextLink[] => skillMentionRanges(text).flatMap(({ name, start, end }) => {
    const href = links.get(name);
    return href ? [{ start: start - 1, end, node: <SkillReference name={name} href={href} className={LINK_CLASS}>/{name}</SkillReference> }] : [];
  });
}

export function RoomMarkdownSkill({ name, children }: { name: string; children: ReactNode }) {
  const href = useContext(RoomSkillContext).get(name);
  return href ? <SkillReference name={name} href={href} className={LINK_CLASS}>{children}</SkillReference> : children;
}
