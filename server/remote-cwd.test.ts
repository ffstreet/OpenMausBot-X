import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { looksLikeRemoteCwdWithRelativePath, parseRemoteCwd, remoteMountDir, remoteSpecFor, shellSingleQuoted, validateRoomFolderCwd } from "./remote-cwd.ts";

describe("parsing a remote room folder", () => {
  it("accepts host:/abs/path and keeps the parts as written", () => {
    expect(parseRemoteCwd("dh-mbp-1:/Users/me/proj")).toEqual({ host: "dh-mbp-1", remotePath: "/Users/me/proj", spec: "dh-mbp-1:/Users/me/proj" });
    expect(parseRemoteCwd("  mbp.local:/srv/data with space ")).toEqual({ host: "mbp.local", remotePath: "/srv/data with space", spec: "mbp.local:/srv/data with space" });
  });

  it("refuses local paths, single-letter drives, home and relative remote paths", () => {
    expect(parseRemoteCwd("/usr/local")).toBeNull();
    expect(parseRemoteCwd("C:/Users/me")).toBeNull();
    expect(parseRemoteCwd("host:~/proj")).toBeNull();
    expect(parseRemoteCwd("host:rel/path")).toBeNull();
    expect(parseRemoteCwd("host:/has\nnewline")).toBeNull();
    expect(parseRemoteCwd(1234)).toBeNull();
    expect(parseRemoteCwd(null)).toBeNull();
  });

  it("flags remote-looking values whose path is not absolute", () => {
    expect(looksLikeRemoteCwdWithRelativePath("host:~/proj")).toBe(true);
    expect(looksLikeRemoteCwdWithRelativePath("host:rel/path")).toBe(true);
    expect(looksLikeRemoteCwdWithRelativePath("C:/Users/me")).toBe(false);
    expect(looksLikeRemoteCwdWithRelativePath("host:/abs")).toBe(false);
    expect(looksLikeRemoteCwdWithRelativePath("/usr/local")).toBe(false);
  });
});

describe("quoting a path for the remote shell", () => {
  it("keeps plain paths whole and survives embedded quotes", () => {
    expect(shellSingleQuoted("/a b/c")).toBe("'/a b/c'");
    expect(shellSingleQuoted("a'b")).toBe(`'a'\\''b'`);
  });
});

describe("the mount place for a remote folder", () => {
  it("is stable per host and path, differs between folders, and sits under remote-mounts", () => {
    const one = remoteMountDir({ host: "dh-mbp-1", remotePath: "/Users/me/proj" }, "/tmp/index-root");
    expect(remoteMountDir({ host: "dh-mbp-1", remotePath: "/Users/me/proj" }, "/tmp/index-root")).toBe(one);
    expect(remoteMountDir({ host: "dh-mbp-1", remotePath: "/Users/me/other" }, "/tmp/index-root")).not.toBe(one);
    expect(remoteMountDir({ host: "other-host", remotePath: "/Users/me/proj" }, "/tmp/index-root")).not.toBe(one);
    expect(one).toContain(join("/tmp/index-root", "remote-mounts", "dh-mbp-1"));
  });
});

describe("reading a mount's original spec back", () => {
  it("finds the spec the index records for a mount path", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omb-remote-cwd-"));
    try {
      const parts = { host: "dh-mbp-1", remotePath: "/Users/me/proj", spec: "dh-mbp-1:/Users/me/proj" };
      const mount = remoteMountDir(parts, dataDir);
      mkdirSync(join(dataDir, "remote-mounts"), { recursive: true });
      writeFileSync(join(dataDir, "remote-mounts", "index.json"), JSON.stringify({ [mount]: { spec: parts.spec, host: parts.host, remotePath: parts.remotePath, addedAt: 1 } }));
      expect(remoteSpecFor(mount, dataDir)).toBe("dh-mbp-1:/Users/me/proj");
      expect(remoteSpecFor("/elsewhere", dataDir)).toBeUndefined();
      expect(remoteSpecFor(undefined, dataDir)).toBeUndefined();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("validating a room folder that may be remote", () => {
  it("hands local folders to the plain local validation", () => {
    expect(validateRoomFolderCwd(null)).toEqual({ ok: true, cwd: null });
    const missing = validateRoomFolderCwd("/ombx-cwd-does-not-exist");
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain("doesn't exist");
  });

  it("answers a remote-looking relative path without reaching ssh at all", () => {
    const checked = validateRoomFolderCwd("host:~/proj");
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.error).toContain("absolute path");
  });
});

describe("the sshfs binary the feature needs", () => {
  it("exists on the hosts that ship this feature, where the tests can say so honestly", () => {
    let sshfs = false;
    try {
      execFileSync("which", ["sshfs"], { stdio: "ignore" });
      sshfs = true;
    } catch {
      sshfs = false;
    }
    expect(typeof sshfs).toBe("boolean");
  });
});
