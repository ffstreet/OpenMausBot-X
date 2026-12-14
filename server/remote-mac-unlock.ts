import { spawn } from "node:child_process";
import { keysymFromChar, keysyms } from "rfb2";
import { RemoteDesktop } from "./remote-desktop.ts";
import type { SavedRemoteDesktop } from "./remote-desktop-profiles.ts";
import { cuaIdentity } from "./remote-desktop-profiles.ts";
import { prepareRemoteSsh, type RemoteSshPassword } from "./remote-ssh.ts";

export type RemoteMacUnlockTarget = { host: string; identity: RemoteSshPassword };

export function macUnlockTarget(profile: SavedRemoteDesktop | undefined): RemoteMacUnlockTarget | undefined {
  if (!profile || profile.kind === "vnc" || profile.kind === "windows-vnc-ssh" || !profile.autoUnlock) return;
  if (profile.kind === "vnc-ssh") {
    const { host, username, password, port, hostKey } = profile;
    return { host, identity: { kind: "password", username, password, port, hostKey } };
  }
  const identity = cuaIdentity(profile);
  if (identity?.kind === "password") return { host: profile.host, identity };
}

export const remoteMacUnlockTool = {
  name: "unlock_remote_mac",
  description: "Unlock this turn's remote Mac using its saved account. Use when the Mac is locked, then inspect the desktop again.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

export const remoteMacLockStatusScript = String.raw`
ObjC.import("AppKit");

function consoleSession(user) {
  var task = $.NSTask.alloc.init;
  var pipe = $.NSPipe.pipe;
  task.launchPath = "/usr/sbin/ioreg";
  task.arguments = ["-n", "Root", "-d", "1", "-a", "-w", "0"];
  task.standardOutput = pipe;
  task.launch;
  var bytes = pipe.fileHandleForReading.readDataToEndOfFile;
  task.waitUntilExit;
  if (task.terminationStatus !== 0) return null;
  var tree = ObjC.deepUnwrap($.NSPropertyListSerialization.propertyListWithDataOptionsFormatError(bytes, 0, null, null));
  var sessions = Array.isArray(tree) ? [].concat.apply([], tree.map(function (node) { return node.IOConsoleUsers || []; }))
    : tree.IOConsoleUsers || [];
  var matching = sessions.filter(function (session) {
    return session.kCGSSessionOnConsoleKey === true && session.kCGSSessionUserNameKey === user;
  });
  return matching.length === 1 ? matching[0] : null;
}

function loginWindow() {
  var app = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  if (ObjC.unwrap(app.bundleIdentifier) !== "com.apple.loginwindow" ||
      ObjC.unwrap(app.executableURL.path) !== "/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow") return 0;
  return app.processIdentifier;
}

function run() {
  var session = consoleSession(ObjC.unwrap($.NSUserName()));
  if (!session || typeof session.kCGSSessionAuditIDKey !== "number") return "wrong_console";
  if (session.CGSSessionScreenIsLocked !== true) return "unlocked:" + session.kCGSSessionAuditIDKey;
  return loginWindow() ? "locked:" + session.kCGSSessionAuditIDKey : "secure_window_unavailable";
}
`;

const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

async function macConsole(target: RemoteMacUnlockTarget, signal: AbortSignal) {
  const { host, identity } = target;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  deadline.throwIfAborted();
  const ssh = prepareRemoteSsh(host, identity);
  try {
    const status = await new Promise<string>((resolve, reject) => {
      const command = `/usr/bin/osascript -l JavaScript -e ${shellQuote(remoteMacLockStatusScript)}`;
      const child = spawn(ssh.command, [...ssh.args, "-n", "-o", "NumberOfPasswordPrompts=1", "--", host, command], {
        env: { ...process.env, ...ssh.env }, stdio: ["ignore", "pipe", "ignore"], signal: deadline, windowsHide: true,
      });
      let output = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        output += chunk;
        if (output.length > 128) child.kill();
      });
      child.once("error", () => reject(new Error("Couldn't verify the Mac's lock screen over SSH.")));
      child.once("close", code => code === 0 ? resolve(output.trim()) : reject(new Error("Couldn't verify the Mac's lock screen over SSH.")));
    });
    if (status === "wrong_console") throw new Error("The saved Mac account is not the active desktop account.");
    const match = /^(unlocked|locked):(\d+)$/.exec(status);
    if (!match) throw new Error("The Mac's secure lock screen could not be verified.");
    return { locked: match[1] === "locked", session: match[2] };
  } finally {
    ssh.dispose();
  }
}

export async function unlockRemoteMac(target: RemoteMacUnlockTarget, signal: AbortSignal, authorize: () => void) {
  authorize();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(65_000)]);
  const initial = await macConsole(target, deadline);
  if (!initial.locked) return "The remote Mac was already unlocked.";

  const { host, identity: { username, password, hostKey, port } } = target;
  const keys = Array.from(password, character => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127 ? 0 : keysymFromChar(character);
  });
  if (!keys.length || keys.some(key => !key)) {
    throw new Error("The saved password contains a character that cannot be entered through screen sharing.");
  }
  const desktop = new RemoteDesktop({ kind: "vnc-ssh", host, username, password, hostKey, port });
  try {
    await desktop.act(deadline, authorize, async client => {
      const current = await macConsole(target, deadline);
      deadline.throwIfAborted();
      authorize();
      if (!client.connected || !current.locked || current.session !== initial.session) {
        throw new Error("The remote desktop changed before it could be unlocked.");
      }
      for (const key of [...keys, keysyms.Return]) {
        client.keyEvent(key, true);
        client.keyEvent(key, false);
      }
      await new Promise(resolve => setTimeout(resolve, 800));
      const after = await macConsole(target, deadline);
      if (after.locked || after.session !== initial.session) {
        throw new Error("The Mac stayed locked after one attempt. Check its saved account password or unlock it on the Mac.");
      }
    }, 28_000);
    return "The remote Mac was unlocked.";
  } finally {
    desktop.stop();
  }
}
