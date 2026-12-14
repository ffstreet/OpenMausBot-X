import { spawn } from "node:child_process";
import { accessSync, constants, lstatSync, mkdtempSync, rmSync } from "node:fs";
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

type VncOverSsh = Omit<RemoteSshPassword, "kind"> & { host: string } & (
  { kind: "vnc-ssh" } | { kind: "windows-vnc-ssh"; vncPassword: string; vncPort: number }
);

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
const maxScreenshotDimension = 1600;
const webpMinPixels = 262_144;
const webpDefaultQuality = 80;
const webpFallbackQuality = 55;
const cwebpCandidates = ["cwebp", "/opt/homebrew/bin/cwebp", "/usr/local/bin/cwebp", "/usr/bin/cwebp"];
const compressPngRows = promisify(deflate);

export function scaledScreenshotSize(width: number, height: number, maxDimension = maxScreenshotDimension) {
  const longest = Math.max(width, height);
  if (longest <= maxDimension) return { width, height };
  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function mapScaledCoordinate(value: number, scaled: number, native: number) {
  if (scaled === native) return value;
  return Math.min(native - 1, Math.floor(((value + 0.5) * native) / scaled));
}

function resizeRgba(pixels: Buffer, srcWidth: number, srcHeight: number, dstWidth: number, dstHeight: number) {
  if (srcWidth === dstWidth && srcHeight === dstHeight) return pixels;
  const out = Buffer.allocUnsafe(dstWidth * dstHeight * 4);
  const xRatio = srcWidth / dstWidth;
  const yRatio = srcHeight / dstHeight;
  const x0Table = new Int32Array(dstWidth);
  const x1Table = new Int32Array(dstWidth);
  for (let x = 0; x < dstWidth; x++) {
    const start = Math.floor(x * xRatio);
    x0Table[x] = start;
    x1Table[x] = Math.min(srcWidth, Math.max(start + 1, Math.ceil((x + 1) * xRatio)));
  }
  for (let y = 0; y < dstHeight; y++) {
    const y0 = Math.floor(y * yRatio);
    const y1 = Math.min(srcHeight, Math.max(y0 + 1, Math.ceil((y + 1) * yRatio)));
    const dstRow = y * dstWidth * 4;
    for (let x = 0; x < dstWidth; x++) {
      const x0 = x0Table[x]!;
      const x1 = x1Table[x]!;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;
      for (let sy = y0; sy < y1; sy++) {
        let srcOffset = (sy * srcWidth + x0) * 4;
        for (let sx = x0; sx < x1; sx++) {
          r += pixels[srcOffset]!;
          g += pixels[srcOffset + 1]!;
          b += pixels[srcOffset + 2]!;
          a += pixels[srcOffset + 3]!;
          srcOffset += 4;
          count++;
        }
      }
      const dstOffset = dstRow + x * 4;
      out[dstOffset] = Math.round(r / count);
      out[dstOffset + 1] = Math.round(g / count);
      out[dstOffset + 2] = Math.round(b / count);
      out[dstOffset + 3] = Math.round(a / count);
    }
  }
  return out;
}

function rgbaToPpm(pixels: Buffer, width: number, height: number) {
  const header = Buffer.from(`P6\n${width} ${height}\n255\n`, "ascii");
  const out = Buffer.allocUnsafe(header.length + width * height * 3);
  header.copy(out, 0);
  let src = 0;
  let dst = header.length;
  const total = width * height * 4;
  while (src < total) {
    out[dst++] = pixels[src]!;
    out[dst++] = pixels[src + 1]!;
    out[dst++] = pixels[src + 2]!;
    src += 4;
  }
  return out;
}

let cachedCwebp: { pathEnv: string | undefined; command: string | null } | undefined;

function isExecutable(file: string) {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findCwebp() {
  if (process.env.OMB_VNC_DISABLE_WEBP === "1") return null;
  const pathEnv = process.env.PATH;
  if (cachedCwebp && cachedCwebp.pathEnv === pathEnv) return cachedCwebp.command;
  const sep = process.platform === "win32" ? ";" : ":";
  for (const candidate of cwebpCandidates) {
    if (candidate.startsWith("/")) {
      if (isExecutable(candidate)) {
        cachedCwebp = { pathEnv, command: candidate };
        return candidate;
      }
      continue;
    }
    for (const dir of (pathEnv ?? "").split(sep)) {
      if (!dir) continue;
      const full = join(dir, process.platform === "win32" ? `${candidate}.exe` : candidate);
      if (isExecutable(full)) {
        cachedCwebp = { pathEnv, command: full };
        return full;
      }
    }
  }
  cachedCwebp = { pathEnv, command: null };
  return null;
}

async function encodeWebp(ppm: Buffer, quality: number, signal: AbortSignal): Promise<Buffer | null> {
  const command = findCwebp();
  if (!command) return null;
  return await new Promise<Buffer | null>((resolve) => {
    const child = spawn(command, ["-quiet", "-q", String(quality), "-m", "2", "-o", "-", "--", "-"], {
      stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
    });
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    const finish = (result: Buffer | null) => {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => {
      child.kill();
      finish(null);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }
    child.stdout.on("data", (part: Buffer) => {
      total += part.length;
      if (total > maxScreenshotBytes) {
        child.kill();
        finish(null);
        return;
      }
      chunks.push(part);
    });
    child.stdin.on("error", () => {});
    child.on("error", () => finish(null));
    child.on("close", (code) => {
      if (code !== 0) return finish(null);
      const out = Buffer.concat(chunks, total);
      const valid = out.length >= 12 && out.toString("ascii", 0, 4) === "RIFF" && out.toString("ascii", 8, 12) === "WEBP";
      finish(valid ? out : null);
    });
    child.stdin.end(ppm);
  });
}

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

async function encodePng(pixels: Buffer, width: number, height: number) {
  const rowBytes = 4 * width;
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

async function encodeScreenshot(frame: Framebuffer, signal: AbortSignal): Promise<{ data: Buffer; format: "png" | "webp"; width: number; height: number }> {
  const { width, height } = scaledScreenshotSize(frame.width, frame.height);
  const pixels = resizeRgba(frame.toRgba(), frame.width, frame.height, width, height);
  if (width * height >= webpMinPixels) {
    const ppm = rgbaToPpm(pixels, width, height);
    const webp = await encodeWebp(ppm, webpDefaultQuality, signal)
      ?? await encodeWebp(ppm, webpFallbackQuality, signal);
    if (webp && webp.length <= maxScreenshotBytes) {
      return { data: webp, format: "webp", width, height };
    }
  }
  const png = await encodePng(pixels, width, height);
  return { data: png, format: "png", width, height };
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
      "-L", `${path}:127.0.0.1:${target.kind === "windows-vnc-ssh" ? target.vncPort : 5900}`, "--", target.host], {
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

  get #tunnel() {
    const target = this.#target;
    return "kind" in target && (target.kind === "vnc-ssh" || target.kind === "windows-vnc-ssh") ? target : undefined;
  }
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
      : tunnel?.kind === "windows-vnc-ssh" ? { password: tunnel.vncPassword }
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
        security: forwarding ? [tunnel?.kind === "windows-vnc-ssh" ? security.VNC : security.ARD] : credentials.username
          ? loopback ? [security.ARD, security.X509Plain] : [security.X509Plain]
          : loopback ? [security.VNC, security.X509Vnc] : [security.X509Vnc],
        tls: { rejectUnauthorized: true, checkServerIdentity: (_, cert) => checkServerIdentity(host, cert), ...(ca ? { ca } : {}) },
        encodings: [encodings.zrle, encodings.hextile, encodings.raw, encodings.copyRect, encodings.pseudoDesktopSize],
        timeout: this.#handshakeTimeoutMs, signal: handshake.signal, initialUpdate: false, shared: true, maxClipboardBytes: 0,
      });
    } catch (cause) {
      forwarding?.close();
      throw new Error(tunnel?.kind === "windows-vnc-ssh"
        ? "Couldn't connect to VNC through SSH. Check the SSH host key and account, and the VNC port and password."
        : tunnel ? "Couldn't connect to the Mac through SSH. Check the SSH host key and account, and allow that account in Screen Sharing."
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
      const image = await encodeScreenshot(frame, AbortSignal.any([this.#life.signal, signal]));
      signal.throwIfAborted();
      this.#life.signal.throwIfAborted();
      active();
      return { png: image.data.toString("base64"), format: image.format, width: image.width, height: image.height };
    }, this.#screenshotTimeoutMs);
  }
}

const coordinate = { type: "integer", minimum: 0, maximum: 32767 };
const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []) =>
  ({ name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } });
const xy = { x: coordinate, y: coordinate };
const directions = { up: buttons.wheelUp, down: buttons.wheelDown, left: buttons.wheelLeft, right: buttons.wheelRight };
export const REMOTE_DESKTOP_TOOLS = [
  tool("screenshot", "See the remote desktop screenshot."),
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
    const scaled = scaledScreenshotSize(client.width, client.height);
    const point = (x: unknown, y: unknown): [number, number] => {
      if (typeof x !== "number" || typeof y !== "number" || x >= scaled.width || y >= scaled.height) throw new Error("The point is outside the remote desktop. Take a fresh screenshot.");
      return [
        mapScaledCoordinate(x, scaled.width, client.width),
        mapScaledCoordinate(y, scaled.height, client.height),
      ];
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
        { type: "image", mimeType: screen.format === "webp" ? "image/webp" : "image/png", data: screen.png }] };
    }
    return await deps.desktop.act(deps.signal, deps.active, (client) => {
      if (name === "get_screen_size") {
        const scaled = scaledScreenshotSize(client.width, client.height);
        return text(`${scaled.width} × ${scaled.height} pixels`);
      }
      return runInput(client, name, input as Record<string, unknown>);
    });
  } catch (error) {
    return text(error instanceof Error ? error.message : "The remote desktop call failed.", true);
  }
}
