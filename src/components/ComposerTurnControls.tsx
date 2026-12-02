import { useRef, useState, type CSSProperties } from "react";
import { Play, Square } from "lucide-react";
import { latestStoppedTurn } from "../../shared/stopped-continuation";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { Message } from "@/state/store";
import { useStoreDispatch } from "@/state/store-select";
import { SIMPLE_CONTROL } from "./composer-simple";

export function ComposerTurnControls({ threadId, messages, mayAct, showStop, showContinue, onStop, compact, inSlot, slot }: {
  threadId: string;
  messages: readonly Message[];
  mayAct?: (asker: Message["continueBy"]) => boolean;
  showStop: boolean;
  showContinue: boolean;
  onStop: () => void;
  compact: boolean;
  inSlot: boolean;
  slot: { className: string; style?: CSSProperties };
}) {
  const dispatch = useStoreDispatch();
  const attempted = useRef<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const stopped = showContinue ? latestStoppedTurn(messages) : undefined;
  const continueTurn = () => {
    if (!stopped?.canContinue || attempted.current === stopped.id) return;
    attempted.current = stopped.id;
    setPending(stopped.id);
    dispatch({ type: "continueStoppedTurn", threadId, messageId: stopped.id, onSettled: (ok) => {
      if (ok || attempted.current !== stopped.id) return;
      attempted.current = null;
      setPending(null);
    } });
  };

  if (showStop) return (
    <button
      type="button"
      onClick={onStop}
      aria-label={t("chat.stopTurn")}
      data-composer-end="stop"
      data-composer-stop={compact ? (inSlot ? "slot" : "beside") : undefined}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full",
        !compact ? "size-8 text-ink-secondary hover:bg-raised hover:text-ink"
          : inSlot ? cn("size-7", slot.className) : SIMPLE_CONTROL,
      )}
      style={inSlot ? slot.style : undefined}
      title={t("chat.stop")}
    >
      <Square size={compact ? 10 : 14} className="fill-current" />
    </button>
  );
  if (!stopped?.canContinue || mayAct?.(stopped.continueBy) === false) return null;
  return (
    <button
      type="button"
      className="flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-ink-secondary hover:bg-raised hover:text-ink disabled:opacity-60"
      disabled={pending === stopped.id}
      onClick={continueTurn}
      aria-label={t("chat.continueTurn")}
      title={t("chat.continueTurn")}
      data-composer-continue
    >
      <Play size={12} className="fill-current" aria-hidden="true" />
      {t("chat.continue")}
    </button>
  );
}
