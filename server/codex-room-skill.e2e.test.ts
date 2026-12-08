import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer } from "../scripts/control-omb.ts";
import { removeTempDir } from "./testing/cleanup.ts";

it("lets a paired person choose the project or global room skill without expanding API sends", async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "omb-codex-room-skill-")));
  const callLog = join(cwd, "codex-calls.jsonl");
  let fixture: Awaited<ReturnType<typeof launchVerificationServer>> | undefined;
  try {
    fixture = await launchVerificationServer({ FAKE_CODEX_CALL_LOG: callLog }, undefined, undefined, undefined, undefined, undefined, ["codex"]);
    const { url } = fixture.info;
    const api = async <T = unknown>(method: string, path: string, body?: unknown, token?: string): Promise<T> => {
      const response = await fetch(url + path, {
        method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000),
      });
      const value = await response.json();
      const error = value && typeof value === "object" && "error" in value ? value.error : "";
      expect(response.ok, `${method} ${path} returned ${response.status} ${error}`).toBe(true);
      return value as T;
    };
    const { code } = await api<{ code: string }>("POST", "/api/auth/pairing", { label: "Owner", scopes: ["admin", "client"] });
    const { token } = await api<{ token: string }>("POST", "/api/auth/pair", { code });
    expect(token).toBeTruthy();
    const { bot } = await api<{ bot: { id: string } }>("POST", "/api/bots", { name: "Room skill Bot", modelSelection: { instanceId: "codex", model: "fake-model" } }, token);
    const { group } = await api<{ group: { id: string; threadId: string } }>("POST", "/api/groups", {
      name: "Skill room", memberIds: [bot.id], setup: { bulletin: "", defaultResponder: { kind: "member", botId: bot.id } },
    }, token);
    const name = "color-check";
    const skill = (answer: string) => `---\nname: ${name}\ndescription: Check the fixture color.\n---\n\nReply ${answer}.\n`;
    const globalFolder = join(fixture.info.dataDir, ".agents", "skills", name);
    mkdirSync(globalFolder, { recursive: true });
    const globalPath = join(globalFolder, "SKILL.md");
    writeFileSync(globalPath, skill("amber"));
    const folder = join(cwd, ".agents", "skills", name);
    mkdirSync(folder, { recursive: true });
    const skillPath = join(folder, "SKILL.md");
    writeFileSync(skillPath, skill("jade"));
    await api("PATCH", `/api/groups/${group.id}`, { cwd }, token);

    const roomPreview = `/api/groups/${group.id}/skills/${name}/preview?threadId=${group.threadId}`;
    const botPreview = `/api/bots/${bot.id}/skills/${name}/preview`;
    const list = `/api/rooms/${group.id}/skills?choices=1&threadId=${group.threadId}`;
    const { skills } = await api<{ skills: Array<{ name: string; origin: string; file: string; choice: string }> }>("GET", list, undefined, token);
    const matching = skills.filter((entry) => entry.name === name);
    expect(matching).toMatchObject([{ origin: "room", file: skillPath }, { origin: "native", file: globalPath }]);
    const [project, global] = matching;
    expect(project!.choice).not.toBe(global!.choice);
    expect(await api("GET", roomPreview, undefined, token)).toMatchObject({ copies: [{ path: skillPath, text: skill("jade") }] });
    expect(await api("GET", botPreview, undefined, token)).toEqual({ copies: [{ text: skill("amber") }] });
    expect(await api("GET", roomPreview + "&paths=1", undefined, token)).toEqual({ copies: [{ path: skillPath, bots: ["Room skill Bot"] }] });
    expect(await api("GET", roomPreview + `&choice=${project!.choice}`, undefined, token)).toMatchObject({ copies: [{ path: skillPath, text: skill("jade") }] });
    expect(await api("GET", roomPreview + `&choice=${global!.choice}`, undefined, token)).toMatchObject({ copies: [{ path: globalPath, text: skill("amber") }] });
    const noRoomSkill = await fetch(`${url}${roomPreview.replace(group.threadId, bot.id)}&paths=1`, { headers: { authorization: `Bearer ${token}` } });
    expect(noRoomSkill.status).toBe(404);
    const unrelated = await fetch(`${url}${botPreview}?threadId=${group.threadId}`, { headers: { authorization: `Bearer ${token}` } });
    expect(unrelated.status).toBe(404);

    const calls = (): Array<{ method: string; params?: { input?: Array<{ text?: string }> } }> => existsSync(callLog)
      ? readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
    const send = async (replyCount: number, session?: string, choice?: string) => {
      const start = calls().length;
      const text = `/${name}${choice ? `@${choice}` : ""}`;
      const { message } = await api<{ message: { text: string } }>("POST", `/api/groups/${group.id}/messages`, { text, threadId: group.threadId, sendId: randomUUID() }, session);
      expect(message.text).toBe(text);
      await expect.poll(async () => {
        const { messages } = await api<{ messages: Array<{ role: string; text?: string }> }>("GET", `/api/threads/${group.threadId}/messages`);
        return messages.filter((row) => row.role === "bot" && row.text === "done from fake codex").length;
      }, { timeout: 20_000 }).toBe(replyCount);
      const input = calls().slice(start).find((call) => call.method === "turn/start")?.params?.input;
      expect(input).toBeDefined();
      return input!.map((item) => item.text ?? "").join("\n");
    };
    const invocation = `The user ran your ${name} skill with /${name}.`;
    expect(await send(1, undefined, global!.choice)).not.toContain(invocation);
    expect(await send(2, token)).toContain(`${invocation} Read ${JSON.stringify(skillPath)} with your file tools`);
    expect(await send(3, token, project!.choice)).toContain(`${invocation} Read ${JSON.stringify(skillPath)} with your file tools`);
    expect(await send(4, token, global!.choice)).toContain(`${invocation} Read ${JSON.stringify(globalPath)} with your file tools`);
    const missing = await send(5, token, "0000000000000000");
    expect(missing).toContain("unavailable to this bot");
    expect(missing).not.toContain(invocation);
  } finally {
    await fixture?.close();
    await removeTempDir(cwd);
  }
}, 60_000);
