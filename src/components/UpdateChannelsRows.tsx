import { useCallback, useEffect, useState } from "react";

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

export function UpdateChannelRows({ channels }: { channels?: UpdateChannelStatus[] }) {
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
            <button type="button" className="ui-button" onClick={() => openExternalLink(channel.desktopDownloadUrl!)}>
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
      <UpdateChannelRows channels={check?.channels} />
    </>
  );
}
