import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const [electronDist, output, mode, ...extra] = process.argv.slice(2);
const downloadOnly = mode === "--download-only";
if (process.platform !== "darwin" || !["x64", "arm64"].includes(process.arch) || !electronDist || !output
  || (mode && !downloadOnly) || extra.length > 0) {
  throw new Error("Usage on each native Mac after building app resources: package-fork-mac.mjs <electron-dist> <output> [--download-only]");
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status ?? result.signal}`);
}

const suffix = process.arch === "x64" ? "macOS12-Intel" : "macOS-arm64";
run("pnpm", [
  "exec", "electron-builder", "--mac", "zip", `--${process.arch}`, "--publish", "never",
  "--config", downloadOnly ? "electron-builder.fork-mac-download.yml" : "electron-builder.fork-mac.yml",
  `--config.electronDist=${resolve(electronDist)}`,
  `--config.directories.output=${resolve(output)}`,
  `--config.mac.artifactName=OpenMausBot-X-\${version}-${suffix}.zip`,
]);
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const zip = join(resolve(output), `OpenMausBot-X-${version}-${suffix}.zip`);
const extracted = mkdtempSync(join(tmpdir(), "omb-fork-mac-package-"));
try {
  run("ditto", ["-x", "-k", zip, extracted]);
  const app = join(extracted, "OpenMausBot X.app");
  if (downloadOnly) {
    if (existsSync(join(app, "Contents", "Resources", "app-update.yml"))) {
      throw new Error("The download-only app unexpectedly has a native auto-update feed");
    }
    run("codesign", ["--verify", "--deep", "--strict", app]);
  } else {
    run("codesign", ["--verify", "--deep", "--strict",
      "-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists", app]);
    run("xcrun", ["stapler", "validate", app]);
  }
  const architecture = process.arch === "x64" ? "x86_64" : process.arch;
  run("lipo", [join(app, "Contents", "MacOS", "OpenMausBot X"), "-verify_arch", architecture]);
} finally {
  rmSync(extracted, { recursive: true, force: true });
}
const sha256 = createHash("sha256");
for await (const chunk of createReadStream(zip)) sha256.update(chunk);
writeFileSync(`${zip}.sha256`, `${sha256.digest("hex")}  ${basename(zip)}
`);
