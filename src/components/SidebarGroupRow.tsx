import { memo, useEffect, useRef } from "react";
import { Archive, ChevronRight, Plus } from "lucide-react";
import { cn } from "@/lib/cn";
import { sameDrawnBots } from "@/lib/drawn-bots";
import { t } from "@/lib/i18n";
import { useAdvancedMode } from "@/lib/interface-mode";
import { openRoomRow } from "@/lib/last-room-thread";
import { feedPreview } from "@/lib/room-feed";
import { searchMatchesThreads, useSearchDisclosure } from "@/lib/search-disclosure";
import type { SidebarDensity } from "@/lib/sidebar-preferences";
import { useStoreRef } from "@/state/store-ref";
import { useStoreSelector } from "@/state/store-select";
import { formatTime, type Bot, type Group } from "@/state/store";
import { GroupThreadList } from "./SidebarGroupThreadList";
import { RowDot, RowStatusText, rowSelectedSurface } from "./SidebarRowMarkers";
import { SIMPLE_ROW_FOCUS } from "./SidebarSimpleTop";
import { RoomMark, StackedMauses } from "./StackedMauses";
import { useRoomFeed } from "./room-feed/use-room-feed";
import { groupPreview } from "./sidebar-preview";
import { groupDisplayName } from "@/lib/group-name";

export const GroupListItem = memo(function GroupListItem({ group, viewerEmail, density, compact: oneLine, query = "", onMenu, onOpen }: {
  group: Group;
  viewerEmail?: string | null;
  density: SidebarDensity; compact?: boolean;
  query?: string;
  onMenu?: (menu: { groupId: string; x: number; y: number }) => void;
  /** A default group nobody opened yet (DefaultGroupRow): what a click or New thread does. */
  onOpen?: (newThread: boolean) => void;
}) {
  const store = useStoreRef(), { dispatch } = store;
  const bots = useStoreSelector((s) => s.bots, sameDrawnBots), instances = useStoreSelector((s) => s.instances);
  const advanced = useAdvancedMode(), feed = useRoomFeed(group);
  const selected = useStoreSelector((s) => s.activeView === "chat" && s.selectedId === group.id);
  const [threadsOpen, setThreadsOpen] = useSearchDisclosure(`group:${group.id}`, query ?? "", searchMatchesThreads(query ?? "", group.tasks), selected);
  const wasSelected = useRef(selected);
  useEffect(() => {
    if (selected && !wasSelected.current) setThreadsOpen(true);
    wasSelected.current = selected;
  }, [selected]);
  const hasThreadList = !group.historyArchive && !feed && ((group.tasks?.length ?? 1) > 1 || Boolean(query));
  const expanded = !group.dm && threadsOpen && density !== "icons" && hasThreadList;
  const compact = oneLine && density !== "icons";
  const simpleRow = !advanced && density === "comfortable";
  const railTile = !advanced && density === "icons";
  const roomBusy = Boolean(group.busyBotId) || Boolean(group.working);
  const members = group.memberIds
    .map((id) => bots.find((b) => b.id === id))
    .filter((b): b is Bot => Boolean(b));
  const last = group.messages.at(-1);
  const historyBot = group.historyArchive ? group.tasks?.find((task) => task.threadId === group.threadId)?.conversationMove?.botName : undefined;
  const historyLabel = historyBot ? t("sidebar.history.withBot", { name: historyBot }) : t("sidebar.section.deletedBotHistory");
  const iconLabel = group.historyArchive ? `${groupDisplayName(group)} · ${historyLabel}` : groupDisplayName(group);
  return (
    <>
    <div className={cn("group relative", railTile && "mx-auto w-[54px]")}>
    <button
      data-sidebar-group-row={group.id}
      aria-current={selected && !expanded ? "page" : undefined}
      onClick={() => (onOpen ? onOpen(false) : openRoomRow(dispatch, group, store.state(), viewerEmail))}
      onContextMenu={onMenu && ((e) => {
        if (onOpen) return;
        e.preventDefault();
        onMenu({ groupId: group.id, x: e.clientX, y: e.clientY });
      })}
      // The ContextMenu key's native event carries no useful coordinates.
      onKeyDown={onMenu && ((e) => {
        if (onOpen) return;
        if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
        e.preventDefault();
        const rect = e.currentTarget.getBoundingClientRect();
        onMenu({ groupId: group.id, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
      })}
      className={cn(
        "relative flex w-full items-center rounded-md text-left", SIMPLE_ROW_FOCUS,
        density === "icons" ? (railTile ? "h-[54px] justify-center" : "justify-center px-1 py-1.5") : simpleRow
          ? cn("gap-2.5 rounded-xl py-2 pr-2 group-hover:pr-9 group-focus-within:pr-9 max-md:pr-9 touch:pr-9 md:h-[54px] md:py-0", !group.dm && hasThreadList ? "pl-6" : "pl-2") : "gap-2 py-1.5 pl-6 pr-9",
        selected && !expanded ? rowSelectedSurface : "hover:bg-ink/[0.06]", compact && "gap-2 rounded-lg py-1 md:h-[34px] max-md:py-1.5",
      )}
      title={density === "icons" ? iconLabel : undefined}
      aria-label={density === "icons" ? iconLabel : undefined}
    >
      {group.historyArchive ? <Archive aria-hidden="true" size={simpleRow || railTile ? 24 : 18} className="shrink-0 text-ink-secondary" /> : group.dm ? <StackedMauses members={members} density={railTile ? "comfortable" : density} large={simpleRow || railTile} /> : <RoomMark density={railTile ? "comfortable" : density} large={simpleRow || railTile} />}
      <div className={cn("min-w-0 flex-1", density === "icons" && "hidden")}>
        <div className={cn("flex items-baseline justify-between gap-2", simpleRow && "pr-7")}>
          <span className="truncate text-[14px] font-medium leading-5 text-ink">{groupDisplayName(group)}</span>
          {advanced && selected && last && !expanded && <span className="shrink-0 text-[12px] font-medium leading-4 text-ink-secondary">{formatTime(last.at)}</span>}
          {!simpleRow && (expanded || compact) && group.unread && <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-label={t("task.unreadMany")} />}
          {simpleRow && !expanded && group.unread && <RowDot />}
        </div>
        {!compact && !expanded && <div className="flex items-center justify-between gap-2">
          <span className="truncate text-[13px] leading-[18px] text-ink-secondary">{group.historyArchive ? historyLabel : group.description || (feed && feedPreview(group)) || groupPreview(group, bots, instances, advanced)}</span>
          {!simpleRow && group.unread && <span className="size-2 shrink-0 rounded-full bg-accent" />}
        </div>}
        {simpleRow && <RowStatusText unread={group.unread} />}
      </div>
      {density === "icons" && group.unread && (
        <span className={cn("absolute size-2 rounded-full border border-panel bg-accent", railTile ? "right-1 top-1" : "bottom-1.5 right-1.5")} />
      )}
    </button>
    {!group.dm && density !== "icons" && hasThreadList && <button type="button" aria-label={t(expanded ? "task.collapseNamed" : "task.expandNamed", { name: groupDisplayName(group) })} aria-expanded={expanded}
      onClick={() => setThreadsOpen((open) => !open)} className="absolute left-0.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-ink-secondary outline-none hover:text-ink focus-visible:ring-1 focus-visible:ring-accent/60">
      <ChevronRight aria-hidden="true" size={12} className={cn("transition-transform", expanded && "rotate-90")} />
    </button>}
    {!group.historyArchive && !group.dm && density !== "icons" && <button type="button" disabled={roomBusy && !feed} aria-label={t("task.newShort")} title={t(roomBusy && !feed ? "task.newBusy" : "task.newShort")}
      onClick={() => { if (onOpen) return onOpen(true); setThreadsOpen(true); dispatch({ type: "newGroupTask", groupId: group.id }); }}
      className="pointer-events-none absolute right-1 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded text-ink-secondary opacity-0 hover:bg-raised hover:text-ink disabled:opacity-40 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 max-md:pointer-events-auto max-md:opacity-70 touch:pointer-events-auto touch:opacity-70 touch:disabled:opacity-40"><Plus size={16} /></button>}
    </div>
    {expanded && <GroupThreadList group={group} selected={selected} query={groupDisplayName(group).toLowerCase().includes(query.toLowerCase()) ? "" : query} />}
    </>
  );
});
