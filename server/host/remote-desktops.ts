import type { BotRecord, TaskRecord } from "../store.ts";
import type { AutoVmClaimSlot } from "../auto-vm-claims.ts";
import type { SendTurnInput } from "../contracts.ts";
import { controlRefusal, type ControlState } from "../control-client.ts";
import { RemoteCuaDesktop, remoteCuaConfig, type RemoteCuaConfig } from "../remote-cua.ts";
import { cuaIdentity, LEGACY_REMOTE_DESKTOP, type createRemoteDesktopProfiles } from "../remote-desktop-profiles.ts";
import { RemoteDesktop, remoteDesktopConfig, remoteDesktopRpc } from "../remote-desktop.ts";

type Owner = AutoVmClaimSlot["owner"];
type Capture = () => Promise<{ png: string; format: string }>;
type Request = Parameters<typeof remoteDesktopRpc>[0];

export function chosenRemoteDesktop(bot: BotRecord, task?: TaskRecord) {
  return task?.surface === "remote" && task.surfaceSource !== "auto" && task.remoteDesktopId
    ? task.remoteDesktopId : bot.remoteDesktopId;
}

/** A saved Mac profile as a connection: with its own sign-in it connects on its own, with none it goes through the
 * server's ssh configuration, as the deployment's own remote Mac does. */
export function savedCuaConfig(saved: { host: string; port?: number }, env: NodeJS.ProcessEnv = process.env): RemoteCuaConfig {
  const identity = "kind" in saved && saved.kind === "cua" ? cuaIdentity(saved as Parameters<typeof cuaIdentity>[0]) : undefined;
  const sshConfigFile = identity ? undefined : remoteCuaConfig(env)?.sshConfigFile;
  return { kind: "cua", sshHost: saved.host, ...(sshConfigFile ? { sshConfigFile } : {}), ...(identity ? { identity } : {}) };
}

export function createRemoteDesktops(deps: {
  enabled(): boolean;
  claim(threadId: string, slot: AutoVmClaimSlot): void;
  bind(owner: Owner, desktopId: string): Promise<void>;
  profiles: ReturnType<typeof createRemoteDesktopProfiles>;
  held(botId: string, threadId: string): boolean;
  cancelled(): Error;
  tools(botId: string, owner: Owner, platform: "darwin" | "linux"): NonNullable<SendTurnInput["integrations"]>["localComputer"];
}) {
  const turns = new Map<string, { generation: string; id: string; desktop: RemoteDesktop | RemoteCuaDesktop }>();
  const configured = () => deps.enabled() && (Boolean(legacy()) || deps.profiles.list().length > 0);
  function legacy() {
    return process.env.OMB_REMOTE_CUA_SSH_HOST?.trim() ? remoteCuaConfig(process.env) : remoteDesktopConfig(process.env);
  }

  function listed() {
    return [...(legacy() ? [{ id: LEGACY_REMOTE_DESKTOP, name: "Deployment configuration", kind: "deployment" as const }] : []), ...deps.profiles.list()];
  }

  function has(id: string) {
    return deps.enabled() && (id === LEGACY_REMOTE_DESKTOP ? Boolean(legacy()) : Boolean(deps.profiles.get(id)));
  }

  function target(id?: string) {
    if (!deps.enabled()) return;
    const fallback = legacy();
    const profiles = id || fallback ? [] : deps.profiles.list();
    const selected = id ?? (fallback ? LEGACY_REMOTE_DESKTOP : profiles.length === 1 ? profiles[0]?.id : undefined);
    if (!selected) return;
    if (selected === LEGACY_REMOTE_DESKTOP) return fallback ? { id: selected, desktop: createDesktop(fallback) } : undefined;
    const saved = deps.profiles.get(selected);
    if (saved) return { id: selected, desktop: saved.kind === "cua" ? new RemoteCuaDesktop(savedCuaConfig(saved)) : new RemoteDesktop(saved) };
  }

  function createDesktop(config: NonNullable<ReturnType<typeof legacy>>) {
    return "sshHost" in config ? new RemoteCuaDesktop(config) : new RemoteDesktop(config);
  }

  function release(owner: Owner) {
    const turn = turns.get(owner.threadId);
    if (turn?.generation !== owner.generation) return;
    turns.delete(owner.threadId);
    turn.desktop.stop();
  }

  async function mount(owner: Owner, botId: string, opts: {
    desktopId?: string;
    isCurrent(): boolean;
    onRejected(failure: string, error?: unknown): void;
    onClaimed(capture: Capture): void;
  }) {
    const chosen = target(opts.desktopId);
    if (!chosen) throw new Error("Choose an available remote desktop in the Bot's screen.");
    const { threadId, generation } = owner;
    const { id, desktop } = chosen;
    turns.set(threadId, { id, desktop, generation });
    if (desktop instanceof RemoteCuaDesktop) {
      try {
        await desktop.prepare();
        if (!opts.isCurrent()) throw deps.cancelled();
      } catch (error) {
        release(owner);
        throw error;
      }
    }
    deps.claim(threadId, {
      owner, lazy: true, label: "the remote desktop", onRejected: opts.onRejected,
      claim: async () => {
        await deps.bind(owner, id);
        opts.onClaimed(() => desktop.frame(AbortSignal.timeout(8_000), () => {
          if (!has(id) || !opts.isCurrent() || deps.held(botId, threadId)) {
            throw new Error("The remote desktop is unavailable.");
          }
        }));
      },
    });
    return deps.tools(botId, owner, desktop instanceof RemoteCuaDesktop ? "darwin" : "linux");
  }

  async function rpc(owner: Owner, body: Request, signal: AbortSignal, authorized: () => boolean, gate: () => Promise<ControlState>) {
    const turn = turns.get(owner.threadId);
    if (turn?.generation !== owner.generation || !has(turn.id)) {
      return { status: 403, payload: { error: "The remote desktop is unavailable." } };
    }
    const active = () => {
      if (!authorized() || !has(turn.id)) throw new Error("Remote desktop access is no longer available.");
    };
    const result = turn.desktop instanceof RemoteCuaDesktop
      ? await turn.desktop.rpc(body, { active, signal, gate: async () => {
        const state = await gate();
        return state.held ? controlRefusal(state) : undefined;
      } })
      : await remoteDesktopRpc(body, { desktop: turn.desktop, active, signal, gate });
    return { status: 200, payload: { result } };
  }

  async function preview(id: string | undefined, threadId: string) {
    const turn = turns.get(threadId);
    const chosen = turn ?? target(id);
    if (!chosen || !has(chosen.id)) throw new Error("Choose an available remote desktop in the Bot's screen.");
    try {
      return await chosen.desktop.frame(AbortSignal.timeout(8_000), () => {
        if (!has(chosen.id)) throw new Error("The remote desktop is unavailable.");
      });
    } finally {
      if (!turn) chosen.desktop.stop();
    }
  }

  return { configured, listed, has, release, mount, rpc, preview };
}
