import type { RoomExecutionPatch, RoomTaskUpdateResponse, Surface } from "../../shared/wire.ts";
import type { RequestAuth } from "../request-auth.ts";
import { ownerOrAdmin } from "../request-auth.ts";
import type { Store } from "../store.ts";
import { checkedConversationSurface } from "../surface.ts";
import { refusalBody } from "../user-errors.ts";
import { PASS, type RouteHandler } from "./table.ts";
import type { ModelSelection } from "../contracts.ts";
import type { ServerErrorBody } from "../../shared/server-text.ts";

interface RoomExecutionRouteDeps {
  store: Pick<Store, "group" | "groupTaskByThread" | "groupTopicPause" | "patchGroupTask">;
  visible(auth: RequestAuth, threadId: string): boolean;
  refusal(auth: RequestAuth, threadId: string): string | null;
  checkedModel(raw: unknown): { ok: true; selection: ModelSelection } | ({ ok: false; status: number } & ServerErrorBody);
  placeRefusal(surface: Surface): string | undefined;
  hasRemoteDesktop(id: string): boolean;
  busy(threadId: string): boolean;
  clearRoomSessions(threadId: string): void;
}

export function createRoomExecutionRoutes(deps: RoomExecutionRouteDeps): RouteHandler {
  return async ({ path, method, req, res, auth, json, readBody }) => {
    const match = /^\/api\/groups\/([\w-]+)\/tasks\/([\w-]+)\/execution$/.exec(path);
    if (!match || method !== "PATCH") return PASS;
    const [, groupId, threadId] = match;
    const group = deps.store.group(groupId);
    if (!group || group.dm || !deps.store.groupTaskByThread(groupId, threadId) || !deps.visible(auth, threadId)) {
      return json(res, 404, { error: "no such room topic" });
    }
    if (!ownerOrAdmin(auth)) return json(res, 403, { error: "Changing a room topic's computer or model requires owner or admin access." });
    const refusal = deps.refusal(auth, threadId);
    if (refusal) return json(res, 403, { error: refusal });
    const body = await readBody(req);
    if (deps.store.groupTopicPause(groupId, threadId) === "deleted") return json(res, 409, { error: "This conversation is read-only." });
    if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some((key) => !["surface", "remoteDesktopId", "modelSelection", "followRoomRules", "sharePrivateHistory"].includes(key))) {
      return json(res, 400, { error: "Send a room topic computer or model setting." });
    }
    const patch: RoomExecutionPatch = {};
    const move = deps.store.groupTaskByThread(groupId, threadId)?.conversationMove;
    for (const key of ["followRoomRules", "sharePrivateHistory"] as const) {
      if (body[key] === undefined) continue;
      if (!move || typeof body[key] !== "boolean") return json(res, 400, { error: "Choose a setting for a moved room topic." });
      patch[key] = body[key];
    }
    const historyChanged = patch.sharePrivateHistory !== undefined && patch.sharePrivateHistory !== Boolean(move?.sharePrivateHistory);
    if (historyChanged && deps.busy(threadId)) return json(res, 409, { error: "Wait until the conversation is idle before changing history sharing." });
    if (body.surface !== undefined || body.remoteDesktopId !== undefined) {
      const checked = checkedConversationSurface(body, deps.hasRemoteDesktop);
      if (!checked.ok) return json(res, 400, { error: checked.error });
      if (checked.surface === undefined) return json(res, 400, { error: "Choose a computer for the room topic." });
      const denied = checked.surface && deps.placeRefusal(checked.surface);
      if (denied) return json(res, 403, { error: denied });
      if (checked.surface === "remote" && !checked.remoteDesktopId) {
        return json(res, 400, { error: "Choose a specific remote desktop for this room topic." });
      }
      patch.surface = checked.surface;
      patch.remoteDesktopId = checked.remoteDesktopId ?? null;
    }
    if (body.modelSelection === null) patch.modelSelection = null;
    else if (body.modelSelection !== undefined) {
      const checked = deps.checkedModel(body.modelSelection);
      if (!checked.ok) return json(res, checked.status, refusalBody(checked));
      patch.modelSelection = checked.selection;
    }
    if (!Object.keys(patch).length) return json(res, 400, { error: "Choose a computer or model for the room topic." });
    const task = deps.store.patchGroupTask(groupId, threadId, patch);
    if (!task) return json(res, 404, { error: "no such room topic" });
    if (historyChanged) deps.clearRoomSessions(threadId);
    return json(res, 200, { task } satisfies RoomTaskUpdateResponse);
  };
}
