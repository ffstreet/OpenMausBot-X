// A room's project folder carries configuration nobody wrote into OpenMausBot: harness files an engine reads
// by itself (.claude/settings.json, .mcp.json, .codex/config.toml) and skills the folder ships. Until an
// admin confirms the folder's project configuration, OpenMausBot loads none of the harness files itself and
// marks the turn so its engine does not either (drivers/claude.ts skips the folder's .mcp.json servers and
// runs it with hooks off). The confirmation holds for one set: the folder's skill names plus each harness
// file's contents — a commit that touches neither never asks again, and a new skill or an edited file does.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** The harness files a room folder may carry, as the engines read them. */
export const ROOM_HARNESS_FILES = [
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".mcp.json",
  ".codex/config.toml",
] as const;

const ROOM_SKILL_DIRS = [".agents/skills", "agents/skills", ".claude/skills"];
const FILE_MAX_BYTES = 1024 * 1024;

export interface RoomTrustRecord {
  /** The set hash (roomTrustHash) the folder's project configuration was confirmed under. */
  hash: string;
  at: number;
}

function fileText(file: string): string | null {
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > FILE_MAX_BYTES) return null;
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** The room folder's harness files, as present on disk, in a fixed order. */
export function roomHarnessFiles(roomDir: string): string[] {
  return ROOM_HARNESS_FILES.filter((name) => existsSync(join(roomDir, name)));
}

/** One line per harness file present: what setting the folder warns about, and what confirming loads. */
export function roomHarnessWarnings(roomDir: string): string[] {
  return roomHarnessFiles(roomDir).map((name) => `${name}: engines would load this file once the folder's project configuration is confirmed`);
}

/** The skill names the room folder ships, across the folders any agent reads. */
export function roomProjectSkillNames(roomDir: string): string[] {
  const names = new Set<string>();
  for (const dir of ROOM_SKILL_DIRS) {
    let entries: string[];
    try {
      entries = readdirSync(join(roomDir, dir));
    } catch {
      continue;
    }
    for (const name of entries) if (!name.startsWith(".")) names.add(name);
  }
  return [...names].sort();
}

/** What a confirmation binds to: the skill folder names plus each harness file's contents, so a commit that
 * touches neither keeps its confirmation, and a new skill or an edited file invalidates it. */
export function roomTrustHash(roomDir: string): string {
  const hash = createHash("sha256");
  for (const name of roomProjectSkillNames(roomDir)) hash.update(`skill ${name}\n`);
  for (const name of ROOM_HARNESS_FILES) {
    const text = fileText(join(roomDir, name));
    if (text !== null) hash.update(`file ${name}\0${text}\0`);
  }
  return hash.digest("hex");
}

/** A PATCH touching these room fields moves the folder or its confirmed configuration — admin-only, like resetAudience.
 * A body that is not an object (null, an array, a bare string) touches nothing: updateChannel is the one that refuses it, with 400. */
export function roomFolderFieldsTouched(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const patch = body as { cwd?: unknown; projectTrust?: unknown };
  return patch.cwd !== undefined || patch.projectTrust !== undefined;
}

/** Only an admin may move a room's folder or confirm its configuration (index.ts updateChannel). */
export function requireFolderAdmin(admin: boolean): void {
  if (!admin) throw Object.assign(new Error("changing a room's working folder or its project-configuration confirmation requires an admin"), { status: 403 });
}

/** A loopback call (the app itself) or a session carrying the admin scope counts as the room's admin. */
export function roomSessionIsAdmin(auth: { kind?: string; scopes?: readonly string[] }): boolean {
  return auth.kind === "loopback" || (auth.scopes?.includes("admin") ?? false);
}

export type RoomTrustState =
  | { state: "clean"; hash: string }
  | { state: "unconfirmed"; files: string[]; hash: string }
  | { state: "changed"; files: string[]; hash: string }
  | { state: "trusted"; hash: string };

/** The room folder's trust state against its record: nothing to gate, never confirmed, the set changed since,
 * or confirmed and unchanged. */
export function roomTrustState(roomDir: string, record: RoomTrustRecord | undefined): RoomTrustState {
  const hash = roomTrustHash(roomDir);
  const files = roomHarnessFiles(roomDir);
  if (!files.length) return { state: "clean", hash };
  if (!record) return { state: "unconfirmed", files, hash };
  if (record.hash !== hash) return { state: "changed", files, hash };
  return { state: "trusted", hash };
}

export function applyRoomFolderPatch(
  body: { cwd?: unknown; projectTrust?: unknown },
  patch: { cwd?: unknown; projectTrust?: unknown },
  existing: { dm?: unknown; pinnedCwd?: unknown; cwd?: unknown },
  admin: boolean,
  validateBotCwd: (value: unknown) => { ok: true; cwd: string | null } | { ok: false; error: string },
): void {
  if (roomFolderFieldsTouched(body)) requireFolderAdmin(admin);
  if (body.cwd !== undefined) {
    if (existing.dm) throw Object.assign(new Error("direct-message channels cannot have a working folder"), { status: 400 });
    if (existing.pinnedCwd !== undefined) {
      throw Object.assign(new Error("the room's working folder is fixed after its first turn"), { status: 409 });
    }
    const checked = validateBotCwd(body.cwd);
    if (!checked.ok) throw Object.assign(new Error(checked.error), { status: 400 });
    patch.cwd = checked.cwd ?? undefined;
    if (!checked.cwd) patch.projectTrust = undefined;
  }
  if (body.projectTrust !== undefined) {
    if (body.projectTrust === null) patch.projectTrust = undefined;
    else if (typeof body.projectTrust === "object" && (body.projectTrust as { confirmed?: unknown }).confirmed === true) {
      const dir = (patch.cwd as string | undefined) ?? (existing.cwd as string | undefined);
      if (!dir) throw Object.assign(new Error("set the room's working folder before confirming its project configuration"), { status: 400 });
      const hash = roomTrustHash(dir);
      const asked = (body.projectTrust as { hash?: unknown }).hash;
      if (typeof asked === "string" && asked !== hash) {
        throw Object.assign(new Error("the folder's project configuration changed; confirm the current set again"), { status: 409 });
      }
      patch.projectTrust = { hash, at: Date.now() };
    } else throw Object.assign(new Error("projectTrust must be { confirmed: true } or null"), { status: 400 });
  }
}

export function roomSkillTurnNotes(
  group: { cwd?: unknown; dm?: unknown; projectTrust?: RoomTrustRecord },
  turnCwd: unknown,
  worksInWorkspace: boolean,
  note: (dir: string | null) => string,
  text: string,
): { dir: string | null; untrusted: boolean; tail: string } {
  const dir = turnCwd && group.cwd && turnCwd === group.cwd ? (group.cwd as string) : null;
  const harness = dir ? roomTrustState(dir, group.projectTrust) : undefined;
  const untrusted = harness?.state === "unconfirmed" || harness?.state === "changed";
  const noteText = worksInWorkspace && (dir || !group.dm) ? note(dir) : "";
  const tail = noteText && noteText !== text ? `\n\n${noteText}` : "";
  return { dir, untrusted, tail };
}
