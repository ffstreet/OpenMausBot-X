import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const vendor = createRequire(import.meta.url)("./vendor/electron-updater.cjs");
const load = Module._load;

const payload = Buffer.from("updater fixture");
const sha512 = createHash("sha512").update(payload).digest("base64");
const config = "provider: github\nowner: ffstreet\nrepo: OpenMausBot-x\n";

function release(version, manifest, names, changes = {}) {
  const files = names.map((url) => ({ url, size: payload.length, sha512 }));
  return {
    tag_name: `v${version}`, draft: false, prerelease: false,
    assets: [manifest, ...names].map((name) => ({ name, state: "uploaded", size: payload.length })),
    info: { version, files, path: files[0].url, sha512 },
    ...changes,
  };
}

async function check(t, platform, current, releases, manifest) {
  const dir = mkdtempSync(join(tmpdir(), "omb-fork-updater-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const appUpdateConfigPath = join(dir, "app-update.yml");
  writeFileSync(appUpdateConfigPath, config);
  const Updater = platform === "darwin" ? vendor.MacUpdater : vendor.NsisUpdater;
  let updater;
  try {
    Module._load = (name, ...args) => name === "electron" ? { autoUpdater: new EventEmitter() } : load(name, ...args);
    updater = new Updater(null, {
      version: current, isPackaged: true, name: "OpenMausBot", userDataPath: dir, appUpdateConfigPath,
      whenReady: async () => {},
    });
  } finally {
    Module._load = load;
  }
  updater._testOnlyOptions = { platform };
  updater.autoDownload = false;
  updater.logger = null;
  const requests = [];
  updater.httpExecutor = {
    request: async ({ hostname, path }) => {
      requests.push(`https://${hostname}${path}`);
      if (hostname === "api.github.com") return JSON.stringify(releases);
      const entry = releases.find((release) => path === `/ffstreet/OpenMausBot-x/releases/download/${release.tag_name}/${manifest}`);
      assert.ok(entry, path);
      return JSON.stringify(entry.info);
    },
  };
  const result = await updater.checkForUpdates();
  const files = result.isUpdateAvailable
    ? updater.updateInfoAndProvider.provider.resolveFiles(result.updateInfo).map(({ url }) => url.href)
    : [];
  return { result, requests, files };
}

test("Windows follows the numerically newest stable fork release that has a Windows manifest", async (t) => {
  const manifest = "latest.yml";
  const win = (version, changes) => release(version, manifest, [`OpenMausBot-${version}-setup.exe`], changes);
  const releases = [
    win("0.1.188-x2", { prerelease: true }), win("0.1.188-x1", { assets: [] }), win("0.1.187-x11", { draft: true }),
    win("0.1.187-x9"), win("0.1.187-x10"),
  ];
  const updating = await check(t, "win32", "0.1.187-x9", releases, manifest);
  assert.equal(updating.result.isUpdateAvailable, true);
  assert.equal(updating.result.updateInfo.version, "0.1.187-x10");
  assert.deepEqual(updating.requests, [
    "https://api.github.com/repos/ffstreet/OpenMausBot-x/releases?per_page=20",
    "https://github.com/ffstreet/OpenMausBot-x/releases/download/v0.1.187-x10/latest.yml",
  ]);
  assert.deepEqual(updating.files, ["https://github.com/ffstreet/OpenMausBot-x/releases/download/v0.1.187-x10/OpenMausBot-0.1.187-x10-setup.exe"]);
  for (const current of ["0.1.187-x10", "0.1.187-x11"]) {
    assert.equal((await check(t, "win32", current, releases, manifest)).result.isUpdateAvailable, false);
  }
});

test("Mac resolves Intel and Apple Silicon ZIPs and rejects an incomplete manifest", async (t) => {
  const manifest = "latest-mac.yml";
  const version = "0.1.187-x6";
  const names = [`OpenMausBot-X-${version}-macOS12-Intel.zip`, `OpenMausBot-X-${version}-macOS-arm64.zip`];
  const next = release(version, manifest, names);
  const { files } = await check(t, "darwin", "0.1.187-x5", [next], manifest);
  assert.deepEqual(files, names.map((name) => `https://github.com/ffstreet/OpenMausBot-x/releases/download/v${version}/${name}`));
  next.info.files.pop();
  await assert.rejects(check(t, "darwin", "0.1.187-x5", [next], manifest), /manifest does not match/);
});
