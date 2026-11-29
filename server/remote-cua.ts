import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { ChatMcpClient } from "./drivers/chat-mcp-tools.ts";
import { serverToolValidator } from "./mcp-schema-validator.ts";

export interface RemoteCuaConfig {
  kind: "cua";
  sshHost: string;
  sshConfigFile?: string;
  identity?: { username: string; port?: number; privateKey: string; hostKey: string };
}

export function remoteCuaConfig(env: NodeJS.ProcessEnv): RemoteCuaConfig | undefined {
  const sshHost = env.OMB_REMOTE_CUA_SSH_HOST?.trim();
  const sshConfigFile = env.OMB_REMOTE_CUA_SSH_CONFIG?.trim();
  if (!sshHost || !/^[a-z0-9][a-z0-9.-]{0,252}$/i.test(sshHost)
    || (sshConfigFile && (!isAbsolute(sshConfigFile) || /[\r\n]/.test(sshConfigFile)))) return;
  return { kind: "cua", sshHost, ...(sshConfigFile ? { sshConfigFile } : {}) };
}

const desktopTools = new Set([
  "list_apps", "list_windows", "get_window_state", "get_accessibility_tree", "get_desktop_state", "get_screen_size",
  "verify_state", "bring_to_front", "set_window_frame", "invoke_menu", "click", "double_click", "right_click", "drag",
  "type_text", "press_key", "hotkey", "set_value", "scroll", "move_cursor", "get_cursor_position",
]);

const hiddenInputs = ["screenshot_out_file", "session"];
const startupMs = 20_000;
const callMs = 30_000;
const connectionProblem = "The remote Mac's CUA Driver could not be reached. Check its SSH host key, sign-in and CuaDriver installation.";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function desktopTool(value: unknown) {
  if (!record(value) || typeof value.name !== "string" || !desktopTools.has(value.name)
    || !record(value.inputSchema) || value.inputSchema.type !== "object") return;
  const { name, description, inputSchema } = value;
  const properties = { ...(record(inputSchema.properties) ? inputSchema.properties : {}) };
  for (const key of hiddenInputs) delete properties[key];
  return {
    name, ...(typeof description === "string" ? { description } : {}),
    inputSchema: { ...inputSchema, properties, additionalProperties: false },
  };
}

export class RemoteCuaDesktop {
  readonly #target: RemoteCuaConfig;
  readonly #life = new AbortController();
  #client?: ChatMcpClient;
  #identityDir?: string;
  #tools?: Map<string, { tool: NonNullable<ReturnType<typeof desktopTool>>; validate: ReturnType<typeof serverToolValidator>["validate"] }>;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(target: RemoteCuaConfig) { this.#target = target; }

  async prepare() {
    await this.#connect(this.#life.signal);
  }

  stop() {
    this.#life.abort();
    void this.#disconnect().finally(() => {
      if (this.#identityDir) rmSync(this.#identityDir, { recursive: true, force: true });
      this.#identityDir = undefined;
    }).catch(() => {});
  }

  async #disconnect() {
    const client = this.#client;
    this.#client = undefined;
    this.#tools = undefined;
    await client?.close().catch(() => {});
  }

  #identityArgs() {
    const { sshHost, sshConfigFile, identity } = this.#target;
    if (!identity) return sshConfigFile ? ["-F", sshConfigFile] : [];
    const port = identity.port ?? 22;
    const dir = this.#identityDir ??= mkdtempSync(join(tmpdir(), "omb-remote-cua-"));
    const config = join(dir, "config");
    const knownHosts = join(dir, "known_hosts");
    const key = join(dir, "identity");
    writeFileSync(config, "", { mode: 0o600 });
    writeFileSync(knownHosts, `${port === 22 ? sshHost : `[${sshHost}]:${port}`} ${identity.hostKey}\n`, { mode: 0o600 });
    writeFileSync(key, `${identity.privateKey}\n`, { mode: 0o600 });
    return ["-F", config, "-i", key, "-l", identity.username, "-p", String(port), "-o", "IdentitiesOnly=yes",
      "-o", "IdentityAgent=none", "-o", "GlobalKnownHostsFile=none", "-o", `UserKnownHostsFile=${knownHosts}`];
  }

  async #connect(signal: AbortSignal) {
    if (this.#client && this.#tools) return { client: this.#client, tools: this.#tools };
    const { sshHost } = this.#target;
    try {
      // Authenticate a fresh SSH connection and keep the remote command fixed to the installed desktop driver's stdio.
      const client = new ChatMcpClient({
        command: process.platform === "darwin" ? "/usr/bin/ssh" : "ssh",
        args: [
          "-T", "-x", "-a", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "-o", "StrictHostKeyChecking=yes",
          "-o", "UpdateHostKeys=no", "-o", "ClearAllForwardings=yes", "-o", "ControlMaster=no", "-o", "ControlPath=none",
          ...this.#identityArgs(),
          "--", sshHost, "/Applications/CuaDriver.app/Contents/MacOS/cua-driver", "mcp",
        ],
        env: {},
      }, true);
      this.#client = client;
      const listed = await client.tools(signal, undefined, startupMs);
      signal.throwIfAborted();
      const tools = new Map(
        listed.map(desktopTool).filter(tool => tool !== undefined)
          .map(tool => [tool.name, { tool, validate: serverToolValidator(tool.inputSchema).validate }] as const),
      );
      if (!tools.has("list_windows") || !tools.has("get_window_state")) throw new Error(connectionProblem);
      this.#tools = tools;
      return { client, tools };
    } catch {
      await this.#disconnect();
      throw new Error(connectionProblem);
    }
  }

  async frame(signal: AbortSignal, active: () => void) {
    const reply: unknown = await this.rpc({ method: "tools/call", params: { name: "get_desktop_state" } }, {
      active, signal, gate: async () => undefined,
    });
    const content = record(reply) && !reply.isError && Array.isArray(reply.content) ? reply.content : [];
    for (const item of content) {
      if (!record(item) || item.type !== "image" || typeof item.data !== "string"
        || item.data.length > 10_700_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(item.data)) continue;
      if (item.mimeType === "image/png" || item.mimeType === "image/jpeg") {
        return { png: item.data, format: item.mimeType === "image/png" ? "png" : "jpeg" };
      }
    }
    throw new Error("The remote Mac did not return a screenshot. Check its display and Screen Recording permission.");
  }

  rpc(
    request: { method?: unknown; params?: { name?: unknown; arguments?: unknown } },
    deps: { active(): void; gate(): Promise<string | undefined>; signal: AbortSignal },
  ) {
    const { method } = request;
    if (method !== "tools/list" && method !== "tools/call") throw Object.assign(new Error("Unsupported computer method."), { status: 400 });
    const job = this.#queue.then(async () => {
      const signal = AbortSignal.any([this.#life.signal, deps.signal]);
      deps.active();
      signal.throwIfAborted();
      if (method === "tools/list") {
        const { tools } = await this.#connect(signal);
        deps.active();
        return { tools: Array.from(tools.values(), ({ tool }) => tool) };
      }
      const { name, arguments: input = {} } = request.params ?? {};
      const error = (message: string) => ({ isError: true, content: [{ type: "text", text: message }] });
      if (typeof name !== "string" || !desktopTools.has(name) || !record(input)
        || hiddenInputs.some(key => Object.hasOwn(input, key))) return error("Unknown remote desktop tool or invalid arguments.");
      try {
        const { client, tools } = await this.#connect(signal);
        if (!tools.get(name)?.validate(input)) return error("Unknown remote desktop tool or invalid arguments.");
        const refusal = await deps.gate();
        if (refusal) return error(refusal);
        signal.throwIfAborted();
        deps.active();
        const result = await client.call("tools/call", { name, arguments: input }, signal, callMs, true);
        deps.active();
        return result;
      } catch {
        await this.#disconnect();
        return error("The remote desktop call did not complete. Check the connection and observe the current screen before repeating an action.");
      }
    });
    this.#queue = job.catch(() => {});
    return job;
  }
}
