import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createForkDownloads } from "./fork-downloads.mjs";
import { downloadForkRelease, forkReleaseReceived, forkReleaseSource } from "./fork-release-download.mjs";

const data = Buffer.from(Array.from({ length: 32_768 }, (_, index) => (index * index + 11 * index) % 251));
const digest = createHash("sha256").update(data).digest("hex");
const noOp = () => {};

function asset(version = "0.1.187-x9") {
  return { version, name: `OpenMausBot-X-${version}-macOS12-Intel.zip`, size: data.length, prerelease: false, sha256: digest };
}

async function temp(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "fork-download-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function rangeServer(t, onRange) {
  const server = createServer((request, response) => {
    const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range);
    if (!match) {
      response.writeHead(400).end();
      return;
    }
    const start = Number(match[1]);
    const end = Number(match[2]);
    onRange(response, start, end);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return (_url, options) => fetch(`http://127.0.0.1:${server.address().port}/release.zip`, options);
}

function rangeHeader(response, start, end) {
  response.writeHead(206, { "Content-Range": `bytes ${start}-${end}/${data.length}`, "Content-Length": end - start + 1 });
}

test("four concurrent ranges resume their exact byte offsets after an interrupted run", async (t) => {
  const directory = await temp(t);
  const downloads = await temp(t);
  const release = asset();
  await writeFile(path.join(downloads, release.name), "existing file");
  const initial = [];
  const resumed = [];
  let restarting = false;
  const signal = new AbortController();
  const fetch = await rangeServer(t, (response, start, end) => {
    rangeHeader(response, start, end);
    if (restarting) {
      resumed.push(start);
      response.end(data.subarray(start, end + 1));
    } else {
      initial.push([response, start]);
      if (initial.length === 4) {
        for (const [connection, from] of initial) connection.write(data.subarray(from, from + 256));
      }
    }
  });

  let partial = 0;
  const interrupted = downloadForkRelease({
    asset: release, directory, downloads, fetch, markDownloaded: noOp, signal: signal.signal,
    onBytes(count) { partial += count; if (partial >= 1024) signal.abort(); },
  });
  await assert.rejects(interrupted, { name: "AbortError" });
  assert.equal(initial.length, 4);
  assert.equal(await forkReleaseReceived(data.length, directory), 1024);
  assert.deepEqual(await readdir(downloads), [release.name]);

  restarting = true;
  let quarantined;
  const savedName = await downloadForkRelease({
    asset: release, directory, downloads, fetch, signal: new AbortController().signal, onBytes: noOp,
    markDownloaded: async (file) => { quarantined = await readFile(file); },
  });
  assert.deepEqual(resumed.sort((a, b) => a - b), initial.map(([, start]) => start + 256).sort((a, b) => a - b));
  assert.equal(savedName, release.name.replace(".zip", " (1).zip"));
  assert.deepEqual(quarantined, data);
  assert.deepEqual(await readFile(path.join(downloads, savedName)), data);
  assert.equal(await readFile(path.join(downloads, release.name), "utf8"), "existing file");
});

test("a short response is retried from the bytes already written", async (t) => {
  const directory = await temp(t);
  const downloads = await temp(t);
  let first = true;
  const ranges = [];
  const fetch = await rangeServer(t, (response, start, end) => {
    ranges.push(start);
    rangeHeader(response, start, end);
    if (start === 0 && first) {
      first = false;
      response.write(data.subarray(0, 256), () => setTimeout(() => response.destroy(), 100));
    } else response.end(data.subarray(start, end + 1));
  });
  const name = await downloadForkRelease({
    asset: asset(), directory, downloads, fetch, markDownloaded: noOp, onBytes: noOp, signal: new AbortController().signal,
  });
  assert.ok(ranges.includes(256));
  assert.deepEqual(await readFile(path.join(downloads, name)), data);
});

test("invalid byte ranges and checksum mismatches never produce a visible ZIP", async (t) => {
  const directory = await temp(t);
  const downloads = await temp(t);
  const options = { directory, downloads, markDownloaded: () => assert.fail("invalid content was marked"), onBytes: noOp, signal: new AbortController().signal };
  const wrongRange = await rangeServer(t, (response, start, end) => {
    response.writeHead(206, { "Content-Range": `bytes ${start}-${end}/1` });
    response.end(data.subarray(start, end + 1));
  });
  await assert.rejects(downloadForkRelease({ ...options, asset: asset(), fetch: wrongRange }), /honor the requested byte range/);
  const wrongBytes = await rangeServer(t, (response, start, end) => {
    rangeHeader(response, start, end);
    response.end(Buffer.alloc(end - start + 1));
  });
  await assert.rejects(downloadForkRelease({ ...options, asset: asset(), fetch: wrongBytes }), { code: "UPDATE_BAD_HASH" });
  assert.deepEqual(await readdir(downloads), []);
});

test("the latest compatible stable asset is selected numerically and uses the published digest or exact sidecar", async () => {
  const v9 = asset();
  const v10 = asset("0.1.187-x10");
  function release(candidate, { prerelease = false, sidecar = false } = {}) {
    return {
      tag_name: `v${candidate.version}`, draft: false, prerelease,
      assets: [
        { name: candidate.name, state: "uploaded", size: candidate.size, digest: sidecar ? null : `sha256:${candidate.sha256}` },
        ...(sidecar ? [{ name: `${candidate.name}.sha256`, size: 150, state: "uploaded" }] : []),
      ],
    };
  }
  const signal = new AbortController().signal;
  let checksumName = v10.name;
  const api = forkReleaseSource({
    arch: "x64",
    fetch: async (url) => {
      if (url.endsWith(".sha256")) return new Response(`${digest}  ${checksumName}\n`);
      if (url.includes("/tags/")) return Response.json(release(v9));
      return Response.json([release(v9), release(asset("0.1.188-x1"), { prerelease: true }), release(v10, { sidecar: true })]);
    },
  });
  assert.deepEqual(await api.get(v9.version, signal), v9);
  assert.deepEqual(await api.newer(v9, undefined, signal), v10);
  assert.equal(await api.newer(v9, v10.version, signal), null);
  checksumName = "other.zip";
  await assert.rejects(api.newer(v9, undefined, signal), /Invalid release checksum/);
});

test("a public ZIP and checksum can be found while the GitHub API is offline", async () => {
  const wanted = asset();
  const calls = [];
  const api = forkReleaseSource({
    arch: "x64",
    fetch: async (url, options) => {
      calls.push(url);
      if (url.startsWith("https://api.github.com/")) return new Response("Unavailable", { status: 503 });
      if (url.endsWith(".sha256")) return new Response(`${digest}  ${wanted.name}
`);
      assert.equal(options.headers.Range, "bytes=0-0");
      return new Response(data.subarray(0, 1), { status: 206, headers: { "Content-Range": `bytes 0-0/${data.length}` } });
    },
  });
  assert.deepEqual(await api.get(wanted.version, new AbortController().signal), wanted);
  assert.equal(calls.length, 3);
});

test("declining an upgrade keeps transfers running and accepting one starts the new version", async (t) => {
  const directory = await temp(t);
  const downloads = await temp(t);
  const v9 = asset();
  const v10 = asset("0.1.187-x10");
  const v11 = asset("0.1.187-x11");
  let latest = v10, accept = false;
  const started = [], stopped = [], prompts = [];
  const source = {
    get: async (version) => asset(version),
    newer: async (_current, ignored) => latest.version === ignored ? null : latest,
  };
  const options = {
    arch: "x64", directory, downloads, source, reveal: noOp,
    confirmSwitch: async (current, next) => { prompts.push([current, next]); return accept; },
    transfer: async ({ asset: selected, signal }) => {
      started.push(selected.version);
      try { await delay(60_000, undefined, { signal }); }
      finally { stopped.push(selected.version); }
    },
  };
  let manager = createForkDownloads(options);
  t.after(() => manager.close());
  assert.equal((await manager.command("start", v9.version)).status, "downloading");
  await manager.check();
  assert.deepEqual(started, [v9.version]);
  assert.deepEqual(stopped, []);
  assert.deepEqual(prompts, [[v9.version, v10.version]]);
  assert.equal((await manager.command("pause")).status, "paused");
  await manager.close();

  manager = createForkDownloads(options);
  assert.deepEqual(await manager.state(), { status: "paused", version: v9.version, percent: 0 });
  assert.equal((await manager.command("resume")).status, "downloading");
  await manager.check();
  assert.equal(prompts.length, 1);
  await manager.close();
  manager = createForkDownloads(options);
  latest = v11;
  accept = true;
  await manager.check();
  assert.equal((await manager.state()).version, v11.version);
  assert.equal(started.at(-1), v11.version);
  assert.deepEqual(prompts.at(-1), [v9.version, v11.version]);
});
