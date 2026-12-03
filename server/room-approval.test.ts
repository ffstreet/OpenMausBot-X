import { describe, expect, it } from "vitest";

import { isRoomApprovalMode, roomApprovalMode } from "./room-approval.ts";

describe("a room's own approval level", () => {
  it("runs every bot in the topic at the level the room carries", () => {
    expect(roomApprovalMode({ approvalMode: "full" }, "t1", "ask")).toBe("full");
    expect(roomApprovalMode({ approvalMode: "ask" }, "t1", "full")).toBe("ask");
  });
  it("keeps each bot's own level when the room carries none", () => {
    expect(roomApprovalMode({ approvalMode: null }, "t1", "full")).toBe("full");
    expect(roomApprovalMode({}, "t1", "ask")).toBe("ask");
    expect(roomApprovalMode(undefined, "t1", "auto")).toBe("auto");
  });
  it("asks for a conversation moved into the room, unless the room carries a level", () => {
    expect(roomApprovalMode({ tasks: [{ threadId: "t1", conversationMove: { botId: "b1" } }] }, "t1", "full")).toBe("ask");
    expect(roomApprovalMode({ approvalMode: "full", tasks: [{ threadId: "t1", conversationMove: { botId: "b1" } }] }, "t1", "ask")).toBe("full");
  });
  it("asks when the bot's engine cannot run the level the room carries", () => {
    expect(roomApprovalMode({ approvalMode: "edits" }, "t1", "full", (level) => level !== "edits")).toBe("ask");
    expect(roomApprovalMode({ approvalMode: "edits" }, "t1", "full", () => true)).toBe("edits");
  });
  it("takes only the levels a room may carry", () => {
    expect(isRoomApprovalMode("ask")).toBe(true);
    expect(isRoomApprovalMode("auto")).toBe(true);
    expect(isRoomApprovalMode("full")).toBe(true);
    expect(isRoomApprovalMode("edits")).toBe(false);
    expect(isRoomApprovalMode("custom")).toBe(false);
    expect(isRoomApprovalMode(null)).toBe(false);
  });
  it("keeps the capped level of a turn a guest drives from outside, whatever the room carries", () => {
    expect(roomApprovalMode({ approvalMode: "full" }, "t1", "ask", undefined, true)).toBe("ask");
    expect(roomApprovalMode({ approvalMode: "full" }, "t1", "ask", undefined, false)).toBe("full");
  });
});
