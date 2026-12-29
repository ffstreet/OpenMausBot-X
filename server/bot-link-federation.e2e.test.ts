import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { launchOwnHomeFixture, type OwnHomeFixture, type OwnServer } from "../scripts/testing/own-home-fixture.ts";
import { COMMANDS_PATH, DIAL_PATH, FEDERATION_PATH, PAIR_PATH, peerKey } from "./bot-link/protocol.ts";
import { sessionCookieName } from "./request-auth.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

let fixture: OwnHomeFixture | undefined;
afterAll(async () => fixture?.close());

const view = async (server: OwnServer) => (await server.as("GET", FEDERATION_PATH)).body;
const create = async (server: OwnServer, name: string) =>
  (await server.as("POST", "/api/bots", { name, modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } })).body.bot;
const turns = (plan: string, id: string) => {
  const path = plan + ".evidence.jsonl";
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").slice(0, -1).map(line => JSON.parse(line)).filter(row => row.botId === id) : [];
};

it("pairs two own servers once, shares selectively and applies grants to the receiving engine", async () => {
  fixture = await launchOwnHomeFixture();
  const aPlan = join(fixture.root, "a.json"), bPlan = join(fixture.root, "b.json");
  const a = await fixture.addServer("A", { FAKE_CLAUDE_ROOM_PLAN: aPlan });
  const b = await fixture.addServer("B", { FAKE_CLAUDE_ROOM_PLAN: bPlan });
  const atlas = await create(a, "Atlas"), nova = await create(b, "Nova");
  await create(a, "PrivateBot");
  const aId = (await view(a)).id, bId = (await view(b)).id;
  expect(aId).toBeTruthy();
  expect(bId).toBeTruthy();
  const pair = { computer: { id: bId, name: "B" }, name: "A", kind: "server", federation: true };
  const invite = await a.as("POST", PAIR_PATH, { ...pair, invite: true });
  expect(invite.status).toBe(200);
  const dial = { on: true, federation: true, origin: a.base, name: "B", invite: invite.body.invite, cloud: invite.body.place };
  expect((await b.as("PUT", DIAL_PATH, dial)).body).toEqual({ ok: true });
  expect((await fetch(a.base + PAIR_PATH, { method: "POST", headers: { authorization: 'Bearer ' + dial.invite, "content-type": "application/json" }, body: JSON.stringify(pair) })).status).toBe(401);
  const peer = peerKey(bId), remote = peerKey(aId);
  const change = (access: string) => a.as("PUT", FEDERATION_PATH, { peer, bot: atlas.id, access });
  const choose = (bot: string) => b.as("PUT", FEDERATION_PATH, { peer: remote, bot, imported: true });
  const wait = { timeout: hostTimeout(60_000), interval: 150 };
  await expect.poll(async () => (await view(b)).peers[0]?.online, wait).toBe(true);
  expect((await view(b)).peers[0].offers).toEqual([]);
  expect((await choose(atlas.id)).status).toBe(404);
  expect((await a.as("PUT", COMMANDS_PATH, { peer, on: true })).status).toBe(404);
  expect((await change("limited")).status).toBe(200);
  await expect.poll(async () => (await view(b)).peers[0].offers, wait).toEqual([{ id: atlas.id, name: "Atlas", access: "limited" }]);
  expect((await choose(atlas.id)).status).toBe(200);
  const ask = (key: string) => ({ steps: [{ tool: "coordinate_bots", arguments: { bot_ids: ["Atlas"], request_key: key, message: "Count orders." } }], reply: "Asked Atlas." });
  writeFileSync(aPlan, JSON.stringify({ [atlas.id]: { turns: [{ reply: "First result." }, { reply: "Second result." }] } }));
  writeFileSync(bPlan, JSON.stringify({ [nova.id]: { turns: [ask("first"), { reply: "Done." }, ask("second"), { reply: "Done." }] } }));
  for (const index of [0, 1]) {
    if (index) {
      expect((await change("native")).status).toBe(200);
      await expect.poll(async () => (await view(b)).peers[0].offers[0].access, wait).toBe("native");
    }
    const sent = await b.as("POST", `/api/bots/${nova.id}/messages`, { text: "Ask Atlas to count orders.", threadId: nova.threadId });
    expect(sent.status).toBe(202);
    await expect.poll(() => turns(aPlan, atlas.id).length, wait).toBe(index + 1);
    expect(turns(aPlan, atlas.id)[index].restricted).toBe(index === 0);
    await expect.poll(() => turns(bPlan, nova.id).length, wait).toBe(2 * (index + 1));
  }
  expect((await change("off")).status).toBe(200);
  await expect.poll(async () => (await view(b)).peers[0].imports, wait).toEqual([]);
  expect((await choose(atlas.id)).status).toBe(404);
  expect((await a.as("PUT", FEDERATION_PATH, { peer, unlink: true })).body.peers).toEqual([]);
}, hostTimeout(240_000));

it("syncs only local bots over three direct links, including new bots and per-peer exceptions", async () => {
  const home = await launchOwnHomeFixture();
  try {
    const a = await home.addServer("A"), b = await home.addServer("B"), c = await home.addServer("C");
    const atlas = await create(a, "Atlas");
    await create(b, "Nova");
    await create(c, "Luna");
    const ids = async (s: OwnServer): Promise<string[]> => (await view(s)).local.map((bot: { id: string }) => bot.id).sort();
    const [localA, localB, localC] = await Promise.all([ids(a), ids(b), ids(c)]);
    const remaining = localA.filter(id => id !== atlas.id);
    const connect = async (from: OwnServer, to: OwnServer, name: string, other: string) => {
      const computer = { id: (await view(to)).id, name: other };
      const invite = await from.as("POST", PAIR_PATH, { computer, name, kind: "server", federation: true, invite: true, automatic: true });
      expect(invite.status).toBe(200);
      const dial = await to.as("PUT", DIAL_PATH, { on: true, federation: true, automatic: true, origin: from.base, name: other, invite: invite.body.invite, cloud: invite.body.place });
      expect(dial.body).toEqual({ ok: true });
    };
    const wait = { timeout: hostTimeout(45_000), interval: 200 };
    const imports = async (s: OwnServer) => (await view(s)).peers.flatMap((p: { imports: string[] }) => p.imports).sort();
    await connect(a, b, "A", "B");
    await connect(a, c, "A", "C");
    await expect.poll(() => imports(a), wait).toEqual([...localB, ...localC].sort());
    await expect.poll(() => imports(b), wait).toEqual(localA);
    await expect.poll(() => imports(c), wait).toEqual(localA);
    await connect(b, c, "B", "C");
    await expect.poll(() => imports(c), wait).toEqual([...localA, ...localB].sort());
    await expect.poll(() => imports(b), wait).toEqual([...localA, ...localC].sort());
    const peer = peerKey((await view(b)).id);
    expect((await a.as("PUT", FEDERATION_PATH, { peer, bot: atlas.id, access: "off" })).status).toBe(200);
    const added = await create(a, "Comet");
    await expect.poll(() => imports(b), wait).toEqual([...remaining, added.id, ...localC].sort());
    await expect.poll(() => imports(c), wait).toEqual([...localA, ...localB, added.id].sort());
    expect((await a.as("PUT", FEDERATION_PATH, { peer, automatic: false })).status).toBe(200);
    await expect.poll(() => imports(b), wait).toEqual(localC);
    expect(await imports(a)).toEqual(localC);
    expect((await a.as("PUT", FEDERATION_PATH, { peer, automatic: true })).status).toBe(200);
    await expect.poll(() => imports(b), wait).toEqual([...remaining, added.id, ...localC].sort());
    expect(await imports(a)).toEqual([...localB, ...localC].sort());
  } finally { await home.close(); }
}, hostTimeout(240_000));

it("links a verified desktop and a paired Web owner in either direction without granting raw loopback or Cloud control", async () => {
  const home = await launchOwnHomeFixture();
  try {
    const web = await home.addServer("Web");
    const desktop = { as: home.local, base: home.desktopBase };
    const a = await desktop.as("GET", FEDERATION_PATH);
    expect(a.status).toBe(200);
    expect((await fetch(desktop.base + FEDERATION_PATH)).status).toBe(403);
    expect((await fetch(web.base + FEDERATION_PATH)).status).toBe(403);
    expect((await desktop.as("PUT", DIAL_PATH, { on: false })).status).toBe(403);
    const b = await web.as("GET", FEDERATION_PATH);
    expect(b.status).toBe(200);
    const cookie = sessionCookieName(Number(new URL(web.base).port), b.body.id) + "=" + web.token;
    const page = await fetch(web.base + FEDERATION_PATH, { headers: { cookie, origin: web.base, "sec-fetch-site": "same-origin" } });
    expect(page.status).toBe(200);
    expect(await page.json()).toMatchObject({ id: b.body.id });
    expect((await desktop.as("POST", PAIR_PATH, { kind: "server", name: "Local", computer: { id: b.body.id, name: "Web" } })).status).toBe(403);
    for (const [host, caller] of [[web, desktop], [desktop, web]] as const) {
      const target = (await caller.as("GET", FEDERATION_PATH)).body.id;
      const invite = await host.as("POST", PAIR_PATH, { computer: { id: target, name: "Other" }, name: "Host", kind: "server", federation: true, automatic: true, invite: true });
      expect(invite.status).toBe(200);
      const dial = await caller.as("PUT", DIAL_PATH, { on: true, federation: true, automatic: true, origin: host.base, name: "Other", invite: invite.body.invite, cloud: invite.body.place });
      expect(dial.body).toEqual({ ok: true });
      await expect.poll(async () => (await host.as("GET", FEDERATION_PATH)).body.peers[0]?.online, { timeout: hostTimeout(30000) }).toBe(true);
      expect((await caller.as("PUT", FEDERATION_PATH, { peer: peerKey(invite.body.place.id), unlink: true })).status).toBe(200);
      await expect.poll(async () => (await host.as("GET", FEDERATION_PATH)).body.peers, { timeout: hostTimeout(30000) }).toEqual([]);
    }
  } finally { await home.close(); }
}, hostTimeout(180_000));
