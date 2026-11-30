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
