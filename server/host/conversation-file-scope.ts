import { messageAttachmentName, messageFileRoots } from "../message-file.ts";
import type { Store } from "../store.ts";

export function createConversationFileScope(
  store: Pick<Store, "messagesFor" | "botByThread" | "groupByThread" | "taskByThread" | "groupTaskByThread">,
  workspaceDir: (botId: string) => string,
  attachments: string,
) {
  /** The name the person gave an attachment, from the newest of this thread's messages that carries its exact tag. */
  function attachmentNameInThread(threadId: string, path: string): string | null {
    const messages = store.messagesFor(threadId);
    for (let i = messages.length - 1; i >= 0; i--) {
      const text = messages[i]!.text;
      const name = text ? messageAttachmentName(text, path) : null;
      if (name) return name;
    }
    return null;
  }

  function messageFileRootsForThread(senderId: string, threadId: string, fileCwd?: string | null): string[] {
    const directBot = store.botByThread(threadId);
    const group = directBot ? undefined : store.groupByThread(threadId);
    let pinnedCwd: string | null | undefined;
    let configuredCwd: string | undefined;
    if (directBot) {
      pinnedCwd = store.taskByThread(directBot.id, threadId)?.cwd;
      configuredCwd = directBot.cwd;
    } else if (group) {
      const task = store.groupTaskByThread(group.id, threadId);
      pinnedCwd = task ? task.pinnedCwd : group.threadId === threadId ? group.pinnedCwd : undefined;
      configuredCwd = group.cwd;
    }
    return messageFileRoots({
      senderWorkspace: workspaceDir(senderId),
      attachments,
      pinnedCwd: fileCwd === undefined ? pinnedCwd : fileCwd,
      configuredCwd,
    });
  }

  return { attachmentNameInThread, messageFileRootsForThread };
}
