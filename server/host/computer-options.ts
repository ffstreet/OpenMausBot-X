import { canWorkOnCloud, type CloudEngine } from "../../shared/cloud-computer.ts";
import { boatTurnLifecycleAction, type boatStatus } from "../boat.ts";
import { cloudHomeOffersPlace } from "../cloud-home.ts";
import { autoLocalVmAttachable, containerComputerStatus, type ContainerComputerStatus, type LocalVmTarget } from "../container-computer.ts";
import { LOCAL_VM_UPDATING_PROBLEM, VPS_OUTDATED_HINT, vpsDesktopOutdated, withoutHostWhileUpdating } from "../desktop-updates.ts";
import type { BotRecord } from "../store.ts";
import { cloudPlaceRefusal, computerToolsRefusal, surfaceLabel, whereWorksControl } from "../surface.ts";
import type { VpsComputerStatus } from "../vps-computer.ts";

export function createComputerOptions(deps: {
  cloudHome: boolean;
  remoteConfigured(): boolean;
  engine(bot: BotRecord): CloudEngine & { name: string };
  hostComputer(bot: BotRecord): boolean;
  vpsStatus(bot: BotRecord): Promise<VpsComputerStatus>;
  boatConfigured(): boolean;
  boatStatus(botId: string): ReturnType<typeof boatStatus>;
  cloudProblem(bot: BotRecord): string;
  vmTarget(botId: string): LocalVmTarget;
  vmSeen(target: LocalVmTarget, status: ContainerComputerStatus): void;
  vmUpdating(target: LocalVmTarget, status: ContainerComputerStatus): boolean;
  browserSelectable(bot: BotRecord): boolean;
  managedRefusal(kind: "box" | "vps" | "localVm" | "thisComputer"): string | null | undefined;
}) {
  return async function selectableComputers(bot: BotRecord) {
    const engine = deps.engine(bot);
    const off = bot.computer === "off";
    const toolsLeaveOut = computerToolsRefusal(bot.toolScope, "works-on", bot.name)?.message;
    const surfaces = (["cloud", "vm", "local", "browser", "remote"] as const).filter(surface =>
      (!deps.cloudHome || cloudHomeOffersPlace(surface)) && (surface !== "remote" || deps.remoteConfigured()));
    let ownDesktopAwaitsUpdate = false;
    return withoutHostWhileUpdating(await Promise.all(surfaces.map(async surface => {
      let ready = false;
      let canStart = false;
      let canCreate = false;
      let reason = deps.cloudHome && surface === "cloud"
        ? "The cloud desktop is not set up or running. Open the Screen panel to set it up."
        : surface === "local" ? `This computer is not available to ${bot.name} yet. Ask the person to ${whereWorksControl(bot.name)}.` : "This computer is not configured or running. Open the Screen panel to set it up.";
      try {
        if (off) reason = "Computer access is Off in this bot's settings.";
        else if (toolsLeaveOut && surface !== "browser") reason = toolsLeaveOut;
        else if (surface === "cloud") {
          if (bot.cloudBackend === "vps") {
            const status = canWorkOnCloud(engine) ? await deps.vpsStatus(bot) : null;
            ready = status?.ready === true;
            canStart = Boolean(status?.daemonUp && status.managed && status.container === "stopped" &&
              status.image && status.imageMatches && status.network === "private" && status.mounts === "none" && status.security === "hardened");
            canCreate = Boolean(status?.configured && status.daemonUp && status.container === "missing");
            ownDesktopAwaitsUpdate ||= vpsDesktopOutdated(status);
            reason = status?.problem ? `${status.problem}${vpsDesktopOutdated(status) ? `. ${VPS_OUTDATED_HINT}` : ""}` : reason;
          } else if (deps.boatConfigured() && canWorkOnCloud(engine)) {
            const status = await deps.boatStatus(bot.id);
            const lifecycle = boatTurnLifecycleAction(status.box?.state ?? null);
            ready = lifecycle === "attach";
            canStart = lifecycle === "wake";
            canCreate = lifecycle === "provision";
          } else {
            reason = cloudPlaceRefusal(engine, "works-on", bot.name)?.message
              ?? deps.cloudProblem(bot);
          }
        } else if (surface === "vm" && engine.computerMcp) {
          const target = deps.vmTarget(bot.id);
          const status = await containerComputerStatus(undefined, undefined, target);
          ready = status.ready;
          canCreate = !ready && autoLocalVmAttachable(status);
          if (ready || canCreate) deps.vmSeen(target, status);
          const updating = deps.vmUpdating(target, status);
          ownDesktopAwaitsUpdate ||= updating;
          reason = (updating ? LOCAL_VM_UPDATING_PROBLEM : status.problem) ?? reason;
        } else if (surface === "local") {
          ready = deps.hostComputer(bot);
        } else if (surface === "browser") {
          ready = deps.browserSelectable(bot);
          reason = "The built-in browser is disabled, not installed, or unsupported by this model.";
        } else if (surface === "remote") {
          ready = engine.computerMcp === true;
          reason = "This model does not support desktop tools.";
        }
      } catch (error) { reason = error instanceof Error ? error.message : String(error); }
      const kind = surface === "local" ? "thisComputer" : surface === "vm" ? "localVm" : surface === "cloud" ? (bot.cloudBackend === "vps" ? "vps" : "box") : undefined;
      const managed = kind && deps.managedRefusal(kind);
      if (managed) return { surface, label: surfaceLabel(surface), available: false, ready: false, canStart: false, canCreate: false, reason: managed };
      const available = ready || canStart || canCreate;
      return { surface, label: surfaceLabel(surface), available, ready, canStart, canCreate, ...(!available ? { reason } : {}) };
    })), ownDesktopAwaitsUpdate);
  };
}
