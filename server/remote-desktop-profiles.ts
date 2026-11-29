import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "./atomic.ts";
import { decryptBrowserState, encryptBrowserState } from "./browser-sites.ts";
import type { RemoteCuaIdentity } from "./remote-cua.ts";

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
const cua = z.object({
  kind: z.literal("cua"), name, host: sshHost, port: port.optional(), username: sshUser.optional(),
  auth: auth.optional(), password: password.optional(), privateKey: sshKey.optional(), hostKey: hostKey.optional(),
}).strict();
export const remoteDesktopInput = z.discriminatedUnion("kind", [vnc, cua]);
const storedProfile = z.discriminatedUnion("kind", [
  vnc.extend({ id: z.string().uuid(), password }),
  cua.extend({ id: z.string().uuid() }),
]);
const fileSchema = z.object({ version: z.literal(1), profiles: z.array(storedProfile).max(50) });

export type RemoteDesktopInput = z.infer<typeof remoteDesktopInput>;
export type SavedRemoteDesktop = z.infer<typeof storedProfile>;

function summary(profile: SavedRemoteDesktop) {
  if (profile.kind === "cua") {
    const { privateKey, password: secret, hostKey: _hostKey, ...visible } = profile;
    return { ...visible, auth: cuaAuthOf(profile), privateKeyConfigured: Boolean(privateKey), passwordConfigured: Boolean(secret) };
  }
  const { password: _password, certificate, ...visible } = profile;
  return { ...visible, customCertificate: Boolean(certificate) };
}

/** The sign-in a saved Mac profile stands for, or undefined for the server's own ssh configuration. */
export function cuaIdentity(profile: z.infer<typeof cua>): RemoteCuaIdentity | undefined {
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
  const keyFile = join(dataDir, "remote-desktops-key");

  function read() {
    let data: Buffer;
    try { data = readFileSync(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return fileSchema.parse(JSON.parse(decryptBrowserState(data, readFileSync(keyFile, "utf8")))).profiles;
  }

  function write(profiles: SavedRemoteDesktop[]) {
    let key: string;
    try { key = readFileSync(keyFile, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      key = randomBytes(32).toString("hex");
      writeFileAtomic(keyFile, key, { mode: 0o600 });
    }
    writeFileAtomic(file, encryptBrowserState(JSON.stringify({ version: 1, profiles }), key), { mode: 0o600 });
  }

  return {
    list: () => read().map(summary),
    get: (id: string) => read().find(profile => profile.id === id),
    save(input: RemoteDesktopInput, id?: string) {
      const profiles = read();
      const existing = id ? profiles.find(profile => profile.id === id) : undefined;
      if (id && !existing) return { ok: false, error: "Remote desktop not found.", status: 404 } as const;
      if (!id && profiles.length >= 50) return { ok: false, error: "A workspace can save up to 50 remote desktops.", status: 409 } as const;
      const key = id ?? randomUUID();
      let profile: SavedRemoteDesktop;
      if (input.kind === "vnc") {
        const prior = existing?.kind === "vnc" && existing.host === input.host && existing.port === input.port
          && existing.username === input.username ? existing : undefined;
        const value = input.password ?? prior?.password;
        if (!value) return { ok: false, error: "Enter the VNC password for this address and account.", status: 400 } as const;
        profile = { ...input, id: key, password: value, certificate: input.certificate ?? prior?.certificate };
      } else {
        // An edit keeps what the saved profile had for the same host, port, account and sign-in; a change of any of
        // those starts over, so a password or key never travels to another account unnoticed.
        const prior = existing?.kind === "cua" && existing.host === input.host && existing.port === input.port
          && existing.username === input.username && cuaAuthOf(existing) === (input.auth ?? cuaAuthOf(input)) ? existing : undefined;
        const mode = input.auth ?? cuaAuthOf(input);
        const secret = input.password ?? prior?.password;
        const identity = input.privateKey ?? prior?.privateKey;
        const pin = input.hostKey ?? prior?.hostKey;
        if (mode === "password" && !(input.username && secret)) {
          return { ok: false, error: "Enter the SSH username and password, or use a configured SSH alias.", status: 400 } as const;
        }
        if (mode === "key" && !(input.username && identity)) {
          return { ok: false, error: "Enter the SSH username and private key, or use a configured SSH alias.", status: 400 } as const;
        }
        profile = {
          kind: "cua", id: key, name: input.name, host: input.host,
          ...(mode === "password" ? { auth: mode } : {}),
          ...(input.port ? { port: input.port } : {}), ...(input.username ? { username: input.username } : {}),
          ...(mode === "password" ? { password: secret! } : {}), ...(mode === "key" ? { privateKey: identity! } : {}),
          ...(pin ? { hostKey: pin } : {}),
        };
      }
      write(existing ? profiles.map(item => item.id === key ? profile : item) : [...profiles, profile]);
      return { ok: true, profile: summary(profile) } as const;
    },
    remove(id: string) {
      const profiles = read();
      const remaining = profiles.filter(profile => profile.id !== id);
      if (remaining.length === profiles.length) return false;
      write(remaining);
      return true;
    },
  };
}
