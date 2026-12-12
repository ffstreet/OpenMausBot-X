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

/** The skills every list has, in the first list's order: a room offers only the skills all its bots share. */
export function sharedSlashSkills(lists: readonly (readonly SlashSkill[])[]): SlashSkill[] {
  const [first = [], ...rest] = lists;
  return first.filter((skill) => rest.every((list) => list.some((other) => other.name === skill.name)));
}

export function useSlashSkills(botIds: readonly string[], threadId: string, active: boolean): SlashSkill[] {
  const key = botIds.join(",");
  const [skills, setSkills] = useState<{ key: string; list: SlashSkill[] } | null>(null);
  useEffect(() => {
    if (!key || !active) return;
    let cancelled = false;
    Promise.all(key.split(",").map((botId) =>
      api(`/api/bots/${botId}/skills?threadId=${encodeURIComponent(threadId)}`)
        .then((body) => enabledSlashSkills(body as SkillsResponse))
        .catch(() => [])))
      .then((lists) => { if (!cancelled) setSkills({ key, list: sharedSlashSkills(lists) }); });
    return () => {
      cancelled = true;
      setSkills(null);
    };
  }, [key, threadId, active]);
  return active && skills && skills.key === key ? skills.list : [];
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
