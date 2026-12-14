import { useId, useRef, useState } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import type { RoomExecutionPatch, RoomTaskUpdateResponse } from "../../shared/wire";
import { t } from "@/lib/i18n";
import { placeLabelKey, type Place } from "@/lib/place";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { api, type Bot, type Group, type GroupTask } from "@/state/store";
import { EffortRow, ModelPicker } from "./ModelPicker";
import { Select } from "./Select";
import { PlaceChip } from "./PlaceChip";
import { RemoteDesktopPicker, useRemoteDesktops } from "./RemoteDesktopPanel";
import type { SidebarMenuItem } from "./SidebarPopoverMenu";

export function useRoomTopicExecution(group?: Group, members?: Bot[], startsThread?: boolean) {
  const owner = useOwnerOrAdmin(Boolean(group && !group.dm && !startsThread));
  const [openedThread, setOpenedThread] = useState<string>();
  const task = group?.tasks?.find((item) => item.threadId === group.threadId);
  const member = members?.find((bot) => !bot.id.startsWith("link-") && !bot.hidden && (!task?.conversationMove || task.conversationMove.botId === bot.id));
  if (owner !== true || startsThread || !group || group.dm || !task || !member || task.conversationMove?.paused === "deleted") return {};
  const item: SidebarMenuItem = {
    key: "room-topic-execution",
    label: t("room.execution.title"),
    icon: <SlidersHorizontal size={16} aria-hidden="true" />,
    onSelect: () => setOpenedThread(task.threadId),
  };
  return {
    item,
    panel: openedThread === task.threadId && (
      <RoomTopicExecution key={task.threadId} groupId={group.id} task={task} member={member} onClose={() => setOpenedThread(undefined)} />
    ),
  };
}

function RoomTopicExecution({ groupId, task, member, onClose }: { groupId: string; task: GroupTask; member: Bot; onClose: () => void }) {
  const titleId = useId();
  const repliesId = useId();
  const dispatch = useStoreDispatch();
  const config = useStoreSelector((s) => s.config);
  const desktops = useRemoteDesktops(config?.remoteDesktopManagement ? config : null);
  const [choosingRemote, setChoosingRemote] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const writing = useRef(false);
  const follow = t("room.execution.follow");
  const pickerBot = {
    ...member, id: `room-topic-${task.threadId}`, threadId: task.threadId, computer: undefined, tasks: undefined,
    modelSelection: task.modelSelection ?? { instanceId: "", model: follow }, busy: saving,
  };

  const save = async (patch: RoomExecutionPatch) => {
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    setError("");
    try {
      const result = await api<RoomTaskUpdateResponse>(`/api/groups/${groupId}/tasks/${task.threadId}/execution`, {
        method: "PATCH", body: JSON.stringify(patch),
      });
      if (result?.task) dispatch({ type: "roomExecutionSaved", groupId, task: result.task });
      setChoosingRemote(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      writing.current = false;
      setSaving(false);
    }
  };
  const pickPlace = (surface: Place | null) => {
    setError("");
    if (surface === "remote") setChoosingRemote(true);
    else void save({ surface });
  };

  return <section aria-labelledby={titleId} aria-busy={saving || undefined} className="mb-2 rounded-xl border border-hairline/60 bg-card px-3 py-2 text-[13px] text-ink">
    <div className="flex items-center justify-between gap-2">
      <h2 id={titleId} className="font-medium">{t("room.execution.title")}</h2>
      <button type="button" aria-label={t("common.close")} onClick={onClose} className="flex size-7 items-center justify-center rounded-full text-ink-secondary hover:bg-raised">
        <X size={14} aria-hidden="true" />
      </button>
    </div>
    <p className="text-[12px] text-ink-secondary">{t("room.execution.nextMessage")}</p>
    <div className="mt-1 flex flex-wrap items-center justify-between gap-1">
      <span>{t("place.chipTitle")}</span>
      <div className="flex items-center gap-1">
        <span className="text-ink-secondary">{task.surface ? t(placeLabelKey(task.surface)) : follow}</span>
        <PlaceChip bot={pickerBot} task={task} disabled={saving} followLabel={follow} live={false} onPin={pickPlace} />
      </div>
    </div>
    {(choosingRemote || task.surface === "remote") && <RemoteDesktopPicker
      desktops={desktops} id={task.remoteDesktopId} label={t("remoteDesktop.conversation")} fallback={t("remoteDesktop.choose")}
      disabled={saving} onSelect={(id) => { if (id) void save({ surface: "remote", remoteDesktopId: id }); }}
    />}
    <div className="flex flex-wrap items-center gap-1">
      <div className="min-w-0 flex-1">
        <ModelPicker bot={pickerBot} contained label={t("model.simple.model")} size="sm"
          onSelectionChange={(modelSelection) => void save({ modelSelection })} />
      </div>
      {task.modelSelection && <button type="button" disabled={saving} aria-label={t("room.execution.resetModel")}
        title={t("room.execution.resetModel")} onClick={() => void save({ modelSelection: null })}
        className="rounded-md px-2 py-1 text-[12px] text-ink-secondary hover:bg-raised disabled:opacity-50">{t("keys.clear")}</button>}
    </div>
    {task.modelSelection && !saving && <EffortRow compact bot={pickerBot} label={t("model.section.effort")}
      onSelectionChange={(modelSelection) => void save({ modelSelection })} />}
    {task.conversationMove && <div className="mt-2 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <label htmlFor={repliesId}>{t("room.execution.replies")}</label>
        <Select id={repliesId} size="sm" disabled={saving} value={task.conversationMove.followRoomRules ? "room" : "original"}
          onChange={(event) => void save({ followRoomRules: event.target.value === "room" })}>
          <option value="original">{task.conversationMove.botName}</option>
          <option value="room">{t("room.execution.followRoomRules")}</option>
        </Select>
      </div>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-0.5 shrink-0" checked={Boolean(task.conversationMove.sharePrivateHistory)} disabled={saving || task.working}
          onChange={(event) => void save({ sharePrivateHistory: event.target.checked })} />
        <span>{t("chat.move.sharePrivateHistory")}<span className="block text-ink-secondary">{t("chat.move.modelAccess")}</span></span>
      </label>
    </div>}
    {error && <p className="mt-1 break-words text-[12px] text-danger" role="alert">{error}</p>}
  </section>;
}
