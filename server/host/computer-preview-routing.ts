import type { Surface } from "../surface.ts";
import type { BotRecord } from "../store.ts";

export function createComputerPreviewRouting(deps: {
  bot(id: string): BotRecord | null;
  project(id: string, thread: string): BotRecord | null;
  active(thread: string): BotRecord | undefined;
  plan(bot: BotRecord, thread?: string): { computer?: Surface | "off"; browser: boolean };
  vpsReady(bot: BotRecord): Promise<boolean>;
  vmReady(bot: BotRecord, thread?: string): Promise<boolean>;
  localReady(bot: BotRecord, thread?: string): boolean;
}) {
  function bot(id: string, url: URL) {
    const thread = url.searchParams.get("threadId");
    if (!thread) return deps.bot(id);
    const projected = deps.project(id, thread);
    if (!projected) throw Object.assign(new Error("no such task"), { status: 404 });
    return deps.active(thread) ?? projected;
  }

  async function surface(bot: BotRecord, thread?: string) {
    const plan = deps.plan(bot, thread);
    if (plan.computer !== undefined) return plan.computer === "off" && plan.browser ? "browser" : plan.computer;
    if (bot.cloudBackend === "vps" && await deps.vpsReady(bot)) return "cloud";
    if (await deps.vmReady(bot, thread)) return "vm";
    if (deps.localReady(bot, thread)) return "local";
    if (bot.cloudBackend === "vps") return "cloud";
    return plan.browser ? "browser" : "off";
  }

  return { bot, surface };
}
