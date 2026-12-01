import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  compareForkDownloadVersions, downloadForkRelease, forkReleaseReceived, forkReleaseSource, isForkDownloadVersion, validForkDownload,
} from "./fork-release-download.mjs";

const exec = promisify(execFile);
const CHECK_MS = 2 * 60_000;

export function createForkDownloads({ arch, directory, downloads, source, transfer, confirmSwitch, reveal, log = () => {} }) {
  const checkpoint = path.join(directory, "current.json");
  let current, run, checking, pendingOffer, lastCheck = -Infinity;
  let status = "idle", bytes = 0;
  let queue = Promise.resolve(), writes = Promise.resolve();
  const partDir = (asset) => path.join(directory, `${asset.version}-${asset.sha256}`);

  const restored = readFile(checkpoint, "utf8").then(JSON.parse).then(async (saved) => {
    if (!validForkDownload(saved.asset, arch)) return;
    const { asset } = saved;
    const savedName = typeof saved.savedName === "string" && path.basename(saved.savedName) === saved.savedName
      && saved.savedName.endsWith(".zip") ? saved.savedName : undefined;
    current = { asset, savedName, ignored: isForkDownloadVersion(saved.ignored) ? saved.ignored : undefined };
    status = savedName ? "saved" : "paused";
    if (!savedName) bytes = await forkReleaseReceived(asset.size, partDir(asset));
  }).catch((error) => { if (error.code !== "ENOENT") log(error); });

  const serialize = (work) => {
    const result = queue.then(() => restored).then(work);
    queue = result.catch(() => {});
    return result;
  };
  const view = () => current
    ? { status, version: current.asset.version, percent: status === "saved" ? 100 : Math.min(99, Math.floor(bytes / current.asset.size * 100)) }
    : { status };
  const revealCurrent = async () => {
    if (!current?.savedName) return false;
    const target = path.join(downloads, current.savedName);
    if (!(await stat(target).catch(() => null))?.isFile()) return false;
    reveal(target);
    return true;
  };
  function save(update) {
    const result = writes.then(async () => {
      const next = update(current);
      if (!next) return;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const temporary = `${checkpoint}.tmp`;
      await writeFile(temporary, JSON.stringify(next), { mode: 0o600 });
      await rename(temporary, checkpoint);
      current = next;
    });
    writes = result.catch(() => {});
    return result;
  }

  function launch() {
    if (run) return;
    const { asset } = current;
    const controller = new AbortController();
    bytes = 0;
    status = "downloading";
    const job = { controller };
    run = job;
    job.promise = transfer({
      asset,
      directory: partDir(asset),
      signal: controller.signal,
      onBytes: (count) => { bytes += count; },
    }).then(async (savedName) => {
      await save((last) => ({ ...last, savedName }));
      status = "saved";
      await rm(partDir(asset), { recursive: true, force: true }).catch(log);
      await revealCurrent();
    }).catch((error) => {
      status = controller.signal.aborted ? "paused" : "failed";
      if (!controller.signal.aborted) log(error);
    }).finally(() => { run = undefined; });
  }

  async function stop() {
    if (!run) return;
    const job = run;
    job.controller.abort();
    await job.promise;
  }

  async function replace(asset) {
    const previous = current?.asset;
    await stop();
    await save(() => ({ asset }));
    launch();
    if (previous && partDir(previous) !== partDir(asset)) {
      await rm(partDir(previous), { recursive: true, force: true }).catch(log);
    }
  }

  async function offer(asset, expected) {
    if (current?.asset !== expected) return;
    pendingOffer = { asset, expected };
    const accepted = await confirmSwitch(expected.version, asset.version);
    if (accepted === undefined) return;
    pendingOffer = undefined;
    if (accepted) await replace(asset);
    else await save((last) => ({ ...last, ignored: asset.version }));
  }

  async function check() {
    await restored;
    if (!current || checking) return;
    const expected = current.asset;
    const pending = pendingOffer;
    if (pending?.expected === expected) {
      checking = serialize(() => offer(pending.asset, expected));
    } else {
      if (status === "saved" || Date.now() - lastCheck < CHECK_MS / 2) return;
      lastCheck = Date.now();
      checking = source.newer(expected, current.ignored, new AbortController().signal).then((asset) => {
        if (asset) return serialize(() => offer(asset, expected));
      });
    }
    checking = checking.catch(log).finally(() => { checking = undefined; });
    return checking;
  }
  const timer = setInterval(() => void check(), CHECK_MS);
  timer.unref();

  function command(action, version) {
    return serialize(async () => {
      if (action === "start") {
        if (!isForkDownloadVersion(version)) throw new Error("Invalid fork release version");
        if (current?.asset.version === version) {
          if (status !== "saved" || !(await revealCurrent())) {
            if (status === "saved") await save((last) => ({ asset: last.asset }));
            launch();
          }
        } else {
          const candidate = await source.get(version, new AbortController().signal);
          if (current && status !== "saved") {
            if (compareForkDownloadVersions(version, current.asset.version) > 0) await offer(candidate, current.asset);
          } else {
            await replace(candidate);
          }
        }
      } else if (action === "pause") {
        await stop();
      } else if (action === "resume" && current && status !== "saved") {
        launch();
      } else if (action === "reveal" && !(await revealCurrent())) {
        throw new Error("The downloaded ZIP could not be found");
      }
      return view();
    });
  }

  return { state: () => restored.then(view), command, check, close: () => { clearInterval(timer); return serialize(stop); } };
}

function installForkDownloads({ app, shell, ipcMain, guard, confirmSwitch, log }) {
  const arch = process.arch;
  const downloads = app.getPath("downloads");
  const manager = createForkDownloads({
    arch,
    directory: path.join(app.getPath("userData"), "fork-update-downloads"),
    downloads,
    source: forkReleaseSource({ fetch, arch }),
    transfer: (options) => downloadForkRelease({
      ...options, downloads, fetch,
      markDownloaded: (file) => exec("/usr/bin/xattr", ["-w", "com.apple.quarantine",
        `0081;${Math.floor(Date.now() / 1000).toString(16)};OpenMausBot;${randomUUID()}`, file]),
    }),
    confirmSwitch,
    reveal: (file) => shell.showItemInFolder(file),
    log,
  });
  ipcMain.handle("fork-download:state", guard("fork-download:state", () => manager.state()));
  ipcMain.handle("fork-download:command", guard("fork-download:command", (_event, action, version) => {
    if (!["start", "pause", "resume", "reveal"].includes(action)) throw new Error("Invalid download action");
    return manager.command(action, version).then((view) => {
      if (action === "start" || action === "resume") void manager.check();
      return view;
    });
  }));
  app.on("browser-window-focus", () => void manager.check());
}


export function registerDesktopUpdateOffer({
  app, ipcMain, shell, dialog, localGuard, localPage, nativeConfigured, nativePage, remote, window, t, log,
  platform = process.platform,
}) {
  const forkAvailable = () => platform === "darwin" && !remote()
    && app.isPackaged && isForkDownloadVersion(app.getVersion()) && !nativeConfigured();
  ipcMain.on("update:offered", (event) => {
    try {
      event.returnValue = forkAvailable() && localPage(event) ? "fork-downloads" : nativeConfigured() && nativePage(event) === true;
    } catch {
      event.returnValue = false;
    }
  });
  async function confirmSwitch(version, latest) {
    const parent = window();
    if (!parent || parent.isDestroyed() || !parent.isVisible() || parent.isMinimized() || !parent.isFocused()) return;
    return (await dialog.showMessageBox(parent, {
      type: "question",
      message: t("native.update.switchDownload", { version, latest }),
      buttons: [t("native.update.keepDownload"), t("native.update.switchDownloadAction")],
      defaultId: 0, cancelId: 0, noLink: true,
    })).response === 1;
  }
  void app.whenReady().then(() => {
    if (forkAvailable()) installForkDownloads({
      app, shell, ipcMain, guard: localGuard, confirmSwitch, log: (error) => log(`update download: ${error.message}`),
    });
  }).catch((error) => log(`update download: ${error.message}`));
}
