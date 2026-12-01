import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";

const [mode, location, version, resources] = process.argv.slice(2);
if (!["windows", "mac", "release"].includes(mode) || !location || !/^\d+\.\d+\.\d+-x[1-9]\d*$/.test(version ?? "")) {
  throw new Error("Usage: verify-fork-update-artifacts.mjs windows|mac|release <artifact-directory> <version> [resources-directory]");
}

const dir = resolve(location);
async function assetInfo(url) {
  const path = join(dir, url);
  const size = statSync(path).size;
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { url, sha512: hash.digest("base64"), size };
}

function checkConfig(config, { unsignedWindows = false } = {}) {
  const feed = parse(config);
  if (feed?.provider !== "github" || feed.owner?.toLowerCase() !== "ffstreet" || feed.repo?.toLowerCase() !== "openmausbot-x"
    || feed.private || (unsignedWindows && feed.publisherName)) {
    throw new Error("Invalid packaged fork updater configuration");
  }
}

async function checkManifest(name, names) {
  const info = parse(readFileSync(join(dir, name), "utf8"));
  if (info?.version !== version || !Array.isArray(info.files) || info.files.length !== names.length) {
    throw new Error(`${name} has the wrong version or asset count`);
  }
  for (const name of names) {
    const asset = await assetInfo(name);
    const entry = info.files.find((file) => file.url === name);
    if (entry?.size !== asset.size || entry.sha512 !== asset.sha512) {
      throw new Error(`Updater manifest does not match ${name}`);
    }
  }
  if (info.path !== info.files[0].url || info.sha512 !== info.files[0].sha512) {
    throw new Error(`${name} has inconsistent legacy path and hash fields`);
  }
}

function checkMacConfig(name) {
  const result = spawnSync("unzip", ["-p", join(dir, name), "OpenMausBot X.app/Contents/Resources/app-update.yml"], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`No app-update.yml in ${name}`);
  checkConfig(result.stdout);
}

const windows = `OpenMausBot-${version}-setup.exe`;
const mac = [`OpenMausBot-X-${version}-macOS12-Intel.zip`, `OpenMausBot-X-${version}-macOS-arm64.zip`];

if (mode === "windows" || mode === "release") {
  if (mode === "windows") checkConfig(readFileSync(join(resolve(resources), "app-update.yml"), "utf8"), { unsignedWindows: true });
  await checkManifest("latest.yml", [windows]);
}
if (mode === "mac" || mode === "release") {
  for (const name of mac) checkMacConfig(name);
  if (mode === "mac") {
    const files = await Promise.all(mac.map(assetInfo));
    writeFileSync(join(dir, "latest-mac.yml"), stringify({
      version, files, path: files[0].url, sha512: files[0].sha512, releaseDate: new Date().toISOString(),
    }));
  } else {
    await checkManifest("latest-mac.yml", mac);
  }
}
console.log(`Fork update artifacts verified for ${version}`);
