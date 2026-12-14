import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, keysymFromChar } from "rfb2";
import { expect, it, vi } from "vitest";
import { RemoteDesktop, remoteDesktopRpc } from "./remote-desktop.ts";
import { prepareRemoteSsh } from "./remote-ssh.ts";

vi.mock("./remote-ssh.ts", () => ({ prepareRemoteSsh: vi.fn() }));

it.skipIf(process.platform === "win32")("uses the Windows VNC password for screenshots and input on the forwarded port", async () => {
  const helper = `#!${process.execPath}
    const net = require("node:net");
    const args = process.argv.slice(2);
    const [path, host, port] = args[args.indexOf("-L") + 1].split(":");
    net.createServer(socket => {
      const peer = net.connect(Number(port), host);
      socket.on("close", () => peer.destroy());
      peer.on("error", () => socket.destroy());
      peer.on("close", () => socket.destroy());
      socket.pipe(peer).pipe(socket);
    }).listen(path);
  `;
  const dir = mkdtempSync(join(tmpdir(), "omb-windows-vnc-tunnel-"));
  const command = join(dir, "ssh-fixture.cjs");
  writeFileSync(command, helper, { mode: 0o700 });
  const creds = vi.mocked(prepareRemoteSsh);
  const dispose = vi.fn();
  creds.mockReturnValue({ command, args: [], env: {}, dispose });
  const key = vi.fn();
  const pointer = vi.fn();
  const vnc = createServer({ width: 2, height: 2, password: "desktop1" }, connection => {
    connection.on("updateRequest", () => connection.sendUpdate([{
      type: "pixels", x: 0, y: 0, width: 2, height: 2, data: Buffer.alloc(16),
    }]));
    connection.on("key", key);
    connection.on("pointer", pointer);
  });
  await new Promise<void>(resolve => vnc.listen(0, "127.0.0.1", resolve));
  const { port } = vnc.address() as { port: number };
  const desktop = new RemoteDesktop({
    kind: "windows-vnc-ssh", host: "windows.example.test", username: "windows-user",
    password: "ssh-secret", vncPassword: "desktop1", vncPort: port,
  });
  const signal = AbortSignal.timeout(8_000);
  try {
    expect(await desktop.frame(signal, () => {})).toMatchObject({ width: 2, height: 2 });
    const call = (name: string, args: object) => remoteDesktopRpc({
      method: "tools/call", params: { name, arguments: args },
    }, { desktop, active: () => {}, gate: async () => ({ held: false, helpOpen: false }), signal });
    await call("click", { x: 1, y: 1 });
    await call("type_text", { text: "a" });
    await expect.poll(() => pointer.mock.calls.length).toBe(2);
    await expect.poll(() => key.mock.calls.length).toBe(2);
    expect(key.mock.calls[0]?.[0]).toMatchObject({ keysym: keysymFromChar("a"), down: true });
    expect(creds).toHaveBeenCalledWith("windows.example.test", expect.objectContaining({
      kind: "password", username: "windows-user", password: "ssh-secret",
    }));
  } finally {
    desktop.stop();
    rmSync(dir, { recursive: true, force: true });
    await new Promise<void>(resolve => vnc.close(() => resolve()));
    await expect.poll(() => dispose.mock.calls.length).toBe(1);
  }
}, 12_000);
