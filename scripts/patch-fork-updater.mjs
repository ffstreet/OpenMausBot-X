// Electron Updater 6.8.9 treats -x5 as a prerelease channel and compares -x10 lexically.
export function patchForkUpdater(source) {
  function replace(before, after) {
    const count = source.split(before).length - 1;
    if (count !== 1) throw new Error(`Expected one fork updater site to patch, found ${count}: ${before}`);
    source = source.replace(before, () => after);
  }

  const githubMethod = '        const feedXml = await this.httpRequest((0, util_1.newUrlFromBase)(`${this.basePath}.atom`, this.baseUrl), {';
  replace(githubMethod, `        const fork = require("../fork-update-feed.cjs");
        const channel = this.getDefaultChannelName();
        if (fork.usesForkFeed(this.options, channel)) {
          const manifest = (0, util_1.getChannelFilename)(channel);
          const releasesUrl = new URL(\`https://api.github.com/repos/\${this.options.owner}/\${this.options.repo}/releases?per_page=20\`);
          const data = await this.httpRequest(releasesUrl, { Accept: "application/vnd.github+json" }, cancellationToken);
          const release = fork.stableForkRelease(JSON.parse(data), manifest, semver.compare);
          if (!release) throw new Error(\`No stable fork release contains \${manifest}\`);
          const tag = release.tag_name;
          const url = new URL(this.getBaseDownloadPath(tag, manifest), this.baseUrl);
          const raw = await this.httpRequest(url, null, cancellationToken);
          const info = (0, Provider_12.parseUpdateInfo)(raw, manifest, url.href);
          fork.verifyForkUpdateInfo(info, release, channel);
          return { releaseName: release.name, releaseNotes: release.body, ...info, tag, [fork.FORK_RELEASE]: true };
        }
${githubMethod}`);

  const versionCheck = `      async isUpdateAvailable(updateInfo) {
        const latestVersion = (0, semver_1.parse)(updateInfo.version);`;
  replace(versionCheck, `      async isUpdateAvailable(updateInfo) {
        const fork = require("../fork-update-feed.cjs");
        const normalize = updateInfo[fork.FORK_RELEASE] === true ? fork.normalizeForkVersion : (version) => version;
        const latestVersion = (0, semver_1.parse)(normalize(updateInfo.version));`);
  replace("        const currentVersion = this.currentVersion;\n        if ((0, semver_1.eq)", "        const currentVersion = normalize(this.currentVersion.version);\n        if ((0, semver_1.eq)");
  return source;
}
