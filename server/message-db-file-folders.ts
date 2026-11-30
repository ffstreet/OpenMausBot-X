import { prepared } from "./message-db.ts";

export function persistMessageFolders(threadId: string, cwd: string | null): void {
  prepared("UPDATE messages SET json = json_set(json, '$.fileCwd', ?) WHERE thread_id = ? AND role = 'bot' AND kind = 'text' AND json_type(json, '$.fileCwd') IS NULL")
    .run(cwd, threadId);
}
