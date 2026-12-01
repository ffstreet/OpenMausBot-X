import { isStoppedTurnName } from "./client-cancel.ts";

type Line = {
  role: string;
  kind: string;
  tool?: { name: string };
  turnTerminal?: boolean;
  turnId?: string;
};

export function latestStoppedTurn<T extends Line>(messages: readonly T[]): T | undefined {
  const terminalTurns = new Set<string | undefined>();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const line = messages[index]!;
    if (line.role === "user" && line.kind === "text") return undefined;
    if (line.kind === "activity" && isStoppedTurnName(line.tool?.name ?? "")) {
      return terminalTurns.size === 0 || (terminalTurns.size === 1 && terminalTurns.has(line.turnId)) ? line : undefined;
    }
    if (line.role === "bot" && line.kind === "text" && line.turnTerminal) terminalTurns.add(line.turnId);
  }
  return undefined;
}
