import { beforeEach, expect, it, vi } from "vitest";
import { RemoteCuaDesktop, remoteCuaConfig } from "./remote-cua.ts";

const client = vi.hoisted(() => ({ tools: vi.fn(), call: vi.fn(), close: vi.fn() }));
vi.mock("./drivers/chat-mcp-tools.ts", () => ({
  ChatMcpClient: class { tools = client.tools; call = client.call; close = client.close; },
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
