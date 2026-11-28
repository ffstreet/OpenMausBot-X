import type { AutoVmClaimSlot } from "../auto-vm-claims.ts";
import type { SendTurnInput } from "../contracts.ts";
import { controlRefusal, type ControlState } from "../control-client.ts";
import { RemoteCuaDesktop, remoteCuaConfig } from "../remote-cua.ts";
import { RemoteDesktop, remoteDesktopConfig, remoteDesktopRpc } from "../remote-desktop.ts";

type Owner = AutoVmClaimSlot["owner"];
type Capture = () => Promise<{ png: string; format: string }>;
type Request = Parameters<typeof remoteDesktopRpc>[0];

export function createRemoteDesktops(deps: {
  enabled(): boolean;
  claim(threadId: string, slot: AutoVmClaimSlot): void;
  bind(owner: Owner): Promise<void>;
  held(botId: string, threadId: string): boolean;
  cancelled(): Error;
  tools(botId: string, owner: Owner, platform: "darwin" | "linux"): NonNullable<SendTurnInput["integrations"]>["localComputer"];
}) {
  const turns = new Map<string, { generation: string; desktop: RemoteDesktop | RemoteCuaDesktop }>();
  const configured = () => deps.enabled() && Boolean(target());
  function target() {
    return process.env.OMB_REMOTE_CUA_SSH_HOST?.trim() ? remoteCuaConfig(process.env) : remoteDesktopConfig(process.env);
  }

  function release(owner: Owner) {
    const turn = turns.get(owner.threadId);
    if (turn?.generation !== owner.generation) return;
    turns.delete(owner.threadId);
    turn.desktop.stop();
  }

  async function mount(owner: Owner, botId: string, opts: {
    isCurrent(): boolean;
    onRejected(failure: string, error?: unknown): void;
    onClaimed(capture: Capture): void;
  }) {
    const config = deps.enabled() ? target() : undefined;
    if (!config) throw new Error("The remote desktop is unavailable. Check its configuration.");
    const { threadId, generation } = owner;
    const desktop = "sshHost" in config ? new RemoteCuaDesktop(config) : new RemoteDesktop(config);
    turns.set(threadId, { desktop, generation });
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
        await deps.bind(owner);
        if (!(desktop instanceof RemoteDesktop)) return;
        opts.onClaimed(() => desktop.frame(AbortSignal.timeout(8_000), () => {
          if (!configured() || !opts.isCurrent() || deps.held(botId, threadId)) {
            throw new Error("The remote desktop is unavailable.");
          }
        }));
      },
    });
    return deps.tools(botId, owner, desktop instanceof RemoteCuaDesktop ? "darwin" : "linux");
  }

  async function rpc(owner: Owner, body: Request, signal: AbortSignal, authorized: () => boolean, gate: () => Promise<ControlState>) {
    const turn = turns.get(owner.threadId);
    if (turn?.generation !== owner.generation || !configured()) {
      return { status: 403, payload: { error: "The remote desktop is unavailable." } };
    }
    const active = () => {
      if (!authorized() || !configured()) throw new Error("Remote desktop access is no longer available.");
    };
    const result = turn.desktop instanceof RemoteCuaDesktop
      ? await turn.desktop.rpc(body, { active, signal, gate: async () => {
        const state = await gate();
        return state.held ? controlRefusal(state) : undefined;
      } })
      : await remoteDesktopRpc(body, { desktop: turn.desktop, active, signal, gate });
    return { status: 200, payload: { result } };
  }

  return { configured, release, mount, rpc };
}
