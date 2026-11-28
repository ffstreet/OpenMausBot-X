import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";

/** The socket is private to this desktop's user; only Electron starts the process that can use its TCC grants. */
export async function startMacDesktop(binary, signal) {
  const directory = await mkdtemp("/tmp/omb-desktop-");
  const socketPath = join(directory, "desktop.sock");
  const clients = new Set();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const child = spawn(binary, ["serve"], { stdio: ["pipe", "pipe", "inherit"] });
    clients.add(socket);
    const close = () => socket.destroy();
    child.on("error", close);
    child.stdin.on("error", close);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => { clients.delete(socket); child.kill(); });
    socket.pipe(child.stdin);
    child.stdout.pipe(socket);
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    signal.throwIfAborted();
  } catch (error) {
    server.close();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return {
    connection: {
      mode: "macos-desktop",
      socketPath,
      mcpCommand: binary,
      mcpArgs: ["mcp", "--socket", socketPath],
      mcpEnv: {},
    },
    async stop() {
      for (const socket of clients) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
      await rm(directory, { recursive: true, force: true });
    },
  };
}
