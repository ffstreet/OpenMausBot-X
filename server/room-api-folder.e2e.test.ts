import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer } from "../scripts/control-omb.ts";
import type { WireBot, WireGroup, WireMessage } from "../shared/wire.ts";

it("runs an explicit API model without consuming a pending room folder change", async () => {
  const inputs: string[] = [];
  const provider = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "fixture-api-model" }] }));
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    inputs.push(body);
    res.writeHead(200, { "content-type": "text/event-stream" }).end(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Fixture API replied" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
    );
  });
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const port = (provider.address() as { port: number }).port;
  const folders = realpathSync(mkdtempSync(join(tmpdir(), "omb-api-room-folders-")));
  let fixture: Awaited<ReturnType<typeof launchVerificationServer>> | undefined;
  try {
    fixture = await launchVerificationServer({ FAKE_CLAUDE_REPLIES: JSON.stringify(["First native reply", "Second native reply"]) });
    const { info: { url }, fixtureDumpPath } = fixture;
    const api = async <T = unknown>(method: string, path: string, body?: unknown, status = 200): Promise<T> => {
      const res = await fetch(url + path, { method, headers: { origin: url, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(12000) });
      const payload = await res.json();
      expect(res.status, `${method} ${path}: ${JSON.stringify(payload)}`).toBe(status);
      return payload as T;
    };
    const oldFolder = join(folders, "folder-before"), nextFolder = join(folders, "folder-after");
    mkdirSync(oldFolder); mkdirSync(nextFolder);
    const apiModel = { instanceId: "openaiCompat", model: "fixture-api-model" };
    const nativeModel = { instanceId: "claude", model: "claude-opus-4-8" };
    await api("PATCH", "/api/config", { openaiCompat: { key: "fixture-only", url: `http://127.0.0.1:${port}/v1`, model: apiModel.model } });
    await api("POST", "/api/keys/test", { provider: apiModel.instanceId });
    await api("POST", `/api/instances/${apiModel.instanceId}/refresh-models`, {});
    await api("PATCH", `/api/instances/${apiModel.instanceId}`, { tools: false });
    const { bot } = await api<{ bot: WireBot }>("POST", "/api/bots", {
      name: "Folder bot", useDefaults: false, modelSelection: nativeModel,
      settings: { approvalMode: "ask", computer: "off", browser: false },
    }, 201);
    const { group } = await api<{ group: WireGroup }>("POST", "/api/groups", { name: "Folder room", memberIds: [bot.id] }, 201);
    const groupPath = `/api/groups/${group.id}`;
    const taskPath = `${groupPath}/tasks/${group.threadId}`;
    await api("PATCH", `${groupPath}/setup`, { action: "complete", bulletin: "", cwd: oldFolder, defaultResponder: { kind: "member", botId: bot.id } });
    const topic = async () => (await api<{ groups: WireGroup[] }>("GET", "/api/bots?messages=0")).groups
      .find(({ id }) => id === group.id)?.tasks?.find(({ threadId }) => threadId === group.threadId);
    const history = async () => (await api<{ messages: WireMessage[] }>("GET", `/api/threads/${group.threadId}/messages?limit=30`)).messages;
    const idle = () => expect.poll(async () => (await topic())?.working, { timeout: 18_000 }).toBe(false);
    const send = async (text: string) => {
      await api("POST", `${groupPath}/messages`, { threadId: group.threadId, text }, 202);
      await idle();
    };
    const nativeLaunch = () => JSON.parse(readFileSync(fixtureDumpPath, "utf8")) as { cwd: string; pid: number };
    await send("Start from the pinned folder");
    expect(await topic()).toMatchObject({ pinnedCwd: oldFolder });
    const firstLaunch = nativeLaunch();
    expect(firstLaunch.cwd).toBe(oldFolder);

    await api("PATCH", `/api/bots/${bot.id}`, { modelSelection: apiModel });
    await send("Verify an inherited API model on a pinned topic");
    expect(inputs.some((request) => request.includes("Verify an inherited API model"))).toBe(true);
    await api("PATCH", `/api/bots/${bot.id}`, { modelSelection: nativeModel });

    await api("PATCH", taskPath, { cwd: nextFolder });
    await api("PATCH", `${taskPath}/execution`, { modelSelection: apiModel });
    await send("Verify the explicit API model on this topic");
    const rows = await history();
    expect(rows.filter((row) => row.kind === "text" && row.text === "Fixture API replied"),
      rows.map((row) => row.tool?.name ?? row.text ?? row.kind).join("\n")).toHaveLength(2);
    expect(inputs.some((request) => request.includes("Verify the explicit API model"))).toBe(true);
    expect(nativeLaunch()).toMatchObject(firstLaunch);
    expect(await topic()).toMatchObject({ pinnedCwd: oldFolder, nextCwd: nextFolder, modelSelection: apiModel });

    await api("PATCH", `${taskPath}/execution`, { modelSelection: null });
    await send("Use the newly selected folder with the native engine");
    expect(await topic()).toMatchObject({ pinnedCwd: nextFolder });
    expect((await topic())?.nextCwd).toBeUndefined();
    expect(nativeLaunch()).toMatchObject({ cwd: nextFolder });
    expect(nativeLaunch().pid).not.toBe(firstLaunch.pid);
  } finally {
    await fixture?.close();
    rmSync(folders, { recursive: true, force: true });
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  }
}, 75_000);
