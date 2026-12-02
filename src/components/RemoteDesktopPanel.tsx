import { useEffect, useId, useState } from "react";
import { Loader2 } from "lucide-react";
import { t } from "@/lib/i18n";
import { remoteScreenshotSource } from "@/lib/remote-desktop";
import { api } from "@/state/store";
import { remoteDesktopName, remoteDesktopsPath, type RemoteDesktopSummary } from "./RemoteDesktopSettings";
import { Select } from "./Select";

export function useRemoteDesktops(config: object | null | undefined) {
  const [desktops, setDesktops] = useState<RemoteDesktopSummary[]>([]);
  useEffect(() => {
    if (!config) {
      setDesktops([]);
      return;
    }
    const controller = new AbortController();
    void api<{ desktops: RemoteDesktopSummary[] }>(remoteDesktopsPath, { signal: controller.signal })
      .then(({ desktops }) => { if (!controller.signal.aborted) setDesktops(desktops); })
      .catch(() => { if (!controller.signal.aborted) setDesktops([]); });
    return () => controller.abort();
  }, [config]);
  return desktops;
}

export function RemoteDesktopPicker({ desktops, label, id, disabled, fallback, onSelect }: {
  desktops: RemoteDesktopSummary[];
  label: string;
  id?: string;
  disabled: boolean;
  fallback: string;
  onSelect(id: string): void;
}) {
  const pickerId = useId();
  return <div className="grid gap-1 text-[12px] text-ink-secondary">
    <label htmlFor={pickerId}>{label}</label>
    <Select
      id={pickerId}
      className="w-full"
      disabled={disabled}
      value={id ?? ""}
      onChange={event => onSelect(event.target.value)}
    >
      <option value="">{fallback}</option>
      {id && !desktops.some(desktop => desktop.id === id) && <option value={id} disabled>{t("remoteDesktop.missing")}</option>}
      {desktops.map(desktop => <option value={desktop.id} key={desktop.id}>{remoteDesktopName(desktop)}</option>)}
    </Select>
  </div>;
}

export function RemoteDesktopPreview({ url, name, active, busy }: {
  url: string;
  name: string;
  active: boolean;
  busy: boolean;
}) {
  const [frame, setFrame] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const capture = async () => {
      try {
        const image = remoteScreenshotSource(await api<unknown>(url, { signal: controller.signal }));
        if (controller.signal.aborted) return;
        if (!image) throw new Error();
        setFrame(image);
        setFailed(false);
      } catch {
        if (controller.signal.aborted) return;
        setFrame(undefined);
        setFailed(true);
      }
      if (!controller.signal.aborted) timer = setTimeout(capture, busy ? 4_000 : 15_000);
    };
    void capture();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [url, active, busy, retry]);
  if (frame) return <img src={frame} alt={t("computer.screenOf", { name })} className="h-full w-full object-contain" />;
  return <div className="flex flex-col items-center gap-2 px-4 text-center text-[12px] text-ink-secondary" role="status">
    {failed ? <>
      <span>{t("remoteDesktop.previewFailed")}</span>
      <button type="button" className="rounded-lg bg-control px-3 py-1.5 font-medium text-ink hover:bg-raised"
        onClick={() => { setFailed(false); setRetry(value => value + 1); }}>{t("remoteDesktop.retry")}</button>
    </> : <>
      <Loader2 size={18} className="animate-spin" aria-hidden="true" />
      <span>{t("computer.waitingFrame")}</span>
    </>}
  </div>;
}
export function RemoteDesktopChoices({ desktops, defaultId, threadRemoteId, allowOverride, busy, onDefault, onOverride }: {
  desktops: RemoteDesktopSummary[];
  defaultId?: string;
  threadRemoteId?: string;
  allowOverride: boolean;
  busy: boolean;
  onDefault(id: string): void;
  onOverride(id: string): void;
}) {
  return desktops.length > 0 && <div className="mt-4 grid gap-3 rounded-xl bg-card p-4">
    <RemoteDesktopPicker
      desktops={desktops}
      label={t("remoteDesktop.botDefault")}
      id={defaultId}
      fallback={t("remoteDesktop.choose")}
      disabled={busy}
      onSelect={onDefault}
    />
    {allowOverride && <RemoteDesktopPicker
      desktops={desktops}
      label={t("remoteDesktop.conversation")}
      id={threadRemoteId}
      fallback={t("remoteDesktop.followBot")}
      disabled={busy}
      onSelect={onOverride}
    />}
  </div>;
}
