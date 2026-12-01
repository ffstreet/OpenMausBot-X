import { useCallback, useEffect, useState } from "react";

import type { ForkDownloadView } from "../../electron/fork-downloads.mjs";
import { openExternalLink } from "@/lib/app-links";
import { t } from "@/lib/i18n";
import {
  updateChannelStatusText,
  updateChannelTitle,
  type ServerUpdateCheck,
  type UpdateChannelStatus,
} from "@/lib/server-update";
import { api } from "@/state/api";
import { SettingRow } from "./SettingsPrimitives";

type StartDownload = (version: string) => void;

export function UpdateChannelRows({ channels, startDownload, busy }: {
  channels?: UpdateChannelStatus[]; startDownload?: StartDownload; busy?: boolean;
}) {
  if (!channels?.length) return null;
  return (
    <>
      {channels.map((channel) => (
        <SettingRow
          key={channel.id}
          title={updateChannelTitle(channel.id)}
          subtitle={`${channel.repo} · ${updateChannelStatusText(channel)}`}
        >
          {channel.available && channel.desktopDownloadUrl ? (
            <button type="button" className="ui-button" disabled={busy} onClick={() => {
              if (startDownload && channel.id === "fork" && channel.latest) startDownload(channel.latest);
              else void openExternalLink(channel.desktopDownloadUrl!);
            }}>
              {t("attach.download")}
            </button>
          ) : null}
          {channel.releaseUrl ? (
            <button type="button" className="ui-button" onClick={() => openExternalLink(channel.releaseUrl!)}>
              {t("settings.simple.updates.seeRelease")}
            </button>
          ) : null}
        </SettingRow>
      ))}
    </>
  );
}

/** Multi-channel status rows for the desktop app (checks both fork and official channels via `/api/updates/check?channels=1`). */
export function DesktopUpdateChannelsRows() {
  const [check, setCheck] = useState<ServerUpdateCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const bridge = window.ogb?.forkDownloads;
  const [download, setDownload] = useState<ForkDownloadView>();
  const [busy, setBusy] = useState(false);
  const [downloadError, setDownloadError] = useState(false);

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    const read = () => { void bridge.state().then((view) => { if (active) setDownload(view); }).catch(() => {}); };
    read();
    const interval = window.setInterval(read, 800);
    return () => { active = false; window.clearInterval(interval); };
  }, [bridge]);

  function runDownload(action: "start" | "pause" | "resume" | "reveal", version?: string) {
    if (!bridge) return;
    setBusy(true);
    setDownloadError(false);
    void bridge.command(action, version).then(setDownload)
      .catch(() => setDownloadError(true)).finally(() => setBusy(false));
  }

  const load = useCallback(async (fresh = false) => {
    setChecking(true);
    setFailed(false);
    try {
      const next = await api<ServerUpdateCheck>(
        fresh ? "/api/updates/check?fresh=1&channels=1" : "/api/updates/check?channels=1",
        { timeoutMs: 20_000 },
      );
      setCheck(next);
    } catch {
      setFailed(true);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const subtitle = checking
    ? t("updates.channels.checking")
    : failed
      ? t("sidebar.update.checkFailed")
      : check?.channels?.length
        ? undefined
        : t("updates.channels.none");

  return (
    <>
      <SettingRow title={t("updates.channels.title")} subtitle={subtitle}>
        <button type="button" className="ui-button" disabled={checking} onClick={() => void load(true)}>
          {t("updates.channels.check")}
        </button>
      </SettingRow>
      <UpdateChannelRows channels={check?.channels} busy={busy}
        startDownload={bridge ? (version) => runDownload("start", version) : undefined} />
      {download && download.status !== "idle" && (
        <SettingRow title={t("settings.updates.downloadVersion", { version: download.version })}
          subtitle={download.status === "downloading" ? t("settings.updates.downloading", { percent: download.percent })
            : download.status === "paused" ? t("settings.updates.downloadPaused", { percent: download.percent })
              : download.status === "saved" ? t("settings.updates.downloadSaved") : t("attach.downloadFailed")}>
          {download.status === "downloading" ? (
            <button type="button" className="ui-button" disabled={busy} onClick={() => runDownload("pause")}>
              {t("settings.updates.downloadPause")}
            </button>
          ) : download.status === "saved" ? (
            <button type="button" className="ui-button" disabled={busy} onClick={() => runDownload("reveal")}>
              {t("attach.showInFinder")}
            </button>
          ) : (
            <button type="button" className="ui-button" disabled={busy} onClick={() => runDownload("resume")}>
              {t("settings.updates.downloadResume")}
            </button>
          )}
        </SettingRow>
      )}
      {downloadError && <div role="alert" className="text-sm text-danger">{t("attach.downloadFailed")}</div>}
    </>
  );
}
