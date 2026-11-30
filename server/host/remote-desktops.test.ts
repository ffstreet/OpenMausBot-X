import { expect, it, vi } from "vitest";
import { RemoteCuaDesktop } from "../remote-cua.ts";
import { LEGACY_REMOTE_DESKTOP, type SavedRemoteDesktop } from "../remote-desktop-profiles.ts";
import * as macUnlock from "../remote-mac-unlock.ts";
import { createRemoteDesktops } from "./remote-desktops.ts";

it("starts the screenshot deadline after a standalone Mac preview connects", async () => {
  vi.stubEnv("OMB_REMOTE_CUA_SSH_HOST", "test-mac");
  vi.stubEnv("OMB_REMOTE_CUA_SSH_CONFIG", "");
  let finishConnect!: () => void;
  const connected = new Promise<void>(resolve => { finishConnect = resolve; });
  const prepare = vi.spyOn(RemoteCuaDesktop.prototype, "prepare").mockReturnValue(connected);
  const screenshot = { png: "fixture", format: "png" };
  const frame = vi.spyOn(RemoteCuaDesktop.prototype, "frame").mockResolvedValue(screenshot);
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const desktops = createRemoteDesktops({
    enabled: () => true,
    claim: vi.fn(),
    bind: vi.fn(),
    profiles: { list: vi.fn(() => []), get: vi.fn(), save: vi.fn(), remove: vi.fn() },
    held: () => false,
    cancelled: () => new Error("Cancelled"),
    tools: vi.fn(),
  });

  try {
    const preview = desktops.preview(LEGACY_REMOTE_DESKTOP, "thread");
    expect(prepare).toHaveBeenCalledOnce();
    expect(frame).not.toHaveBeenCalled();
    expect(timeout).not.toHaveBeenCalled();

    finishConnect();
    await expect(preview).resolves.toEqual(screenshot);
    expect(timeout).toHaveBeenCalledWith(8_000);
    expect(frame).toHaveBeenCalledOnce();
  } finally {
    finishConnect();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
});

it("lets any authorized bot unlock its opted-in Mac and stops offering unlock when the owner revokes it", async () => {
  const mac: SavedRemoteDesktop = {
    id: "fixture-desktop", kind: "vnc-ssh", name: "Test Mac", host: "mac.example.test",
    username: "fixture-user", password: "fixture-secret", autoUnlock: true,
  };
  const message = "The remote Mac was unlocked.";
  const unlock = vi.spyOn(macUnlock, "unlockRemoteMac").mockResolvedValue(message);
  const desktops = createRemoteDesktops({
    enabled: () => true,
    claim: vi.fn(),
    bind: vi.fn(),
    profiles: { list: vi.fn(() => []), get: vi.fn(id => id === mac.id ? mac : undefined), save: vi.fn(), remove: vi.fn() },
    held: () => false,
    cancelled: () => new Error("Cancelled"),
    tools: vi.fn(),
  });
  const first = { threadId: "first", generation: "one" };
  const second = { threadId: "second", generation: "two" };
  const opts = { desktopId: mac.id, isCurrent: () => true, onRejected: vi.fn(), onClaimed: vi.fn() };
  const available = async () => ({ held: false, helpOpen: false });
  const held = async () => ({ held: true, helpOpen: false, reason: "person" as const });
  const signal = new AbortController().signal;
  const list = { method: "tools/list" };
  const call = { method: "tools/call", params: { name: "unlock_remote_mac" } };
  const rpc = (owner: typeof first, body: typeof list | typeof call, gate = available) =>
    desktops.rpc(owner, body, signal, () => true, gate);
  const summary = (result: unknown) => JSON.stringify(result);
  try {
    await desktops.mount(first, "bot-one", opts);
    await desktops.mount(second, "bot-two", opts);
    for (const bot of [first, second]) {
      const listed = summary(await rpc(bot, list));
      expect(listed).toContain("unlock_remote_mac");
      expect(listed).not.toContain(mac.password);
    }
    expect(await rpc(first, call, held)).toMatchObject({ payload: { result: { isError: true } } });
    expect(unlock).not.toHaveBeenCalled();
    expect(await rpc(second, call)).toMatchObject({ payload: { result: { content: [{ text: message }] } } });
    expect(await rpc(first, call)).toMatchObject({ payload: { result: { isError: true } } });
    expect(unlock).toHaveBeenCalledOnce();

    mac.autoUnlock = false;
    expect(summary(await rpc(second, list))).not.toContain("unlock_remote_mac");
    expect(await rpc(second, call)).toMatchObject({ payload: { result: { isError: true } } });
    expect(unlock).toHaveBeenCalledOnce();
  } finally {
    desktops.release(first);
    desktops.release(second);
    unlock.mockRestore();
  }
});
