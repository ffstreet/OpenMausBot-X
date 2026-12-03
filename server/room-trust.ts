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

/** A PATCH touching these room fields moves the folder or its confirmed configuration — admin-only, like resetAudience. */
export function roomFolderFieldsTouched(body: { cwd?: unknown; projectTrust?: unknown }): boolean {
  return body.cwd !== undefined || body.projectTrust !== undefined;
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
