import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import type { WireGroup } from "../shared/wire.ts";

type Message = { role: string; kind: string; text?: string; tool?: { name?: string; ok?: boolean }; from?: { botId: string } };

describe.skipIf(process.platform === "win32")("parallel room threads", () => {
  it("shares the per-bot limit across private and room threads, while Stop and message order stay scoped to each thread", async () => {
    const gateDir = mkdtempSync(join(tmpdir(), "omb-parallel-threads-"));
    const gate = join(gateDir, "finish.gate");
    const fixture = await launchVerificationServer({
      ...process.env,
      FAKE_CLAUDE_MODE: "slow",
      FAKE_CLAUDE_SLOW_FINISH_GATE: gate,
    });
    const { url } = fixture.info;
    const control = (...args: string[]) => runControlOmb([...args, "--url", url]) as Promise<any>;
    const api = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(url + path, {
        method,
        headers: body === undefined ? undefined : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const result = await response.json() as any;
      expect(response.ok, `${method} ${path}: ${JSON.stringify(result)}`).toBe(true);
      return result;
    };
    const fleet = async () => await api("GET", "/api/bots?messages=0") as { bots: Array<{ id: string; busy?: boolean; tasks?: Array<{ threadId: string; busy?: boolean }> }>; groups: WireGroup[] };
    const room = async (id: string) => (await fleet()).groups.find((group) => group.id === id)!;
    const task = async (roomId: string, threadId: string) => (await room(roomId)).tasks?.find((item) => item.threadId === threadId);
    const messages = async (threadId: string) => (await api("GET", `/api/threads/${threadId}/messages?limit=50`)).messages as Message[];
    const replied = async (threadId: string, botId: string) =>
      (await messages(threadId)).some((message) => message.role === "bot" && message.kind === "text" && message.from?.botId === botId);
    const newThread = async (roomId: string, title: string) => (await api("POST", `/api/groups/${roomId}/tasks`, { title })).group.threadId as string;
    const send = (roomId: string, threadId: string, text: string) => api("POST", `/api/groups/${roomId}/messages`, { text, threadId });
    const POLL = { timeout: 30_000, interval: 100 };

    try {
      await api("PUT", "/api/config", { threads: { maxConcurrentPerBot: 2 } });
      const xena = (await control("new-bot", "--name", "Xena")).bot;
      const yuri = (await control("new-bot", "--name", "Yuri")).bot;

      const solo = (await control("new-channel", "--name", "Solo room", "--members", xena.id)).channel;
      const soloFirst = solo.activeTaskId as string;
      const soloSecond = await newThread(solo.id, "Second");
      const soloThird = await newThread(solo.id, "Third");
      const waiting = (threadId: string) => expect.poll(async () => (await messages(threadId)).some((message) =>
        message.kind === "activity" && message.tool?.name?.includes("is finishing another conversation")), POLL).toBe(true);
      const currentSpeaker = async (threadId: string) => (await task(solo.id, threadId))?.busyBotId;
      const stopRoom = (threadId: string) => api("POST", `/api/groups/${solo.id}/interrupt`, { threadId });

      await Promise.all([
        send(solo.id, soloFirst, "First thread work"),
        send(solo.id, soloSecond, "Second thread work"),
      ]);
      await expect.poll(async () => [await currentSpeaker(soloFirst), await currentSpeaker(soloSecond)], POLL)
        .toEqual([xena.id, xena.id]);
      expect(await send(solo.id, soloSecond, "Next message in the second thread")).toMatchObject({ queued: true });
      expect((await messages(soloSecond)).some((message) => message.text === "Next message in the second thread")).toBe(false);

      await send(solo.id, soloThird, "Third thread work");
      await waiting(soloThird);
      expect(await task(solo.id, soloThird)).toMatchObject({ working: true, busyBotId: null });
      await stopRoom(soloFirst);
      await expect.poll(async () => (await task(solo.id, soloFirst))?.working, POLL).toBe(false);
      await expect.poll(() => currentSpeaker(soloThird), POLL).toBe(xena.id);
      expect(await currentSpeaker(soloSecond)).toBe(xena.id);
      expect((await fleet()).bots.find((bot) => bot.id === xena.id)?.busy).toBe(true);
      expect(await replied(soloFirst, xena.id)).toBe(false);

      writeFileSync(gate, "finish");
      for (const threadId of [soloSecond, soloThird]) {
        await expect.poll(() => replied(threadId, xena.id), POLL).toBe(true);
      }
      await expect.poll(async () => (await room(solo.id)).tasks?.some((item) => item.working || item.busyBotId), POLL).toBe(false);
      const secondConversation = await messages(soloSecond);
      const queuedLine = secondConversation.findIndex((message) => message.text === "Next message in the second thread");
      expect(queuedLine).toBeGreaterThan(secondConversation.findIndex((message) => message.from?.botId === xena.id && message.kind === "text"));
      expect(secondConversation.slice(queuedLine + 1).some((message) => message.from?.botId === xena.id && message.kind === "text")).toBe(true);
      expect((await messages(soloThird)).find((message) => message.tool?.name?.includes("is finishing another conversation"))?.tool?.ok).toBe(true);

      rmSync(gate);
      const newPrivate = async (title: string) => (await api("POST", `/api/bots/${xena.id}/tasks`, { title })).task.threadId as string;
      const directFirst = await newPrivate("Private first");
      const directSecond = await newPrivate("Private second");
      const directThird = await newPrivate("Private third");
      const sendDirect = (threadId: string, text: string) => api("POST", `/api/bots/${xena.id}/messages`, { threadId, text });
      const stopDirect = (threadId: string) => api("POST", `/api/bots/${xena.id}/interrupt`, { threadId });
      const privateBusy = async (threadId: string) => (await fleet()).bots.find((bot) => bot.id === xena.id)?.tasks
        ?.find((item) => item.threadId === threadId)?.busy;

      await Promise.all([
        sendDirect(directFirst, "Private first work"),
        sendDirect(directSecond, "Private second work"),
      ]);
      await expect.poll(async () => [await privateBusy(directFirst), await privateBusy(directSecond)], POLL).toEqual([true, true]);
      const mixedRoomThread = await newThread(solo.id, "Mixed traffic");
      await send(solo.id, mixedRoomThread, "Wait for private work to vacate a slot");
      await waiting(mixedRoomThread);
      await stopDirect(directFirst);
      await expect.poll(() => currentSpeaker(mixedRoomThread), POLL).toBe(xena.id);
      expect(await privateBusy(directSecond)).toBe(true);

      expect(await sendDirect(directThird, "Wait for room work to vacate a slot")).toMatchObject({ queued: true });
      await stopRoom(mixedRoomThread);
      await expect.poll(() => privateBusy(directThird), POLL).toBe(true);
      expect(await privateBusy(directSecond)).toBe(true);
      writeFileSync(gate, "finish");
      await expect.poll(() => privateBusy(directSecond), POLL).not.toBe(true);
      await expect.poll(() => privateBusy(directThird), POLL).not.toBe(true);

      rmSync(gate);
      const pair = (await control("new-channel", "--name", "Pair room", "--members", `${xena.id},${yuri.id}`)).channel;
      const pairFirst = pair.activeTaskId as string;
      const pairSecond = await newThread(pair.id, "Yuri's thread");
      await Promise.all([
        send(pair.id, pairFirst, "@Xena take the first thread"),
        send(pair.id, pairSecond, "@Yuri take the second thread"),
      ]);
      await expect.poll(async () => {
        const current = await room(pair.id);
        return Object.fromEntries((current.tasks ?? []).map((item) => [item.threadId, item.busyBotId ?? null]));
      }, POLL).toEqual({ [pairFirst]: xena.id, [pairSecond]: yuri.id });
      const both = await fleet();
      expect(both.bots.filter((bot) => bot.id === xena.id || bot.id === yuri.id).every((bot) => bot.busy)).toBe(true);

      await api("POST", `/api/groups/${pair.id}/interrupt`, { threadId: pairFirst });
      await expect.poll(async () => (await task(pair.id, pairFirst))?.working, POLL).toBe(false);
      expect(await task(pair.id, pairSecond)).toMatchObject({ working: true, busyBotId: yuri.id });

      writeFileSync(gate, "finish");
      await expect.poll(() => replied(pairSecond, yuri.id), POLL).toBe(true);
      await expect.poll(async () => (await task(pair.id, pairSecond))?.working, POLL).toBe(false);
      expect(existsSync(gate)).toBe(true);
    } finally {
      if (!existsSync(gate)) writeFileSync(gate, "finish");
      await fixture.close();
      rmSync(gateDir, { recursive: true, force: true });
    }
  }, 120_000);
});
