import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { t } from "@/lib/i18n";
import { api } from "@/state/store";

export function ConversationFolderDialog({ endpoint, current, pending, onClose }: {
  endpoint: string;
  current?: string | null;
  pending?: string;
  onClose: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const returnFocus = useRef(document.activeElement);
  const [folder, setFolder] = useState(pending ?? current ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const close = () => { if (!saving.current) onClose(); };
  useModalDialog(dialog, close);
  useEffect(() => {
    input.current?.focus();
    return () => { if (returnFocus.current instanceof HTMLElement) returnFocus.current.focus(); };
  }, []);

  const save = async () => {
    const cwd = folder.trim();
    if (!cwd || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      await api(endpoint, { method: "PATCH", body: JSON.stringify({ cwd }) });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  return createPortal(<div data-thread-overlay className="fixed inset-0 z-50 flex items-center justify-center bg-ink/[0.20] p-4"
    onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div ref={dialog} role="dialog" tabIndex={-1} aria-modal="true" aria-labelledby={id} aria-busy={busy || undefined}
      className="w-full max-w-[440px] rounded-2xl border border-hairline bg-panel p-5 text-ink shadow-2xl">
      <h2 id={id} className="text-[17px] font-semibold">{t("task.folder.change")}</h2>
      <p className="mt-2 text-[13px] text-ink-secondary">{t("task.folder.nextTurn")}</p>
      <dl className="mt-3 text-[13px]">
        <dt className="text-ink-secondary">{t("task.folder.current")}</dt>
        <dd className="mt-1 break-all font-mono">{current ?? t("task.folder.default")}</dd>
      </dl>
      <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label className="mt-4 block text-[13px] text-ink-secondary">{t("task.folder.destination")}
          <input ref={input} value={folder} disabled={busy} autoComplete="off" spellCheck={false}
            onChange={(event) => { setFolder(event.target.value); setError(""); }} placeholder={t("task.folder.placeholder")}
            className="mt-1 w-full rounded-lg border border-hairline bg-inset px-3 py-2 font-mono text-[13px] text-ink focus:border-focus focus:outline-none" />
        </label>
        {error && <p role="alert" className="mt-2 text-[13px] text-danger">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={close} className="rounded-lg px-3 py-2 text-[13px] text-ink-secondary hover:bg-raised disabled:opacity-45">{t("common.cancel")}</button>
          <button type="submit" disabled={busy || !folder.trim()} className="rounded-full bg-ink px-3 py-2 text-[13px] font-medium text-app disabled:opacity-45">{t("common.save")}</button>
        </div>
      </form>
    </div>
  </div>, document.body);
}
