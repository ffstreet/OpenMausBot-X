import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, mkdir, mkdtemp, open, rm, stat } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { collisionFreeDownloadPath } from "./save-file.mjs";

const REPO = "ffstreet/OpenMausBot-X";
const RELEASES = `https://api.github.com/repos/${REPO}/releases`;
const VERSION = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})-x([1-9]\d{0,8})?$/;
const HASH = /^[0-9a-f]{64}$/;
const CONNECTIONS = 4;
const IDLE_MS = 30_000;

export function isForkDownloadVersion(version) {
  return typeof version === "string" && VERSION.test(version);
}

export function compareForkDownloadVersions(left, right) {
  const parts = (version) => VERSION.exec(version).slice(1).map((part) => Number(part ?? 1));
  const a = parts(left);
  const b = parts(right);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3];
}

function fileName(version, arch) {
  const suffix = arch === "arm64" ? "macOS-arm64" : "macOS12-Intel";
  return `OpenMausBot-X-${version}-${suffix}.zip`;
}

function downloadUrl(version, name) {
  return `https://github.com/${REPO}/releases/download/v${version}/${name}`;
}

function releaseAsset(release, arch) {
  const version = typeof release?.tag_name === "string" && release.tag_name.slice(1);
  if (!isForkDownloadVersion(version) || !release.tag_name.startsWith("v")
    || release.draft !== false || typeof release.prerelease !== "boolean") return null;
  const name = fileName(version, arch);
  const uploaded = (file) => file?.state === "uploaded" && Number.isSafeInteger(file.size) && file.size > 0;
  const files = Array.isArray(release.assets) ? release.assets : [];
  const archive = files.find((file) => file?.name === name && uploaded(file));
  if (!archive) return null;
  const sha256 = /^sha256:([a-f\d]{64})$/i.exec(archive.digest)?.[1].toLowerCase();
  const checksum = files.find((file) => file?.name === `${name}.sha256` && uploaded(file) && file.size <= 1024);
  return sha256 || checksum ? { version, name, size: archive.size, prerelease: release.prerelease, sha256 } : null;
}

export function validForkDownload(asset, arch) {
  return isForkDownloadVersion(asset?.version) && asset.name === fileName(asset.version, arch)
    && Number.isSafeInteger(asset.size) && asset.size > 0
    && typeof asset.sha256 === "string" && HASH.test(asset.sha256)
    && typeof asset.prerelease === "boolean";
}

export function forkReleaseSource({ fetch, arch }) {
  async function request(url, signal, headers) {
    const response = await fetch(url, {
      headers, signal: AbortSignal.any([signal, AbortSignal.timeout(IDLE_MS)]), credentials: "omit",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`GitHub replied with HTTP ${response.status}`);
    }
    return response;
  }

  async function verifyAsset(candidate, signal) {
    if (!candidate) throw new Error("No verifiable ZIP for this Mac on the release");
    const { version, name } = candidate;
    if (candidate.sha256) return candidate;
    const response = await request(downloadUrl(version, `${name}.sha256`), signal);
    const reader = response.body.getReader();
    let body = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        body += Buffer.from(value).toString("utf8");
        if (body.length > 1024) throw new Error("Invalid release checksum");
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const [hash, filename = ""] = body.trim().split(/[ \t]+/, 2);
    if (!HASH.test(hash) || filename.replace(/^\*/, "") !== name || body.trim().includes("\n")) {
      throw new Error("Invalid release checksum");
    }
    return { ...candidate, sha256: hash };
  }

  async function publicAsset(version, signal) {
    const name = fileName(version, arch);
    const response = await request(downloadUrl(version, name), signal, { Range: "bytes=0-0", "Accept-Encoding": "identity" });
    const size = Number(/^bytes 0-0\/(\d+)$/.exec(response.headers.get("content-range"))?.[1]);
    await response.body?.cancel();
    if (response.status !== 206 || !Number.isSafeInteger(size) || size <= 0) {
      throw new Error("The download server did not report a valid ZIP size");
    }
    return verifyAsset({ version, name, size, prerelease: false }, signal);
  }

  return {
    async get(version, signal) {
      if (!isForkDownloadVersion(version)) throw new Error("Invalid fork release version");
      try {
        const response = await request(`${RELEASES}/tags/v${version}`, signal);
        const asset = releaseAsset(await response.json(), arch);
        if (asset?.version !== version) throw new Error("Release tag does not match the request");
        return await verifyAsset(asset, signal);
      } catch {
        signal.throwIfAborted();
        return publicAsset(version, signal);
      }
    },
    async newer(current, ignored, signal) {
      const response = await request(`${RELEASES}?per_page=20`, signal);
      const records = await response.json();
      if (!Array.isArray(records)) throw new Error("GitHub sent no release list");
      const candidate = records.map((record) => releaseAsset(record, arch))
        .filter((asset) => asset && (current.prerelease || !asset.prerelease)
          && compareForkDownloadVersions(asset.version, ignored ?? current.version) > 0)
        .sort((a, b) => compareForkDownloadVersions(b.version, a.version))[0];
      return candidate ? verifyAsset(candidate, signal) : null;
    },
  };
}

function partsFor(size) {
  const count = Math.min(CONNECTIONS, size);
  return Array.from({ length: count }, (_, index) => ({
    index, start: Math.floor(size * (index / count)), end: Math.floor(size * ((index + 1) / count)) - 1,
  }));
}

async function received(file, length) {
  const info = await stat(file).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info) return 0;
  if (info.isFile() && info.size <= length) return info.size;
  throw new Error("Invalid partial download");
}

export async function forkReleaseReceived(size, directory) {
  const totals = await Promise.all(partsFor(size).map(({ index, start, end }) =>
    received(path.join(directory, `part-${index}`), end - start + 1)));
  return totals.reduce((sum, count) => sum + count, 0);
}

async function readRange(fetch, asset, part, file, offset, onBytes, signal) {
  const start = part.start + offset;
  const request = new AbortController();
  const idle = setTimeout(() => request.abort(new Error("Download connection timed out")), IDLE_MS);
  const combined = AbortSignal.any([signal, request.signal]);
  let body;
  try {
    const response = await fetch(downloadUrl(asset.version, asset.name), {
      headers: { Range: `bytes=${start}-${part.end}`, "Accept-Encoding": "identity" },
      credentials: "omit",
      signal: combined,
    });
    body = response.body;
    if (response.status !== 206 || response.headers.get("content-range") !== `bytes ${start}-${part.end}/${asset.size}`
      || !body || ![null, "identity"].includes(response.headers.get("content-encoding"))) {
      throw new Error("The download server did not honor the requested byte range");
    }
    const handle = await open(file, "a", 0o600);
    try {
      let remaining = part.end - start + 1;
      for await (const chunk of body) {
        idle.refresh();
        combined.throwIfAborted();
        if (chunk.byteLength > remaining) throw new Error("The download server returned too many bytes");
        await handle.writeFile(chunk);
        remaining -= chunk.byteLength;
        onBytes(chunk.byteLength);
      }
      if (remaining !== 0) throw new Error("The download stopped before the requested range finished");
    } finally {
      await handle.close();
    }
  } finally {
    clearTimeout(idle);
    await body?.cancel().catch(() => {});
  }
}

async function downloadPart(fetch, asset, part, file, onBytes, signal) {
  const length = part.end - part.start + 1;
  const initial = await received(file, length);
  onBytes(initial);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    signal.throwIfAborted();
    const offset = await received(file, length);
    if (offset === length) return;
    try {
      await readRange(fetch, asset, part, file, offset, onBytes, signal);
      return;
    } catch (error) {
      if (attempt === 2 || signal.aborted) throw error;
      await delay(400 * 4 ** attempt, undefined, { signal });
    }
  }
}

async function saveVerified({ asset, files, downloads, markDownloaded, signal }) {
  await mkdir(downloads, { recursive: true });
  const stage = await mkdtemp(path.join(downloads, ".openmausbot-update-"));
  try {
    const staged = path.join(stage, asset.name);
    const hash = createHash("sha256");
    const output = await open(staged, "wx", 0o600);
    try {
      for (const file of files) {
        for await (const chunk of createReadStream(file, { signal })) {
          hash.update(chunk);
          await output.writeFile(chunk);
        }
      }
      if (hash.digest("hex") !== asset.sha256) {
        const error = new Error("The downloaded ZIP did not match its SHA-256");
        error.code = "UPDATE_BAD_HASH";
        throw error;
      }
      await output.sync();
    } finally {
      await output.close();
    }
    await markDownloaded(staged);
    for (;;) {
      signal.throwIfAborted();
      const target = collisionFreeDownloadPath(downloads, asset.name);
      try {
        await link(staged, target);
        return path.basename(target);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

export async function downloadForkRelease({ asset, directory, downloads, fetch, markDownloaded, onBytes, signal }) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const parts = partsFor(asset.size);
  const files = parts.map(({ index }) => path.join(directory, `part-${index}`));
  const controller = new AbortController();
  const combined = AbortSignal.any([signal, controller.signal]);
  const workers = parts.map((part) => downloadPart(fetch, asset, part, files[part.index], onBytes, combined)
    .catch((error) => { controller.abort(error); throw error; }));
  await Promise.allSettled(workers);
  combined.throwIfAborted();
  try {
    return await saveVerified({ asset, files, downloads, markDownloaded, signal });
  } catch (error) {
    if (error.code === "UPDATE_BAD_HASH") await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
