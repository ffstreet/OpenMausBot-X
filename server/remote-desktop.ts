import { spawn } from "node:child_process";
import { constants, lstatSync, mkdtempSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { checkServerIdentity } from "node:tls";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { crc32, deflate } from "node:zlib";
import { buttons, connect, encodings, Framebuffer, keysymFromChar, keysyms, security, type RfbClient } from "rfb2";
import type { CloudComputerResult } from "./cloud-computer-tools.ts";
import { controlRefusal, type ControlState } from "./control-client.ts";
import { compileToolSchema } from "./mcp-schema-validator.ts";
import { prepareRemoteSsh, type RemoteSshPassword } from "./remote-ssh.ts";

type VncOverSsh = Omit<RemoteSshPassword, "kind"> & { kind: "vnc-ssh"; host: string };

export type RemoteDesktopConfig =
  | { port: number; credentialsFile: string }
  | { port: number; host: string; username?: string; password: string; certificate?: string }
  | VncOverSsh;

export function remoteDesktopConfig(env: NodeJS.ProcessEnv): RemoteDesktopConfig | undefined {
  const port = Number(env.OMB_REMOTE_DESKTOP_PORT);
  const credentialsFile = env.OMB_REMOTE_DESKTOP_CREDENTIALS_FILE?.trim();
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !credentialsFile || !isAbsolute(credentialsFile)) return;
  return { port, credentialsFile };
}

async function readCredentials(path: string): Promise<{ username?: string; password: string }> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 4096 || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) {
      throw new Error("The remote desktop credential file must be private and owned by this server's user.");
    }
    const bytes = Buffer.alloc(4097);
    const { bytesRead } = await handle.read(bytes);
    if (bytesRead === bytes.length) throw new Error("The remote desktop credential file is too large.");
    const data: unknown = JSON.parse(bytes.subarray(0, bytesRead).toString("utf8"));
    if (!data || typeof data !== "object" || !("password" in data) || typeof data.password !== "string"
      || !data.password || data.password.length > 256 || ("username" in data && typeof data.username !== "string")) {
      throw new Error("The remote desktop credential file is invalid.");
    }
    return { password: data.password, ...("username" in data && typeof data.username === "string" && data.username ? { username: data.username } : {}) };
  } finally {
    await handle.close();
  }
}

function chunk(type: string, data: Buffer) {
  const payload = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const header = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  header.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(payload));
  return Buffer.concat([header, payload, checksum]);
}

const maxScreenshotBytes = 8_000_000;
const compressPngRows = promisify(deflate);

function filterPngRows(rows: Buffer, pixels: Buffer, rowBytes: number, height: number) {
  const sub = Buffer.alloc(rowBytes);
  const up = Buffer.alloc(rowBytes);
  for (let y = 0; y < height; y++) {
    const row = y * rowBytes;
    const offset = y * (rowBytes + 1);
    let subCost = 0;
    let upCost = 0;
    for (let x = 0; x < rowBytes; x++) {
      const current = pixels[row + x]!;
      const left = x >= 4 ? pixels[row + x - 4]! : 0;
      const above = y > 0 ? pixels[row + x - rowBytes]! : 0;
      const subByte = (current - left) & 0xff;
      const upByte = (current - above) & 0xff;
      sub[x] = subByte;
      up[x] = upByte;
      subCost += Math.min(subByte, 256 - subByte);
      upCost += Math.min(upByte, 256 - upByte);
    }
    const useSub = subCost <= upCost;
    rows[offset] = useSub ? 1 : 2;
    (useSub ? sub : up).copy(rows, offset + 1);
  }
}

async function encodePng(frame: Framebuffer) {
  const { width, height } = frame;
  const rowBytes = 4 * width;
  const pixels = frame.toRgba();
  const rows = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) pixels.copy(rows, y * (rowBytes + 1) + 1, y * rowBytes, (y + 1) * rowBytes);
  // A PNG with just IHDR, IDAT and IEND adds 57 bytes to the compressed scanlines.
  const pngOverhead = 57;
  let compressed = await compressPngRows(rows, { level: 1 });
  if (compressed.length + pngOverhead > maxScreenshotBytes) {
    filterPngRows(rows, pixels, rowBytes, height);
    compressed = await compressPngRows(rows, { level: 6 });
  }
  if (compressed.length + pngOverhead > maxScreenshotBytes) {
    throw new Error("The remote screenshot is too large. Reduce the remote display resolution.");
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", compressed),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const dimensionsAllowed = (width: number, height: number) => width > 0 && height > 0 && width * height <= 8_400_000;
const handshakeTimeoutMs = 20_000;
const tunneledHandshakeTimeoutMs = 35_000;
const actionTimeoutMs = 8_000;
const tunneledActionTimeoutMs = 20_000;
const tunneledScreenshotTimeoutMs = 40_000;

const sshTunnelStartupMs = 12_000;

async function openVncTunnel(target: VncOverSsh, signal: AbortSignal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(sshTunnelStartupMs)]);
  deadline.throwIfAborted();
  const dir = mkdtempSync(join(process.platform === "darwin" ? "/tmp" : tmpdir(), "omb-vnc-"));
  const path = join(dir, "vnc.sock");
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  let close = cleanup;
  try {
    const { command, args, env, dispose } = prepareRemoteSsh(target.host, { ...target, kind: "password" });
    const disposeTunnel = () => { dispose(); cleanup(); };
    close = disposeTunnel;
    const ssh = spawn(command, ["-o", "ClearAllForwardings=no", ...args, "-N", "-o", "NumberOfPasswordPrompts=1", "-o", "ServerAliveInterval=15",
      "-o", "ServerAliveCountMax=2", "-o", "ExitOnForwardFailure=yes",
      "-L", `${path}:127.0.0.1:5900`, "--", target.host], {
      env: { ...process.env, ...env }, stdio: "ignore", windowsHide: true,
    });
    close = () => { ssh.kill(); };
    ssh.on("error", () => {});
    ssh.once("close", disposeTunnel);
    await new Promise<void>((resolve, reject) => {
      const ready = setInterval(check, 40);
      const failed = () => finish(new Error("The SSH tunnel to the remote desktop could not be opened."));
      function finish(error?: Error) {
        clearInterval(ready);
        deadline.removeEventListener("abort", failed);
        ssh.removeListener("close", failed);
        ssh.removeListener("error", failed);
        if (error) reject(error);
        else resolve();
      }
      function check() {
        if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) finish();
      }
      ssh.on("error", failed);
      ssh.once("close", failed);
      deadline.addEventListener("abort", failed, { once: true });
      if (deadline.aborted) failed();
      else check();
    });
    return { path, close };
  } catch (error) {
    close();
    throw error;
  }
}

export class RemoteDesktop {
  readonly #target: RemoteDesktopConfig;
  readonly #life = new AbortController();
  #queue: Promise<unknown> = Promise.resolve();
  #client: RfbClient | undefined;
  #frame: Framebuffer | undefined;

  constructor(target: RemoteDesktopConfig) { this.#target = target; }

  get #tunnel() { return "kind" in this.#target && this.#target.kind === "vnc-ssh" ? this.#target : undefined; }
  get #handshakeTimeoutMs() { return this.#tunnel ? tunneledHandshakeTimeoutMs : handshakeTimeoutMs; }
  get #actionTimeoutMs() { return this.#tunnel ? tunneledActionTimeoutMs : actionTimeoutMs; }
  get #screenshotTimeoutMs() { return this.#tunnel ? tunneledScreenshotTimeoutMs : actionTimeoutMs; }
  get previewTimeoutMs() { return (this.#tunnel ? sshTunnelStartupMs : 0) + this.#handshakeTimeoutMs + this.#screenshotTimeoutMs; }

  stop() {
    this.#life.abort();
    this.#client?.destroy();
  }

  act<T>(signal: AbortSignal, active: () => void, action: (client: RfbClient, frame: Framebuffer) => Promise<T> | T, limit = this.#actionTimeoutMs): Promise<T> {
    const job = this.#queue.then(async () => {
      const live = AbortSignal.any([this.#life.signal, signal]);
      live.throwIfAborted();
      active();
      const { client, frame } = await this.#session(live);
      live.throwIfAborted();
      active();
      const deadline = AbortSignal.any([live, AbortSignal.timeout(limit)]);
      const abort = () => client.destroy();
      deadline.addEventListener("abort", abort, { once: true });
      try { return await action(client, frame); }
      finally { deadline.removeEventListener("abort", abort); }
    });
    this.#queue = job.catch(() => {});
    return job;
  }

  async #session(signal: AbortSignal) {
    if (this.#client?.connected && this.#frame) return { client: this.#client, frame: this.#frame };
    const target = this.#target;
    const tunnel = this.#tunnel;
    const credentials = "credentialsFile" in target ? await readCredentials(target.credentialsFile)
      .catch(() => { throw new Error("The remote desktop credential file is missing, invalid or not private."); })
      : { username: target.username, password: target.password };
    const host = !tunnel && "host" in target ? target.host : "127.0.0.1";
    const loopback = host === "127.0.0.1" || host === "::1";
    const ca = "certificate" in target ? target.certificate : undefined;
    signal.throwIfAborted();
    // Plain RFB is restricted to a managed SSH stream or loopback. Never accept an unauthenticated server.
    const handshake = new AbortController();
    const cancel = () => handshake.abort();
    signal.addEventListener("abort", cancel, { once: true });
    let client: RfbClient;
    let forwarding: Awaited<ReturnType<typeof openVncTunnel>> | undefined;
    try {
      if (tunnel) forwarding = await openVncTunnel(tunnel, handshake.signal);
      client = await connect({
        ...(forwarding ? { path: forwarding.path } : { host, port: target.port }), ...credentials,
        security: forwarding ? [security.ARD] : credentials.username
          ? loopback ? [security.ARD, security.X509Plain] : [security.X509Plain]
          : loopback ? [security.VNC, security.X509Vnc] : [security.X509Vnc],
        tls: { rejectUnauthorized: true, checkServerIdentity: (_, cert) => checkServerIdentity(host, cert), ...(ca ? { ca } : {}) },
        encodings: [encodings.zrle, encodings.hextile, encodings.raw, encodings.copyRect, encodings.pseudoDesktopSize],
        timeout: this.#handshakeTimeoutMs, signal: handshake.signal, initialUpdate: false, shared: true, maxClipboardBytes: 0,
      });
    } catch (cause) {
      forwarding?.close();
      throw new Error(tunnel
        ? "Couldn't connect to the Mac through SSH. Check the SSH host key and account, and allow that account in Screen Sharing."
        : "The remote desktop could not be reached or authenticated. Check its tunnel and credentials.", { cause });
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    client.on("error", () => {});
    if (forwarding) client.once("close", forwarding.close);
    if (!dimensionsAllowed(client.width, client.height)) {
      client.destroy();
      throw new Error("The remote desktop display is too large or unavailable.");
    }
    const frame = new Framebuffer(client.width, client.height, client.pixelFormat);
    client.on("rect", (rect) => {
      if (!dimensionsAllowed(client.width, client.height)) client.destroy();
      else frame.apply(rect);
    });
    this.#client = client;
    this.#frame = frame;
    return { client, frame };
  }

  frame(signal: AbortSignal, active: () => void) {
    return this.act(signal, active, async (client, frame) => {
      const updated = client.nextUpdate();
      client.requestUpdate(false);
      await updated;
      if (!client.connected) throw new Error("The remote desktop disconnected before the screenshot.");
      const { width, height } = frame;
      const png = await encodePng(frame);
      signal.throwIfAborted();
      this.#life.signal.throwIfAborted();
      active();
      return { png: png.toString("base64"), format: "png", width, height };
    }, this.#screenshotTimeoutMs);
  }
}

const coordinate = { type: "integer", minimum: 0, maximum: 32767 };
const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []) =>
  ({ name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } });
const xy = { x: coordinate, y: coordinate };
const directions = { up: buttons.wheelUp, down: buttons.wheelDown, left: buttons.wheelLeft, right: buttons.wheelRight };
export const REMOTE_DESKTOP_TOOLS = [
  tool("screenshot", "See the remote desktop at native pixel resolution."),
  tool("get_screen_size", "Read the remote desktop's width and height."),
  tool("click", "Click the remote desktop.", { ...xy, button: { enum: ["left", "middle", "right"] } }, ["x", "y"]),
  tool("move", "Move the pointer on the remote desktop.", xy, ["x", "y"]),
  tool("drag", "Drag with the left button on the remote desktop.", { ...xy, to_x: coordinate, to_y: coordinate }, ["x", "y", "to_x", "to_y"]),
  tool("scroll", "Scroll the remote desktop.", { ...xy, direction: { enum: Object.keys(directions) }, amount: { type: "integer", minimum: 1, maximum: 30 } }, ["x", "y", "direction", "amount"]),
  tool("key_press", "Press a key or shortcut, for example Return, Control_L+a or Super_L+space.", { key: { type: "string", minLength: 1, maxLength: 100 } }, ["key"]),
  tool("type_text", "Type text into the focused app on the remote desktop.", { text: { type: "string", minLength: 1, maxLength: 4000 } }, ["text"]),
];

const text = (value: string, isError = false): CloudComputerResult =>
  ({ content: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) });
const validators = new Map(REMOTE_DESKTOP_TOOLS.map(({ name, inputSchema }) => [name, compileToolSchema(inputSchema)]));
const namedKeys: Readonly<Record<string, number>> = keysyms;
const keysym = (key: string) => Array.from(key).length === 1 ? keysymFromChar(key) : Object.hasOwn(namedKeys, key) ? namedKeys[key] : undefined;
const tap = (client: RfbClient, key: number) => { client.keyEvent(key, true); client.keyEvent(key, false); };

function runInput(client: RfbClient, name: string, args: Record<string, unknown>) {
  if (name === "type_text") {
    for (const char of String(args.text)) {
      const key = char === "\n" ? namedKeys.Return : char === "\t" ? namedKeys.Tab : keysymFromChar(char);
      if (key) tap(client, key);
    }
  } else if (name === "key_press") {
    const keys = String(args.key).split("+").map(keysym);
    if (keys.length > 8 || !keys.every((key): key is number => typeof key === "number" && key > 0)) throw new Error("Use valid X11 key names for this shortcut.");
    for (const key of keys) client.keyEvent(key, true);
    for (const key of keys.reverse()) client.keyEvent(key, false);
  } else {
    const point = (x: unknown, y: unknown): [number, number] => {
      if (typeof x !== "number" || typeof y !== "number" || x >= client.width || y >= client.height) throw new Error("The point is outside the remote desktop. Take a fresh screenshot.");
      return [x, y];
    };
    const from = point(args.x, args.y);
    if (name === "move") client.pointerEvent(...from);
    if (name === "click") {
      client.pointerEvent(...from, buttons[(args.button ?? "left") as "left" | "middle" | "right"]);
      client.pointerEvent(...from, 0);
    }
    if (name === "drag") {
      const to = point(args.to_x, args.to_y);
      client.pointerEvent(...from, buttons.left);
      client.pointerEvent(...to, buttons.left);
      client.pointerEvent(...to, 0);
    }
    if (name === "scroll") {
      for (let i = 0; i < Number(args.amount); i++) {
        client.pointerEvent(...from, directions[args.direction as keyof typeof directions]);
        client.pointerEvent(...from, 0);
      }
    }
  }
  return text("Input sent. Take a screenshot to verify the result.");
}

export async function remoteDesktopRpc(request: { method?: unknown; params?: { name?: unknown; arguments?: unknown } }, deps: {
  desktop: RemoteDesktop; gate(): Promise<ControlState>; active(): void; signal: AbortSignal;
}) {
  deps.active();
  if (request?.method === "tools/list") return { tools: REMOTE_DESKTOP_TOOLS };
  if (request?.method !== "tools/call") throw Object.assign(new Error("Unsupported computer method."), { status: 400 });
  const { name, arguments: input = {} } = request.params ?? {};
  if (typeof name !== "string" || !validators.get(name)?.(input)) return text("Unknown remote desktop tool or invalid arguments.", true);
  const gate = await deps.gate();
  if (gate.held) return text(controlRefusal(gate), true);
  try {
    if (name === "screenshot") {
      const screen = await deps.desktop.frame(deps.signal, deps.active);
      return { content: [{ type: "text", text: `${screen.width} × ${screen.height}. Coordinates start at the top left.` },
        { type: "image", mimeType: "image/png", data: screen.png }] };
    }
    return await deps.desktop.act(deps.signal, deps.active, (client) => name === "get_screen_size"
      ? text(`${client.width} × ${client.height} pixels`) : runInput(client, name, input as Record<string, unknown>));
  } catch (error) {
    return text(error instanceof Error ? error.message : "The remote desktop call failed.", true);
  }
}
