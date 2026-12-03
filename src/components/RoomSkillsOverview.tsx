// The room's skills at a glance: one panel fed by the same endpoint the `/` menu reads, so what it lists is
// what the room's engines really see. Each skill names where its winning copy comes from, which member bots
// can run it, and — when none can — why. The folder's harness files show their confirmation state at the top.
import { useEffect, useState } from "react";
import { api } from "@/state/store";

interface RoomSkillMember {
  name?: unknown;
  level?: unknown;
}

interface RoomSkillsBody {
  skills?: Array<{
    name?: unknown;
    description?: unknown;
    origin?: unknown;
    unavailableReason?: unknown;
    members?: RoomSkillMember[];
  }>;
  harness?: { files?: unknown; state?: unknown };
}

interface NamedSkill {
  name: string;
  description?: unknown;
  origin?: unknown;
  unavailableReason?: unknown;
  members?: RoomSkillMember[];
}

const ORIGINS: Array<{ id: string; label: string }> = [
  { id: "room", label: "room folder — wins same-name" },
  { id: "private", label: "bot's own" },
  { id: "library", label: "library (install-wide)" },
  { id: "imported", label: "this computer" },
  { id: "native", label: "engine's own folders" },
];

const LEVEL_MARK: Record<string, string> = { native: "native", file: "files", none: "none" };

export function RoomSkillsOverview({ groupId, threadId, onClose }: { groupId: string; threadId: string; onClose: () => void }) {
  const [body, setBody] = useState<RoomSkillsBody | null>(null);

  useEffect(() => {
    let cancelled = false;
    api(`/api/rooms/${groupId}/skills?threadId=${encodeURIComponent(threadId)}`)
      .then((data) => { if (!cancelled) setBody(data as RoomSkillsBody); })
      .catch(() => { if (!cancelled) setBody({}); });
    return () => { cancelled = true; };
  }, [groupId, threadId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const skills = (body?.skills ?? []).filter((skill): skill is NamedSkill => typeof skill?.name === "string");
  const harness = body?.harness;
  const harnessFiles = harness && Array.isArray(harness.files) ? (harness.files as unknown[]).filter((one): one is string => typeof one === "string") : [];

  return (
    <div className="pointer-events-auto mb-2 max-h-80 overflow-y-auto rounded-[18px] border border-black/10 bg-white p-3 text-[12px] shadow-lg dark:border-white/15 dark:bg-neutral-900">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="font-semibold">Skills in this room</div>
        <button type="button" className="rounded px-1.5 py-0.5 text-neutral-500 hover:bg-black/5 dark:hover:bg-white/10" onClick={onClose}>close (Esc)</button>
      </div>
      {harnessFiles.length > 0 && (
        <div className="mb-2 rounded-lg bg-amber-100 px-2 py-1.5 text-[11px] text-amber-900 dark:bg-amber-900/30 dark:text-amber-200">
          folder harness files: {harnessFiles.join(", ")} — {String(harness?.state ?? "unknown")}; an admin confirms with projectTrust
        </div>
      )}
      {skills.length === 0 && <div className="py-2 text-neutral-500">No skills are visible to this room's members yet.</div>}
      {ORIGINS.map(({ id, label }) => {
        const rows = skills.filter((skill) => skill.origin === id);
        if (rows.length === 0) return null;
        return (
          <div key={id} className="mb-2">
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-neutral-500">{label}</div>
            {rows.map((skill) => {
              const members = (skill.members ?? []).filter((one): one is RoomSkillMember & { name: string } => typeof one?.name === "string");
              return (
                <div key={skill.name} className="border-t border-black/5 py-1 first:border-t-0 dark:border-white/10">
                  <span className="font-medium">/{skill.name}</span>
                  {typeof skill.description === "string" && skill.description !== "" && (
                    <span className="text-neutral-600 dark:text-neutral-400"> — {skill.description}</span>
                  )}
                  {members.length > 0 && (
                    <span className="text-neutral-500">
                      {" "}· {members.map((one) => `${one.name} (${LEVEL_MARK[String(one.level)] ?? "none"})`).join(", ")}
                    </span>
                  )}
                  {typeof skill.unavailableReason === "string" && skill.unavailableReason !== "" && (
                    <div className="text-neutral-500">unavailable — {skill.unavailableReason}</div>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
