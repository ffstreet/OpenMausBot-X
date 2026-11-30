// A Team Cloud member's own MausBot when they leave (team-member-left.ts `stopBot` and `deleteBot`): every turn of it
// stops, then it is deleted the app's own way.
import type { RoutineManager } from "../routines.ts";
import type { BotRecord, Store } from "../store.ts";

export interface MemberOwnBotDeps {
  store(): Pick<Store, "bot" | "patchBot">;
  routines(): Pick<RoutineManager, "activeRunForBot" | "cancelRun"> | null;
  stopBotRoomTurns(bot: BotRecord): Promise<void>;
  interruptAllDirectThreads(botId: string): Promise<void>;
  /** The app's own deletion of a bot (server/index.ts `deleteBotWithLifecycle`). */
  deleteBot(botId: string): Promise<{ status: number; body: { error?: string } }>;
}

export function createMemberOwnBot(deps: MemberOwnBotDeps) {
  return {
    /** Stops every turn of a bot: its chats, its routine run and its room turns. */
    async stopWork(botId: string, cause: string): Promise<void> {
      const bot = deps.store().bot(botId);
      if (!bot) return;
      const routines = deps.routines();
      const run = routines?.activeRunForBot(botId);
      await Promise.allSettled([
        deps.interruptAllDirectThreads(botId),
        run ? routines!.cancelRun(run.id, cause) : undefined,
        deps.stopBotRoomTurns(bot),
      ]);
    },
    /** Deletes a member's own MausBot, which stops being their default bot first; it is theirs again if that fails. */
    async remove(botId: string): Promise<boolean> {
      const store = deps.store();
      const bot = store.bot(botId);
      if (!bot) return false;
      store.patchBot(botId, { defaultBot: undefined, sidebarHidden: undefined });
      const result = await deps.deleteBot(botId).catch((error: unknown) => ({ status: 500, body: { error: error instanceof Error ? error.message : String(error) } }));
      if (result.status < 400) return true;
      console.warn(`team member left: could not delete their MausBot ${botId}: ${result.body.error ?? result.status}`);
      if (store.bot(botId)) store.patchBot(botId, { defaultBot: bot.defaultBot, sidebarHidden: bot.sidebarHidden });
      return false;
    },
  };
}
