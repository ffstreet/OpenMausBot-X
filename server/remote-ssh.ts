import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type SshAccount = { username: string; port?: number; hostKey?: string };
export type RemoteSshPassword = SshAccount & { kind: "password"; password: string };
export type RemoteSshIdentity = RemoteSshPassword | (SshAccount & { kind: "key"; privateKey: string });

export function prepareRemoteSsh(sshHost: string, identity?: RemoteSshIdentity, sshConfigFile?: string) {
  const command = process.platform === "darwin" ? "/usr/bin/ssh" : "ssh";
  const args = [
    "-T", "-x", "-a", "-o", "ConnectTimeout=5", "-o", "StrictHostKeyChecking=yes", "-o", "UpdateHostKeys=no",
    "-o", "ClearAllForwardings=yes", "-o", "ControlMaster=no", "-o", "ControlPath=none",
  ];
  if (identity?.kind !== "password") args.push("-o", "BatchMode=yes");
  const env: Record<string, string> = {};
  if (!identity) {
    if (sshConfigFile) args.push("-F", sshConfigFile);
    return { command, args, env, dispose: () => {} };
  }

  const dir = mkdtempSync(join(tmpdir(), "omb-remote-ssh-"));
  const dispose = () => rmSync(dir, { recursive: true, force: true });
  try {
    const port = identity.port ?? 22;
    const config = join(dir, "config");
    writeFileSync(config, "", { mode: 0o600 });
    args.push("-F", config, "-l", identity.username, "-p", String(port),
      "-o", "IdentityAgent=none", "-o", "GlobalKnownHostsFile=none");

    const hostKeyFile = identity.hostKey ? join(dir, "known_hosts") : undefined;
    if (hostKeyFile) writeFileSync(hostKeyFile, `${port === 22 ? sshHost : `[${sshHost}]:${port}`} ${identity.hostKey}\n`, { mode: 0o600 });
    args.push("-o", `UserKnownHostsFile=${hostKeyFile ?? "~/.ssh/known_hosts"}`);

    if (identity.kind === "password") {
      const passwordFile = join(dir, "password");
      const askpass = join(dir, "askpass");
      // OpenSSH reads the password from askpass. Keep it out of both argv and the environment.
      writeFileSync(passwordFile, `${identity.password}\n`, { mode: 0o600 });
      writeFileSync(askpass, '#!/bin/sh\nexec /bin/cat "$OMB_REMOTE_SSH_PASSWORD_FILE"\n', { mode: 0o700 });
      Object.assign(env, {
        SSH_ASKPASS: askpass, SSH_ASKPASS_REQUIRE: "force", DISPLAY: ":0", OMB_REMOTE_SSH_PASSWORD_FILE: passwordFile,
      });
      args.push("-o", "PubkeyAuthentication=no", "-o", "PreferredAuthentications=password,keyboard-interactive");
    } else {
      const key = join(dir, "identity");
      writeFileSync(key, `${identity.privateKey}\n`, { mode: 0o600 });
      args.push("-i", key, "-o", "IdentitiesOnly=yes");
    }
    return { command, args, env, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
