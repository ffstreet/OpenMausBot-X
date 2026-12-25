// Remote room working folders. A folder written as `host:/abs/path` is mounted over sshfs into OpenMausBot's
// own data dir and the engines are handed that mount, so every existing fs read and process cwd keeps working
// unchanged. The host must already have an alias entry in the host's ssh config, and its key must reach that
// node without prompting; the mounts survive restarts through an index beside them and are brought back on
// startup, or on the next turn that needs the folder.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { DATA_DIR } from "./config.ts";
import { validateBotCwd, type CwdValidation } from "./bot-cwd.ts";

/** `host:/abs/path`: the host part is two characters or more, so a Windows drive like `C:/…` stays local. */
const REMOTE_CWD_PATTERN = /^([A-Za-z0-9][A-Za-z0-9_.-]{1,63}):\/(.+)$/;

const SSHFS_OPTIONS = "reconnect,ServerAliveInterval=15,ServerAliveCountMax=4,attr_timeout=300";

export interface RemoteCwdParts {
  host: string;
  remotePath: string;
  /** The folder as the person wrote it: `host:/abs/path`. */
  spec: string;
}

interface RemoteMountRecord {
  spec: string;
  host: string;
  remotePath: string;
  addedAt: number;
}

type RemoteMountIndex = Record<string, RemoteMountRecord>;

/** `dh-mbp-1:/Users/me/proj` → its parts; anything else (local paths, drives, `host:~/x`) stays null. */
export function parseRemoteCwd(input: unknown): RemoteCwdParts | null {
  if (typeof input !== "string") return null;
  const match = REMOTE_CWD_PATTERN.exec(input.trim());
  if (!match) return null;
  const [, host, rest] = match;
  if (rest.includes("\0") || rest.includes("\n") || rest.includes("\r")) return null;
  return { host, remotePath: `/${rest}`, spec: `${host}:/${rest}` };
}

/** Looks like a remote folder but its path is not absolute: `host:~/x`, `host:rel`. A Windows drive does not match. */
export function looksLikeRemoteCwdWithRelativePath(input: unknown): boolean {
  return typeof input === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{1,63}:(?!\/)/.test(input.trim());
}

/** Quote a value for the remote shell ssh always runs: close the quote, add one literal, reopen. */
export function shellSingleQuoted(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** Where a spec's folder is mounted: stable per host and remote path, so remounts reuse the same place. */
export function remoteMountDir(parts: Pick<RemoteCwdParts, "host" | "remotePath">, dataDir: string = DATA_DIR): string {
  const hash = createHash("sha256").update(`${parts.host}:${parts.remotePath}`).digest("hex").slice(0, 12);
  return join(remoteMountsDir(dataDir), parts.host, hash);
}

export function remoteMountsDir(dataDir: string = DATA_DIR): string {
  return join(dataDir, "remote-mounts");
}

function remoteIndexPath(dataDir: string): string {
  return join(remoteMountsDir(dataDir), "index.json");
}

function readIndex(dataDir: string): RemoteMountIndex {
  try {
    return JSON.parse(readFileSync(remoteIndexPath(dataDir), "utf8")) as RemoteMountIndex;
  } catch {
    return {};
  }
}

function writeIndex(index: RemoteMountIndex, dataDir: string): void {
  mkdirSync(remoteMountsDir(dataDir), { recursive: true });
  writeFileSync(remoteIndexPath(dataDir), JSON.stringify(index, null, 2));
}

function runSsh(args: string[], timeoutMs: number): { ok: boolean; firstErrorLine?: string } {
  try {
    execFileSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", ...args], {
      timeout: timeoutMs,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, firstErrorLine: message.split("\n")[0]?.slice(0, 200) };
  }
}

function commandAvailable(name: string): boolean {
  try {
    execFileSync("which", [name], { stdio: "ignore", timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

/** The host's ssh config resolves this alias, and its key reaches the folder's node non-interactively. */
function hostFolderReachable(host: string, remotePath: string): { ok: true } | { ok: false; error: string } {
  let config: string;
  try {
    config = execFileSync("ssh", ["-G", host], { timeout: 5_000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return { ok: false, error: `ssh could not read a config for the host "${host}" — add it to the OpenMausBot host's ssh config first` };
  }
  const resolved = /^hostname\s+(\S+)/m.exec(config)?.[1];
  if (!resolved || resolved === host) {
    return { ok: false, error: `the host's ssh config has no entry for "${host}" — add one (Host ${host} + HostName …) before using it as a remote folder` };
  }
  const probe = `test -d ${shellSingleQuoted(remotePath)} && test -x ${shellSingleQuoted(remotePath)}`;
  if (!runSsh([host, probe], 10_000).ok) {
    return { ok: false, error: `the folder is not reachable over ssh as "${host}:${remotePath}" — check that it exists on ${host} and the host's key is accepted there` };
  }
  return { ok: true };
}

/** A mount is live when the kernel reports a different device than its parent — an empty leftover dir is not a mount. */
function isMountpoint(mount: string): boolean {
  try {
    return statSync(mount).dev !== statSync(join(mount, "..")).dev;
  } catch {
    return false;
  }
}

function unmount(mount: string): void {
  for (const [command, args] of [
    ["fusermount3", ["-uz", mount]],
    ["fusermount", ["-uz", mount]],
    ["umount", ["-l", mount]],
    ["umount", [mount]],
  ] as const) {
    try {
      execFileSync(command, [...args], { timeout: 10_000, stdio: "ignore" });
      return;
    } catch {
      // Try the next way a platform knows how to let a mount go.
    }
  }
}

export type RemoteCwdResult = { ok: true; mount: string; spec: string } | { ok: false; error: string };

/** Mount `host:/abs/path` into the data dir (or confirm its mount is already live) and record it in the index. */
export function ensureRemoteCwd(parts: RemoteCwdParts, opts: { probe?: boolean; dataDir?: string } = {}): RemoteCwdResult {
  const dataDir = opts.dataDir ?? DATA_DIR;
  const mount = remoteMountDir(parts, dataDir);
  if (isMountpoint(mount)) {
    const index = readIndex(dataDir);
    if (!index[mount]) {
      index[mount] = { spec: parts.spec, host: parts.host, remotePath: parts.remotePath, addedAt: Date.now() };
      writeIndex(index, dataDir);
    }
    return { ok: true, mount, spec: parts.spec };
  }
  if (opts.probe !== false) {
    const reach = hostFolderReachable(parts.host, parts.remotePath);
    if (!reach.ok) return { ok: false, error: reach.error };
  }
  mkdirSync(mount, { recursive: true });
  const hash = remoteMountDir(parts, dataDir).split("/").pop() ?? "";
  try {
    execFileSync("sshfs", [`${parts.host}:${parts.remotePath}`, mount, "-o", SSHFS_OPTIONS, "-o", `fsname=omb-remote-${hash}`], {
      timeout: 30_000,
      stdio: ["ignore", "ignore", "pipe"],
    });
  } catch (error) {
    const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return { ok: false, error: `sshfs could not mount "${parts.spec}": ${message.slice(0, 200)}` };
  }
  if (!isMountpoint(mount)) return { ok: false, error: `sshfs reported success but "${parts.spec}" is not mounted` };
  const index = readIndex(dataDir);
  index[mount] = { spec: parts.spec, host: parts.host, remotePath: parts.remotePath, addedAt: Date.now() };
  writeIndex(index, dataDir);
  return { ok: true, mount, spec: parts.spec };
}

/** The `host:/path` a stored cwd was mounted from, for showing the folder the person actually wrote. */
export function remoteSpecFor(cwd: string | null | undefined, dataDir: string = DATA_DIR): string | undefined {
  if (!cwd) return undefined;
  return readIndex(dataDir)[cwd]?.spec;
}

/** Whether a stored cwd is one of ours, even while its mount is down (the index may still know it). */
export function isRemoteMountPath(cwd: string, dataDir: string = DATA_DIR): boolean {
  return cwd.startsWith(`${remoteMountsDir(dataDir)}/`);
}

/** Let a cleared room folder's mount go, when the folder being cleared was one of ours. */
export function releaseRemoteCwd(cwd: string | null | undefined, dataDir: string = DATA_DIR): void {
  if (!cwd || !isRemoteMountPath(cwd, dataDir)) return;
  if (isMountpoint(cwd)) unmount(cwd);
  const index = readIndex(dataDir);
  if (index[cwd]) {
    delete index[cwd];
    writeIndex(index, dataDir);
  }
}

/** Bring every mount the index knows back at startup; a miss is reported, never fatal. */
export function restoreRemoteMounts(log: (line: string) => void = (line) => console.log(line), dataDir: string = DATA_DIR): void {
  const index = readIndex(dataDir);
  for (const [mount, record] of Object.entries(index)) {
    if (isMountpoint(mount)) continue;
    const result = ensureRemoteCwd({ host: record.host, remotePath: record.remotePath, spec: record.spec }, { probe: false, dataDir });
    log(result.ok ? `remote folder ${record.spec} mounted at ${mount}` : `remote folder ${record.spec} could not be remounted at ${mount}: ${result.error}`);
  }
}

/** A room folder that may be remote: `host:/path` mounts it and hands back the mount, anything else validates
 * as a local folder exactly as before. */
export function validateRoomFolderCwd(value: unknown): CwdValidation {
  const parsed = parseRemoteCwd(value);
  if (!parsed) {
    if (looksLikeRemoteCwdWithRelativePath(value)) {
      return { ok: false, error: "remote folders need an absolute path — write them as host:/absolute/path" };
    }
    return validateBotCwd(value);
  }
  if (process.platform === "win32") return { ok: false, error: "remote working folders are not supported on a Windows host yet" };
  if (!commandAvailable("sshfs")) return { ok: false, error: "remote working folders need sshfs installed on the OpenMausBot host" };
  const mounted = ensureRemoteCwd(parsed);
  if (!mounted.ok) return { ok: false, error: mounted.error };
  return { ok: true, cwd: mounted.mount };
}
