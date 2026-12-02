import { prepared } from "./message-db.ts";
import type { Message } from "./store.ts";

export function persistMessageFolders(threadId: string, cwd: string | null, messages: readonly Message[]): void {
  prepared("UPDATE messages SET json = json_set(json, '$.fileCwd', ?) WHERE thread_id = ? AND role = 'bot' AND kind = 'text' AND json_type(json, '$.fileCwd') IS NULL")
    .run(cwd, threadId);
  for (const message of messages) {
    if (message.role === "bot" && message.kind === "text" && message.fileCwd === undefined) message.fileCwd = cwd;
  }
}
