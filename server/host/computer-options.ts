import { chosenPlace, computerNamedInRequest, computerTarget, firstAvailableComputer, namedComputers, pickComputer, sameComputer, type ComputerTarget } from "../computer-selection.ts";
import { chosenPin, parseSurface, resolveSurface, type SurfacePlan } from "../surface.ts";
import { canUseMcpServer } from "../../shared/tool-scope.ts";
import { cloudHomePlaceRefusal } from "../cloud-home.ts";
import { handoffSurface, HANDOFF_BROWSER_ONLY } from "./handoff-browser.ts";
import { chosenRemoteDesktop, type createRemoteDesktops } from "./remote-desktops.ts";
import type { TaskRecord } from "../store.ts";
import { turnComputerPlan, type TurnExecutionCheckpoint } from "./room-execution.ts";
import type { RoomExecutionSettings } from "../../shared/wire.ts";
import type { ProviderInstance } from "../contracts.ts";
import { canWorkOnCloud, type CloudEngine } from "../../shared/cloud-computer.ts";
import { boatTurnLifecycleAction, type boatStatus } from "../boat.ts";
import { cloudHomeOffersPlace } from "../cloud-home.ts";
import { autoLocalVmAttachable, containerComputerStatus, type ContainerComputerStatus, type LocalVmTarget } from "../container-computer.ts";
import { LOCAL_VM_UPDATING_PROBLEM, VPS_OUTDATED_HINT, vpsDesktopOutdated, withoutHostWhileUpdating } from "../desktop-updates.ts";
import { thisComputerSelectRefusal } from "../desktop-computer.ts";
import type { Surface } from "../surface.ts";
import type { BotRecord } from "../store.ts";
import { cloudPlaceRefusal, computerToolsRefusal, surfaceLabel } from "../surface.ts";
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
  vmTarget(botId: string, threadId?: string): LocalVmTarget;
  vmSeen(target: LocalVmTarget, status: ContainerComputerStatus): void;
  vmUpdating(target: LocalVmTarget, status: ContainerComputerStatus): boolean;
  browserSelectable(bot: BotRecord): boolean;
  managedRefusal(kind: "box" | "vps" | "localVm" | "thisComputer"): string | null | undefined;
}) {
  return async function selectableComputers(bot: BotRecord, only?: Surface, turn?: { engine: CloudEngine & { name: string }; hostComputer: boolean; browser: boolean; threadId: string }) {
    const engine = turn?.engine ?? deps.engine(bot);
    const off = bot.computer === "off";
    const toolsLeaveOut = computerToolsRefusal(bot.toolScope, "works-on", bot.name)?.message;
    const surfaces = (["cloud", "vm", "local", "browser", "remote"] as const).filter(surface =>
      (!only || surface === only) && (!deps.cloudHome || cloudHomeOffersPlace(surface)) && (surface !== "remote" || deps.remoteConfigured()));
    let ownDesktopAwaitsUpdate = false;
    return withoutHostWhileUpdating(await Promise.all(surfaces.map(async surface => {
      let ready = false;
      let canStart = false;
      let canCreate = false;
      let reason = deps.cloudHome && surface === "cloud"
        ? "The cloud desktop is not set up or running. Open the Screen panel to set it up."
        : surface === "local" ? thisComputerSelectRefusal(bot.name) : "This computer is not configured or running. Open the Screen panel to set it up.";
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
          const target = deps.vmTarget(bot.id, turn?.threadId);
          const status = await containerComputerStatus(undefined, undefined, target);
          ready = status.ready;
          canCreate = !ready && autoLocalVmAttachable(status);
          if (ready || canCreate) deps.vmSeen(target, status);
          const updating = deps.vmUpdating(target, status);
          ownDesktopAwaitsUpdate ||= updating;
          reason = (updating ? LOCAL_VM_UPDATING_PROBLEM : status.problem) ?? reason;
        } else if (surface === "local") {
          ready = turn?.hostComputer ?? deps.hostComputer(bot);
        } else if (surface === "browser") {
          ready = turn?.browser ?? deps.browserSelectable(bot);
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


export function computerFallbackNote(skipped: readonly ComputerTarget[], target: ComputerTarget | undefined, label: (target: ComputerTarget) => string): string {
  if (!skipped.length) return "";
  return ` These requested computers are unavailable: ${skipped.map(label).join(", ")}. The selection fell back to ${target ? label(target) : "Auto"}. Tell the user if you use a different computer. If the task needs files, a signed-in session or hardware specific to an unavailable computer, report the blocker before acting on a different computer.`;
}

type RegisteredComputer = { id: string; name: string; target: ComputerTarget };

export function createConversationComputerRouting(deps: {
  options: ReturnType<typeof createComputerOptions>;
  remote: Pick<ReturnType<typeof createRemoteDesktops>, "listed" | "available" | "selectedId">;
  remoteEnabled(): boolean;
  hostConnected(): boolean;
  browserReady(profile: string | undefined): boolean;
  cloudChanging(backend: "vps" | "box"): boolean;
  registeredVps(): readonly { name: string; sshAlias: string }[];
}) {
  function registered(): RegisteredComputer[] {
    const desktops = deps.remoteEnabled() ? deps.remote.listed().map(({ id, name }) => ({ id, name, target: { surface: "remote" as const, remoteDesktopId: id } })) : [];
    return [...desktops, ...deps.registeredVps().map(({ name, sshAlias }) => ({
      id: sshAlias, name, target: { surface: "cloud" as const, vpsAlias: sshAlias },
    }))];
  }
  function named(text: string): ComputerTarget | undefined {
    return computerNamedInRequest(registered(), text.trimStart())?.target;
  }
  function label(target: ComputerTarget): string {
    const name = registered().find(node => sameComputer(node.target, target))?.name;
    return name ? JSON.stringify(name) : surfaceLabel(target.surface);
  }
  async function vpsOption(bot: BotRecord, alias: string, turn?: Parameters<Options>[2]) {
    if (deps.cloudChanging("vps") || !deps.registeredVps().some(node => node.sshAlias === alias)) return undefined;
    const [option] = await deps.options({ ...bot, cloudBackend: "vps", vpsAlias: alias }, "cloud", turn);
    return option?.ready ? option : undefined;
  }
  interface Context {
    bot: BotRecord;
    threadId: string;
    engine: CloudEngine & { name: string };
    canMountHost: boolean;
    browserOn: boolean;
  }
  function choose(ctx: Context, pinned?: ComputerTarget) {
    const { bot, engine, threadId } = ctx;
    const fallback = computerTarget(parseSurface(bot.computer), bot.remoteDesktopId);
    const turn = { engine, threadId, hostComputer: ctx.canMountHost && deps.hostConnected(),
      browser: ctx.browserOn && bot.browser !== false && deps.browserReady(bot.browserProfile) && canUseMcpServer(bot.toolScope, "browser") };
    return firstAvailableComputer([pinned, fallback], async target => {
      if (target.vpsAlias) return Boolean(await vpsOption(bot, target.vpsAlias, turn));
      if (target.surface === "cloud" && deps.cloudChanging(bot.cloudBackend === "vps" ? "vps" : "box")) return false;
      const [option] = await deps.options(bot, target.surface, turn);
      if (!option?.available) return false;
      return target.surface !== "remote" || deps.remote.available(target.remoteDesktopId);
    });
  }
  async function direct(ctx: Context, plan: SurfacePlan, task: TaskRecord | undefined, text: string, selected?: ComputerTarget) {
    const pinned = selected ?? named(text) ?? computerTarget(chosenPin(task) ?? undefined, task?.remoteDesktopId);
    const { target, skipped } = await choose(ctx, pinned);
    if (!pinned && !skipped.length && (!target || !plan.pinned || plan.pinned === target.surface)) return { plan };
    const remoteDesktopId = target?.surface === "remote" ? deps.remote.selectedId(target.remoteDesktopId) : undefined;
    const next = resolveSurface({ destination: undefined, pinnedSurface: target?.surface, browserOn: ctx.browserOn, botOpened: plan.botOpened });
    if (target && !sameComputer(pinned, target)) next.pinned = null;
    next.note += computerFallbackNote(skipped, target, label);
    if (target?.remoteDesktopId || target?.vpsAlias) next.note += ` The mounted computer for this request is ${label(target)}.`;
    return { plan: next, remoteDesktopId, vpsAlias: target?.vpsAlias };
  }
  async function room(ctx: Context, input: {
    mayRoute: boolean;
    text: string | undefined;
    settings: RoomExecutionSettings;
    checkpoint: TurnExecutionCheckpoint | undefined;
    instance: ProviderInstance;
    inherited: string | undefined;
  }) {
    const { mayRoute, text, settings, checkpoint, instance, inherited } = input;
    if (checkpoint?.vpsAlias && !deps.registeredVps().some(node => node.sshAlias === checkpoint.vpsAlias)) {
      throw new Error("The VPS from the stopped turn is no longer registered.");
    }
    const pinned = (mayRoute && text ? named(text) : undefined) ?? computerTarget(settings.surface, settings.remoteDesktopId);
    const route = mayRoute && (!inherited || pinned)
      ? await choose({ ...ctx, browserOn: ctx.browserOn && instance.adapter.capabilities.browserMcp === true }, pinned) : undefined;
    const target = route?.target;
    const selection = route && (pinned || route.skipped.length)
      ? { ...settings, surface: target?.surface, remoteDesktopId: target?.surface === "remote" ? deps.remote.selectedId(target.remoteDesktopId) : undefined } : settings;
    const bot = route?.skipped.length && !target ? { ...ctx.bot, computer: undefined } : ctx.bot;
    const computer = turnComputerPlan(bot, selection, checkpoint, instance, ctx.browserOn, inherited);
    if (route) computer.plan.note += computerFallbackNote(route.skipped, target, label);
    if (target?.remoteDesktopId || target?.vpsAlias) computer.plan.note += ` The mounted computer for this request is ${label(target)}.`;
    return { ...computer, vpsAlias: checkpoint?.vpsAlias ?? target?.vpsAlias };
  }
  return { label, direct, room, registered, vpsOption };
}

type Selection = {
  generation: string;
  handoff?: object;
  mounted?: Surface;
  mountedRemoteId?: string;
  mountedVpsAlias?: string;
  selected?: Surface;
  fallbackNote?: string;
};

type Options = ReturnType<typeof createComputerOptions>;

export async function computerSelectionResponse(deps: {
  bot: BotRecord | null | undefined;
  task?: TaskRecord;
  method: "GET" | "POST";
  readBody(): Promise<{ surface?: unknown; computerName?: unknown }>;
  generation: string;
  selection(): Selection | undefined;
  refusal: string;
  cloudHome: boolean;
  options: Options;
  preview(bot: BotRecord): Promise<Surface | "off" | null>;
  requireActive(): void;
  remote: Pick<ReturnType<typeof createRemoteDesktops>, "available" | "selectedId">;
  registered(): RegisteredComputer[];
  vpsOption(bot: BotRecord, alias: string): Promise<Awaited<ReturnType<Options>>[number] | undefined>;
  browserProfileName(bot: BotRecord): string;
  startsOnFirstCall(): boolean;
  label(target: ComputerTarget): string;
  select(target: ComputerTarget, fresh: boolean, requestOnly: boolean): boolean;
}) {
  const { method } = deps;
  const reply = (status: number, body: object) => ({ status, body });
  const source = deps.selection();
  const bot = deps.bot;
  const canSelect = Boolean(source && source.generation === deps.generation && bot && bot.computer !== "off");
  if (!bot) return reply(403, { error: "Computer selection belongs to a direct bot conversation." });
  const body = method === "POST" ? await deps.readBody() : {};
  const name = typeof body.computerName === "string" ? body.computerName.trim() : "";
  const browserOnly = canSelect && Boolean(source?.handoff);
  if (browserOnly && method === "POST" && (name || !handoffSurface(body.surface))) return reply(403, { error: HANDOFF_BROWSER_ONLY });
  const requested = browserOnly && method === "POST" ? handoffSurface(body.surface) : name ? "remote" : body.surface;
  const refusal = canSelect ? undefined : deps.refusal;
  if (method === "POST" && refusal) return reply(403, { error: refusal });
  if (method === "POST" && (body.computerName !== undefined && (!name || name.length > 80 || (body.surface && body.surface !== "remote")) || requested !== "auto" && !parseSurface(requested))) {
    return reply(400, { error: "Choose auto, cloud, vm, local, browser, remote, or a registered computer name." });
  }
  const unoffered = deps.cloudHome && method === "POST" && requested !== "auto" ? cloudHomePlaceRefusal(parseSurface(requested)!) : undefined;
  const options = (await deps.options(bot)).filter(option => !browserOnly || option.surface === "browser");
  const task = deps.task;
  const chosen = browserOnly ? undefined : chosenPlace(task, bot.computer);
  const current = source ? source.mounted ?? "off" : await deps.preview(bot);
  deps.requireActive();
  const registered = !canSelect || browserOnly ? [] : deps.registered();
  const remoteComputers = registered.map(({ id, name, target }) => ({ id, name, surface: target.surface }));
  if (method === "GET") return reply(200, { current, currentRemoteId: source?.mountedRemoteId, canSelect, browserProfile: { id: bot.browserProfile ?? "", name: deps.browserProfileName(bot), changedBy: "the person, in this bot's Browser tab; a Chief of Staff can set it for an idle teammate with propose_profile" }, ...(refusal ? { why: refusal } : browserOnly ? { why: HANDOFF_BROWSER_ONLY } : {}), ...(chosen ? { chosen, chosenNote: "Auto tries the conversation's chosen computer and then the bot's default before choosing another available computer." } : {}), options, remoteComputers });
  if (unoffered) return reply(409, { error: unoffered, options });
  const remoteByName = name ? namedComputers(registered, name) : [];
  if (name && remoteByName.length !== 1) return reply(409, { error: remoteByName.length ? "More than one remote computer has that name." : "No registered remote computer has that name.", remoteComputers });
  const startsOnFirstCall = deps.startsOnFirstCall();
  const preferred = remoteByName[0] ? remoteByName[0].target
    : requested === "auto" ? computerTarget(chosenPin(task) ?? undefined, task?.remoteDesktopId) : undefined;
  const defaultTarget = !browserOnly && (name || requested === "auto") ? computerTarget(parseSurface(bot.computer), bot.remoteDesktopId) : undefined;
  const active = source?.mountedVpsAlias ? { surface: "cloud" as const, vpsAlias: source.mountedVpsAlias } : computerTarget(parseSurface(current), source?.mountedRemoteId);
  const probed = new Map<string, boolean>();
  const remoteBudget = AbortSignal.timeout(8_000);
  const available = async (target: ComputerTarget) => {
    deps.requireActive();
    if (target.vpsAlias) return Boolean(await deps.vpsOption(bot, target.vpsAlias));
    if (!options.some(option => option.surface === target.surface && option.available)) return false;
    if (target.surface !== "remote") return true;
    const id = deps.remote.selectedId(target.remoteDesktopId);
    if (!id) return false;
    if (!probed.has(id)) probed.set(id, !remoteBudget.aborted && await deps.remote.available(id, remoteBudget));
    return probed.get(id) === true;
  };
  const routed = await firstAvailableComputer([preferred, defaultTarget], available);
  let target = routed.target;
  let option = target?.vpsAlias ? await deps.vpsOption(bot, target.vpsAlias) : options.find(candidate => candidate.surface === target?.surface);
  if (!target) {
    const offered = options.filter(candidate => candidate.surface !== "remote" && !routed.skipped.some(skipped => skipped.surface === candidate.surface));
    if (requested === "auto" || name) {
      option = pickComputer(offered, "auto", current ?? undefined, startsOnFirstCall).option;
      if (!option || option.surface === "browser" || !option.ready) {
        const candidates = registered.filter(node => node.target.surface === "remote" || !option?.ready);
        const availableComputer = await firstAvailableComputer(candidates.map(node => node.target), available);
        target = availableComputer.target;
      }
      if (target) option = target.vpsAlias ? await deps.vpsOption(bot, target.vpsAlias) : options.find(candidate => candidate.surface === target?.surface);
      else target = computerTarget(option?.surface);
    } else {
      option = options.find(candidate => candidate.surface === requested);
      target = computerTarget(option?.surface, option?.surface === "remote" ? deps.remote.selectedId(chosenRemoteDesktop(bot, task)) : undefined);
      if (target?.surface === "remote" && !await available(target)) target = undefined;
    }
  }
  if (target?.surface === "remote") target = computerTarget("remote", deps.remote.selectedId(target.remoteDesktopId));
  deps.requireActive();
  if (deps.selection() !== source) return reply(409, { error: "The user request ended before its computer was selected." });
  if (!target || !option?.available) return reply(409, { error: option?.reason ?? "No configured computer or browser is available. Open the Screen panel to set one up.", options });
  const note = computerFallbackNote(routed.skipped, target, deps.label);
  if (!source!.selected && sameComputer(target, active) && (option.ready || startsOnFirstCall)) {
    return reply(200, { status: "ready", surface: current, remoteDesktopId: target.remoteDesktopId, message: (option.ready
      ? "This computer is already selected. Use its mounted tools."
      : "This computer is already selected. It starts on its first call; use its mounted tools.") + note });
  }
  if (!deps.select(target, option.canCreate && !option.ready && !option.canStart, Boolean(name || target.surface === "remote" || target.vpsAlias || chosenPin(task)))) return reply(409, { error: "A computer switch is already pending. End this turn to continue there." });
  source!.fallbackNote = note;
  return reply(200, { status: "pending", surface: target.surface, remoteDesktopId: target.remoteDesktopId,
    message: `End this turn now without using the previous computer tools. OpenMausBot will continue the original request on ${deps.label(target)} with a fresh tool connection.${note}` });
}
