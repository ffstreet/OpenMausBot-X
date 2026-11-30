import type { BotActivity } from "../shared/wire.ts";
import type { BotRecord } from "./store.ts";

export const ACTIVITY_BUSY: ReadonlySet<BotActivity> = new Set(["working", "waiting-on-you", "no-signal"]);

export class BotActivityStore {
  private readonly legacyActivities = new Map<string, BotActivity>();
  private readonly roomActivities = new Map<string, Map<string, BotActivity>>();
  private readonly findBot: (id: string) => BotRecord | null;
  private readonly onChange: (botId: string) => void;

  constructor(
    findBot: (id: string) => BotRecord | null,
    onChange: (botId: string) => void,
  ) {
    this.findBot = findBot;
    this.onChange = onChange;
  }

  delete(botId: string): void {
    this.legacyActivities.delete(botId);
    this.roomActivities.delete(botId);
  }

  setLegacy(botId: string, activity: BotActivity): BotRecord | null {
    const bot = this.findBot(botId);
    if (!bot || (this.legacyActivities.get(botId) ?? "idle") === activity) return bot;
    this.legacyActivities.set(botId, activity);
    this.refresh(bot);
    this.onChange(botId);
    return bot;
  }

  roomActivity(botId: string, threadId: string): BotActivity | undefined {
    return this.roomActivities.get(botId)?.get(threadId);
  }

  setRoom(botId: string, threadId: string, activity: BotActivity): void {
    const bot = this.findBot(botId);
    if (!bot || (this.roomActivity(botId, threadId) ?? "idle") === activity) return;
    const rooms = this.roomActivities.get(botId) ?? new Map<string, BotActivity>();
    if (activity === "idle") rooms.delete(threadId);
    else rooms.set(threadId, activity);
    if (rooms.size) this.roomActivities.set(botId, rooms);
    else this.roomActivities.delete(botId);
    this.refresh(bot);
    this.onChange(botId);
  }

  refresh(bot: BotRecord): void {
    const liveActivities = [this.legacyActivities.get(bot.id) ?? "idle", ...(this.roomActivities.get(bot.id)?.values() ?? [])];
    const activities = [...liveActivities, ...(bot.tasks ?? []).map((task) => task.activity)];
    bot.activity = (["waiting-on-you", "no-signal", "working", "dead"] as const)
      .find((activity) => activities.includes(activity)) ?? "idle";
    bot.busy = liveActivities.some((activity) => ACTIVITY_BUSY.has(activity)) || (bot.tasks ?? []).some((task) => task.busy);
  }
}
