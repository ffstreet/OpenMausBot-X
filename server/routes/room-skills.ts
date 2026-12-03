// The `/` menu of a room: every member bot's skills against the room's folder, with the room folder winning
// same-name collisions (room folder > a bot's own > the library > this computer's > the engine's own
// folders). Availability resolves per bot × engine: claudeAgent and codex load their own folders natively; a
// driver with file tools can read any copy; a chat-only driver can use none of the file-backed ones. A
// person's own request: bots reach their skills through their own chat, over the internal routes.
import type { BotRecord, Store } from "../store.ts";
import type { SkillListing } from "../skills.ts";
import { supportsWorkspaceFiles } from "../workspace.ts";
import { roomHarnessFiles, roomTrustState } from "../room-trust.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface RoomSkillMember {
  botId: string;
  name: string;
  /** native: the bot's engine loads skill folders by itself; file: it reads files, so it can read any copy; none. */
  level: "native" | "file" | "none";
}

export interface RoomSkillEntry {
  name: string;
  description: string;
  origin: "room" | "private" | "library" | "imported" | "native";
  source?: string;
  /** A room-folder copy wins this name, so that copy is the one a skill command runs. */
  roomWins?: true;
  /** Every member's engine is a chat-only one: nothing in this room can run the skill. */
  unavailableReason?: string;
  members: RoomSkillMember[];
}

export interface RoomSkillsRouteDeps {
  store: Pick<Store, "group" | "bot">;
  roomMemberSkills(bot: BotRecord, roomDir: string | null, threadId?: string): Array<SkillListing & { origin?: string; modelOnly?: true }>;
  instanceOf(instanceId: string): { instanceId: string; driverKind: string } | undefined;
}

const LEVEL_RANK: Record<RoomSkillMember["level"], number> = { native: 0, file: 1, none: 2 };
const ORIGIN_RANK: Record<RoomSkillEntry["origin"], number> = { room: 0, private: 1, library: 2, imported: 3, native: 4 };

export function createRoomSkillsRoutes(deps: RoomSkillsRouteDeps): RouteHandler {
  const { store } = deps;
  return async ({ res, path, method, json }) => {
    const m = path.match(/^\/api\/rooms\/([\w-]+)\/skills$/);
    if (m && method === "GET") {
      const room = store.group(m[1]!);
      if (!room || room.dm) return json(res, 404, { error: "no such room" });
      const roomDir = room.cwd ?? null;
      const harness = roomDir
        ? { files: roomHarnessFiles(roomDir), state: roomTrustState(roomDir, room.projectTrust).state }
        : undefined;
      const entries = new Map<string, RoomSkillEntry>();
      for (const id of room.memberIds) {
        const bot = store.bot(id);
        if (!bot) continue;
        const driver = deps.instanceOf(bot.modelSelection.instanceId)?.driverKind;
        const level: RoomSkillMember["level"] = driver === "claudeAgent" || driver === "codex" ? "native"
          : driver && supportsWorkspaceFiles(driver) ? "file" : "none";
        for (const skill of deps.roomMemberSkills(bot, roomDir)) {
          if (skill.enabled !== true || skill.modelOnly === true) continue; // switched-off and model-only skills stay out of the menu
          const origin = (skill.origin ?? "library") as RoomSkillEntry["origin"];
          const member = { botId: bot.id, name: bot.name, level };
          const existing = entries.get(skill.name);
          if (!existing) {
            entries.set(skill.name, {
              name: skill.name,
              description: skill.description,
              origin,
              ...(skill.source ? { source: skill.source } : {}),
              ...(origin === "room" ? { roomWins: true as const } : {}),
              members: [member],
            });
            continue;
          }
          if (!existing.members.some((one) => one.botId === bot.id)) existing.members.push(member);
          if (ORIGIN_RANK[origin] < ORIGIN_RANK[existing.origin]) {
            existing.origin = origin;
            existing.description = skill.description;
            if (skill.source) existing.source = skill.source;
            if (origin === "room") existing.roomWins = true;
            else delete existing.roomWins;
          }
        }
      }
      const skills = [...entries.values()].map((entry) => {
        const best = Math.min(...entry.members.map((one) => LEVEL_RANK[one.level]));
        if (best === 2) entry.unavailableReason = "none of this room's engines can read files";
        return entry;
      }).sort((a, b) => a.name.localeCompare(b.name));
      return json(res, 200, { skills, ...(roomDir ? { roomDir } : {}), ...(harness ? { harness } : {}) });
    }
    return PASS;
  };
}
