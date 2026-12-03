import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { roomHarnessFiles, roomProjectSkillNames, roomTrustHash, roomTrustState } from "./room-trust.ts";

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
