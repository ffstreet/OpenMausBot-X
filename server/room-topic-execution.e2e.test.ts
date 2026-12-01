import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "rfb2";
import { expect, it } from "vitest";
import { launchVerificationServer, verificationServerArgs, verificationServerEnvironment, type VerificationServer } from "../scripts/control-omb.ts";
import type { ModelSelection, RoomExecutionPatch, WireBot, WireGroup, WireMessage } from "../shared/wire.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";

type EngineDump = { argv: string[]; prompt: unknown; mcpConfig: { mcpServers: { computer?: { env: { OMB_MCP_TOKEN_COMPUTER: string } } } } };
type ScreenReply = { result: { content: Array<{ data: string }> } };
const selection = (model: string): ModelSelection => ({ instanceId: "claude", model });

it.skipIf(process.platform === "win32")("executes room topic picks across speakers, parallel topics, stop, restart and independent reset", async () => {
  const folder = mkdtempSync(join(tmpdir(), "omb-room-execution-"));
  const gate = join(folder, "finish");
  const env = {
    FAKE_CLAUDE_RELEASE: gate,
    FAKE_CLAUDE_TOOL_CALLS: JSON.stringify([{ name: "Bash", hold: true, input: { command: "fixture gate" }, output: "released" }]),
  };
  const password = "room-vnc-fixture";
  const screens = [2, 3].map(width => createServer({ width, height: 2, password }, connection => {
    connection.on("updateRequest", () => connection.sendUpdate([{
      type: "pixels", x: 0, y: 0, width, height: 2, data: Buffer.alloc(width * 8, 64),
    }]));
  }));
  const poll = { timeout: 24_000, interval: 150 };
  let fixture: VerificationServer | undefined;
  let restarted: ChildProcess | undefined;
  try {
    const ports = await Promise.all(screens.map(screen => new Promise<number>(resolve => {
      screen.listen(0, "127.0.0.1", () => resolve((screen.address() as { port: number }).port));
    })));
    fixture = await launchVerificationServer(env);
    const { info, fixtureDumpPath } = fixture;
    const { url, dataDir, logPath } = info;
    const api = async <T>(method: string, path: string, body?: unknown, status = 200, token?: string) => {
      const response = await fetch(url + path, {
        method, headers: { origin: url, "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000),
      });
      const payload = await response.json() as T;
      expect(response.status, `${method} ${path}: ${response.status === status ? "" : JSON.stringify(payload)}`).toBe(status);
      return payload;
    };
    const desktop = async (port: number) => (await api<{ desktop: { id: string } }>("POST", "/api/remote-desktops",
      { kind: "vnc", name: `Screen ${port}`, host: "127.0.0.1", port, password }, 201)).desktop.id;
    const [left, right] = await Promise.all(ports.map(desktop));
    const createBot = async (name: string, model: string, remoteDesktopId: string) => {
      const { bot } = await api<{ bot: WireBot }>("POST", "/api/bots", {
        name, useDefaults: false, settings: { computer: "remote", browser: false, approvalMode: "ask" },
        modelSelection: selection(model),
      }, 201);
      await api("PATCH", `/api/bots/${bot.id}`, { computer: "remote", remoteDesktopId });
      return bot.id;
    };
    const modelAlpha = "claude-sonnet-5", modelBeta = "claude-haiku-4-5-20251001", override = "claude-opus-4-8";
    const alpha = await createBot("Alpha", modelAlpha, left);
    const beta = await createBot("Beta", modelBeta, right);
    const { group } = await api<{ group: WireGroup }>("POST", "/api/groups", { name: "Topic settings", memberIds: [alpha, beta] }, 201);
    const base = `/api/groups/${group.id}`;
    await api("PATCH", `${base}/setup`, { action: "complete", bulletin: "", defaultResponder: { kind: "member", botId: alpha } });
    const topic = group.threadId;
    await api("PATCH", `${base}/tasks/${topic}`, { title: "First" });
    const { task: other } = await api<{ task: { threadId: string } }>("POST", `${base}/tasks`, { title: "Parallel", activate: false }, 201);
    const current = async (threadId = topic) => (await api<{ groups: WireGroup[] }>("GET", "/api/bots?messages=0")).groups
      .find((room) => room.id === group.id)?.tasks?.find((task) => task.threadId === threadId);
    const patch = (values: RoomExecutionPatch, status = 200) => api("PATCH", `${base}/tasks/${topic}/execution`, values, status);
    const history = (threadId = topic) => api<{ messages: WireMessage[] }>("GET", `/api/threads/${threadId}/messages?limit=50`);
    const send = (threadId: string, text: string) => api<{ queued?: true; queueId?: string }>("POST", `${base}/messages`, { threadId, text }, 202);
    const start = async (threadId: string, text: string) => {
      rmSync(fixtureDumpPath, { force: true });
      await send(threadId, text);
      return runningEngine();
    };
    const runningEngine = async () => {
      await expect.poll(() => existsSync(fixtureDumpPath), poll).toBe(true);
      return JSON.parse(readFileSync(fixtureDumpPath, "utf8")) as EngineDump;
    };
    const verifyDispatch = async (dump: EngineDump, model: string, width: number) => {
      expect(dump.argv[dump.argv.indexOf("--model") + 1]).toBe(model);
      const token = dump.mcpConfig.mcpServers.computer?.env.OMB_MCP_TOKEN_COMPUTER;
      expect(Boolean(token)).toBe(true);
      const shot = await api<ScreenReply>("POST", "/api/internal/computer/mcp", { method: "tools/call", params: { name: "screenshot" } }, 200, token);
      expect(Buffer.from(shot.result.content[1].data, "base64").readUInt32BE(16)).toBe(width);
    };
    const finish = async (...threadIds: string[]) => {
      writeFileSync(gate, "ready");
      await expect.poll(async () => (await Promise.all(threadIds.map(current))).map((task) => task?.working), poll)
        .toEqual(threadIds.map(() => false));
      rmSync(gate);
    };

    expect(await current()).not.toHaveProperty("modelSelection");
    expect(await current()).not.toHaveProperty("surface");
    await patch({ surface: "remote" }, 400);
    await patch({ surface: "remote", remoteDesktopId: "unknown" }, 400);
    await patch({ modelSelection: { instanceId: "unknown", model: "unknown" } }, 400);
    await verifyDispatch(await start(topic, "@Alpha Follow Alpha on the old topic"), modelAlpha, 2);
    await verifyDispatch(await start(other.threadId, "@Beta Follow Beta in parallel"), modelBeta, 3);
    expect((await current())?.busyBotId).toBe(alpha);
    expect((await current(other.threadId))?.busyBotId).toBe(beta);
    await finish(topic, other.threadId);

    await patch({ surface: "remote", remoteDesktopId: left, modelSelection: selection(override) });
    await verifyDispatch(await start(topic, "@Beta Inspect the pinned screen before stopping"), override, 2);
    await patch({ surface: "remote", remoteDesktopId: right, modelSelection: selection(modelAlpha) });
    await api("POST", `${base}/interrupt`, { threadId: topic });
    await expect.poll(async () => (await current())?.working, poll).toBe(false);
    const stopped = (await history()).messages.find((line) => line.canContinue);
    expect(stopped).toBeDefined();
    rmSync(fixtureDumpPath);
    await api("POST", `/api/threads/${topic}/messages/${stopped!.id}/continue`, undefined, 202);
    await verifyDispatch(await runningEngine(), override, 2);
    await finish(topic);

    await waitForExit(fixture.child, { signal: "SIGTERM" });
    const childEnv = verificationServerEnvironment(env, dataDir, Number(new URL(url).port));
    const log = openSync(logPath, "a", 0o600);
    restarted = spawn(process.execPath, verificationServerArgs(childEnv), {
      cwd: fileURLToPath(new URL("..", import.meta.url)), env: childEnv, stdio: ["ignore", log, log],
    });
    closeSync(log);
    await expect.poll(async () => {
      try { return (await fetch(url + "/api/health", { signal: AbortSignal.timeout(1_000) })).ok; } catch { return false; }
    }, poll).toBe(true);
    expect(await current()).toMatchObject({ surface: "remote", remoteDesktopId: right, modelSelection: selection(modelAlpha) });
    expect(await current(other.threadId)).not.toHaveProperty("surface");
    await verifyDispatch(await start(topic, "@Alpha Apply the saved screen after reboot"), modelAlpha, 3);
    await finish(topic);
    await patch({ modelSelection: null });
    expect(await current()).not.toHaveProperty("modelSelection");
    expect(await current()).toMatchObject({ surface: "remote", remoteDesktopId: right });
    await verifyDispatch(await start(topic, "@Beta Follow the responder's model again"), modelBeta, 3);
    await finish(topic);

    await patch({ modelSelection: selection(override) });
    await patch({ surface: null });
    expect(await current()).not.toHaveProperty("surface");
    expect(await current()).not.toHaveProperty("remoteDesktopId");
    expect(await current()).toMatchObject({ modelSelection: selection(override) });
    await verifyDispatch(await start(topic, "@Alpha Follow the responder's computer again"), override, 2);
    await finish(topic);
    expect((await history()).messages.some((line) => line.kind === "text" && line.from?.botId === alpha)).toBe(true);
    expect((await history()).messages.some((line) => line.kind === "text" && line.from?.botId === beta)).toBe(true);

    await verifyDispatch(await start(topic, "@Alpha Wait while I change this topic again"), override, 2);
    await patch({ modelSelection: selection(modelBeta), surface: "remote", remoteDesktopId: right });
    expect((await current())?.steerInstanceId).toBeNull();
    const next = await send(topic, "@Alpha Read this after the settings change");
    expect(next.queued).toBe(true);
    expect(await api("POST", `${base}/queue/${next.queueId}/steer`, { threadId: topic })).toMatchObject({ queued: true });
    rmSync(fixtureDumpPath);
    writeFileSync(gate, "ready");
    const queuedEngine = await runningEngine();
    expect(queuedEngine.argv[queuedEngine.argv.indexOf("--model") + 1]).toBe(modelBeta);
    await finish(topic);

    await api("PATCH", `/api/bots/${beta}`, { computer: "off" });
    await send(topic, "@Beta Attempt to use the selected computer with computer access off");
    await expect.poll(async () => (await history()).messages.some((line) => line.tool?.name.includes("computer access is Off")), poll).toBe(true);
  } finally {
    writeFileSync(gate, "ready");
    await waitForExit(restarted, { signal: "SIGTERM" });
    await fixture?.close();
    await Promise.all(screens.map(screen => new Promise<void>(resolve => screen.close(() => resolve()))));
    await removeTempDir(folder);
  }
}, 180_000);
