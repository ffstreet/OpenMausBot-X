import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import type { WireBot, WireGroup, WireMessage, WireTask } from "../shared/wire.ts";

it.skipIf(process.platform === "win32")("continues one stopped private or room turn once, in its original folder and with its saved tool result", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omb-stopped-continuation-")));
  const calls = join(root, "calls.json");
  const prompts = join(root, "prompts.jsonl");
  const previous = join(root, "original");
  const next = join(root, "next");
  mkdirSync(previous);
  mkdirSync(next);
  const script = {
    "Resume the stopped turn below": [
      { name: "Bash", input: { command: "printf 'resumed\\n' >> remaining.log" } },
    ],
    "Hold the companion turn": [
      { name: "Bash", hold: true, input: { command: "hold only the companion" }, output: "held" },
    ],
    "Start the stoppable": [
      { name: "Bash", input: { command: "printf 'once\\n' >> completed.log && printf 'operation receipt'" } },
      { name: "Bash", hold: true, input: { command: "never run the held command" }, output: "held" },
    ],
  };
  writeFileSync(calls, JSON.stringify(script));
  const fixture = await launchVerificationServer({
    ...process.env, FAKE_CLAUDE_TOOL_CALLS_FILE: calls, FAKE_CLAUDE_RUN_BASH: "1",
    FAKE_CLAUDE_RELEASE: join(root, "leave-unreleased"), FAKE_CLAUDE_PROMPTS: prompts,
    FAKE_CLAUDE_REPLY_FILE: join(root, "reply"), FAKE_CLAUDE_HELD_OPENING: "Partial report before the stop",
  });
  const { url } = fixture.info;
  const api = async <T>(method: string, path: string, body?: unknown, status = 200) => {
    const response = await fetch(url + path, {
      method, headers: { origin: url, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20_000),
    });
    const result = await response.json();
    expect(response.status, `${method} ${path}: ${JSON.stringify(result)}`).toBe(status);
    return result as T;
  };
  const wait = (kind: "bot" | "channel", ownerId: string, threadId: string) =>
    runControlOmb(["wait", `--${kind}`, ownerId, "--task", threadId, "--timeout", "25", "--url", url]);
  const cwdOfEngine = () => (JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")) as { cwd: string }).cwd;
  const enginePrompts = () => readFileSync(prompts, "utf8").trim().split("\n");
  const botFrom = async (name: string) => (await runControlOmb(["new-bot", "--name", name, "--url", url]) as { bot: WireBot }).bot;
  try {
    await api("PUT", "/api/config", { threads: { maxConcurrentPerBot: 2 } });
    const originalBot = await botFrom("Original speaker");
    const replacementBot = await botFrom("Replacement speaker");
    const { task: direct } = await api<{ task: WireTask }>("POST", `/api/bots/${originalBot.id}/tasks`, { title: "Stop and continue", cwd: previous }, 201);
    const { group } = await api<{ group: WireGroup }>("POST", "/api/groups", { name: "Stop and continue room", memberIds: [originalBot.id, replacementBot.id] }, 201);
    await api("PATCH", `/api/groups/${group.id}/setup`, {
      action: "complete", cwd: previous, bulletin: "", defaultResponder: { kind: "member", botId: originalBot.id },
    });

    const { task: companionDirect } = await api<{ task: WireTask }>(
      "POST", `/api/bots/${originalBot.id}/tasks`, { title: "Companion private turn", cwd: next }, 201,
    );
    const { task: companionRoom } = await api<{ task: { threadId: string } }>(
      "POST", `/api/groups/${group.id}/tasks`, { title: "Companion room turn", activate: false }, 201,
    );
    const directChat = { kind: "bot" as const, ownerId: originalBot.id, threadId: direct.threadId, base: `/api/bots/${originalBot.id}` };
    const roomChat = { kind: "channel" as const, ownerId: group.id, threadId: group.threadId, base: `/api/groups/${group.id}` };

    for (const chat of [directChat, roomChat]) {
      const { kind, ownerId, threadId, base } = chat;
      const history = async () => (await api<{ messages: WireMessage[] }>("GET", `/api/threads/${threadId}/messages?limit=75`)).messages;
      const completeFile = join(previous, "completed.log");
      const resumeFile = join(previous, "remaining.log");
      const source = `Start the stoppable ${kind} request`;
      writeFileSync(join(root, "reply"), `Original continuation result for ${kind}`);
      const sent = await api<{ message: WireMessage }>("POST", `${base}/messages`, { threadId, text: source }, 202);
      await expect.poll(async () => (await history()).some((line) => line.tool?.input?.includes("never run the held command")), { timeout: 20_000 }).toBe(true);
      expect(readFileSync(completeFile, "utf8")).toBe("once\n");
      expect(cwdOfEngine()).toBe(previous);

      const registry = join(fixture.info.dataDir, "groups.json");
      const blockRoomSave = kind === "channel";
      if (blockRoomSave) {
        renameSync(registry, `${registry}.saved`);
        mkdirSync(registry);
      }
      try {
        await api("POST", `${base}/interrupt`, { threadId });
        expect(await wait(kind, ownerId, threadId)).toMatchObject({ status: "settled" });
        if (blockRoomSave) {
          const { bots } = await api<{ bots: WireBot[] }>("GET", "/api/bots?messages=0");
          expect(bots.find((bot) => bot.id === originalBot.id)?.busy).toBe(false);
        }
      } finally {
        if (blockRoomSave) {
          rmdirSync(registry);
          renameSync(`${registry}.saved`, registry);
        }
      }
      const before = await history();
      const stopped = before.find((line) => line.canContinue);
      expect(stopped, kind).toBeTruthy();
      const partial = before.find((line) => line.text === "Partial report before the stop");
      expect(partial).toBeDefined();
      const completed = before.find((line) => line.tool?.output?.includes("operation receipt"));
      expect(completed).toMatchObject({ tool: { ok: true } });

      await api("PATCH", `${base}/tasks/${threadId}`, { cwd: next });
      if (kind === "channel") await api("PATCH", `/api/groups/${group.id}`, { defaultResponder: { kind: "member", botId: replacementBot.id } });

      const resume = () => fetch(`${url}/api/threads/${threadId}/messages/${stopped!.id}/continue`, {
        method: "POST", headers: { origin: url }, signal: AbortSignal.timeout(20_000),
      });
      const companion = kind === "bot"
        ? { ...roomChat, threadId: companionRoom.threadId }
        : { ...directChat, threadId: companionDirect.threadId };
      await api("POST", `${companion.base}/messages`, { threadId: companion.threadId, text: "Hold the companion turn" }, 202);
      const companionHistory = () => api<{ messages: WireMessage[] }>("GET", `/api/threads/${companion.threadId}/messages?limit=50`);
      await expect.poll(async () => (await companionHistory()).messages.some(
        (line) => line.tool?.input?.includes("hold only the companion"),
      ), { timeout: 20_000 }).toBe(true);
      await api("PUT", "/api/config", { threads: { maxConcurrentPerBot: 1 } });
      expect((await resume()).status).toBe(409);
      expect((await history()).find((line) => line.id === stopped!.id)?.canContinue).toBe(true);
      await api("PUT", "/api/config", { threads: { maxConcurrentPerBot: 2 } });

      const duplicateClicks = await Promise.all([resume(), resume()]);
      expect(duplicateClicks.map((response) => response.status).sort()).toEqual([200, 202]);
      expect((await Promise.all(duplicateClicks.map((response) => response.json() as Promise<{ outcome: string }>))).map((result) => result.outcome).sort())
        .toEqual(["already-continued", "continuing"]);
      expect(await wait(kind, ownerId, threadId)).toMatchObject({ status: "settled" });

      const after = await history();
      expect(after.filter(({ role }) => role === "user").map(({ id }) => id)).toEqual([sent.message.id]);
      expect(after.filter((line) => line.canContinue)).toEqual([]);
      expect(after).toContainEqual(completed);
      expect(after).toContainEqual(partial);
      const reply = after.find((line) => line.role === "bot" && line.text === `Original continuation result for ${kind}`);
      expect(reply).toBeDefined();
      if (kind === "channel") expect(reply?.from?.botId).toBe(originalBot.id);
      expect(cwdOfEngine()).toBe(previous);
      expect(readFileSync(completeFile, "utf8")).toBe("once\n");
      expect(readFileSync(resumeFile, "utf8")).toBe("resumed\n");
      expect(existsSync(join(next, "remaining.log"))).toBe(false);
      const promptCount = enginePrompts().length;
      const retry = await resume();
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({ outcome: "already-continued" });
      expect(enginePrompts()).toHaveLength(promptCount);
      const continuation = enginePrompts().filter((prompt) => prompt.includes("Resume the stopped turn below") && prompt.includes(source));
      expect(continuation).toHaveLength(1);
      expect(continuation[0]).toContain("operation receipt");
      expect(continuation[0]).toContain("Partial report before the stop");
      expect(continuation[0]).toContain("Never repeat completed actions");

      await api("POST", `${companion.base}/interrupt`, { threadId: companion.threadId });
      expect(await wait(companion.kind, companion.ownerId, companion.threadId)).toMatchObject({ status: "settled" });
      writeFileSync(calls, JSON.stringify({}));
      await api("POST", `${base}/messages`, { threadId, text: `Run a new ${kind} request` }, 202);
      expect(await wait(kind, ownerId, threadId)).toMatchObject({ status: "settled" });
      expect(cwdOfEngine()).toBe(next);
      writeFileSync(calls, JSON.stringify(script));
      rmSync(completeFile);
      rmSync(resumeFile);
    }
  } finally {
    await fixture.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);
