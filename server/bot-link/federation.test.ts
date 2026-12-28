import { afterEach, expect, it } from "vitest";
import { closePlaces, handoff, OTHER, place, until } from "./testing/places.ts";

afterEach(closePlaces);

function paired() {
  const here = place("server");
  const { link } = here;
  const peer = link.pair({ self: { id: "here", name: "Here" }, computer: OTHER.server, sessionId: "paired", kind: "server", federation: true })!.peer;
  link.setLevel(peer, 3);
  link.setOnline(peer, true);
  link.sessionStarted(peer);
  const bots = () => here.sent("server").findLast(frame => frame.t === "hello")?.bots ?? [];
  const share = () => {
    link.configure(peer, "writer", { access: "native" });
    return bots()[0]!.grantId!;
  };
  return { here, link, peer, bots, share };
}

it("never advertises unshared bots or accepts a different target, even with a valid grant", async () => {
  const { here, link, peer, bots, share } = paired();
  expect(bots()).toEqual([]);
  const grantId = share();
  expect(bots().map(bot => bot.id)).toEqual(["writer"]);
  link.receive(peer, [handoff("wrong", "helper", { grantId }), handoff("missing")]);
  await until(() => here.resultsTo("server").length === 2, "two denials");
  expect(here.resultsTo("server").every(result => !result.ok)).toBe(true);
  expect(here.ran).toEqual([]);
});

it("refuses queued and delayed work after revocation, even when re-shared", async () => {
  const { here, link, peer, share } = paired();
  const grantId = share();
  link.receive(peer, [handoff("queued", "writer", { grantId })]);
  expect(link.sourceOf("queued")).toBe(peer);
  link.configure(peer, "writer", { access: "off" });
  expect(share()).not.toBe(grantId);
  link.receive(peer, [handoff("late", "writer", { grantId })]);
  await until(() => here.resultsTo("server").length === 2, "queued and late refusals");
  expect(here.resultsTo("server").every(result => !result.ok)).toBe(true);
  expect(here.ran).toEqual([]);
});

it("replays a result after reconnection without a second execution", async () => {
  const { here, link, peer, share } = paired();
  const frame = handoff("once", "writer", { grantId: share() });
  link.receive(peer, [frame]);
  await until(() => here.resultsTo("server").length === 1, "first result");
  link.setOnline(peer, false);
  link.setOnline(peer, true);
  link.sessionStarted(peer);
  link.receive(peer, [frame]);
  expect(here.ran).toHaveLength(1);
  expect(here.resultsTo("server")[0]).toMatchObject({ id: "once", ok: true });
});

it("keeps manual grants, exclusions and removed imports across reconnects and mode changes", async () => {
  const { here, link, peer, bots, share } = paired();
  const manual = share();
  link.configure(peer, "", { automatic: true });
  const helper = bots().find(bot => bot.id === "helper")!;
  expect(helper.access).toBe("limited");
  expect(bots().find(bot => bot.id === "writer")?.grantId).toBe(manual);
  const offer = (name: string) => link.receive(peer, [{ t: "hello", place: OTHER.server, bots: [{ id: "far", name, grantId: manual, access: "limited" }] }]);
  offer("Far");
  expect(link.federationState().peers[0]?.imports).toEqual(["far"]);
  link.configure(peer, "far", { imported: false });
  link.configure(peer, "shell", { access: "off" });
  link.setOnline(peer, false);
  link.setOnline(peer, true);
  link.sessionStarted(peer);
  offer("Renamed");
  expect(link.federationState().peers[0]?.imports).toEqual([]);
  expect(bots().map(bot => bot.id)).toEqual(["writer", "helper"]);
  expect(bots()[1]?.grantId).toBe(helper.grantId);
  link.configure(peer, "", { automatic: false });
  expect(bots().map(bot => bot.id)).toEqual(["writer"]);
  link.configure(peer, "", { automatic: true });
  expect(bots()[1]?.grantId).not.toBe(helper.grantId);
  expect(bots().some(bot => bot.id === "shell")).toBe(false);
  link.receive(peer, [handoff("stale", "helper", { grantId: helper.grantId! })]);
  await until(() => here.resultsTo("server").length === 1, "revoked automatic grant");
  expect(here.ran).toEqual([]);
});
