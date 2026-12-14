import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "./atomic.ts";
import { decryptBrowserState, encryptBrowserState } from "./browser-sites.ts";
import type { RemoteSshIdentity } from "./remote-ssh.ts";

export const LEGACY_REMOTE_DESKTOP = "deployment";
const name = z.string().trim().min(1).max(80);
const host = z.string().trim().max(253).refine(value =>
  isIP(value) !== 0 || /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(value));
const port = z.number().int().min(1).max(65535);
const username = z.string().trim().min(1).max(128).refine(value => [...value].every(character => {
  const code = character.charCodeAt(0);
  return code >= 32 && code !== 127;
}));
const password = z.string().min(1).max(256).refine(value => !value.includes("\0"));
const certificate = z.string().trim().max(24_000).regex(/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----$/);
/** A host name, an IP address, a Tailscale address (100.x.y.z) or MagicDNS name (host.tailnet.ts.net). */
const sshHost = z.string().trim().max(253).regex(/^[a-z0-9][a-z0-9.-]*$/i);

const vnc = z.object({
  kind: z.literal("vnc"), name, host, port, username: username.optional(),
  password: password.optional(), certificate: certificate.optional(),
}).strict();
const sshUser = z.string().trim().min(1).max(128).regex(/^[a-z0-9_][a-z0-9_.-]*$/i);
const sshKey = z.string().trim().max(32_000).regex(/^-----BEGIN (?:OPENSSH |RSA |EC )?PRIVATE KEY-----[\s\S]+-----END (?:OPENSSH |RSA |EC )?PRIVATE KEY-----$/);
const hostKey = z.string().trim().max(12_000).regex(/^(?:ssh-(?:ed25519|rsa)|ecdsa-sha2-nistp(?:256|384|521)) [A-Za-z0-9+/]+={0,2}$/);
/** How the server signs in: `alias` through the server's own ssh configuration, `password` or `key` with what the
 * person entered here. A profile saved before `auth` existed is read as `key` when it holds a private key, else `alias`. */
const auth = z.enum(["alias", "password", "key"]);
export const cuaAuthOf = (profile: { auth?: z.infer<typeof auth>; privateKey?: string }) => profile.auth ?? (profile.privateKey ? "key" : "alias");
const legacyCua = z.object({
  kind: z.literal("cua"), name, host: sshHost, port: port.optional(), username: sshUser.optional(),
  auth: auth.optional(), password: password.optional(), privateKey: sshKey.optional(), hostKey: hostKey.optional(),
}).strict();
const cua = legacyCua.extend({ autoUnlock: z.boolean().optional() });
const vncSsh = z.object({
  kind: z.literal("vnc-ssh"), name, host, port: port.optional(), username: sshUser,
  password: password.refine(value => !/[\r\n]/.test(value)).optional(), hostKey: hostKey.optional(),
  autoUnlock: z.boolean().optional(),
}).strict();
const vncPassword = z.string().min(1).max(8).refine(value => !/[^!-~]/.test(value));
const windowsVncSsh = vncSsh.omit({ autoUnlock: true }).extend({
  kind: z.literal("windows-vnc-ssh"), vncPassword: vncPassword.optional(), vncPort: port.optional(),
});
export const remoteDesktopInput = z.discriminatedUnion("kind", [vnc, cua, vncSsh, windowsVncSsh.extend({
  installVnc: z.boolean().optional(),
})]);
const idSchema = z.string().uuid();
const storedVnc = vnc.extend({ id: idSchema, password });
const storedLegacyCua = legacyCua.extend({ id: idSchema });
const storedCua = cua.extend({ id: idSchema });
const storedTunnel = vncSsh.extend({ id: idSchema, password: vncSsh.shape.password.unwrap() });
const storedWindowsTunnel = windowsVncSsh.extend({
  id: idSchema, password: vncSsh.shape.password.unwrap(), vncPassword, vncPort: port,
});
const storedProfile = z.discriminatedUnion("kind", [storedVnc, storedCua, storedTunnel]);
const legacyProfile = z.discriminatedUnion("kind", [storedVnc, storedLegacyCua]);
const fileSchema = z.object({ version: z.literal(1), profiles: z.array(storedProfile).max(50) });
const extensionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tunnel"), profile: storedTunnel, replaces: z.string().optional() }),
  z.object({ kind: z.literal("unlock"), id: idSchema, matches: z.string() }),
]);
const extensionFileSchema = z.object({ version: z.literal(1), profiles: z.array(extensionSchema).max(100) });

export type RemoteDesktopInput = z.infer<typeof remoteDesktopInput>;
export type SavedRemoteDesktop = z.infer<typeof storedProfile> | z.infer<typeof storedWindowsTunnel>;
const windowsFileSchema = z.object({ version: z.literal(1), profiles: z.array(storedWindowsTunnel).max(50) });
type LegacyProfile = z.infer<typeof legacyProfile>;
type Extension = z.infer<typeof extensionSchema>;

const fingerprint = (profile: LegacyProfile) => createHash("sha256").update(JSON.stringify(legacyProfile.parse(profile))).digest("hex");
const extensionId = (entry: Extension) => entry.kind === "tunnel" ? entry.profile.id : entry.id;

function summary(profile: SavedRemoteDesktop) {
  if (profile.kind === "cua") {
    const { privateKey, password: secret, hostKey: _hostKey, ...visible } = profile;
    return { ...visible, auth: cuaAuthOf(profile), privateKeyConfigured: Boolean(privateKey), passwordConfigured: Boolean(secret) };
  }
  if (profile.kind === "windows-vnc-ssh") {
    const { password: _password, vncPassword: _vncPassword, hostKey: _hostKey, ...visible } = profile;
    return { ...visible, passwordConfigured: true };
  }
  if (profile.kind === "vnc-ssh") {
    const { password: _password, hostKey: _hostKey, ...visible } = profile;
    return { ...visible, passwordConfigured: true };
  }
  const { password: _password, certificate, ...visible } = profile;
  return { ...visible, customCertificate: Boolean(certificate) };
}

/** The sign-in a saved Mac profile stands for, or undefined for the server's own ssh configuration. */
export function cuaIdentity(profile: z.infer<typeof cua>): RemoteSshIdentity | undefined {
  const mode = cuaAuthOf(profile);
  const common = { ...(profile.port ? { port: profile.port } : {}), ...(profile.hostKey ? { hostKey: profile.hostKey } : {}) };
  if (mode === "password") return profile.username && profile.password
    ? { kind: "password", username: profile.username, password: profile.password, ...common } : undefined;
  if (mode === "key") return profile.username && profile.privateKey
    ? { kind: "key", username: profile.username, privateKey: profile.privateKey, ...common } : undefined;
  return undefined;
}

export function createRemoteDesktopProfiles(dataDir: string) {
  const file = join(dataDir, "remote-desktops.json.enc");
  const extensionsFile = join(dataDir, "remote-desktop-ssh.json.enc");
  const windowsFile = join(dataDir, "remote-desktop-windows.json.enc");
  const keyFile = join(dataDir, "remote-desktops-key");

  function read<T>(path: string, schema: z.ZodType<{ version: 1; profiles: T[] }>): T[] {
    let data: Buffer;
    try { data = readFileSync(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return schema.parse(JSON.parse(decryptBrowserState(data, readFileSync(keyFile, "utf8")))).profiles;
  }

  function write(path: string, profiles: LegacyProfile[] | Extension[] | z.infer<typeof storedWindowsTunnel>[]) {
    let key: string;
    try { key = readFileSync(keyFile, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      key = randomBytes(32).toString("hex");
      writeFileAtomic(keyFile, key, { mode: 0o600 });
    }
    writeFileAtomic(path, encryptBrowserState(JSON.stringify({ version: 1, profiles }), key), { mode: 0o600 });
  }

  function state() {
    const stored = read(file, fileSchema);
    const extensions = new Map(read(extensionsFile, extensionFileSchema).map(entry => [extensionId(entry), entry]));
    const legacy = new Map<string, LegacyProfile>();
    let migratePreview = false;
    for (const profile of stored) {
      if (profile.kind === "vnc-ssh") {
        migratePreview = true;
        extensions.set(profile.id, { kind: "tunnel", profile });
        continue;
      }
      const compatible = legacyProfile.parse(profile.kind === "cua"
        ? Object.fromEntries(Object.entries(profile).filter(([key]) => key !== "autoUnlock")) : profile);
      legacy.set(compatible.id, compatible);
      if (profile.kind === "cua" && profile.autoUnlock !== undefined) {
        migratePreview = true;
        if (profile.autoUnlock) extensions.set(profile.id, { kind: "unlock", id: profile.id, matches: fingerprint(compatible) });
      }
    }
    // Earlier builds can keep editing the legacy file without discarding new profiles.
    const profiles = new Map<string, SavedRemoteDesktop>(legacy);
    for (const [id, entry] of extensions) {
      const base = legacy.get(id);
      const matches = base ? fingerprint(base) : undefined;
      if (entry.kind === "tunnel" && entry.replaces === matches) profiles.set(id, entry.profile);
      else if (entry.kind === "unlock" && base?.kind === "cua" && entry.matches === matches) profiles.set(id, { ...base, autoUnlock: true });
      else extensions.delete(id);
    }
    if (migratePreview) {
      write(extensionsFile, [...extensions.values()]);
      write(file, [...legacy.values()]);
    }
    const windows = new Map(read(windowsFile, windowsFileSchema).map(profile => [profile.id, profile]));
    for (const [id, profile] of windows) profiles.set(id, profile);
    return { legacy, extensions, windows, profiles };
  }

  return {
    list: () => [...state().profiles.values()].map(summary),
    get: (id: string) => state().profiles.get(id),
    save(input: RemoteDesktopInput, id?: string) {
      const { legacy, extensions, windows, profiles } = state();
      const existing = id ? profiles.get(id) : undefined;
      if (!id && input.kind === "windows-vnc-ssh" && input.installVnc) {
        const saved = [...windows.values()].find(profile =>
          profile.name === input.name && profile.host.toLowerCase() === input.host.toLowerCase()
          && (profile.port ?? 22) === (input.port ?? 22) && profile.vncPort === (input.vncPort ?? 5900)
          && profile.username === input.username && profile.hostKey === input.hostKey
          && profile.password === input.password && profile.vncPassword === input.vncPassword);
        if (saved) return { ok: true, profile: summary(saved) } as const;
      }
      if (id && !existing) return { ok: false, error: "Remote desktop not found.", status: 404 } as const;
      if (!id && profiles.size >= 50) return { ok: false, error: "A workspace can save up to 50 remote desktops.", status: 409 } as const;
      const key = id ?? randomUUID();
      let profile: SavedRemoteDesktop;
      if (existing && (existing.kind === "windows-vnc-ssh") !== (input.kind === "windows-vnc-ssh")) {
        return { ok: false, error: "Add a new remote desktop to change this connection type.", status: 400 } as const;
      }
      if (input.kind === "windows-vnc-ssh") {
        const sameHost = existing?.kind === "windows-vnc-ssh" && existing.host === input.host
          && (existing.port ?? 22) === (input.port ?? 22) ? existing : undefined;
        const pin = input.hostKey ?? sameHost?.hostKey;
        const prior = sameHost?.username === input.username && sameHost.hostKey === pin ? sameHost : undefined;
        const secret = input.password ?? prior?.password;
        const vncPort = input.vncPort ?? 5900;
        const desktopPassword = input.vncPassword ?? (prior?.vncPort === vncPort ? prior.vncPassword : undefined);
        if (!secret || !desktopPassword) {
          return { ok: false, error: "Enter the SSH and VNC passwords for this address and account.", status: 400 } as const;
        }
        const { installVnc: _installVnc, ...fields } = input;
        profile = { ...fields, id: key, password: secret, vncPort, vncPassword: desktopPassword, hostKey: pin };
        windows.set(key, profile);
        write(windowsFile, [...windows.values()]);
        return { ok: true, profile: summary(profile) } as const;
      }
      if (input.kind === "vnc") {
        const prior = existing?.kind === "vnc" && existing.host === input.host && existing.port === input.port
          && existing.username === input.username ? existing : undefined;
        const value = input.password ?? prior?.password;
        if (!value) return { ok: false, error: "Enter the VNC password for this address and account.", status: 400 } as const;
        profile = { ...input, id: key, password: value, certificate: input.certificate ?? prior?.certificate };
      } else if (input.kind === "vnc-ssh") {
        const sameHost = existing?.kind === "vnc-ssh" && existing.host === input.host
          && (existing.port ?? 22) === (input.port ?? 22) ? existing : undefined;
        const pin = input.hostKey ?? sameHost?.hostKey;
        const prior = sameHost?.username === input.username && sameHost.hostKey === pin ? sameHost : undefined;
        const value = input.password ?? prior?.password;
        if (!value) return { ok: false, error: "Enter the SSH password for this address and account.", status: 400 } as const;
        profile = { ...input, id: key, password: value, hostKey: pin };
      } else {
        // An edit keeps what the saved profile had for the same host, port, account and sign-in; a change of any of
        // those starts over, so a password or key never travels to another account unnoticed.
        const sameAccount = existing?.kind === "cua" && existing.host === input.host && existing.port === input.port
          && existing.username === input.username && cuaAuthOf(existing) === (input.auth ?? cuaAuthOf(input)) ? existing : undefined;
        const mode = input.auth ?? cuaAuthOf(input);
        const pin = input.hostKey ?? sameAccount?.hostKey;
        const prior = sameAccount?.hostKey === pin ? sameAccount : undefined;
        const secret = input.password ?? prior?.password;
        const identity = input.privateKey ?? prior?.privateKey;
        if (mode === "password" && !(input.username && secret)) {
          return { ok: false, error: "Enter the SSH username and password, or use a configured SSH alias.", status: 400 } as const;
        }
        if (mode === "key" && !(input.username && identity)) {
          return { ok: false, error: "Enter the SSH username and private key, or use a configured SSH alias.", status: 400 } as const;
        }
        profile = {
          kind: "cua", id: key, name: input.name, host: input.host,
          ...(mode === "password" ? { auth: mode } : {}),
          ...(mode === "password" && input.autoUnlock ? { autoUnlock: true } : {}),
          ...(input.port ? { port: input.port } : {}), ...(input.username ? { username: input.username } : {}),
          ...(mode === "password" ? { password: secret! } : {}), ...(mode === "key" ? { privateKey: identity! } : {}),
          ...(pin ? { hostKey: pin } : {}),
        };
      }
      const prior = legacy.get(key);
      if (profile.kind !== "vnc-ssh" && !prior && legacy.size >= 50) {
        return { ok: false, error: "A workspace can save up to 50 VNC or Mac SSH profiles.", status: 409 } as const;
      }
      if (profile.kind === "vnc-ssh") {
        extensions.set(key, { kind: "tunnel", profile, replaces: prior ? fingerprint(prior) : undefined });
        write(extensionsFile, [...extensions.values()]);
      } else {
        const { autoUnlock, ...fields } = profile.kind === "cua" ? profile : { ...profile, autoUnlock: false };
        const compatible = legacyProfile.parse(fields);
        const matches = fingerprint(compatible);
        const hadExtension = extensions.delete(key);
        if (autoUnlock) extensions.set(key, { kind: "unlock", id: key, matches });
        if (hadExtension || autoUnlock) write(extensionsFile, [...extensions.values()]);
        if (!prior || fingerprint(prior) !== matches) {
          legacy.set(key, compatible);
          write(file, [...legacy.values()]);
        }
      }
      return { ok: true, profile: summary(profile) } as const;
    },
    remove(id: string) {
      const { legacy, extensions, windows, profiles } = state();
      if (!profiles.has(id)) return false;
      if (legacy.delete(id)) write(file, [...legacy.values()]);
      if (extensions.delete(id)) write(extensionsFile, [...extensions.values()]);
      if (windows.delete(id)) write(windowsFile, [...windows.values()]);
      return true;
    },
  };
}
