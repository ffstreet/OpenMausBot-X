import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import type { GroupTask, WireGroup, WireMessage, WireTask } from "../shared/wire.ts";

describe.skipIf(process.platform === "win32")("conversation working folder", () => {
  it("switches only the requested conversation and resolves historical links in their original folder", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "omb-conversation-folder-")));
    const old = join(root, "old");
    const next = join(root, "next");
    const gate = join(root, "finish");
    const file = "./same.md";
    const link = `[Shared report](${file})`;
    for (const [folder, content] of [[old, "old report"], [next, "new report"]]) {
      mkdirSync(folder);
      writeFileSync(join(folder, file), content);
    }

    const fixture = await launchVerificationServer({
      ...process.env,
      FAKE_CLAUDE_REPLIES: JSON.stringify(Array(12).fill(link)),
      FAKE_CLAUDE_REPLY_STATE: join(root, "replies"),
      FAKE_CLAUDE_TOOL_CALLS: JSON.stringify([{ name: "Bash", hold: true }]),
      FAKE_CLAUDE_RELEASE: gate,
    });
    const { url } = fixture.info;
    const { fixtureDumpPath } = fixture;
    const control = (...args: string[]) => runControlOmb([...args, "--url", url]) as Promise<any>;
    const request = (method: string, path: string, body?: unknown) => fetch(url + path, {
      method,
      headers: { origin: url, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const api = async <T>(method: string, path: string, body?: unknown) => {
      const response = await request(method, path, body);
      const result = await response.json();
      expect(response.ok, `${method} ${path}: ${JSON.stringify(result)}`).toBe(true);
      return result as T;
    };

    try {
      const bot = (await control("new-bot", "--name", "Folder probe")).bot;
      const direct = await api<{ task: WireTask }>("POST", `/api/bots/${bot.id}/tasks`, { title: "Folder test", cwd: old });
      const room = (await control("new-channel", "--name", "Folder room", "--members", bot.id)).channel;
      await api("PATCH", `/api/groups/${room.id}`, { cwd: old });
      const other = await api<{ group: WireGroup }>("POST", `/api/groups/${room.id}/tasks`, { title: "Other thread" });
      const group = () => api<{ groups: WireGroup[] }>("GET", "/api/bots?messages=0")
        .then(({ groups }) => groups.find(({ id }) => id === room.id)!);

      const download = async (threadId: string, messageId: string) => {
        const response = await request("POST", `/api/threads/${threadId}/messages/${messageId}/file`, { path: file });
        const text = await response.text();
        expect(response.ok, text).toBe(true);
        return text;
      };
      const readReplies = async (threadId: string) => {
        const { messages } = await api<{ messages: WireMessage[] }>("GET", `/api/threads/${threadId}/messages?limit=50`);
        return messages.filter((message) => message.role === "bot" && message.text === link);
      };
      const launched = () => JSON.parse(readFileSync(fixtureDumpPath, "utf8")) as { cwd: string; pid: number; argv: string[]; prompt: unknown };

      for (const setting of [
        { threadId: direct.task.threadId, endpoint: `/api/bots/${bot.id}/tasks/${direct.task.threadId}`,
          send: (text: string) => control("send", "--bot", bot.id, "--task", direct.task.threadId, "--text", text),
          wait: () => control("wait", "--bot", bot.id, "--task", direct.task.threadId, "--timeout", "25") },
        { threadId: room.activeTaskId as string, endpoint: `/api/groups/${room.id}/tasks/${room.activeTaskId}`,
          send: (text: string) => request("POST", `/api/groups/${room.id}/messages`, { threadId: room.activeTaskId, text }).then((r) => expect(r.ok).toBe(true)),
          wait: () => control("wait", "--channel", room.id, "--task", room.activeTaskId, "--timeout", "25") },
      ]) {
        const { threadId, endpoint, send, wait } = setting;
        expect((await request("PATCH", endpoint, { cwd: join(root, "missing") })).status).toBe(400);
        await send("First request in the original folder");
        await expect.poll(() => launched().cwd, { timeout: 15_000 }).toBe(old);
        const firstLaunch = launched();
        expect((await request("PATCH", endpoint, { cwd: next })).status).toBe(409);
        writeFileSync(gate, "finish");
        expect(await wait()).toMatchObject({ status: "settled" });
        const first = (await readReplies(threadId))[0]!;
        expect(first).toBeDefined();
        expect(await download(threadId, first.id)).toBe("old report");

        const changed = await api<{ task: WireTask | GroupTask }>("PATCH", endpoint, { cwd: next });
        expect(changed.task).toMatchObject({ threadId, nextCwd: next });
        expect(await download(threadId, first.id)).toBe("old report");
        await send("Second request in the new folder");
        expect(await wait()).toMatchObject({ status: "settled" });
        const secondLaunch = launched();
        expect(secondLaunch.cwd).toBe(next);
        expect(secondLaunch.pid).not.toBe(firstLaunch.pid);
        expect(secondLaunch.argv).not.toContain("--resume");
        expect(JSON.stringify(secondLaunch.prompt)).toContain("First request in the original folder");

        const replies = await readReplies(threadId);
        expect(replies).toHaveLength(2);
        expect(await download(threadId, first.id)).toBe("old report");
        expect(await download(threadId, replies[1]!.id)).toBe("new report");
        rmSync(gate);
      }

      const roomThreadId = room.activeTaskId as string;
      const roomHistory = () => api<{ messages: WireMessage[]; activeLeafId: string }>("GET", `/api/threads/${roomThreadId}/messages?limit=50`);
      const originalVersion = await roomHistory();
      const latestQuestion = originalVersion.messages.findLast(({ role }) => role === "user")!;
      const [oldReply, originalReply] = await readReplies(roomThreadId);
      writeFileSync(gate, "finish");
      const edit = await api<{ message: WireMessage }>("POST", `/api/groups/${room.id}/messages`, {
        threadId: roomThreadId,
        editedMessageId: latestQuestion.id,
        text: "Revised request in the new folder",
        sendId: "room_folder_edit_0123456789",
      });
      expect(edit.message.parentId).toBe(latestQuestion.parentId);
      expect(await control("wait", "--channel", room.id, "--task", roomThreadId, "--timeout", "25")).toMatchObject({ status: "settled" });
      expect(launched().cwd).toBe(next);
      const revisedReply = (await readReplies(roomThreadId)).find(({ id }) => id !== oldReply!.id && id !== originalReply!.id)!;
      expect(await download(roomThreadId, revisedReply.id)).toBe("new report");
      await api("POST", `/api/groups/${room.id}/tasks/${roomThreadId}/active-branch`, { messageId: latestQuestion.id });
      expect((await roomHistory()).activeLeafId).toBe(originalVersion.activeLeafId);
      expect(await download(roomThreadId, oldReply!.id)).toBe("old report");
      expect(await download(roomThreadId, originalReply!.id)).toBe("new report");

      const roomState = await group();
      expect(roomState.cwd).toBe(old);
      expect(roomState.tasks?.find(({ threadId }) => threadId === other.group.threadId)?.pinnedCwd).toBeUndefined();
    } finally {
      await fixture.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});
