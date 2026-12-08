import { useEffect, useState } from "react";
import { api } from "@/state/store";
import type { SlashSkill } from "./composer-commands";

interface SkillsResponse {
  skills?: Array<{ name?: unknown; description?: unknown; enabled?: unknown }>;
}

export function enabledSlashSkills(body: SkillsResponse | null | undefined): SlashSkill[] {
  return (body?.skills ?? []).flatMap((skill) =>
    skill.enabled === true && typeof skill.name === "string"
      ? [{ name: skill.name, description: typeof skill.description === "string" ? skill.description : "" }]
      : []);
}

export function useSlashSkills(botId: string | undefined, threadId: string, active: boolean): SlashSkill[] {
  const [skills, setSkills] = useState<{ botId: string; list: SlashSkill[] } | null>(null);
  useEffect(() => {
    if (!botId || !active) return;
    let cancelled = false;
    api(`/api/bots/${botId}/skills?threadId=${encodeURIComponent(threadId)}`)
      .then((body) => { if (!cancelled) setSkills({ botId, list: enabledSlashSkills(body as SkillsResponse) }); })
      .catch(() => { if (!cancelled) setSkills({ botId, list: [] }); });
    return () => {
      cancelled = true;
      setSkills(null);
    };
  }, [botId, threadId, active]);
  return active && skills && skills.botId === botId ? skills.list : [];
}

const NO_SKILLS: SlashSkill[] = [];

interface RoomSkillsResponse {
  skills?: Array<{ name?: unknown; description?: unknown; origin?: unknown; file?: unknown; choice?: unknown; unavailableReason?: unknown }>;
}

const ORIGIN_TAG: Record<string, string> = {
  room: "room folder",
  private: "bot's own",
  library: "library",
  imported: "this computer",
  native: "this computer",
};

export function roomSlashSkills(body: RoomSkillsResponse | null | undefined): SlashSkill[] {
  return (body?.skills ?? []).flatMap((skill) => {
    if (typeof skill.name !== "string") return [];
    const tag = typeof skill.unavailableReason === "string" && skill.unavailableReason
      ? `unavailable — ${skill.unavailableReason}`
      : typeof skill.origin === "string" ? ORIGIN_TAG[skill.origin] ?? "" : "";
    return [{
      name: skill.name,
      description: [typeof skill.description === "string" ? skill.description : "", tag].filter(Boolean).join(" — "),
      ...(typeof skill.file === "string" ? { path: skill.file } : {}),
      ...(typeof skill.choice === "string" ? { choice: skill.choice } : {}),
    }];
  });
}

export function useRoomSlashSkills(groupId: string | undefined, threadId: string, active: boolean): SlashSkill[] {
  const [skills, setSkills] = useState<{ groupId: string; threadId: string; list: SlashSkill[] } | null>(null);
  useEffect(() => {
    if (!groupId || !active) return;
    let cancelled = false;
    api(`/api/rooms/${groupId}/skills?choices=1&threadId=${encodeURIComponent(threadId)}`)
      .then((body) => { if (!cancelled) setSkills({ groupId, threadId, list: roomSlashSkills(body as RoomSkillsResponse) }); })
      .catch(() => { if (!cancelled) setSkills({ groupId, threadId, list: [] }); });
    return () => {
      cancelled = true;
      setSkills(null);
    };
  }, [groupId, threadId, active]);
  return active && skills && skills.groupId === groupId && skills.threadId === threadId ? skills.list : NO_SKILLS;
}
