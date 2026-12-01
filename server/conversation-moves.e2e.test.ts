import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "rfb2";
import { expect, it } from "vitest";
import { launchVerificationServer, verificationServerArgs, verificationServerEnvironment, type VerificationServer } from "../scripts/control-omb.ts";
import type { ConversationMovePreview, WireBot, WireGroup, WireMessage, WireTask } from "../shared/wire.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";

it.skipIf(process.platform === "win32")("moves idle conversations in both directions with durable identity, reply ownership and access", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omb-conversation-moves-")));
  const old = join(root, "old"), next = join(root, "next"), gate = join(root, "finish");
  const prompts = join(root, "prompts.jsonl");
  const file = "./report.md", reply = `[Report](${file})`;
  for (const [folder, content] of [[old, "old report"], [next, "new report"]]) {
    mkdirSync(folder);
    writeFileSync(join(folder, file), content);
  }
  const env = {
    FAKE_CLAUDE_RELEASE: gate,
    FAKE_CLAUDE_PROMPTS: prompts,
    FAKE_CLAUDE_TOOL_CALLS: JSON.stringify([{ name: "Bash", hold: true }]),
    FAKE_CLAUDE_REPLIES: JSON.stringify(Array(32).fill(reply)),
    FAKE_CLAUDE_REPLY_STATE: join(root, "replies"),
  };
  const screen = createServer({ width: 2, height: 2, password: "move-fixture" }, () => {});
  let fixture: VerificationServer | undefined;
  let restarted: ChildProcess | undefined;
  const poll = { timeout: 25_000, interval: 150 };
  try {
    fixture = await launchVerificationServer(env);
    const { info: { url, dataDir, logPath }, fixtureDumpPath } = fixture;
    const request = (method: string, path: string, body?: unknown, token?: string) => fetch(url + path, {
      method, headers: { origin: url, "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000),
    });
    const api = async <T>(method: string, path: string, body?: unknown, status = 200, token?: string): Promise<T> => {
      const result = await request(method, path, body, token);
      const payload = await result.json() as T;
      expect(result.status, `${method} ${path}: ${result.status === status ? "" : JSON.stringify(payload)}`).toBe(status);
      return payload;
    };
    const createBot = async (name: string) => (await api<{ bot: WireBot }>("POST", "/api/bots",
      { name, useDefaults: false, settings: { computer: "off", browser: true, approvalMode: "ask" } }, 201)).bot;
    const alpha = await createBot("Alpha"), beta = await createBot("Beta");
    const port = await new Promise<number>((resolve) =>
      screen.listen(0, "127.0.0.1", () => resolve((screen.address() as { port: number }).port)));
    const { desktop } = await api<{ desktop: { id: string } }>("POST", "/api/remote-desktops",
      { kind: "vnc", name: "Move fixture", host: "127.0.0.1", port, password: "move-fixture" }, 201);
    for (const bot of [alpha, beta]) {
      await api("PATCH", `/api/bots/${bot.id}`, { computer: "remote", remoteDesktopId: desktop.id });
    }
    const createRoom = async (name: string, memberIds: string[]) => (await api<{ group: WireGroup }>("POST", "/api/groups",
      { name, memberIds, setup: { bulletin: "", defaultResponder: { kind: "everyone" } } }, 201)).group;
    const group = await createRoom("Move lab", [alpha.id, beta.id]);
    await createRoom("Wrong room", [beta.id]);
    const route = `/api/groups/${group.id}`;
    const directRoute = `/api/bots/${alpha.id}`;
    const { task } = await api<{ task: WireTask }>("POST", `${directRoute}/tasks`, { title: "Move fixture", cwd: old }, 201);
    const id = task.threadId;
    const moves = (threadId: string) => `/api/threads/${threadId}/move`;
    const preview = (threadId: string) => api<ConversationMovePreview>("GET", moves(threadId));
    const postMove = async (threadId: string, targetId: string, operationId: string) => {
      const { sourceId, revision } = await preview(threadId);
      const body = { sourceId, revision, operationId, targetId };
      expect(await api("POST", moves(threadId), body)).toEqual({ threadId, ownerId: targetId });
      return body;
    };
    const history = (threadId: string, token?: string, status = 200) => api<{ messages: WireMessage[] }>("GET",
      `/api/threads/${threadId}/messages?limit=120`, undefined, status, token).then((result) => result.messages);
    const snapshot = (token?: string) => api<{ bots: WireBot[]; groups: WireGroup[] }>("GET", "/api/bots?messages=0", undefined, 200, token);
    const topic = async (threadId: string) => (await snapshot()).groups.find((room) => room.id === group.id)?.tasks?.find((item) => item.threadId === threadId);
    const waitReply = async (threadId: string, count: number) => {
      try {
        await expect.poll(async () => (await history(threadId)).filter((line) => line.kind === "text" && line.text === reply).length, poll).toBe(count);
      } catch (cause) {
        throw new Error((await history(threadId)).map((line) => line.tool?.name ?? line.text ?? line.kind).join("\n"), { cause });
      }
    };
    const upload = await fetch(`${url}/api/files?name=fixture.txt`, { method: "POST", headers: { origin: url, "content-type": "text/plain" }, body: "attached evidence" });
    expect(upload.status).toBe(201);
    const attachment = await upload.json() as { path: string };

    const modelSelection = { instanceId: "claude", model: "claude-opus-4-8" };
    const makeChoice = await api<{ code: string }>("POST", "/api/auth/pairing", { label: "Read fixture", scopes: ["client"] });
    const { token } = await api<{ token: string }>("POST", "/api/auth/pair", { code: makeChoice.code });

    expect(await preview(id)).toMatchObject({ targets: [{ id: group.id }], responder: { id: alpha.id } });
    await api("POST", `${directRoute}/messages`, { threadId: id, text: `Read this file\n\n<attached-file path="${attachment.path}" name="fixture.txt" />` }, 202);
    await expect.poll(() => existsSync(fixtureDumpPath), poll).toBe(true);
    await api("GET", moves(id), undefined, 409);
    writeFileSync(gate, "ready");
    await waitReply(id, 1);
    await expect.poll(async () => (await snapshot()).bots.find((bot) => bot.id === alpha.id)?.tasks?.find((item) => item.threadId === id)?.busy, poll).toBe(false);
    await api("PATCH", `${directRoute}/tasks/${id}`, { cwd: next });
    await api("PATCH", `${directRoute}/tasks/${id}`, { modelSelection, surface: "remote", remoteDesktopId: desktop.id });
    const beforeMove = await history(id);
    const prior = beforeMove.find((line) => line.text === reply)!;
    const uploadLine = beforeMove.find((line) => line.role === "user" && line.text?.includes("attached-file"))!;
    const downloadAttachment = (as?: string) => request("POST", `/api/threads/${id}/messages/${uploadLine.id}/file`, { path: attachment.path }, as);
    const into = await postMove(id, group.id, "move-in");
    expect(await api("POST", moves(id), into)).toEqual({ threadId: id, ownerId: group.id });
    expect(await topic(id)).toMatchObject({ pinnedCwd: old, nextCwd: next, modelSelection, surface: "remote", remoteDesktopId: desktop.id, conversationMove: { botId: alpha.id } });
    expect((await snapshot()).bots.find((bot) => bot.id === alpha.id)?.tasks?.some((item) => item.threadId === id)).toBe(false);
    expect((await history(id, token)).find((line) => line.id === prior.id)?.from?.botId).toBe(alpha.id);
    const fileResponse = await request("POST", `/api/threads/${id}/messages/${prior.id}/file`, { path: file });
    expect(await fileResponse.text()).toBe("old report");
    expect(await (await downloadAttachment(token)).text()).toBe("attached evidence");
    await api("POST", moves(id), into, 403, token);

    await waitForExit(fixture.child, { signal: "SIGTERM" });
    const restartEnv = verificationServerEnvironment(env, dataDir, Number(new URL(url).port));
    const log = openSync(logPath, "a", 0o600);
    restarted = spawn(process.execPath, verificationServerArgs(restartEnv), {
      cwd: fileURLToPath(new URL("..", import.meta.url)), env: restartEnv, stdio: ["ignore", log, log],
    });
    closeSync(log);
    await expect.poll(async () => {
      try { return (await fetch(url + "/api/health", { signal: AbortSignal.timeout(1_000) })).ok; } catch { return false; }
    }, poll).toBe(true);
    expect(await api("POST", moves(id), into)).toEqual({ threadId: id, ownerId: group.id });
    await api("POST", `${route}/messages`, { threadId: id, text: "Continue the original work" }, 202);
    await waitReply(id, 2);
    await expect.poll(async () => (await topic(id))?.working, poll).toBe(false);
    const launch = JSON.parse(readFileSync(fixtureDumpPath, "utf8")) as { cwd: string; argv: string[] };
    expect(launch.cwd).toBe(next);
    expect(launch.argv[launch.argv.indexOf("--model") + 1]).toBe(modelSelection.model);
    expect((await history(id)).filter((line) => line.text === reply).map((line) => line.from?.botId)).toEqual([alpha.id, alpha.id]);

    const sendRoom = (text: string, replyToId?: string) =>
      api("POST", `${route}/messages`, { threadId: id, text, replyToId }, 202);
    const readPrompt = (request: string) => {
      const prompt = readFileSync(prompts, "utf8").trimEnd().split("\n").findLast((line) => line.includes(request));
      expect(prompt, `engine dispatch for ${request}`).toBeDefined();
      return prompt!;
    };
    const assertReplies = async (expected: string[]) => {
      await waitReply(id, expected.length);
      await expect.poll(async () => (await topic(id))?.working, poll).toBe(false);
      expect((await history(id)).filter((line) => line.text === reply).map((line) => line.from?.botId)).toEqual(expected);
    };

    expect(readPrompt("Continue the original work")).toContain("Read this file");
    await sendRoom("@Beta comment on this", uploadLine.id);
    await assertReplies([alpha.id, alpha.id, beta.id]);
    expect(readPrompt("@Beta comment on this")).toContain("Continue the original work");
    expect(readPrompt("@Beta comment on this")).not.toContain("Read this file");
    expect(readPrompt("@Beta comment on this")).not.toContain("fixture.txt");
    await sendRoom("@everyone please reply");
    await assertReplies([alpha.id, alpha.id, beta.id, alpha.id, beta.id]);

    const executionRoute = `${route}/tasks/${id}/execution`;
    await api("PATCH", executionRoute, { followRoomRules: true, sharePrivateHistory: true });
    expect(await topic(id)).toMatchObject({ conversationMove: { followRoomRules: true, sharePrivateHistory: true } });
    await sendRoom("Follow the room default");
    await assertReplies([alpha.id, alpha.id, beta.id, alpha.id, beta.id, alpha.id, beta.id]);
    expect(readPrompt("Follow the room default")).toContain("Read this file");
    await api("PATCH", executionRoute, { followRoomRules: false, sharePrivateHistory: false });
    await sendRoom("@Beta check the new settings", uploadLine.id);
    const delivered = [alpha.id, alpha.id, beta.id, alpha.id, beta.id, alpha.id, beta.id, beta.id];
    await assertReplies(delivered);
    expect(readPrompt("@Beta check the new settings")).not.toContain("Read this file");

    await api("PATCH", route, { memberIds: [alpha.id] });
    await sendRoom("@Beta unavailable?");
    const unavailable = await history(id);
    expect(unavailable.some((line) => line.tool?.name?.includes("Beta") && line.tool.ok === false)).toBe(true);
    await assertReplies(delivered);
    await api("PATCH", route, { memberIds: [alpha.id, beta.id] });

    const stopBeta = async (text: string) => {
      rmSync(gate, { force: true });
      const before = new Set((await history(id)).map(({ id: messageId }) => messageId));
      await sendRoom(text);
      await expect.poll(async () => (await history(id)).some((line) =>
        !before.has(line.id) && line.tool?.name === "Bash"), poll).toBe(true);
      await api("POST", `${route}/interrupt`, { threadId: id });
      await expect.poll(async () => (await topic(id))?.working, poll).toBe(false);
      const stop = (await history(id)).findLast((line) => !before.has(line.id) && line.canContinue);
      expect(stop?.from?.botId).toBe(beta.id);
      writeFileSync(gate, "ready");
      return `/api/threads/${id}/messages/${stop!.id}/continue`;
    };
    const resumeBeta = await stopBeta("@Beta start this turn");
    await api("POST", resumeBeta, undefined, 202);
    await assertReplies([...delivered, beta.id]);
    expect(JSON.parse(readFileSync(fixtureDumpPath, "utf8")).cwd).toBe(next);
    expect(readPrompt("Resume the stopped turn below")).toContain("@Beta start this turn");
    expect(readPrompt("Resume the stopped turn below")).not.toContain("Read this file");

    const native = group.threadId;
    await api("POST", `${route}/messages`, { threadId: native, text: "@Beta Reply first" }, 202);
    await waitReply(native, 1);
    await expect.poll(async () => (await topic(native))?.working, poll).toBe(false);
    expect(await preview(native)).toMatchObject({ targets: [{ id: beta.id }], responder: { id: beta.id } });
    await postMove(native, beta.id, "first-responder");
    expect((await snapshot()).bots.find((bot) => bot.id === beta.id)?.tasks?.some((item) => item.threadId === native)).toBe(true);
    await postMove(native, group.id, "native-back-to-room");
    const { task: empty } = await api<{ task: WireTask }>("POST", `${route}/tasks`, { title: "No replies" }, 201);
    expect((await preview(empty.threadId)).targets.map(({ id: value }) => value)).toEqual([alpha.id, beta.id]);
    await postMove(empty.threadId, beta.id, "chosen-responder");

    const stoppedBeforeMove = await stopBeta("@Beta take another turn");
    await api("PATCH", `${route}/tasks/${id}`, { cwd: old });
    await api("PATCH", route, { memberIds: [beta.id] });
    expect(await topic(id)).toMatchObject({ conversationMove: { paused: "left" } });
    await api("POST", `${route}/messages`, { threadId: id, text: "Who still replies?" }, 409);
    expect(await preview(id)).toMatchObject({ responder: { id: alpha.id } });
    await postMove(id, alpha.id, "move-out");
    expect(await topic(id)).toBeUndefined();
    expect(await api("POST", stoppedBeforeMove, undefined, 409)).toMatchObject({ code: "stopped_turn_bot_changed" });
    await api("POST", moves(id), into, 409);
    const saved = (await snapshot()).bots.find((bot) => bot.id === alpha.id)?.tasks?.find((item) => item.threadId === id);
    expect(saved).toMatchObject({ cwd: next, nextCwd: old, modelSelection, surface: "remote", remoteDesktopId: desktop.id, conversationMove: { previousOwners: [alpha.id, group.id] } });
    await history(id, token, 404);
    expect((await downloadAttachment(token)).status).toBe(404);
    expect((await snapshot(token)).bots.find((bot) => bot.id === alpha.id)?.tasks?.some((item) => item.threadId === id)).toBe(false);
    expect((await downloadAttachment()).status).toBe(200);

    await api("DELETE", directRoute);
    const archive = (await snapshot()).groups.find((room) => room.threadId === id);
    expect(archive).toMatchObject({ historyArchive: true, tasks: [{ conversationMove: { botId: alpha.id, paused: "deleted" } }] });
    expect((await history(id)).find((line) => line.id === prior.id)?.from?.botId).toBe(alpha.id);
    const oldFile = await request("POST", `/api/threads/${id}/messages/${prior.id}/file`, { path: file });
    expect(oldFile.status).toBe(200);
    expect(await oldFile.text()).toBe("old report");
    expect(await (await downloadAttachment()).text()).toBe("attached evidence");
    await api("POST", `/api/groups/${archive!.id}/messages`, { threadId: id, text: "New message" }, 409);
    await api("POST", `/api/threads/${id}/messages/${prior.id}/reactions`, { emoji: "👍" }, 409);
    await history(id, token, 404);
    expect((await downloadAttachment(token)).status).toBe(404);
    await api("DELETE", `/api/bots/${beta.id}`);
    expect(await topic(native)).toMatchObject({ conversationMove: { botId: beta.id, paused: "deleted" } });
    expect((await history(native)).some((line) => line.text === reply)).toBe(true);
    await api("POST", `${route}/messages`, { threadId: native, text: "New message" }, 409);
    await api("PATCH", `${route}/tasks/${native}`, { cwd: old }, 409);
    await api("PATCH", `${route}/tasks/${native}/execution`, { modelSelection: null }, 409);
    await api("POST", `${route}/tasks/${native}/forks`, { latest: true }, 409);
  } finally {
    rmSync(gate, { force: true });
    await waitForExit(restarted, { signal: "SIGTERM" });
    await fixture?.close();
    if (screen.listening) await new Promise<void>((resolve) => screen.close(() => resolve()));
    await removeTempDir(root);
  }
}, 180_000);
