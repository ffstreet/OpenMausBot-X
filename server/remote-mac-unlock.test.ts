import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { remoteMacLockStatusScript } from "./remote-mac-unlock.ts";

const userSession = (locked: boolean, username = "mac-user") => ({
  kCGSSessionOnConsoleKey: true, kCGSSessionUserNameKey: username, kCGSSessionAuditIDKey: 123,
  CGSSessionScreenIsLocked: locked,
});
const loginWindow = {
  bundleIdentifier: "com.apple.loginwindow", processIdentifier: 41,
  executableURL: { path: "/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow" },
};

function run(sessions: ReturnType<typeof userSession>[], app = loginWindow) {
  const task = { terminationStatus: 0 };
  return runInNewContext(`${remoteMacLockStatusScript}\nrun();`, {
    ObjC: { import() {}, unwrap: (value: unknown) => value, deepUnwrap: (value: unknown) => value },
    $: {
      NSUserName: () => "mac-user",
      NSTask: { alloc: { init: task } },
      NSPipe: { pipe: { fileHandleForReading: {} } },
      NSPropertyListSerialization: { propertyListWithDataOptionsFormatError: () => ({ IOConsoleUsers: sessions }) },
      NSWorkspace: { sharedWorkspace: { frontmostApplication: app } },
    },
  });
}

it("identifies the active Mac account and the same locked and unlocked console", () => {
  expect(run([userSession(true)])).toBe("locked:123");
  expect(run([userSession(false)])).toBe("unlocked:123");
});

it("refuses to verify a different user or a look-alike login window", () => {
  expect(run([userSession(true, "another-user")])).toBe("wrong_console");
  expect(run([userSession(true)], { ...loginWindow, executableURL: { path: "/tmp/loginwindow" } }))
    .toBe("secure_window_unavailable");
});
