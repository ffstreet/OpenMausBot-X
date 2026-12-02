import { readFileSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RemoteCuaDesktop, remoteCuaConfig } from "./remote-cua.ts";

const client = vi.hoisted(() => ({ tools: vi.fn(), call: vi.fn(), close: vi.fn() }));
const launched = vi.hoisted(() => vi.fn());
vi.mock("./drivers/chat-mcp-tools.ts", () => ({
  ChatMcpClient: class {
    constructor(server: { command: string; args: string[]; env: Record<string, string> }) { launched(server); }
    tools = client.tools; call = client.call; close = client.close;
  },
}));

const descriptor = (name: string, properties: Record<string, unknown> = {}) => ({
  name, inputSchema: { type: "object", additionalProperties: false, properties },
});
const listed = [
  descriptor("list_windows"),
  descriptor("get_desktop_state"),
  descriptor("get_window_state", {
    pid: { type: "integer" }, session: { type: "string" }, screenshot_out_file: { type: "string" },
  }),
  descriptor("run_script"),
];
const desktop = () => new RemoteCuaDesktop({ kind: "cua", sshHost: "test-mac" });
const identityDirs = new Set<string>();
afterEach(() => { for (const dir of identityDirs) rmSync(dir, { recursive: true, force: true }); identityDirs.clear(); });

beforeEach(() => {
  vi.resetAllMocks();
  client.tools.mockResolvedValue(listed);
  client.close.mockResolvedValue(undefined);
});

it("offers desktop tools and keeps driver file and session options out of the model's calls", async () => {
  const remote = desktop();
  const deps = { active: vi.fn(), signal: new AbortController().signal, gate: vi.fn() };
  try {
    await remote.prepare();
    expect(await remote.rpc({ method: "tools/list" }, deps)).toEqual({
      tools: [descriptor("list_windows"), descriptor("get_desktop_state"), descriptor("get_window_state", { pid: { type: "integer" } })],
    });
    for (const params of [
      { name: "run_script" },
      { name: "get_window_state", arguments: { screenshot_out_file: "/tmp/picture.png" } },
      { name: "get_window_state", arguments: { session: "someone else" } },
      { name: "get_window_state", arguments: { pid: "12" } },
    ]) expect(await remote.rpc({ method: "tools/call", params }, deps)).toMatchObject({ isError: true });
    expect(deps.gate).not.toHaveBeenCalled();
    expect(client.call).not.toHaveBeenCalled();
  } finally { remote.stop(); }
});

it("honors shared control and forwards the scoped result when control is available", async () => {
  const remote = desktop();
  const gate = vi.fn().mockResolvedValueOnce("The person is in control.").mockResolvedValueOnce(undefined);
  const deps = { active: vi.fn(), signal: new AbortController().signal, gate };
  const request = { method: "tools/call", params: { name: "get_window_state", arguments: { pid: 12 } } };
  const state = { content: [{ type: "text", text: "Fixture button" }], structuredContent: { elements: [{ token: "12:3" }] } };
  client.call.mockResolvedValueOnce(state);
  try {
    expect(await remote.rpc(request, deps)).toMatchObject({ isError: true });
    expect(client.call).not.toHaveBeenCalled();
    expect(await remote.rpc(request, deps)).toEqual(state);
    expect(client.call).toHaveBeenCalledExactlyOnceWith("tools/call", request.params, expect.any(AbortSignal), 30_000, true);
  } finally { remote.stop(); }
});

it("accepts a host alias and absolute configuration file", () => {
  const env = { OMB_REMOTE_CUA_SSH_HOST: "test-mac", OMB_REMOTE_CUA_SSH_CONFIG: process.platform === "win32" ? "C:\\ssh\\config" : "/ssh/config" };
  expect(remoteCuaConfig(env)).toEqual({ kind: "cua", sshHost: "test-mac", sshConfigFile: env.OMB_REMOTE_CUA_SSH_CONFIG });
  expect(remoteCuaConfig({ ...env, OMB_REMOTE_CUA_SSH_HOST: "-oProxyCommand=x" })).toBeUndefined();
  expect(remoteCuaConfig({ ...env, OMB_REMOTE_CUA_SSH_CONFIG: "./config" })).toBeUndefined();
});

it("returns a preview frame from the remote driver", async () => {
  const remote = desktop();
  const active = vi.fn();
  client.call.mockResolvedValueOnce({ content: [
    { type: "text", text: "The remote display" },
    { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
  ] });
  try {
    const signal = new AbortController().signal;
    await expect(remote.frame(signal, active)).resolves.toEqual({ png: "iVBORw0KGgo=", format: "png" });
    expect(client.call).toHaveBeenCalledWith("tools/call", { name: "get_desktop_state", arguments: {} }, expect.any(AbortSignal), 30_000, true);
  } finally { remote.stop(); }
});

/** The server ssh was last started with: its arguments, the `-o Name=value` options as a map, and its environment. */
function launch() {
  const last = launched.mock.calls.at(-1)?.[0] as { args: string[]; env: Record<string, string> };
  const options = new Map<string, string>();
  const flag = (name: string) => { const at = last.args.indexOf(name); return at === -1 ? undefined : last.args[at + 1]; };
  for (let index = 0; index < last.args.length; index += 1) {
    if (last.args[index] !== "-o") continue;
    const [name, ...rest] = last.args[index + 1]!.split("=");
    options.set(name!, rest.join("="));
  }
  return { args: last.args, env: last.env, options, flag, host: last.args.at(-3) };
}

it("signs in with a password through SSH_ASKPASS, without batch mode, and keeps the password off the command line", async () => {
  const remote = new RemoteCuaDesktop({ kind: "cua", sshHost: "192.0.2.20", identity: { kind: "password", username: "fixture-user", password: "fixture-only-password", hostKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample" } });
  try {
    await remote.prepare();
    const { args, env, options, flag, host } = launch();
    identityDirs.add(dirname(env.OMB_REMOTE_SSH_PASSWORD_FILE));
    expect(host).toBe("192.0.2.20");
    expect(options.has("BatchMode")).toBe(false);
    expect(options.get("PubkeyAuthentication")).toBe("no");
    expect(options.get("PreferredAuthentications")).toBe("password,keyboard-interactive");
    expect(options.get("StrictHostKeyChecking")).toBe("yes");
    expect(options.get("IdentityAgent")).toBe("none");
    expect(options.get("PreferredAuthentications")).not.toContain("publickey");
    expect(args.join(" ")).not.toContain("fixture-only-password");
    expect(JSON.stringify(env)).not.toContain("fixture-only-password");
    expect(flag("-l")).toBe("fixture-user");
    expect(flag("-p")).toBe("22");
    expect(env.SSH_ASKPASS_REQUIRE).toBe("force");
    expect(env.SSH_ASKPASS).toBe(env.OMB_REMOTE_SSH_PASSWORD_FILE.replace(/password$/, "askpass"));
    expect(readFileSync(env.OMB_REMOTE_SSH_PASSWORD_FILE, "utf8")).toBe("fixture-only-password\n");
    if (process.platform !== "win32") {
      expect(statSync(env.OMB_REMOTE_SSH_PASSWORD_FILE).mode & 0o777).toBe(0o600);
      expect(statSync(env.SSH_ASKPASS!).mode & 0o777).toBe(0o700);
    }
    expect(readFileSync(env.SSH_ASKPASS!, "utf8")).toContain("$OMB_REMOTE_SSH_PASSWORD_FILE");
    expect(readFileSync(options.get("UserKnownHostsFile")!, "utf8")).toBe("192.0.2.20 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample\n");
  } finally { remote.stop(); }
});

it("signs in with a private key in batch mode, pinning the host key only when one is given", async () => {
  const remote = new RemoteCuaDesktop({ kind: "cua", sshHost: "mac.example.test", identity: { kind: "key", username: "fixture-user", privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----" } });
  try {
    await remote.prepare();
    const { args, options, flag } = launch();
    const key = flag("-i")!;
    identityDirs.add(dirname(key));
    expect(options.get("BatchMode")).toBe("yes");
    expect(options.get("IdentitiesOnly")).toBe("yes");
    expect(options.get("IdentityAgent")).toBe("none");
    expect(options.get("UserKnownHostsFile")).toBe("~/.ssh/known_hosts");
    expect(options.get("StrictHostKeyChecking")).toBe("yes");
    expect(readFileSync(key, "utf8")).toBe("-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n");
    if (process.platform !== "win32") {
      expect(statSync(key).mode & 0o777).toBe(0o600);
    }
    expect(args.join(" ")).not.toContain("BEGIN OPENSSH");
    expect(flag("-l")).toBe("fixture-user");
  } finally { remote.stop(); }
});

it("with no identity, uses the server's own ssh configuration in batch mode", async () => {
  const remote = new RemoteCuaDesktop({ kind: "cua", sshHost: "test-mac", sshConfigFile: "/ssh/config" });
  try {
    await remote.prepare();
    const { env, options, flag } = launch();
    expect(flag("-F")).toBe("/ssh/config");
    expect(options.get("BatchMode")).toBe("yes");
    expect(options.get("StrictHostKeyChecking")).toBe("yes");
    expect(options.get("UpdateHostKeys")).toBe("no");
    expect(env).toEqual({});
    expect(flag("-i")).toBeUndefined();
  } finally { remote.stop(); }
});

it("removes the temporary password and key files when stopped", async () => {
  const remote = new RemoteCuaDesktop({ kind: "cua", sshHost: "192.0.2.20", identity: { kind: "password", username: "fixture-user", password: "fixture-only-password" } });
  await remote.prepare();
  const { env } = launch();
  const dir = dirname(env.OMB_REMOTE_SSH_PASSWORD_FILE);
  expect(statSync(dir).isDirectory()).toBe(true);
  remote.stop();
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(() => statSync(dir)).toThrow();
});
