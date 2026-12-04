import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import type { AppConfig } from "./config.ts";
import type { BotRecord, Store } from "./store.ts";
import type { ImportedSkillInput } from "./imported-skills.ts";

// config.ts resolves DATA_DIR at import time, so point this suite at a scratch dir before any module loads.
process.env.OMB_DATA_DIR = mkdtempSync(join(tmpdir(), "omb-room-trust-"));
const { roomFolderFieldsTouched, requireFolderAdmin, roomHarnessFiles, roomProjectSkillNames, roomSessionIsAdmin, roomTrustHash, roomTrustState } = await import("./room-trust.ts");
const { DATA_DIR } = await import("./config.ts");
const { installSkill, setSkillEnabled } = await import("./skills.ts");
const { IMPORTED_SKILLS_DIR, storeImportedSkills } = await import("./imported-skills.ts");
const { createSkillsLibraryHost } = await import("./host/skills-library.ts");

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "omb-room-trust-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const mcp = (text: string) => writeFileSync(join(dir, ".mcp.json"), text);

describe("room trust", () => {
  it("a folder with no harness files is clean, whatever skills it ships", () => {
    expect(roomHarnessFiles(dir)).toEqual([]);
    expect(roomTrustState(dir, undefined).state).toBe("clean");
    mkdirSync(join(dir, ".agents", "skills", "cut"), { recursive: true });
    expect(roomTrustState(dir, undefined).state).toBe("clean");
    expect(roomProjectSkillNames(dir)).toEqual(["cut"]);
  });

  it("harness files need a confirmation, and the record's hash must match the folder's set", () => {
    mcp("{}\n");
    expect(roomHarnessFiles(dir)).toEqual([".mcp.json"]);
    expect(roomTrustState(dir, undefined).state).toBe("unconfirmed");
    const hash = roomTrustHash(dir);
    expect(roomTrustState(dir, { hash, at: 1 }).state).toBe("trusted");
    expect(roomTrustState(dir, { hash: "stale", at: 1 }).state).toBe("changed");
  });

  it("a commit that touches neither skills nor configuration keeps its confirmation", () => {
    mcp("{}\n");
    writeFileSync(join(dir, "README.md"), "one");
    const before = roomTrustHash(dir);
    writeFileSync(join(dir, "README.md"), "two");
    writeFileSync(join(dir, "src.ts"), "export {}\n");
    expect(roomTrustHash(dir)).toBe(before);
  });

  it("a new skill folder or an edited harness file invalidates the confirmation", () => {
    mcp("{}\n");
    const confirmed = roomTrustHash(dir);
    mkdirSync(join(dir, ".claude", "skills", "trim"), { recursive: true });
    expect(roomTrustHash(dir)).not.toBe(confirmed);
    const afterSkill = roomTrustHash(dir);
    writeFileSync(join(dir, ".mcp.json"), '{"mcpServers":{"fs":{"command":"npx"}}}\n');
    expect(roomTrustHash(dir)).not.toBe(afterSkill);
    expect(roomTrustState(dir, { hash: confirmed, at: 1 }).state).toBe("changed");
  });
});
const skillMd = (name: string, body: string) => `---\nname: ${name}\ndescription: Works with ${name}.\n---\n\n${body}\n`;
const shaOf = (text: string) => createHash("sha256").update(text).digest("hex");
const seedImported = (name: string, body: string): ImportedSkillInput => {
  const root = join(DATA_DIR, "scratch-home", ".claude", "skills");
  return {
    name, skillMd: skillMd(name, body), files: [],
    entry: { description: `Works with ${name}.`, source: "claudeCode", root, origin: join(root, name), label: `~/.claude/skills/${name}`, sha256: shaOf(skillMd(name, body)), warnings: [] },
  };
};
const roomRecord = (id: string) => ({ id, name: "B", modelSelection: { instanceId: "claude" } }) as unknown as BotRecord;

describe("room skill priority (folder > private > global)", () => {
  let room: string;
  beforeEach(() => {
    room = mkdtempSync(join(tmpdir(), "omb-room-priority-"));
    mkdirSync(join(room, ".agents", "skills", "deploy"), { recursive: true });
    writeFileSync(join(room, ".agents", "skills", "deploy", "SKILL.md"), skillMd("deploy", "ROOM COPY"));
  });
  afterEach(() => {
    rmSync(room, { recursive: true, force: true });
    rmSync(IMPORTED_SKILLS_DIR, { recursive: true, force: true });
  });

  it("reads the room folder's copy first, the bot's own next, this computer's last", () => {
    const bot = `bot-${Math.random().toString(36).slice(2, 10)}`;
    installSkill(bot, "deploy", [{ path: "SKILL.md", content: skillMd("deploy", "PRIVATE COPY") }]);
    setSkillEnabled(bot, "deploy", true);
    storeImportedSkills([seedImported("deploy", "GLOBAL COPY")]);
    const host = createSkillsLibraryHost({
      store: { bot: () => undefined, messagesFor: () => [], taskByThread: () => undefined } as unknown as Store,
      cfg: {} as AppConfig,
      appendSkillRequestCard: () => ({ requestId: "", summary: "" }),
      instanceOf: (instanceId) => ({ instanceId, driverKind: "claudeAgent" }),
    });
    const record = roomRecord(bot);
    expect(host.readBotSkillFile(record, "deploy")).toContain("PRIVATE COPY");
    expect(host.readBotSkillFile(record, "deploy", room)).toContain("ROOM COPY");
    const engine = { instanceId: "codex", driverKind: "codex" };
    expect(host.expandSkillCommand(record, "t1", "/deploy", engine, [], true, false, room))
      .toContain(JSON.stringify(join(room, ".agents", "skills", "deploy", "SKILL.md")));
    expect(host.expandSkillCommand(record, "t1", "/deploy", engine, [], true))
      .toContain(JSON.stringify(join(DATA_DIR, "workspaces", bot, "skills", "deploy", "SKILL.md")));
    const index = host.skillsIndex(record, "t1", engine, room, room);
    expect(index).toContain(JSON.stringify(join(room, ".agents", "skills", "deploy", "SKILL.md")));
    expect(index).not.toContain(JSON.stringify(join(DATA_DIR, "workspaces", bot, "skills", "deploy", "SKILL.md")));
    writeFileSync(join(room, ".agents", "skills", "deploy", "SKILL.md"), skillMd("deploy", "MODEL ONLY").replace("\n---\n", "\nuser-invocable: false\n---\n"));
    expect(host.expandSkillCommand(record, "t1", "/deploy", engine, [], true, false, room)).toBe("/deploy");
  });

  it("without the room folder the private chat order holds: private over this computer's copy", () => {
    const bot = `bot-${Math.random().toString(36).slice(2, 10)}`;
    installSkill(bot, "deploy", [{ path: "SKILL.md", content: skillMd("deploy", "PRIVATE COPY") }]);
    setSkillEnabled(bot, "deploy", true);
    storeImportedSkills([seedImported("deploy", "GLOBAL COPY"), seedImported("pdf", "PDF GLOBAL")]);
    const host = createSkillsLibraryHost({
      store: { bot: () => undefined, messagesFor: () => [], taskByThread: () => undefined } as unknown as Store,
      cfg: {} as AppConfig,
      appendSkillRequestCard: () => ({ requestId: "", summary: "" }),
      instanceOf: (instanceId) => ({ instanceId, driverKind: "claudeAgent" }),
    });
    const record = roomRecord(bot);
    expect(host.readBotSkillFile(record, "deploy")).toContain("PRIVATE COPY");
    expect(host.readBotSkillFile(record, "pdf")).toContain("PDF GLOBAL");
    const listed = host.roomMemberSkills(record, null);
    expect(listed.find((skill) => skill.name === "deploy")?.origin).toBe("private");
    expect(listed.find((skill) => skill.name === "pdf")?.origin).toBe("imported");
  });

  it("the room folder wins the listing, and shadows a same-name import once it ships the name", () => {
    const bot = `bot-${Math.random().toString(36).slice(2, 10)}`;
    storeImportedSkills([seedImported("deploy", "GLOBAL COPY"), seedImported("pdf", "PDF GLOBAL")]);
    const host = createSkillsLibraryHost({
      store: { bot: () => undefined, messagesFor: () => [], taskByThread: () => undefined } as unknown as Store,
      cfg: {} as AppConfig,
      appendSkillRequestCard: () => ({ requestId: "", summary: "" }),
      instanceOf: (instanceId) => ({ instanceId, driverKind: "claudeAgent" }),
    });
    const record = roomRecord(bot);
    const inRoom = host.roomMemberSkills(record, room);
    expect(inRoom.find((skill) => skill.name === "deploy")?.origin).toBe("room");
    expect(inRoom.find((skill) => skill.name === "pdf")?.origin).toBe("imported");
    const index = host.skillsIndex(record, "t1", { instanceId: "claude", driverKind: "claudeAgent" }, undefined, room);
    const importedSection = index.split("Skills from this computer:")[1]?.split("Skills in this project:")[0] ?? "";
    expect(importedSection).not.toContain("deploy");
    expect(index).toContain("deploy");
    expect(index).toContain("pdf");
  });
});

describe("room folder patch gates", () => {
  it("flags only the folder and trust fields as admin-only", () => {
    expect(roomFolderFieldsTouched({})).toBe(false);
    expect(roomFolderFieldsTouched({ name: "x" } as { cwd?: unknown })).toBe(false);
    expect(roomFolderFieldsTouched({ cwd: "/tmp/x" })).toBe(true);
    expect(roomFolderFieldsTouched({ projectTrust: { confirmed: true } })).toBe(true);
  });

  it("a body that is not an object touches nothing: updateChannel is the one that refuses it, with 400", () => {
    expect(roomFolderFieldsTouched(null)).toBe(false);
    expect(roomFolderFieldsTouched(undefined)).toBe(false);
    expect(roomFolderFieldsTouched([])).toBe(false);
    expect(roomFolderFieldsTouched("null")).toBe(false);
  });

  it("rejects a non-admin with 403 and lets an admin through", () => {
    let thrown: unknown;
    try { requireFolderAdmin(false); } catch (error) { thrown = error; }
    expect((thrown as { status?: number })?.status).toBe(403);
    expect(requireFolderAdmin(true)).toBeUndefined();
  });

  it("a loopback call or an admin-scoped session counts as the room's admin", () => {
    expect(roomSessionIsAdmin({ kind: "loopback" })).toBe(true);
    expect(roomSessionIsAdmin({ kind: "session", scopes: ["admin"] })).toBe(true);
    expect(roomSessionIsAdmin({ kind: "session", scopes: ["chat"] })).toBe(false);
    expect(roomSessionIsAdmin({ kind: "session" })).toBe(false);
  });
});

