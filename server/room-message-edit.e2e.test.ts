import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import type { Message } from "./store.ts";

it("edits the latest room message as another version and returns to the original reply", async () => {
  const fixture = await launchVerificationServer();
  const { url } = fixture.info;
  const api = async <Result>(path: string, body?: Record<string, unknown>, status = 200) => {
    const response = await fetch(url + path, {
      headers: { origin: url, "content-type": "application/json" },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    const result = await response.json() as Result;
    expect(response.status, `${path}: ${JSON.stringify(result)}`).toBe(status);
    return result;
  };
  try {
    const { bot } = await api<{ bot: { id: string } }>("/api/bots", { name: "Editor" }, 201);
    const { group } = await api<{ group: { id: string; threadId: string } }>("/api/groups", {
      name: "Editing fixture", memberIds: [bot.id],
      setup: { bulletin: "", defaultResponder: { kind: "member", botId: bot.id } },
    }, 201);
    const { threadId } = group;
    const path = `/api/groups/${group.id}/messages`;
    const page = () => api<{ messages: Message[]; activeLeafId: string }>(`/api/threads/${threadId}/messages`);
    const settled = () => runControlOmb(["wait", "--channel", group.id, "--timeout", "30", "--url", url]);
    const { message: original } = await api<{ message: Message }>(path, { threadId, text: "Original question" }, 202);
    expect(await settled()).toMatchObject({ status: "settled" });
    const before = await page();
    const firstAnswer = before.messages.find((line) => line.role === "bot" && line.kind === "text" && line.from?.botId === bot.id);
    expect(firstAnswer).toBeDefined();

    const edit = { threadId, editedMessageId: original.id, text: "Updated question", sendId: "room_edit_first_0123456789" };
    const { message: revision } = await api<{ message: Message }>(path, edit, 202);
    expect(revision).toMatchObject({ parentId: original.parentId, text: edit.text });
    expect(revision.id).not.toBe(original.id);
    expect(await api(path, edit, 202)).toMatchObject({ message: { id: revision.id } });
    expect(await settled()).toMatchObject({ status: "settled" });
    const after = await page();
    expect(after.messages.filter((line) => line.sendId === edit.sendId)).toHaveLength(1);
    expect(after.messages).toEqual(expect.arrayContaining([original, firstAnswer]));
    expect(after.activeLeafId).not.toBe(before.activeLeafId);
    expect(await api(path, { ...edit, text: "A stale edit", sendId: "room_edit_stale_0123456789" }, 409)).toHaveProperty("error");

    const switchPath = `/api/groups/${group.id}/tasks/${threadId}/active-branch`;
    expect(await api(switchPath, { messageId: original.id })).toMatchObject({ activeLeafId: before.activeLeafId });
    expect((await page()).activeLeafId).toBe(before.activeLeafId);
    const response = await api<{ message: Message }>(path, { threadId, text: "Back to the original version" }, 202);
    expect(response.message.parentId).toBe(before.activeLeafId);
    expect(await settled()).toMatchObject({ status: "settled" });
  } finally {
    await fixture.close();
  }
}, 120_000);
