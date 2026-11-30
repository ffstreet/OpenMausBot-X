import type { WireMessage } from "./wire.ts";

export function editableRoomMessage(line: WireMessage): boolean {
  return line.role === "user" && line.kind === "text" && Boolean(line.text?.trim()) &&
    line.channelMode !== "goal" && !line.via && !line.peerAsk && !line.relay &&
    !line.automated && !line.aside && !line.pointed?.length &&
    !line.attachments?.length && !line.id.startsWith("optimistic-");
}
