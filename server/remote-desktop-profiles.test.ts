import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decryptBrowserState, encryptBrowserState } from "./browser-sites.ts";
import { createRemoteDesktopProfiles } from "./remote-desktop-profiles.ts";
import { excludedWorkspaceAuthPath } from "./workspace-backup-policy.ts";

it("preserves ordinary profiles and standalone tunnels across a rollback and old-version edits", () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-remote-profile-rollback-"));
  try {
    const profiles = createRemoteDesktopProfiles(dir);
    const vnc = { kind: "vnc", name: "Older VNC", host: "127.0.0.1", port: 5900, password: "fixture-direct" } as const;
    const ssh = { kind: "cua", name: "Older Mac", host: "mac.example.test", auth: "password",
      username: "mac-user", password: "fixture-ssh" } as const;
    const tunnel = { kind: "vnc-ssh", name: "New tunnel", host: "mac.example.test",
      username: "mac-user", password: "fixture-tunnel", autoUnlock: true } as const;
    const save = (input: Parameters<typeof profiles.save>[0], id?: string) => {
      const result = profiles.save(input, id);
      if (!result.ok) throw new Error(result.error);
      return result.profile.id;
    };
    const vncId = save(vnc);
    const sshId = save(ssh);
    save({ ...ssh, autoUnlock: true }, sshId);
    const independent = save(tunnel);
    save(tunnel, vncId);
    expect(profiles.get(sshId)).toMatchObject({ autoUnlock: true });
    expect(profiles.get(vncId)).toMatchObject({ kind: "vnc-ssh" });
    expect(JSON.stringify(profiles.list())).not.toContain("fixture-");

    const legacyPath = join(dir, "remote-desktops.json.enc");
    const key = readFileSync(join(dir, "remote-desktops-key"), "utf8");
    const legacy = JSON.parse(decryptBrowserState(readFileSync(legacyPath), key));
    expect(legacy).toEqual({ version: 1, profiles: [{ ...vnc, id: vncId }, { ...ssh, id: sshId }] });
    legacy.profiles[0].name = "Renamed in the older app";
    writeFileSync(legacyPath, encryptBrowserState(JSON.stringify(legacy), key), { mode: 0o600 });

    const upgradedAgain = createRemoteDesktopProfiles(dir);
    expect(upgradedAgain.get(independent)).toMatchObject({ autoUnlock: true, kind: "vnc-ssh" });
    expect(upgradedAgain.get(vncId)).toMatchObject({ name: "Renamed in the older app", kind: "vnc" });
    expect(upgradedAgain.get(sshId)).toMatchObject({ autoUnlock: true, kind: "cua" });
    legacy.profiles[1].username = "different-user";
    writeFileSync(legacyPath, encryptBrowserState(JSON.stringify(legacy), key), { mode: 0o600 });
    expect(upgradedAgain.get(sshId)).not.toHaveProperty("autoUnlock");
    expect(excludedWorkspaceAuthPath("remote-desktop-ssh.json.enc")).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("stores the Windows tunnel's two passwords privately and keeps them scoped to its address", () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-windows-vnc-profile-"));
  try {
    const profiles = createRemoteDesktopProfiles(dir);
    const input = {
      kind: "windows-vnc-ssh", name: "Windows", host: "windows.example.test", username: "owner",
      password: "ssh-secret", vncPassword: "desktop1", vncPort: 5901, installVnc: true,
    } as const;
    const result = profiles.save(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const id = result.profile.id;
    const reopened = createRemoteDesktopProfiles(dir);
    expect(reopened.get(id)).toMatchObject({ password: "ssh-secret", vncPassword: "desktop1" });
    expect(reopened.get(id)).not.toHaveProperty("installVnc");
    expect(JSON.stringify(reopened.list())).not.toMatch(/ssh-secret|desktop1|installVnc/);
    expect(reopened.save({ ...input, name: "Renamed", password: undefined, vncPassword: undefined }, id).ok).toBe(true);
    expect(reopened.save({ ...input, host: "other.example.test", password: undefined, vncPassword: undefined }, id).ok).toBe(false);
    expect(reopened.save({ ...input, vncPort: 5902, vncPassword: undefined }, id).ok).toBe(false);
    expect(excludedWorkspaceAuthPath("remote-desktop-windows.json.enc")).toBe(true);
    expect(reopened.remove(id)).toBe(true);
    expect(reopened.list()).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
