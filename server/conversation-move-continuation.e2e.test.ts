import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "rfb2";
import { expect, it } from "vitest";
import { launchVerificationServer, type VerificationServer } from "../scripts/control-omb.ts";
import type { ModelSelection, ConversationMovePreview, WireBot, WireGroup, WireMessage, WireTask } from "../shared/wire.ts";
import { removeTempDir } from "./testing/cleanup.ts";

type EngineDump = { argv: string[]; cwd: string; prompt: unknown; mcpConfig: { mcpServers: { computer?: { env: { OMB_MCP_TOKEN_COMPUTER: string } } } } };
type ScreenReply = { result: { content: Array<{ data: string }> } };
const selection = (model: string): ModelSelection => ({ instanceId: "claude", model });

it.skipIf(process.platform === "win32")("continues stopped turns after moving between rooms and private chats", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "omb-move-continue-")));
  const oldFolder = join(folder, "old"), newFolder = join(folder, "new");
  mkdirSync(oldFolder);
  mkdirSync(newFolder);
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
  try {
    const ports = await Promise.all(screens.map(screen => new Promise<number>(resolve => {
      screen.listen(0, "127.0.0.1", () => resolve((screen.address() as { port: number }).port));
    })));
    fixture = await launchVerificationServer(env);
    const { info: { url }, fixtureDumpPath } = fixture;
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
    const room = `/api/groups/${group.id}`;
    await api("PATCH", `${room}/setup`, { action: "complete", bulletin: "", defaultResponder: { kind: "member", botId: alpha } });
    const direct = `/api/bots/${alpha}`;
    const history = async (id: string) => (await api<{ messages: WireMessage[] }>("GET", `/api/threads/${id}/messages?limit=50`)).messages;
    const busy = async (id: string, owner: string) => {
      const { bots, groups } = await api<{ bots: WireBot[]; groups: WireGroup[] }>("GET", "/api/bots?messages=0");
      return owner === room ? groups.find((item) => item.id === group.id)?.tasks?.find((task) => task.threadId === id)?.working
        : bots.find((item) => owner === `/api/bots/${item.id}`)?.tasks?.find((task) => task.threadId === id)?.busy;
    };
    let activeThread = "";
    const runningEngine = async () => {
      try {
        await expect.poll(() => existsSync(fixtureDumpPath), poll).toBe(true);
      } catch (cause) {
        const lines = await history(activeThread);
        throw new Error(lines.map((line) => line.text ?? line.tool?.name ?? line.kind).join("\n"), { cause });
      }
      return JSON.parse(readFileSync(fixtureDumpPath, "utf8")) as EngineDump;
    };
    const verifyDispatch = async (model: string, width: number, cwd: string) => {
      const dump = await runningEngine();
      expect.soft(dump.argv[dump.argv.indexOf("--model") + 1]).toBe(model);
      expect.soft(dump.cwd).toBe(cwd);
      const token = dump.mcpConfig.mcpServers.computer?.env.OMB_MCP_TOKEN_COMPUTER;
      expect(token).toBeTruthy();
      const shot = await api<ScreenReply>("POST", "/api/internal/computer/mcp", { method: "tools/call", params: { name: "screenshot" } }, 200, token);
      expect.soft(Buffer.from(shot.result.content[1].data, "base64").readUInt32BE(16)).toBe(width);
    };
    const send = async (owner: string, threadId: string, text: string) => {
      activeThread = threadId;
      rmSync(fixtureDumpPath, { force: true });
      await api("POST", `${owner}/messages`, { threadId, text }, 202);
    };
    const finish = async (owner: string, id: string) => {
      writeFileSync(gate, "ready");
      await expect.poll(() => busy(id, owner), poll).toBe(false);
      rmSync(gate);
    };
    const stop = async (owner: string, threadId: string) => {
      await api("POST", `${owner}/interrupt`, { threadId });
      await expect.poll(() => busy(threadId, owner), poll).toBe(false);
      const stopped = (await history(threadId)).findLast((line) => line.canContinue);
      expect(stopped).toBeDefined();
      rmSync(fixtureDumpPath);
      return `/api/threads/${threadId}/messages/${stopped!.id}/continue`;
    };
    const move = async (id: string, targetId: string, operationId: string) => {
      const route = `/api/threads/${id}/move`;
      const { sourceId, revision, targets, responder } = await api<ConversationMovePreview>("GET", route);
      expect(responder?.id).toBe(alpha);
      expect(targets.map(({ id }) => id)).toContain(targetId);
      expect(await api("POST", route, { sourceId, revision, operationId, targetId })).toEqual({ threadId: id, ownerId: targetId });
    };
    const picks = { modelSelection: selection(override), surface: "remote", remoteDesktopId: right };
    const topic = group.threadId;
    await api("PATCH", `${room}/tasks/${topic}`, { cwd: oldFolder });
    await api("PATCH", `${room}/tasks/${topic}/execution`, { modelSelection: selection(override) });
    await send(room, topic, "@Alpha Establish Alpha as the first reply");
    await verifyDispatch(override, 2, oldFolder);
    await finish(room, topic);
    await api("PATCH", `${room}/tasks/${topic}/execution`, { modelSelection: null });
    await send(room, topic, "@Alpha Inspect the old room desktop");
    await verifyDispatch(modelAlpha, 2, oldFolder);
    const resumePrivate = await stop(room, topic);
    await api("PATCH", `${room}/tasks/${topic}/execution`, picks);
    await api("PATCH", `${room}/tasks/${topic}`, { cwd: newFolder });
    await move(topic, alpha, "move-room-to-private");
    await api("POST", resumePrivate, undefined, 202);
    await verifyDispatch(modelAlpha, 2, oldFolder);
    await finish(direct, topic);
    await send(direct, topic, "Use the new private chat settings");
    await verifyDispatch(override, 3, newFolder);
    await finish(direct, topic);
    expect((await history(topic)).filter((line) => line.role === "user").map((line) => line.text)).toEqual([
      "@Alpha Establish Alpha as the first reply", "@Alpha Inspect the old room desktop", "Use the new private chat settings",
    ]);

    const { task } = await api<{ task: WireTask }>("POST", `${direct}/tasks`, {
      title: "Move a stopped private turn", cwd: oldFolder, modelSelection: selection(modelAlpha),
    }, 201);
    await send(direct, task.threadId, "Inspect the private desktop");
    await verifyDispatch(modelAlpha, 2, oldFolder);
    const resumeRoom = await stop(direct, task.threadId);
    await api("PATCH", direct, { computer: "remote", remoteDesktopId: right, modelSelection: selection(override) });
    await api("PATCH", `${direct}/tasks/${task.threadId}`, picks);
    await api("PATCH", `${direct}/tasks/${task.threadId}`, { cwd: newFolder });
    await move(task.threadId, group.id, "move-private-to-room");
    await api("POST", resumeRoom, undefined, 202);
    await verifyDispatch(modelAlpha, 2, oldFolder);
    await finish(room, task.threadId);
    await send(room, task.threadId, "@Beta Use your model in the new room folder");
    await verifyDispatch(modelBeta, 3, newFolder);
    await finish(room, task.threadId);
    await api("PATCH", `${room}/tasks/${task.threadId}/execution`, { modelSelection: selection(override) });
    await send(room, task.threadId, "@Beta Use the model selected for this topic");
    await verifyDispatch(override, 3, newFolder);
    await finish(room, task.threadId);
    const rejoined = await history(task.threadId);
    expect(rejoined.filter((line) => line.role === "user")).toHaveLength(3);
    expect(rejoined.filter((line) => line.role === "bot" && line.kind === "text" && line.turnTerminal)
      .map((line) => line.from?.botId)).toEqual([alpha, beta, beta]);
    await api("PATCH", direct, { computer: "remote", remoteDesktopId: left, modelSelection: selection(modelAlpha) });

    const { task: mismatch } = await api<{ task: WireTask }>("POST", `${room}/tasks`, { title: "Two responders" }, 201);
    await api("PATCH", `${room}/tasks/${mismatch.threadId}`, { cwd: oldFolder });
    await send(room, mismatch.threadId, "@Alpha Answer first");
    await verifyDispatch(modelAlpha, 2, oldFolder);
    await finish(room, mismatch.threadId);
    await send(room, mismatch.threadId, "@Beta Inspect the alternate desktop");
    await verifyDispatch(modelBeta, 3, oldFolder);
    const refuse = await stop(room, mismatch.threadId);
    await move(mismatch.threadId, alpha, "first-actual-reply-binds");
    expect.soft(await api("POST", refuse, undefined, 409)).toMatchObject({
      code: "stopped_turn_bot_changed", errorKey: "serverError.chat.stoppedTurnBotChanged",
      error: expect.stringContaining("Send a new message"),
    });
    expect(existsSync(fixtureDumpPath)).toBe(false);
    await send(direct, mismatch.threadId, "Start a new turn with Alpha");
    await verifyDispatch(modelAlpha, 2, oldFolder);
    await finish(direct, mismatch.threadId);
  } finally {
    await fixture?.close();
    await Promise.all(screens.filter((screen) => screen.listening).map(screen => new Promise<void>(resolve => screen.close(() => resolve()))));
    await removeTempDir(folder);
  }
}, 180_000);
