"use strict";

const FORK_RELEASE = Symbol("fork release");
const REPOSITORY = "ffstreet/openmausbot-x";
const FORK_VERSION = /^v?(\d+\.\d+\.\d+)-x([1-9]\d*)?$/;

function normalizeForkVersion(version) {
  return version.replace(FORK_VERSION, (_, core, delivery) => `${core}-x.${delivery ?? "1"}`);
}

function usesForkFeed(options, channel) {
  return (!options.host || options.host === "github.com")
    && `${options.owner}/${options.repo}`.toLowerCase() === REPOSITORY
    && (channel === "latest" || channel === "latest-mac");
}

function stableForkRelease(releases, manifest, compare) {
  if (!Array.isArray(releases)) throw new Error("GitHub sent no fork release list");
  const candidates = releases.filter((release) =>
    release?.draft === false
    && release.prerelease === false
    && FORK_VERSION.test(release.tag_name)
    && release.assets?.some((asset) => asset.name === manifest && asset.state === "uploaded" && asset.size > 0));
  return candidates.sort((a, b) => compare(normalizeForkVersion(b.tag_name), normalizeForkVersion(a.tag_name)))[0];
}

function verifyForkUpdateInfo(info, release, channel) {
  const version = release.tag_name.replace(/^v/, "");
  const names = channel === "latest-mac"
    ? [`OpenMausBot-X-${version}-macOS12-Intel.zip`, `OpenMausBot-X-${version}-macOS-arm64.zip`]
    : [`OpenMausBot-${version}-setup.exe`];
  if (info?.version !== version || !Array.isArray(info.files) || info.files.length !== names.length
    || !names.every((name) => info.files.filter((file) => file?.url === name).length === 1
      && info.files.some((file) => file?.url === name && /^[A-Za-z0-9+/]{86}==$/.test(file.sha512)
        && release.assets.some((asset) => asset.name === name && asset.state === "uploaded" && asset.size === file.size && asset.size > 0)))) {
    throw new Error("Fork update manifest does not match its published release assets");
  }
}

module.exports = { FORK_RELEASE, normalizeForkVersion, stableForkRelease, usesForkFeed, verifyForkUpdateInfo };
