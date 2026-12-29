import { useEffect, useState } from "react";
import { useStoreSelector } from "@/state/store-select";
import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { SETTINGS_INPUT, Switch, SettingsField, SettingsGroup, SettingsRows, SettingRow } from "./SettingsPrimitives";

type Bot = { id: string; name: string };
type Grant = "limited" | "native";
type Peer = Bot & { key: string; automatic: boolean; online: boolean; shares: { id: string; access: Grant }[]; offers: (Bot & { access: Grant })[]; imports: string[] };
type View = Bot & { local: Bot[]; peers: Peer[] };
const path = "/api/bot-link/federation";
const read = () => api<View>(path);

export function ServerFederation() {
  const groups = useStoreSelector(state => state.groups);
  const [view, show] = useState<View>();
  const [attempt, retry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [automatic, setAutomatic] = useState(true);
  const [target, setTarget] = useState("");
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [invitation, setInvitation] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!invitation) return;
    const expiry = setTimeout(() => setInvitation(""), 600_000);
    return () => clearTimeout(expiry);
  }, [invitation]);
  const [removing, setRemoving] = useState("");
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    void api<View>(path, { signal: controller.signal }).then(data => {
      if (active) { show(data); setName(data.name); }
    }).catch(() => { if (active) setError(t("fed.unavailable")); })
      .finally(() => clearTimeout(timeout));
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [attempt]);
  const connected = !!view?.peers.length;
  useEffect(() => {
    if (!connected || busy) return;
    let active = true;
    let pending = false;
    const timer = setInterval(async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const next = await read();
        if (active) show(next);
      } catch { /* Keep the last known directory while offline. */ }
      finally { pending = false; }
    }, 5000);
    return () => { active = false; clearInterval(timer); };
  }, [connected, busy]);
  if (!view) return <SettingsGroup label={t("fed.title")} block="server-federation">
    <SettingsRows><SettingRow title={error || t("fed.loading")}>
      {error && <button type="button" className="ui-button" onClick={() => { setError(""); retry(n => n + 1); }}>{t("fed.refresh")}</button>}
    </SettingRow></SettingsRows>
  </SettingsGroup>;

  async function run(action: () => Promise<void>) {
    setError(""); setBusy(true);
    try { await action(); show(await read()); }
    catch (cause) { setError(cause instanceof Error && !(cause instanceof SyntaxError) ? cause.message : t("fed.failed")); }
    finally { setBusy(false); }
  }
  const update = (peer: Peer, fields: object) => run(async () => {
    await api(path, { method: "PUT", body: JSON.stringify({ peer: peer.key, ...fields }) });
    setRemoving("");
  });
  const invite = () => run(async () => {
    setInvitation(""); setCopied(false);
    const answer = await api<{ invite: string; place: Bot }>("/api/bot-link/pair", {
      method: "POST", body: JSON.stringify({ kind: "server", federation: true, automatic, invite: true, computer: { id: target.trim(), name: target.trim().slice(0, 120) }, name: name.trim() }),
    });
    setInvitation(JSON.stringify({ invite: answer.invite, place: answer.place }));
  });
  const connect = () => run(async () => {
    const { invite, place } = JSON.parse(code);
    if (!invite || !place?.id) throw new Error(t("fed.failed"));
    await api("/api/bot-link/dial", { method: "PUT", body: JSON.stringify({ on: true, federation: true, automatic, origin: address.trim().replace(/\/$/u, ""), invite, name: name.trim(), cloud: place }) });
    setCode("");
  });
  return <SettingsGroup label={t("fed.title")} block="server-federation" description={t("fed.about")}>
    <SettingsRows>
      <SettingRow title={t("fed.local")} subtitle={view.id}>
        <button type="button" className="ui-button" disabled={busy} onClick={() => void run(async () => {})}>{t("fed.refresh")}</button>
      </SettingRow>
      <SettingRow title={t("fed.newAuto")} subtitle={t("fed.autoHint")}>
        <Switch aria-label={t("fed.newAuto")} checked={automatic} disabled={busy} onClick={() => { setAutomatic(!automatic); setInvitation(""); }} />
      </SettingRow>
      <fieldset disabled={busy} className="flex flex-col gap-3 px-4 py-3">
        <SettingsField label={t("fed.name")}><input className={SETTINGS_INPUT} value={name} maxLength={120} onChange={e => { setName(e.target.value); setInvitation(""); }} /></SettingsField>
        <details><summary className="cursor-pointer">{t("fed.make")}</summary>
          <div className="flex flex-col gap-2 pt-2">
            <SettingsField label={t("fed.target")}><input className={SETTINGS_INPUT} value={target} onChange={e => { setTarget(e.target.value); setInvitation(""); }} /></SettingsField>
            <button type="button" className="ui-button self-start" disabled={!target.trim() || !name.trim()} onClick={invite}>{t("fed.generate")}</button>
            {invitation && <SettingsField label={t("fed.copy")}><input className={SETTINGS_INPUT} readOnly type="text" value={invitation} autoComplete="off" onFocus={e => e.currentTarget.select()} />
              <button type="button" className="ui-button" onClick={async () => {
                try { await navigator.clipboard.writeText(invitation); setCopied(true); }
                catch { setError(t("fed.copyFailed")); }
              }}>{copied ? t("fed.copied") : t("fed.copyButton")}</button></SettingsField>}
          </div>
        </details>
        <details><summary className="cursor-pointer">{t("fed.join")}</summary>
          <div className="flex flex-col gap-2 pt-2">
            <SettingsField label={t("fed.address")}><input className={SETTINGS_INPUT} value={address} onChange={e => setAddress(e.target.value)} /></SettingsField>
            <SettingsField label={t("fed.secret")}><input className={SETTINGS_INPUT} type="password" autoComplete="off" value={code} onChange={e => setCode(e.target.value)} /></SettingsField>
            <button type="button" className="ui-button self-start" disabled={!code.trim() || !address.trim() || !name.trim()} onClick={connect}>{t("fed.link")}</button>
          </div>
        </details>
        {error && <p role="alert">{error}</p>}
      </fieldset>
    </SettingsRows>
    {view.peers.map(peer => <SettingsRows key={peer.key}>
      <SettingRow title={peer.name} subtitle={peer.online ? t("fed.online") : t("fed.offline")}>
        <button type="button" disabled={busy} className="settings-quiet" data-danger="" onClick={() => removing === peer.key ? void update(peer, { unlink: true }) : setRemoving(peer.key)}>{removing === peer.key ? t("fed.confirm") : t("fed.unlink")}</button>
      </SettingRow>
      <SettingRow title={t("fed.auto")} subtitle={t("fed.autoHint")}>
        <Switch aria-label={t("fed.auto") + " · " + peer.name} checked={peer.automatic} disabled={busy} onClick={() => void update(peer, { automatic: !peer.automatic })} />
      </SettingRow>
      {view.local.map(bot => <SettingRow key={bot.id} title={bot.name} subtitle={t("fed.share")}>
        <select aria-label={bot.name} disabled={busy} value={peer.shares.find(item => item.id === bot.id)?.access ?? "off"} onChange={e => void update(peer, { bot: bot.id, access: e.target.value })}>
          <option value="off">{t("fed.off")}</option><option value="limited">{t("fed.limited")}</option><option value="native">{t("fed.native")}</option>
        </select>
      </SettingRow>)}
      {peer.offers.map(bot => <SettingRow key={peer.key + bot.id} title={bot.name} subtitle={bot.access === "native" ? t("fed.native") : t("fed.limited")}>
        {peer.imports.includes(bot.id) && <select disabled={busy} aria-label={t("fed.room")} value="" onChange={event => {
          const group = groups.find(item => item.id === event.target.value);
          if (group) void run(async () => {
            await api(`/api/groups/${group.id}`, { method: "PATCH", body: JSON.stringify({ memberIds: [...group.memberIds, `link-${peer.key}-${bot.id}`] }) });
          });
        }}>
          <option value="" disabled>{t("fed.room")}</option>
          {groups.filter(group => !group.dm && !group.memberIds.includes(`link-${peer.key}-${bot.id}`)).map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
        </select>}
        <button type="button" className="ui-button" disabled={busy} onClick={() => void update(peer, { bot: bot.id, imported: !peer.imports.includes(bot.id) })}>{peer.imports.includes(bot.id) ? t("fed.remove") : t("fed.import")}</button>
      </SettingRow>)}
    </SettingsRows>)}
  </SettingsGroup>;
}
