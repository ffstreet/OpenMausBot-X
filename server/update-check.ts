// A self-hosted server cannot replace itself, so this only says whether a newer version exists and how this install is updated.
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";

export const OFFICIAL_REPO = "milind-soni/OpenMausBot";
export const DEFAULT_FORK_REPO = "ffstreet/OpenMausBot-x";
export const LATEST_RELEASE_URL = `https://api.github.com/repos/${OFFICIAL_REPO}/releases/latest`;
/** Written by .github/workflows/promote-stable.yml: the released version our own Clouds have run for 48 hours. */
export const STABLE_CHANNEL_URL = `https://raw.githubusercontent.com/${OFFICIAL_REPO}/channels/stable.json`;
export const forkReleasesUrl = (repo = DEFAULT_FORK_REPO): string => `https://api.github.com/repos/${repo}/releases?per_page=20`;
const REPO_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const CACHE_MS = 60 * 60_000;
/** A press of Check for updates looks again unless the last lookup is younger than this. Any session may press it, and
 * GitHub allows a server 60 lookups an hour without a token: presses keep to 12 of them. */
const FRESH_MS = 5 * 60_000;
/** How long the last answer stands in when the channel cannot be read: an outage of GitHub is no reason to say nothing. */
const STALE_MS = 24 * 60 * 60_000;

/** "managed" is a hosted or Cloud server that is updated for its owner. "podman" is deploy/podman's Compose recipe;
 * "podman-service" the rootless service deploy/podman/install.sh writes, whose unit sets OMB_PODMAN_SERVICE.
 * "desktop-ssh" a server the desktop app set up over ssh, whose unit sets OMB_INSTALLED_BY: that app updates it. */
export type InstallKind = "desktop" | "managed" | "docker" | "podman" | "podman-service" | "desktop-ssh" | "npm" | "git" | "unknown";

/** Where deploy/podman/install.sh puts the install unless told otherwise. */
export const PODMAN_SERVICE_DIR = "~/.local/share/openmausbot";

/** The install's folder on the host, as the unit gives it in OMB_PODMAN_SERVICE (`~/…` or an absolute path). */
export function podmanServiceDir(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.OMB_PODMAN_SERVICE?.trim() ?? "";
  return /^(?:~\/|\/)[A-Za-z0-9/._@-]+$/.test(dir) && !dir.split("/").includes("..") ? dir.replace(/\/+$/, "") : PODMAN_SERVICE_DIR;
}

/** `stable` follows the promoted version; `newest` follows every release, as soon as it is published. */
export type UpdateChannel = "stable" | "newest";

/** `fork` checks this fork's GitHub releases (`ffstreet/OpenMausBot-x`); `official` checks upstream `milind-soni/OpenMausBot`. */
export type UpdateSourceId = "fork" | "official";

export const DEFAULT_UPDATE_SOURCES: readonly UpdateSourceId[] = ["fork", "official"];

/** OMB_UPDATE_CHANNEL: `newest` to hear of every release; anything else is `stable`. */
export function updateChannel(env: NodeJS.ProcessEnv = process.env): UpdateChannel {
  return env.OMB_UPDATE_CHANNEL?.trim().toLowerCase() === "newest" ? "newest" : "stable";
}

function npmInstallScope(serverRoot: string | undefined, platform: NodeJS.Platform = process.platform): string {
  if (!serverRoot || (platform !== "linux" && platform !== "darwin")) return "-g";
  const packageDir = dirname(serverRoot);
  const modules = dirname(packageDir);
  if (basename(packageDir) !== "openmausbot" || basename(modules) !== "node_modules") return "-g";
  const prefix = dirname(modules);
  try {
    const manifest = JSON.parse(readFileSync(join(prefix, "package.json"), "utf8")) as { dependencies?: { openmausbot?: unknown } } | null;
    if (typeof manifest?.dependencies?.openmausbot !== "string") return "-g";
    return `--prefix '${prefix.replaceAll("'", "'\"'\"'")}'`;
  } catch {
    return "-g";
  }
}

/**
 * OMB_UPDATE_SOURCES: which release channels to check (`both` / `fork,official` by default, or `fork` / `official` /
 * `official,fork`). Order sets primary precedence when multiple channels have updates.
 */
export function updateSources(env: NodeJS.ProcessEnv = process.env): UpdateSourceId[] {
  const raw = env.OMB_UPDATE_SOURCES?.trim().toLowerCase();
  if (!raw || raw === "both" || raw === "all") return [...DEFAULT_UPDATE_SOURCES];
  const parsed: UpdateSourceId[] = [];
  for (const token of raw.split(/[\s,]+/)) {
    if ((token === "fork" || token === "official") && !parsed.includes(token)) parsed.push(token);
  }
  return parsed.length > 0 ? parsed : [...DEFAULT_UPDATE_SOURCES];
}

/** OMB_UPDATE_FORK_REPO: GitHub `owner/repo` for the fork release channel; defaults to `ffstreet/OpenMausBot-x`. */
export function forkUpdateRepo(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.OMB_UPDATE_FORK_REPO?.trim() ?? "";
  return REPO_SLUG.test(raw) ? raw : DEFAULT_FORK_REPO;
}

/** OMB_UPDATE_FORK_PRERELEASE: `1` or `true` to include GitHub prereleases (such as beta-x builds) on the fork channel. */
export function forkIncludePrerelease(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.OMB_UPDATE_FORK_PRERELEASE?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

/**
 * As docs/self-hosting.md and deploy/podman/README.md give them. `version` is the one the channel names: an npm install
 * is pinned to it, and a Docker install passes it to deploy/update.sh unless that is the stable one update.sh takes anyway.
 */
export function updateCommand(install: InstallKind, target?: { version: string; stable: boolean }, env: NodeJS.ProcessEnv = process.env, source: { serverRoot?: string; platform?: NodeJS.Platform } = {}): { command: string; restart: boolean } | undefined {
  const version = target && !target.stable ? ` --version ${target.version}` : "";
  switch (install) {
    case "docker": return { command: `git pull && ./update.sh${version}`, restart: false };
    case "podman-service": return { command: `${podmanServiceDir(env)}/update.sh${version}`, restart: false };
    case "podman": return { command: "git pull && cd deploy/podman && PODMAN_COMPOSE_PROVIDER=podman-compose podman compose --env-file .env -f compose.yaml up -d --build", restart: false };
    case "npm": return { command: `npm install ${npmInstallScope(source.serverRoot, source.platform)} openmausbot@${target?.version ?? "latest"}`, restart: true };
    case "git": return { command: "git pull && pnpm install", restart: true };
    default: return undefined;
  }
}

export function installKind(input: {
  desktopManaged: boolean;
  managed: boolean;
  serverRoot: string;
  exists?: (path: string) => boolean;
  env?: NodeJS.ProcessEnv;
}): InstallKind {
  const exists = input.exists ?? existsSync;
  if (input.desktopManaged) return "desktop";
  if (input.managed) return "managed";
  if ((input.env ?? process.env).OMB_PODMAN_SERVICE?.trim()) return "podman-service";
  if ((input.env ?? process.env).OMB_INSTALLED_BY === "desktop-ssh") return "desktop-ssh";
  if (exists("/.dockerenv")) return "docker";
  if (exists("/run/.containerenv")) return "podman";
  if (input.serverRoot.split(sep).includes("node_modules")) return "npm";
  if (exists(join(input.serverRoot, "..", ".git"))) return "git";
  return "unknown";
}

type ParsedVersion = {
  core: [number, number, number];
  /** Fork delivery number for `-x` (= 1) or `-x<num>` (e.g. `0.1.187-x2` => 2). `0` for official versions. */
  fork: number;
  pre: string[];
};

function parseVersion(version: string): ParsedVersion | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version.trim());
  if (!match) return null;
  const core: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const suffix = match[4];
  if (!suffix) return { core, fork: 0, pre: [] };
  const forkMatch = /^x(\d*)(?:[.-]([0-9A-Za-z.-]+))?$/i.exec(suffix);
  if (forkMatch) {
    const fork = forkMatch[1] ? Number(forkMatch[1]) : 1;
    if (!Number.isSafeInteger(fork) || fork < 1) return null;
    return { core, fork, pre: forkMatch[2] ? forkMatch[2].split(".") : [] };
  }
  return { core, fork: 0, pre: suffix.split(".") };
}

/**
 * Compares two release versions (`> 0` when `a` is newer, `0` when equal, `< 0` when older, `null` when unparseable).
 * Standard prereleases sort before their release (`0.1.93-rc.1 < 0.1.93`), while fork deliveries on top of an upstream
 * base sort after that base numerically (`0.1.187 < 0.1.187-x1 < 0.1.187-x2 < 0.1.187-x10 < 0.1.188`).
 */
export function compareVersions(aVersion: string, bVersion: string): number | null {
  const a = parseVersion(aVersion);
  const b = parseVersion(bVersion);
  if (!a || !b) return null;
  for (let i = 0; i < 3; i++) {
    if (a.core[i]! !== b.core[i]!) return a.core[i]! - b.core[i]!;
  }
  if (a.fork !== b.fork) return a.fork - b.fork;
  if (!a.pre.length || !b.pre.length) {
    if (a.pre.length === b.pre.length) return 0;
    return a.pre.length === 0 ? 1 : -1;
  }
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined || y === undefined) return y === undefined ? 1 : -1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) - Number(y);
    if (xn !== yn) return yn ? 1 : -1;
    return x > y ? 1 : -1;
  }
  return 0;
}

/** Semver + fork-delivery order on tags such as "v0.1.92" or "v0.1.187-x1"; anything unparseable is never an update. */
export function isNewerVersion(latest: string, current: string): boolean {
  const diff = compareVersions(latest, current);
  return diff !== null && diff > 0;
}

export interface UpdateChannelStatus {
  id: UpdateSourceId;
  repo: string;
  track: "stable" | "newest" | "release" | "prerelease";
  latest?: string;
  available: boolean;
  releaseUrl?: string;
  desktopDownloadUrl?: string;
  publishedAt?: string;
  error?: string;
}

export interface UpdateCheck {
  current: string;
  install: InstallKind;
  /** Where `latest` came from for official checks. `stable` falls back to `newest` until a first version has been promoted. */
  channel?: UpdateChannel;
  /** Which update source produced the top-level `latest` / `available` summary when multi-channel checks are enabled. */
  source?: UpdateSourceId;
  latest?: string;
  available: boolean;
  releaseUrl?: string;
  desktopDownloadUrl?: string;
  command?: string;
  restart?: boolean;
  /** Per-channel status when checking multiple channels (or explicitly configured sources). */
  channels?: UpdateChannelStatus[];
}

type Found = { version: string; releaseUrl?: string; desktopDownloadUrl?: string; publishedAt?: string };

function forkDesktopDownload(repo: string, tag: string, version: string, assets: unknown): string | undefined {
  if (repo.toLowerCase() !== DEFAULT_FORK_REPO.toLowerCase() || !Array.isArray(assets)) return;
  const names: Partial<Record<NodeJS.Platform, string>> = process.arch === "x64"
    ? { darwin: `OpenMausBot-X-${version}-macOS12-Intel.zip`, win32: `OpenMausBot-${version}-setup.exe` }
    : process.arch === "arm64" ? { darwin: `OpenMausBot-X-${version}-macOS-arm64.zip` } : {};
  const name = names[process.platform];
  if (name && assets.some((asset) => asset?.name === name && asset.state === "uploaded" && asset.size > 0)) {
    return `https://github.com/${DEFAULT_FORK_REPO}/releases/download/${encodeURIComponent(tag)}/${name}`;
  }
}

const MAX_UPDATE_RESPONSE_BYTES = 512 * 1024;

async function cancelResponseBody(response: Response): Promise<void> {
  if (typeof response.body?.cancel === "function") {
    await response.body.cancel().catch(() => {});
  }
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const lengthHeader = response.headers?.get?.("content-length");
  if (lengthHeader !== null && lengthHeader !== undefined) {
    const contentLength = Number(lengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await cancelResponseBody(response);
      throw new Error("Update check response too large");
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error("Update check response too large");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))) as unknown;
  }

  if (typeof response.text === "function") {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error("Update check response too large");
    }
    return JSON.parse(text.replace(/^\uFEFF/, "")) as unknown;
  }

  return await response.json();
}


/** One cached lookup an hour, shared by every caller. */
export function createUpdateChecker(options: {
  current: string;
  install: InstallKind;
  serverRoot?: string;
  channel?: UpdateChannel;
  /** Channels to check in parallel. Omitted keeps single-channel official lookup; server routes default to `["fork", "official"]`. */
  sources?: readonly UpdateSourceId[];
  forkRepo?: string;
  includeForkPrerelease?: boolean;
  fetch?: typeof fetch;
  now?: () => number;
}) {
  const fetchJson = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const channel = options.channel ?? "stable";
  const multiChannel = Array.isArray(options.sources) && options.sources.length > 0;
  const sources: UpdateSourceId[] = multiChannel ? [...options.sources!] : ["official"];
  const forkRepo = options.forkRepo && REPO_SLUG.test(options.forkRepo.trim()) ? options.forkRepo.trim() : DEFAULT_FORK_REPO;
  const includeForkPrerelease = options.includeForkPrerelease === true;
  let cached: { at: number; result: UpdateCheck } | undefined;
  /** The last answer that was read, kept past the hour for a channel that cannot be read for a while. */
  let lastGood: { at: number; result: UpdateCheck } | undefined;
  /** The last lookup, when it failed: a press of Check for updates within FRESH_MS gets this error, not a new lookup. */
  let failed: { at: number; error: unknown } | undefined;
  let inflight: Promise<UpdateCheck> | undefined;
  const base = (): UpdateCheck => ({
    current: options.current,
    install: options.install,
    available: false,
    ...updateCommand(options.install, undefined, undefined, options),
  });
  const ask = (url: string) => fetchJson(url, {
    headers: { accept: "application/vnd.github+json", "user-agent": "openmausbot-update-check" },
    signal: AbortSignal.timeout(8_000),
  });

  /** Null until a first version has been promoted: the record does not exist yet. */
  async function stable(): Promise<Found | null> {
    const response = await ask(STABLE_CHANNEL_URL);
    if (response.status === 404) {
      await cancelResponseBody(response);
      return null;
    }
    if (!response.ok) {
      await cancelResponseBody(response);
      throw new Error(`The stable channel answered ${response.status}`);
    }
    const raw = await readBoundedJson(response, MAX_UPDATE_RESPONSE_BYTES);
    const record = raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? raw as { version?: unknown; releaseUrl?: unknown; releasedAt?: unknown }
      : {};
    if (typeof record.version !== "string" || !/^\d+\.\d+\.\d+$/.test(record.version)) throw new Error("The stable channel named no version");
    return {
      version: record.version,
      ...(typeof record.releaseUrl === "string" ? { releaseUrl: record.releaseUrl } : {}),
      ...(typeof record.releasedAt === "string" ? { publishedAt: record.releasedAt } : {}),
    };
  }

  async function newest(): Promise<Found> {
    const response = await ask(LATEST_RELEASE_URL);
    if (!response.ok) {
      await cancelResponseBody(response);
      throw new Error(`GitHub answered ${response.status}`);
    }
    const raw = await readBoundedJson(response, MAX_UPDATE_RESPONSE_BYTES);
    const release = raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? raw as { tag_name?: unknown; html_url?: unknown; published_at?: unknown }
      : {};
    if (typeof release.tag_name !== "string") throw new Error("GitHub sent no release tag");
    return {
      version: release.tag_name.replace(/^v/, ""),
      ...(typeof release.html_url === "string" ? { releaseUrl: release.html_url } : {}),
      ...(typeof release.published_at === "string" ? { publishedAt: release.published_at } : {}),
    };
  }

  async function checkOfficial(): Promise<{ status: UpdateChannelStatus; promoted: boolean }> {
    const promoted = channel === "stable" ? await stable() : null;
    const found = promoted ?? await newest();
    const resolvedTrack: UpdateChannel = promoted ? "stable" : "newest";
    return {
      promoted: promoted !== null,
      status: {
        id: "official",
        repo: OFFICIAL_REPO,
        track: resolvedTrack,
        latest: found.version,
        available: isNewerVersion(found.version, options.current),
        ...(found.releaseUrl ? { releaseUrl: found.releaseUrl } : {}),
        ...(found.publishedAt ? { publishedAt: found.publishedAt } : {}),
      },
    };
  }

  async function checkFork(): Promise<UpdateChannelStatus> {
    const response = await ask(forkReleasesUrl(forkRepo));
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    const releases = await response.json() as unknown;
    if (!Array.isArray(releases)) throw new Error("GitHub sent no release list");
    let best: Found | null = null;
    for (const item of releases) {
      if (!item || typeof item !== "object") continue;
      const release = item as { tag_name?: unknown; html_url?: unknown; draft?: unknown; prerelease?: unknown; published_at?: unknown; assets?: unknown };
      if (release.draft === true) continue;
      if (!includeForkPrerelease && release.prerelease === true) continue;
      if (typeof release.tag_name !== "string") continue;
      const version = release.tag_name.replace(/^v/, "").trim();
      if (!parseVersion(version)) continue;
      const desktopDownloadUrl = options.install === "desktop"
        ? forkDesktopDownload(forkRepo, release.tag_name, version, release.assets) : undefined;
      const candidate: Found = {
        version,
        ...(desktopDownloadUrl ? { desktopDownloadUrl } : {}),
        ...(typeof release.html_url === "string" ? { releaseUrl: release.html_url } : {}),
        ...(typeof release.published_at === "string" ? { publishedAt: release.published_at } : {}),
      };
      if (!best) {
        best = candidate;
        continue;
      }
      const diff = compareVersions(candidate.version, best.version);
      if (diff !== null && diff > 0) {
        best = candidate;
      } else if (diff === 0 && candidate.publishedAt && (!best.publishedAt || candidate.publishedAt > best.publishedAt)) {
        best = candidate;
      }
    }
    const track = includeForkPrerelease ? "prerelease" : "release";
    if (!best) return { id: "fork", repo: forkRepo, track, available: false };
    return {
      id: "fork",
      repo: forkRepo,
      track,
      latest: best.version,
      available: isNewerVersion(best.version, options.current),
      ...(best.releaseUrl ? { releaseUrl: best.releaseUrl } : {}),
      ...(best.desktopDownloadUrl ? { desktopDownloadUrl: best.desktopDownloadUrl } : {}),
      ...(best.publishedAt ? { publishedAt: best.publishedAt } : {}),
    };
  }

  async function lookup(): Promise<UpdateCheck> {
    if (!multiChannel) {
      const { status, promoted } = await checkOfficial();
      return {
        ...base(),
        channel: promoted ? "stable" : "newest",
        latest: status.latest,
        available: status.available,
        ...(status.releaseUrl ? { releaseUrl: status.releaseUrl } : {}),
        ...updateCommand(options.install, { version: status.latest!, stable: promoted }, undefined, options),
      };
    }

    const settled = await Promise.allSettled(
      sources.map(async (source) => {
        if (source === "official") return { source, ...(await checkOfficial()) };
        return { source, status: await checkFork(), promoted: false };
      }),
    );

    const channels: UpdateChannelStatus[] = [];
    let officialPromoted = false;
    let successes = 0;
    let firstError: unknown;
    for (let i = 0; i < sources.length; i++) {
      const source = sources[i]!;
      const outcome = settled[i]!;
      if (outcome.status === "fulfilled") {
        successes += 1;
        if (source === "official") officialPromoted = outcome.value.promoted;
        channels.push(outcome.value.status);
      } else {
        firstError ??= outcome.reason;
        const errorText = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
        channels.push({
          id: source,
          repo: source === "fork" ? forkRepo : OFFICIAL_REPO,
          track: source === "fork" ? (includeForkPrerelease ? "prerelease" : "release") : channel,
          available: false,
          error: errorText,
        });
      }
    }
    if (successes === 0) throw firstError ?? new Error("Could not check any update channel");

    const primary = channels.find((item) => item.available && item.latest)
      ?? channels.find((item) => Boolean(item.latest))
      ?? channels[0]!;
    const officialChannel = channels.find((item) => item.id === "official" && !item.error);
    const officialTrack: UpdateChannel | undefined = officialChannel?.track === "stable" || officialChannel?.track === "newest"
      ? officialChannel.track
      : undefined;
    const cmd = primary.id === "official" && primary.latest
      ? updateCommand(options.install, { version: primary.latest, stable: officialPromoted }, undefined, options)
      : primary.id === "fork" && options.install === "git"
        ? updateCommand("git")
        : {};

    return {
      current: options.current,
      install: options.install,
      ...(officialTrack ? { channel: officialTrack } : {}),
      source: primary.id,
      ...(primary.latest ? { latest: primary.latest } : {}),
      available: channels.some((item) => item.available),
      ...(primary.releaseUrl ? { releaseUrl: primary.releaseUrl } : {}),
      ...(primary.desktopDownloadUrl ? { desktopDownloadUrl: primary.desktopDownloadUrl } : {}),
      ...cmd,
      channels,
    };
  }

  /** `fresh`: someone pressed Check for updates, so an answer from up to an hour ago is not good enough. */
  return async function check({ fresh = false, includeDesktop = false }: { fresh?: boolean; includeDesktop?: boolean } = {}): Promise<UpdateCheck> {
    if (options.install === "managed" || (options.install === "desktop" && !includeDesktop)) return base();
    if (cached && now() - cached.at < (fresh ? FRESH_MS : CACHE_MS)) return cached.result;
    if (fresh && failed && now() - failed.at < FRESH_MS) throw failed.error;
    inflight ??= (async () => {
      try {
        const result = await lookup();
        cached = lastGood = { at: now(), result };
        failed = undefined;
        return result;
      } catch (error) {
        failed = { at: now(), error };
        throw error;
      } finally {
        inflight = undefined;
      }
    })();
    try {
      return await inflight;
    } catch (error) {
      // Never a fall back to the newest release, which the stable channel has not taken yet: the last answer it gave,
      // when there is one from the last day, else the error. A press of Check for updates gets the error: an old
      // answer there reads as "up to date".
      if (!fresh && lastGood && now() - lastGood.at < STALE_MS) return lastGood.result;
      throw error;
    }
  };
}
