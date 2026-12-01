import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [electronDist, output] = process.argv.slice(2);
if (process.platform !== "darwin" || !["x64", "arm64"].includes(process.arch) || !electronDist || !output) {
  throw new Error("Usage on each native Mac after building app resources: package-fork-mac.mjs <electron-dist> <output>");
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status ?? result.signal}`);
}

const suffix = process.arch === "x64" ? "macOS12-Intel" : "macOS-arm64";
run("pnpm", [
  "exec", "electron-builder", "--mac", "zip", `--${process.arch}`, "--publish", "never",
  "--config", "electron-builder.fork-mac.yml",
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
  run("codesign", ["--verify", "--deep", "--strict",
    "-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists", app]);
  run("xcrun", ["stapler", "validate", app]);
  run("lipo", ["-verify_arch", process.arch, join(app, "Contents", "MacOS", "OpenMausBot X")]);
} finally {
  rmSync(extracted, { recursive: true, force: true });
}
