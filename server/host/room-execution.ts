import { sameModelSelection } from "../../shared/thread-model.ts";
import { canUseMcpServer } from "../../shared/tool-scope.ts";
import { type ModelSelection, type RoomExecutionSettings, type Surface } from "../../shared/wire.ts";
import type { ProviderInstance } from "../contracts.ts";
import { signedOut } from "../default-model-selection.ts";
import type { BotRecord } from "../store.ts";
import { resolveSurface, type Destination } from "../surface.ts";
import type { ThreadEngine } from "../thread-model.ts";

export type TurnExecutionCheckpoint = {
  modelSelection: ModelSelection;
  destination: Exclude<Destination, undefined> | null;
  surface?: Surface;
  remoteDesktopId?: string;
  teamComputerId?: string;
  cloudBackend?: "box" | "vps";
  vpsAlias?: string;
  browser?: boolean;
  localConsentRequired?: boolean;
};

export function roomModelRefusal(selection: ModelSelection, engine: ThreadEngine | undefined): string | undefined {
  if (!engine?.enabled || engine.snapshot.state === "unavailable") return `The selected model's provider (${selection.instanceId}) is unavailable.`;
  if (signedOut(engine)) return `Sign in to the selected model's provider (${selection.instanceId}) to use it in this room topic.`;
  const option = engine.models.options.find(({ id }) => id === selection.model);
  if (option?.orgBlocked) return "The provider's organization has disabled the selected model.";
  if (option?.needsCliUpdate) return "Update the selected model's provider to use this model.";
}

export function roomExecutionSettings(task?: RoomExecutionSettings): RoomExecutionSettings {
  return { modelSelection: task?.modelSelection, surface: task?.surface, remoteDesktopId: task?.remoteDesktopId };
}

export function sameRoomExecution(a: RoomExecutionSettings, b: RoomExecutionSettings | undefined): boolean {
  return a.surface === b?.surface && a.remoteDesktopId === b?.remoteDesktopId && sameModelSelection(a.modelSelection, b?.modelSelection);
}

export function turnComputerPlan(
  bot: BotRecord, settings: RoomExecutionSettings, checkpoint: TurnExecutionCheckpoint | undefined,
  instance: ProviderInstance, browserEnabled: boolean, teamComputerId: string | undefined,
) {
  const surface = checkpoint ? checkpoint.surface : settings.surface;
  const inherited = checkpoint ? checkpoint.teamComputerId : surface ? undefined : teamComputerId;
  const destination = checkpoint ? checkpoint.destination ?? undefined : inherited ? "cloud" : bot.computer;
  const caps = instance.adapter.capabilities;
  const browserOn = checkpoint?.browser !== false && browserEnabled && bot.browser !== false && caps.browserMcp === true;
  const selected = surface ?? (checkpoint ? destination : undefined);
  if (selected && selected !== "off" && bot.computer === "off") throw new Error(`${bot.name}'s computer access is Off. Change the bot's settings to use this computer.`);
  if (inherited && inherited !== teamComputerId) throw new Error(`${bot.name}'s original team computer is no longer available to this turn.`);
  if (selected === "browser" && (!browserOn || !canUseMcpServer(bot.toolScope, "browser"))) {
    throw new Error(`The built-in browser is unavailable to ${bot.name} with the selected model or tool settings.`);
  }
  if (selected && selected !== "off" && selected !== "browser") {
    const supported = selected === "local" ? caps.localComputerMcp === true
      : caps.computerMcp === true;
    if (!supported || !canUseMcpServer(bot.toolScope, "computer")) {
      throw new Error(`${bot.name} cannot use this computer with the selected model or desktop tool settings.`);
    }
  }
  const remoteDesktopId = checkpoint ? checkpoint.remoteDesktopId : surface ? settings.remoteDesktopId : bot.remoteDesktopId;
  const plan = resolveSurface({ destination, pinnedSurface: surface, browserOn });
  if (checkpoint && !surface && destination === undefined) plan.computer = "off";
  if (checkpoint && plan.computer === "remote" && !remoteDesktopId) throw new Error("The remote desktop from the stopped turn is unavailable.");
  return { plan, destination, surface, remoteDesktopId, teamComputerId: inherited };
}
