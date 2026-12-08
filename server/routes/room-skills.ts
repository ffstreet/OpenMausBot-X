// The `/` menu of a room: every member bot's skills against the room's folder, with the room folder winning
// same-name collisions (room folder > a bot's own > the library > this computer's > the engine's own
// folders). Availability resolves per bot × engine: claudeAgent and codex load their own folders natively; a
// driver with file tools can read any copy; a chat-only driver can use none of the file-backed ones. A
// person's own request: bots reach their skills through their own chat, over the internal routes.
import type { VisibleSet } from "../bot-visibility.ts";
import type { RequestAuth } from "../request-auth.ts";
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
  store: Pick<Store, "group" | "bot" | "groupTaskByThread">;
  visibleFor(auth: RequestAuth): VisibleSet;
  privateFolder(threadId: string): boolean;
  roomMemberSkills(bot: BotRecord, roomDir: string | null, threadId?: string): Array<SkillListing & { origin?: string; modelOnly?: true }>;
  roomSkillChoices(bot: BotRecord, threadId: string, roomDir: string | null, instance?: { instanceId: string; driverKind: string }): Array<Pick<RoomSkillEntry, "name" | "description" | "origin"> & { file: string; choice: string }>;
  instanceOf(instanceId: string): { instanceId: string; driverKind: string } | undefined;
}

const LEVEL_RANK: Record<RoomSkillMember["level"], number> = { native: 0, file: 1, none: 2 };
const ORIGIN_RANK: Record<RoomSkillEntry["origin"], number> = { room: 0, private: 1, library: 2, imported: 3, native: 4 };

export function createRoomSkillsRoutes(deps: RoomSkillsRouteDeps): RouteHandler {
  const { store } = deps;
  return async ({ auth, res, path, method, json, url }) => {
    const m = path.match(/^\/api\/rooms\/([\w-]+)\/skills$/);
    if (m && method === "GET") {
      const room = store.group(m[1]!);
      const visible = deps.visibleFor(auth);
      if (!room || room.dm || !visible.group(room.id)) return json(res, 404, { error: "no such room" });
      const roomDir = room.cwd ?? null;
      if (url.searchParams.get("choices") === "1") {
        const asked = url.searchParams.get("threadId");
        const threadId = asked || room.threadId;
        const topic = asked ? store.groupTaskByThread(room.id, asked) : undefined;
        if ((asked && !topic) || visible.hides(threadId)) return json(res, 404, { error: "no such room topic" });
        const cwd = topic?.nextCwd ?? (topic?.pinnedCwd === undefined ? roomDir : topic.pinnedCwd);
        const project = cwd === roomDir && !deps.privateFolder(threadId) ? roomDir : null;
        const choices = new Map<string, { name: string; description: string; origin: RoomSkillEntry["origin"]; file: string; choice: string; unavailableReason?: string }>();
        for (const id of room.memberIds) {
          const bot = visible.bot(id) ? store.bot(id) : undefined;
          if (!bot) continue;
          const instance = deps.instanceOf(topic?.modelSelection?.instanceId ?? bot.modelSelection.instanceId);
          const usable = instance && supportsWorkspaceFiles(instance.driverKind);
          for (const { name, description, origin, file, choice } of deps.roomSkillChoices(bot, threadId, project, instance)) {
            const key = `${name}@${choice}`;
            if (!choices.has(key) || usable) choices.set(key, { name, description, origin, file, choice, ...(!usable ? { unavailableReason: "none of this room's engines can read files" } : {}) });
          }
        }
        const skills = [...choices.values()]
          .sort((a, b) => a.name.localeCompare(b.name) || ORIGIN_RANK[a.origin] - ORIGIN_RANK[b.origin] || a.file.localeCompare(b.file));
        return json(res, 200, { skills });
      }
      const harness = roomDir
        ? { files: roomHarnessFiles(roomDir), state: roomTrustState(roomDir, room.projectTrust).state }
        : undefined;
      const entries = new Map<string, RoomSkillEntry>();
      for (const id of room.memberIds) {
        const bot = visible.bot(id) ? store.bot(id) : undefined;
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

export function createComposerSkillRoutes(deps: {
  store: Pick<Store, "group" | "bot" | "groupTaskByThread" | "taskByThread">;
  visibleFor(auth: RequestAuth): VisibleSet;
  readSkill(bot: BotRecord, threadId: string, name: string, roomDir?: string | null, instanceId?: string, privateOnly?: boolean, choice?: string): { file: string; text: string } | null;
  directInstance(botId: string, threadId: string): string | undefined;
  privateFolder(threadId: string): boolean;
}): RouteHandler {
  const { store } = deps;
  return async ({ auth, json, method, path, res, url }) => {
    const match = /^\/api\/(bots|groups)\/([\w-]+)\/skills\/([a-z0-9-]+)\/preview$/.exec(path);
    if (method !== "GET" || !match) return PASS;
    const scope = match[1], id = match[2]!, name = match[3]!;
    const visible = deps.visibleFor(auth);
    const asked = url.searchParams.get("threadId");
    const missing = () => json(res, 404, { error: "no such skill" });
    if (scope === "bots") {
      const bot = visible.bot(id) ? store.bot(id) : undefined;
      if (!bot || (asked && !store.taskByThread(id, asked))) return missing();
      const threadId = asked ?? bot.threadId;
      if (visible.hides(threadId)) return missing();
      const skill = deps.readSkill(bot, threadId, name, undefined, deps.directInstance(id, threadId), deps.privateFolder(threadId));
      return skill ? json(res, 200, { copies: [{ text: skill.text }] }) : missing();
    }

    const room = visible.group(id) ? store.group(id) : undefined;
    if (!room || room.dm) return missing();
    const topic = asked ? store.groupTaskByThread(id, asked) : undefined;
    const threadId = asked ?? room.threadId;
    if ((asked && !topic) || visible.hides(threadId)) return missing();
    const pathsOnly = url.searchParams.get("paths") === "1";
    const choice = url.searchParams.get("choice") ?? undefined;
    if (choice !== undefined && !/^[a-f0-9]{16}$/.test(choice)) return missing();
    const cwd = topic?.nextCwd ?? (topic?.pinnedCwd === undefined ? room.cwd : topic.pinnedCwd);
    const roomDir = cwd === room.cwd && !deps.privateFolder(threadId) ? cwd : null;
    const selectedBots = new Set(url.searchParams.getAll("botId"));
    const copies = new Map<string, { path: string; text?: string; bots: string[] }>();
    for (const botId of room.memberIds) {
      if (!visible.bot(botId) || (selectedBots.size && !selectedBots.has(botId))) continue;
      const bot = store.bot(botId);
      if (!bot) continue;
      const skill = deps.readSkill(bot, threadId, name, roomDir, topic?.modelSelection?.instanceId, true, choice);
      if (!skill) continue;
      const copy = copies.get(skill.file) ?? { path: skill.file, ...(pathsOnly ? {} : { text: skill.text }), bots: [] };
      copy.bots.push(bot.name);
      copies.set(skill.file, copy);
    }
    return copies.size ? json(res, 200, { copies: [...copies.values()] }) : missing();
  };
}
