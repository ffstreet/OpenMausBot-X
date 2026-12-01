import { useEffect, useId, useRef, useState } from "react";
import { ArrowRightLeft, X } from "lucide-react";
import type { ConversationMovePreview, ConversationMoveResult } from "../../shared/wire";
import { t } from "@/lib/i18n";
import { randomUuid } from "@/lib/random-uuid";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { roomFeedShows, openFeedThread } from "@/lib/room-feed";
import { useStoreRef } from "@/state/store-ref";
import { api } from "@/state/store";
import { Select } from "./Select";
import type { SidebarMenuItem } from "./SidebarPopoverMenu";

export function useConversationMove(owner: { id: string; threadId: string } | undefined, fromRoom: boolean) {
  const allowed = useOwnerOrAdmin(Boolean(owner));
  const [opened, setOpened] = useState<string>();
  if (!owner || allowed !== true) return {};
  const label = t(fromRoom ? "chat.move.toPrivate" : "chat.move.toRoom");
  const item: SidebarMenuItem = {
    key: "move-conversation", icon: <ArrowRightLeft size={16} aria-hidden="true" />, label,
    onSelect: () => setOpened(owner.threadId),
  };
  return { item, panel: opened === owner.threadId && <MovePanel key={opened} threadId={opened} label={label} onClose={() => setOpened(undefined)} /> };
}

function MovePanel({ threadId, label, onClose }: { threadId: string; label: string; onClose: () => void }) {
  const store = useStoreRef();
  const titleId = useId();
  const destinationId = useId();
  const [preview, setPreview] = useState<ConversationMovePreview>();
  const [id, setId] = useState("");
  const [sharePrivateHistory, setSharePrivateHistory] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const inFlight = useRef(false);
  const operation = useRef<string | undefined>(undefined);
  const endpoint = `/api/threads/${threadId}/move`;
  useEffect(() => {
    let current = true;
    setLoading(true);
    void api<ConversationMovePreview>(endpoint).then((result) => {
      if (!current || !result) return;
      setPreview(result);
      setId(result.targets.length === 1 ? result.targets[0]!.id : "");
    }).catch((cause: unknown) => {
      if (current) setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [endpoint]);
  const destination = preview?.targets.find((candidate) => candidate.id === id);
  const responder = preview?.responder ?? destination;
  const access = preview?.direction === "room" ? "chat.move.roomAccess"
    : preview?.privateAudience === "you" ? "chat.move.personalAccess" : "chat.move.privateAccess";

  const move = async () => {
    if (!preview || !destination || inFlight.current) return;
    inFlight.current = true;
    operation.current ??= randomUuid();
    setSaving(true);
    setError("");
    try {
      const result = await api<ConversationMoveResult>(endpoint, {
        method: "POST", body: JSON.stringify({ operationId: operation.current, revision: preview.revision, sourceId: preview.sourceId, targetId: destination.id, ...(preview.direction === "room" ? { sharePrivateHistory } : {}) }),
      });
      if (!result) return;
      const { dispatch, state } = store;
      dispatch({ type: "select", id: result.ownerId });
      const room = state().groups.find((candidate) => candidate.id === result.ownerId);
      if (preview.direction === "private") dispatch({ type: "switchTask", botId: result.ownerId, threadId });
      else if (room && roomFeedShows(state().config, room)) dispatch(openFeedThread(result.ownerId, threadId));
      else dispatch({ type: "switchGroupTask", groupId: result.ownerId, threadId });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return <section aria-labelledby={titleId} aria-busy={saving || loading || undefined} className="mb-2 rounded-xl border border-hairline/60 bg-card px-3 py-2 text-[13px] text-ink">
    <div className="flex items-center justify-between gap-2">
      <h2 id={titleId} className="font-medium">{label}</h2>
      <button type="button" aria-label={t("common.close")} onClick={onClose} className="flex size-7 items-center justify-center rounded-full text-ink-secondary hover:bg-raised">
        <X size={14} aria-hidden="true" />
      </button>
    </div>
    {preview?.targets.length === 0 && <p className="text-ink-secondary">{t("chat.move.noDestination")}</p>}
    {!!preview?.targets.length && <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={destinationId}>{t("chat.move.destination")}</label>
      <Select id={destinationId} size="sm" value={id} disabled={saving}
        onChange={(event) => { operation.current = undefined; setId(event.target.value); }}>
        {!id && <option value="">{t("chat.move.choose")}</option>}
        {preview.targets.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
      </Select>
    </div>}
    {destination && responder && <p className="mt-2 space-y-1 text-ink-secondary">
      <span className="block">{t("chat.move.responder", { name: responder.name })}</span>
      <span className="block">{t(access, { name: destination.name })}</span>
    </p>}
    {destination && preview?.direction === "room" && <label className="mt-2 flex items-start gap-2">
      <input type="checkbox" className="mt-0.5 shrink-0" checked={sharePrivateHistory} disabled={saving}
        onChange={(event) => { operation.current = undefined; setSharePrivateHistory(event.target.checked); }} />
      <span>{t("chat.move.sharePrivateHistory")}<span className="block text-ink-secondary">{t("chat.move.modelAccess")}</span></span>
    </label>}
    {error && <p role="alert" className="mt-1 break-words text-danger">{error}</p>}
    {preview && destination && <button type="button" disabled={saving} className="ui-pill mt-2" onClick={() => void move()}>{t("chat.move.confirm")}</button>}
  </section>;
}
