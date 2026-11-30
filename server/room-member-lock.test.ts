import { describe, expect, it } from "vitest";
import { RoomMemberLock } from "./room-member-lock.ts";

describe("RoomMemberLock", () => {
  it("tracks more than one thread for a bot and only releases the named thread", () => {
    const lock = new RoomMemberLock();
    lock.claim("scout", "thread-a");
    lock.claim("scout", "thread-b");
    lock.claim("scout", "thread-b");
    expect(lock.threads("scout")).toEqual(new Set(["thread-a", "thread-b"]));
    const woken: Array<{ botId?: string; threads: string[] }> = [];
    const stop = lock.onCapacityChange((botId) => woken.push({ botId, threads: [...lock.threads("scout") ?? []] }));
    lock.release("scout", "thread-c");
    expect(woken).toEqual([]);
    lock.release("scout", "thread-a");
    expect(woken).toEqual([{ botId: "scout", threads: ["thread-b"] }]);
    stop();
    lock.release("scout", "thread-b");
    expect(lock.threads("scout")).toBeUndefined();
    expect(woken).toHaveLength(1);
  });

  it("drops every claim of a thread and leaves other threads held", () => {
    const lock = new RoomMemberLock();
    lock.claim("scout", "thread-a");
    lock.claim("scout", "thread-b");
    lock.claim("pixel", "thread-a");
    lock.claim("echo", "thread-b");
    const woken: Array<string | undefined> = [];
    lock.onCapacityChange((botId) => woken.push(botId));
    lock.releaseThread("thread-a");
    expect(woken.sort()).toEqual(["pixel", "scout"]);
    expect(lock.threads("scout")).toEqual(new Set(["thread-b"]));
    expect(lock.threads("pixel")).toBeUndefined();
    expect(lock.threads("echo")).toEqual(new Set(["thread-b"]));
  });

  it("keeps notifying when one listener throws", () => {
    const lock = new RoomMemberLock();
    lock.claim("scout", "thread-a");
    const woken: Array<string | undefined> = [];
    lock.onCapacityChange(() => { throw new Error("listener failed"); });
    lock.onCapacityChange((botId) => woken.push(botId));
    lock.release("scout", "thread-a");
    expect(woken).toEqual(["scout"]);
  });
});
