import { useEffect, useId, useState } from "react";
import { t } from "@/lib/i18n";
import { en, type LocaleKey } from "@/locales";
import { api } from "@/state/store";
import { Select } from "./Select";
import { SettingsGroup, SettingsRows } from "./SettingsPrimitives";

export type RemoteDesktopSummary = {
  id: string;
  name: string;
  kind: "deployment" | "vnc" | "cua" | "vnc-ssh" | "windows-vnc-ssh";
  host?: string;
  port?: number;
  vncPort?: number;
  username?: string;
  auth?: "alias" | "password" | "key";
  privateKeyConfigured?: boolean;
  passwordConfigured?: boolean;
  customCertificate?: boolean;
  autoUnlock?: boolean;
};

export const remoteDesktopsPath = "/api/remote-desktops";
export const remoteDesktopName = (desktop: RemoteDesktopSummary) =>
  desktop.kind === "deployment" ? t("remoteDesktop.deployment") : desktop.name;

type Auth = "alias" | "password" | "key";
type Draft = {
  kind: Exclude<RemoteDesktopSummary["kind"], "deployment">;
  name: string;
  host: string;
  port: string;
  username: string;
  password: string;
  certificate: string;
  privateKey: string;
  hostKey: string;
  auth: Auth;
  autoUnlock: boolean;
  installVnc: boolean;
  vncPort: string;
  vncPassword: string;
};

/** The sign-in strings. en.json and zh.json carry them; a pack without them reads these English lines. */
const signInStrings: Record<"auth" | "authAlias" | "authPassword" | "authKey" | "passwordHint" | "keyHint" | "hostKeyOptional", string> = {
  auth: "Sign-in",
  authAlias: "SSH alias on this server",
  authPassword: "Password",
  authKey: "SSH private key",
  passwordHint: "The Mac's account password, sent over SSH. Turn on Remote Login on the Mac first. Leave the host key empty to trust the key already saved on this server.",
  keyHint: "A private key without a passphrase. Leave the host key empty to trust the key already saved on this server.",
  hostKeyOptional: "Server SSH host public key (optional)",
};
const tr = (key: keyof typeof signInStrings) =>
  Object.hasOwn(en, `remoteDesktop.${key}`) ? t(`remoteDesktop.${key}` as LocaleKey) : signInStrings[key];

function draftOf(desktop?: RemoteDesktopSummary): Draft {
  const auth: Auth = desktop?.kind === "cua" ? desktop.auth ?? (desktop.privateKeyConfigured ? "key" : "alias") : "alias";
  return {
    kind: desktop?.kind === "deployment" ? "vnc" : desktop?.kind ?? "vnc",
    name: desktop?.name ?? "", host: desktop?.host ?? "",
    port: desktop?.port?.toString() ?? "", username: desktop?.username ?? "", password: "", certificate: "",
    installVnc: false, vncPort: desktop?.vncPort?.toString() ?? "", vncPassword: "",
    privateKey: "", hostKey: "", auth, autoUnlock: desktop?.autoUnlock ?? false,
  };
}

const inputClass = "w-full rounded-lg border border-hairline bg-panel px-3 py-2 text-ink";
const buttonClass = "rounded-lg bg-control px-3 py-1.5 font-medium text-ink hover:bg-raised disabled:opacity-50";

export function RemoteDesktopSettings() {
  const protocolId = useId();
  const authId = useId();
  const installHintId = useId();
  const [desktops, setDesktops] = useState<RemoteDesktopSummary[]>([]);
  const [editor, setEditor] = useState<{ id?: string; draft: Draft }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<string>();
  useEffect(() => {
    const signal = new AbortController();
    void api<{ desktops: RemoteDesktopSummary[] }>(remoteDesktopsPath, { signal: signal.signal }).then(result => {
      if (!signal.signal.aborted) setDesktops(result.desktops);
    }).catch(() => {
      if (!signal.signal.aborted) setError(t("remoteDesktop.loadFailed"));
    });
    return () => signal.abort();
  }, []);

  const save = async () => {
    if (!editor) return;
    const { id, draft } = editor;
    setError("");
    setPending(true);
    const secret = draft.password.trim();
    const body = { kind: draft.kind, name: draft.name, host: draft.host, ...(draft.kind === "vnc" ? {
      port: Number(draft.port || 5900), username: draft.username || undefined, password: secret || undefined,
      certificate: draft.certificate || undefined,
    } : draft.kind === "windows-vnc-ssh" ? {
      port: draft.port ? Number(draft.port) : undefined, username: draft.username,
      password: draft.password || undefined, hostKey: draft.hostKey.trim() || undefined,
      vncPort: Number(draft.vncPort || 5900), vncPassword: draft.vncPassword || undefined,
      installVnc: draft.installVnc || undefined,
    } : draft.kind === "vnc-ssh" ? {
      port: draft.port ? Number(draft.port) : undefined, username: draft.username,
      password: draft.password || undefined, hostKey: draft.hostKey.trim() || undefined, autoUnlock: draft.autoUnlock || undefined,
    } : draft.auth === "alias" ? { auth: "alias" } : {
      auth: draft.auth, port: draft.port ? Number(draft.port) : undefined, username: draft.username,
      ...(draft.auth === "password" ? { password: secret || undefined, autoUnlock: draft.autoUnlock || undefined }
        : { privateKey: draft.privateKey.trim() || undefined }),
      hostKey: draft.hostKey.trim() || undefined,
    }) };
    try {
      const { desktop } = await api<{ desktop: RemoteDesktopSummary }>(id ? `${remoteDesktopsPath}/${id}` : remoteDesktopsPath, {
        method: id ? "PUT" : "POST", body: JSON.stringify(body),
      });
      setDesktops(items => id ? items.map(item => item.id === id ? desktop : item) : [...items, desktop]);
      setEditor(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("remoteDesktop.saveFailed"));
    } finally { setPending(false); }
  };

  const remove = async (id: string) => {
    setPending(true);
    setError("");
    try {
      await api(`${remoteDesktopsPath}/${id}`, { method: "DELETE", body: "{}" });
      setDesktops(items => items.filter(item => item.id !== id));
      setRemoving(undefined);
    } catch { setError(t("remoteDesktop.saveFailed")); }
    finally { setPending(false); }
  };

  const draft = editor?.draft;
  const field = (key: keyof Omit<Draft, "kind" | "auth" | "autoUnlock" | "installVnc">, label: string, options: {
    type?: string; placeholder?: string; multiline?: boolean; required?: boolean; min?: number; max?: number;
    minLength?: number; maxLength?: number; pattern?: string;
  } = {}) => {
    const props = {
      className: inputClass, value: draft?.[key] ?? "", ...options, multiline: undefined, autoComplete: "off",
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        setEditor(current => current && { ...current, draft: { ...current.draft, [key]: event.target.value } });
      },
    };
    const { type, multiline: _multiline, ...textProps } = props;
    return <label className="grid gap-1">
      <span>{label}</span>
      {options.multiline ? <textarea {...textProps} rows={3} spellCheck={false} /> : <input {...textProps} type={type} />}
    </label>;
  };

  // An edit keeps the saved password or key when the person leaves the field empty; a new profile must enter one.
  const saved = editor?.id ? desktops.find(item => item.id === editor.id) : undefined;
  const windows = draft?.kind === "windows-vnc-ssh";
  const tunneled = windows || draft?.kind === "vnc-ssh";
  const hasSecret = draft?.auth === "password" ? saved?.passwordConfigured : draft?.auth === "key" ? saved?.privateKeyConfigured : false;

  return <SettingsGroup label={t("place.remote")} block="remote-desktops"><SettingsRows>
    <div className="grid gap-3 px-3 py-3 text-[13px]">
      {desktops.map(desktop => <div key={desktop.id} className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium text-ink">{remoteDesktopName(desktop)}</span>
        {desktop.kind !== "deployment" && (removing === desktop.id ? <>
          <button type="button" className={buttonClass} onClick={() => setRemoving(undefined)}>{t("common.cancel")}</button>
          <button type="button" className={buttonClass} disabled={pending} onClick={() => void remove(desktop.id)}>{t("remoteDesktop.confirmRemove")}</button>
        </> : <>
          <button type="button" className={buttonClass} disabled={pending} onClick={() => setEditor({ id: desktop.id, draft: draftOf(desktop) })}>{t("remoteDesktop.edit")}</button>
          <button type="button" className={buttonClass} disabled={pending} onClick={() => setRemoving(desktop.id)}>{t("remoteDesktop.remove")}</button>
        </>)}
      </div>)}
      {editor && draft ? <form className="grid gap-3" autoComplete="off" onSubmit={event => { event.preventDefault(); void save(); }}>
        <fieldset className="grid gap-3" disabled={pending}>
          {field("name", t("remoteDesktop.name"), { required: true })}
          <div className="grid gap-1">
            <label htmlFor={protocolId}>{t("remoteDesktop.protocol")}</label>
            <Select id={protocolId} className="w-full" value={draft.kind} disabled={saved?.kind === "windows-vnc-ssh"} onChange={event => {
              const kind = event.target.value as Draft["kind"];
              setEditor({ id: editor.id, draft: { ...draftOf(), name: draft.name, kind } });
            }}>
              <option value="vnc">VNC</option>
              <option value="vnc-ssh">{t("remoteDesktop.vncSsh")}</option>
              {(!editor.id || saved?.kind === "windows-vnc-ssh") && <option value="windows-vnc-ssh">{t("remoteDesktop.windowsVncSsh")}</option>}
              <option value="cua">{t("remoteDesktop.macSsh")}</option>
            </Select>
          </div>
          {draft.kind === "cua" && <div className="grid gap-1">
            <label htmlFor={authId}>{tr("auth")}</label>
            <Select id={authId} className="w-full" value={draft.auth} onChange={event => {
              const auth = event.target.value as Auth;
              setEditor({ ...editor, draft: { ...draft, auth, username: "", password: "", privateKey: "", hostKey: "", autoUnlock: false } });
            }}>
              <option value="alias">{tr("authAlias")}</option>
              <option value="password">{tr("authPassword")}</option>
              <option value="key">{tr("authKey")}</option>
            </Select>
          </div>}
          {field("host", t(tunneled ? "remoteDesktop.sshHost"
            : draft.kind === "cua" && draft.auth === "alias" ? "remoteDesktop.sshAlias" : "remoteDesktop.host"), { required: true })}
          {tunneled ? <>
            {field("port", t("remoteDesktop.sshPort"), { type: "number", placeholder: "22", min: 1, max: 65535 })}
            {field("username", t("remoteDesktop.sshUsername"), { required: true })}
            {field("password", t("remoteDesktop.sshPassword"), { type: "password", required: saved?.kind !== draft.kind })}
            {field("hostKey", tr("hostKeyOptional"), { multiline: true })}
            {windows ? <>
              {field("vncPort", t("remoteDesktop.vncPort"), { type: "number", placeholder: "5900", min: 1, max: 65535 })}
              {field("vncPassword", t("remoteDesktop.windowsVncPassword"), {
                type: "password", required: !editor.id, minLength: draft.installVnc ? 8 : 1, maxLength: 8,
                pattern: draft.installVnc ? "[!-~]{8}" : "[!-~]{1,8}",
              })}
              {!editor.id && <div className="grid gap-1">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={draft.installVnc} aria-describedby={draft.installVnc ? installHintId : undefined} onChange={event => {
                    setEditor({ ...editor, draft: { ...draft, installVnc: event.target.checked } });
                  }} />
                  {t("remoteDesktop.installVnc")}
                </label>
                {draft.installVnc && <span id={installHintId} className="text-ink-secondary">{t("remoteDesktop.installVncHint")}</span>}
              </div>}
            </> : <span className="text-ink-secondary">{t("remoteDesktop.vncSshHint")}</span>}
          </> : (draft.kind === "vnc" || draft.auth !== "alias") && <>
            {field("port", t("remoteDesktop.port"), { type: "number", placeholder: draft.kind === "vnc" ? "5900" : "22" })}
            {field("username", t("remoteDesktop.username"), { required: draft.kind === "cua" })}
          </>}
          {draft.kind === "vnc" ? <>
            {field("password", t("remoteDesktop.password"), { type: "password", required: !editor.id })}
            {field("certificate", t("remoteDesktop.certificate"), { multiline: true })}
            <span className="text-ink-secondary">{t("remoteDesktop.vncHint")}</span>
          </> : tunneled ? null : draft.auth === "password" ? <>
            {field("password", t("remoteDesktop.password"), { type: "password", required: !hasSecret })}
            {field("hostKey", tr("hostKeyOptional"), { multiline: true })}
            <span className="text-ink-secondary">{tr("passwordHint")}</span>
          </> : draft.auth === "key" ? <>
            {field("privateKey", t("remoteDesktop.privateKey"), { multiline: true, required: !hasSecret })}
            {field("hostKey", tr("hostKeyOptional"), { multiline: true })}
            <span className="text-ink-secondary">{tr("keyHint")}</span>
          </> : <span className="text-ink-secondary">{t("remoteDesktop.sshAliasHint")}</span>}
          {(draft.kind === "vnc-ssh" || (draft.kind === "cua" && draft.auth === "password")) && <label className="flex items-center gap-2">
            <input type="checkbox" checked={draft.autoUnlock} onChange={event => {
              setEditor({ ...editor, draft: { ...draft, autoUnlock: event.target.checked } });
            }} />
            {t("remoteDesktop.autoUnlock")}
          </label>}
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={buttonClass} disabled={pending}>{draft.installVnc ? t("remoteDesktop.installVncAndSave") : t("common.save")}</button>
          <button type="button" className={buttonClass} disabled={pending} onClick={() => setEditor(undefined)}>{t("common.cancel")}</button>
        </div>
        {pending && draft.installVnc && <p className="text-ink-secondary" role="status">{t("remoteDesktop.installingVnc")}</p>}
      </form> : <button type="button" className={`${buttonClass} justify-self-start`} onClick={() => setEditor({ draft: draftOf() })}>{t("remoteDesktop.add")}</button>}
      {error && <p className="text-danger" role="alert">{error}</p>}
    </div>
  </SettingsRows></SettingsGroup>;
}
