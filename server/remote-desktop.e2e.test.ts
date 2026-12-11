import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, keysyms } from "rfb2";
import { expect, it } from "vitest";
import type { WireBot, WireTask } from "../shared/wire.ts";
import { launchVerificationServer, type VerificationServer } from "../scripts/control-omb.ts";
import { removeTempDir } from "./testing/cleanup.ts";
import { createRemoteDesktopProfiles } from "./remote-desktop-profiles.ts";

type ToolDescriptor = { name: string };
type ToolReply = { result: { isError?: boolean; content: Array<{ data: string }> } };

it.skipIf(process.platform === "win32")("routes a bot's remote place to authenticated VNC screenshot and input tools", async () => {
  const folder = mkdtempSync(join(tmpdir(), "omb-remote-desktop-"));
  const password = "fixture";
  const credentialsFile = join(folder, "credentials.json");
  const finishGate = join(folder, "finish");
  writeFileSync(credentialsFile, JSON.stringify({ password }), { mode: 0o600 });
  const pointer: unknown[] = [];
  const keys: unknown[] = [];
  let connections = 0;
  const vnc = createServer({ width: 2, height: 2, password }, (connection) => {
    connection.on("ready", () => { connections++; });
    connection.on("updateRequest", () => connection.sendUpdate([{
      type: "pixels", x: 0, y: 0, width: 2, height: 2,
      data: Buffer.from([0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0]),
    }]));
    connection.on("pointer", (event) => pointer.push(event));
    connection.on("key", (event) => keys.push(event));
  });
  let fixture: VerificationServer | undefined;
  try {
    await new Promise<void>((resolve) => vnc.listen(0, "127.0.0.1", resolve));
    const { port } = vnc.address() as { port: number };
    fixture = await launchVerificationServer({
      FAKE_CLAUDE_MODE: "slow", FAKE_CLAUDE_SLOW_FINISH_GATE: finishGate,
    }, undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, undefined, { port, credentialsFile });
    const { url, dataDir } = fixture.info;
    async function api<T = unknown>(method: string, path: string, body?: unknown, token?: string) {
      const response = await fetch(url + path, {
        method, headers: { origin: url, "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() as T };
    }
    expect((await api<{ remoteDesktopConfigured: boolean }>("GET", "/api/config")).body.remoteDesktopConfigured).toBe(true);
    const created = await api<{ bot: { id: string; threadId: string; computer: string } }>("POST", "/api/bots", {
      name: "Remote desktop fixture", useDefaults: false,
      settings: { computer: "remote", browser: false, approvalMode: "full" },
      modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
    });
    expect(created.status).toBe(201);
    expect(created.body.bot.computer).toBe("remote");
    const { id, threadId } = created.body.bot;
    expect((await api("POST", `/api/bots/${id}/messages`, { text: "Inspect the remote desktop", threadId })).status).toBe(202);
    const dumpPath = join(dataDir, "fake-claude-dump.json");
    await expect.poll(() => existsSync(dumpPath), { timeout: 15_000 }).toBe(true);
    const dump = JSON.parse(readFileSync(dumpPath, "utf8"));
    const computer = dump.mcpConfig.mcpServers.computer;
    expect(computer).toBeDefined();
    expect(JSON.stringify(computer)).not.toContain(credentialsFile);
    const token = computer.env.OMB_MCP_TOKEN_COMPUTER;
    const call = (name: string, args = {}) => api<ToolReply>("POST", "/api/internal/computer/mcp", { method: "tools/call", params: { name, arguments: args } }, token);
    const listed = await api<{ result: { tools: ToolDescriptor[] } }>("POST", "/api/internal/computer/mcp", { method: "tools/list" }, token);
    expect(listed.body.result.tools.map((tool) => tool.name)).toContain("screenshot");
    expect(listed.body.result.tools.map((tool) => tool.name)).not.toContain("exec");
    expect(connections).toBe(0);
    expect((await call("click", { x: -1, y: 0 })).body.result.isError).toBe(true);
    expect(connections).toBe(0);
    const shot = await call("screenshot");
    expect(shot.status).toBe(200);
    const png = Buffer.from(shot.body.result.content[1].data, "base64");
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([2, 2]);
    expect((await call("click", { x: 1, y: 0 })).body.result.isError).toBeUndefined();
    expect((await call("key_press", { key: "Return" })).body.result.isError).toBeUndefined();
    await expect.poll(() => ({ pointer, keys })).toEqual({
      pointer: [{ x: 1, y: 0, buttons: 1 }, { x: 1, y: 0, buttons: 0 }],
      keys: [{ keysym: keysyms.Return, down: true }, { keysym: keysyms.Return, down: false }],
    });
    expect(connections).toBe(1);
  } finally {
    writeFileSync(finishGate, "ready");
    await fixture?.close();
    await new Promise<void>(resolve => vnc.close(() => resolve()));
    await removeTempDir(folder);
  }
}, 60_000);

it.skipIf(process.platform === "win32")("saves two remote desktops and previews the conversation override", async () => {
  const password = "fixture-profile-password";
  const folder = mkdtempSync(join(tmpdir(), "omb-remote-profile-test-"));
  const finishGate = join(folder, "finish");
  const desktops = [2, 3].map(width => createServer({ width, height: 2, password }, connection => {
    connection.on("updateRequest", () => connection.sendUpdate([{
      type: "pixels", x: 0, y: 0, width, height: 2, data: Buffer.alloc(width * 8, 64),
    }]));
  }));
  let fixture: VerificationServer | undefined;
  try {
    const ports = await Promise.all(desktops.map(desktop => new Promise<number>(resolve => {
      desktop.listen(0, "127.0.0.1", () => resolve((desktop.address() as { port: number }).port));
    })));
    fixture = await launchVerificationServer({ FAKE_CLAUDE_MODE: "slow", FAKE_CLAUDE_SLOW_FINISH_GATE: finishGate });
    const { url, dataDir } = fixture.info;
    async function api<T = unknown>(method: string, path: string, body?: unknown, token?: string) {
      const response = await fetch(url + path, {
        method, headers: { origin: url, "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() as T };
    }
    const profilePath = "/api/remote-desktops";
    expect(await api("GET", profilePath)).toEqual({ status: 200, body: { desktops: [] } });
    const ids: string[] = [];
    for (const [index, port] of ports.entries()) {
      const saved = await api<{ desktop: { id: string } }>("POST", profilePath, { kind: "vnc", name: `Desktop ${index}`, host: "127.0.0.1", port, password });
      expect(saved.status).toBe(201);
      expect(JSON.stringify(saved.body)).not.toContain(password);
      ids.push(saved.body.desktop.id);
    }
    expect((await api<{ remoteDesktopConfigured: boolean }>("GET", "/api/config")).body.remoteDesktopConfigured).toBe(true);
    const listed = await api<{ desktops: { id: string }[] }>("GET", profilePath);
    expect(listed.body.desktops.map((profile: { id: string }) => profile.id)).toEqual(ids);
    expect(JSON.stringify(listed.body)).not.toContain(password);
    expect(readFileSync(join(dataDir, "remote-desktops.json.enc")).includes(password)).toBe(false);
    expect(createRemoteDesktopProfiles(dataDir).list().map(profile => profile.id)).toEqual(ids);

    const created = await api<{ bot: WireBot }>("POST", "/api/bots", {
      name: "Profile switch fixture", useDefaults: false,
      settings: { computer: "remote", browser: false, approvalMode: "full" },
      modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
    });
    expect(created.status).toBe(201);
    const { id, threadId } = created.body.bot;
    const botPath = `/api/bots/${id}`;
    const threadPath = `${botPath}/tasks/${threadId}`;
    const imagePath = `${botPath}/remote-desktop/preview?threadId=${threadId}`;
    expect((await api<{ bot: WireBot }>("PATCH", botPath, { computer: "remote", remoteDesktopId: ids[0] })).body.bot.remoteDesktopId).toBe(ids[0]);
    const width = async () => {
      const result = await api<{ png: string }>("GET", imagePath);
      expect(result.status, JSON.stringify(result.body).slice(0, 300)).toBe(200);
      return Buffer.from(result.body.png, "base64").readUInt32BE(16);
    };
    expect(await width()).toBe(2);
    const override = await api<{ task: WireTask }>("PATCH", threadPath, { surface: "remote", remoteDesktopId: ids[1] });
    expect(override.status, JSON.stringify(override.body)).toBe(200);
    expect(override.body.task.remoteDesktopId).toBe(ids[1]);
    expect(await width()).toBe(3);
    expect((await api("GET", `${imagePath}&expectedDesktopId=${ids[0]}`)).status).toBe(409);

    expect((await api("POST", `${botPath}/messages`, { text: "Inspect the chosen desktop", threadId })).status).toBe(202);
    const dumpPath = join(dataDir, "fake-claude-dump.json");
    await expect.poll(() => existsSync(dumpPath), { timeout: 15_000 }).toBe(true);
    const dump = JSON.parse(readFileSync(dumpPath, "utf8"));
    const token = dump.mcpConfig.mcpServers.computer.env.OMB_MCP_TOKEN_COMPUTER;
    const captured = await api<ToolReply>("POST", "/api/internal/computer/mcp", { method: "tools/call", params: { name: "screenshot" } }, token);
    expect(captured.status).toBe(200);
    expect(Buffer.from(captured.body.result.content[1].data, "base64").readUInt32BE(16)).toBe(3);
    writeFileSync(finishGate, "ready");
    await expect.poll(async () => {
      const { body } = await api<{ bots: WireBot[] }>("GET", "/api/bots?messages=0");
      return body.bots.find((bot: { id: string }) => bot.id === id)?.busy;
    }, { timeout: 10_000 }).toBe(false);
    const restored = await api<{ task: WireTask }>("PATCH", threadPath, { surface: null });
    expect(restored.body.task.remoteDesktopId).toBeUndefined();
    expect(await width()).toBe(2);

    expect((await api("PUT", `${profilePath}/${ids[0]}`, {
      kind: "vnc", name: "Renamed", host: "127.0.0.1", port: ports[0],
    })).status).toBe(200);
    expect((await api("DELETE", `${profilePath}/${ids[0]}`)).status).toBe(200);
    expect((await api("GET", imagePath)).status).not.toBe(200);
  } finally {
    writeFileSync(finishGate, "ready");
    await fixture?.close();
    await Promise.all(desktops.map(desktop => new Promise<void>(resolve => desktop.close(() => resolve()))));
    await removeTempDir(folder);
  }
}, 60_000);
