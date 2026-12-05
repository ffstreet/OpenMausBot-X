# Native systemd server updates

This runner upgrades OpenMausBot X on Linux x86_64. It expects a root-owned
release directory with `versions/<version>/` and an atomic `current` symlink.
The application unit should execute Node with `<releaseRoot>/current/cli.js serve`
and use `KillMode=control-group`. The runner needs Python 3.12+, curl, rsync and
systemd. Keep this program, its configuration and its state separate from the
application data and the installed releases.

Install the runner and systemd units as root from a trusted checkout.

```sh
install -m 0755 deploy/native-update/openmausbot-native-update /usr/local/sbin/
install -m 0644 deploy/native-update/openmausbot-native-update@.{path,service} /etc/systemd/system/
install -d -m 0700 /etc/openmausbot-native-update
install -d -m 0755 /var/lib/openmausbot-native-update/main/status
install -d -m 0700 /var/lib/openmausbot-native-update/main/request /var/backups/openmausbot-native
```

Create `/etc/openmausbot-native-update/main.json` with mode 0600. Adapt the
paths, port and unit to the installation. Use the same lock as other host
tools that switch the release symlink.

```json
{
  "service": "openmausbot.service",
  "releaseRoot": "/opt/omb",
  "dataDir": "/var/lib/omb-home/.openmausbot",
  "backupDir": "/var/backups/openmausbot-native",
  "lockFile": "/run/lock/openmausbot-release.lock",
  "tokenFile": "/etc/openmausbot-native-update/main.token",
  "repo": "ffstreet/OpenMausBot-X",
  "port": 8799
}
```

`openmausbot-native-update main --check` downloads and verifies the candidate
without stopping the service. For applying updates, put a dedicated server
admin session token at the configured path with mode 0600. Use the
[documented CLI pairing flow](../../docs/headless-cli.md#which-workspace-and-as-whom)
to write the token to a file. The runner uses it only over loopback to assess
health and ongoing work. Renew or replace the token if the server expires it.

Deploy a server release that recognizes the native updater. Add these variables
to the application unit and apply them during a planned service restart.

```ini
[Service]
Environment=OMB_SERVER_UPDATE_DIR=/var/lib/openmausbot-native-update/main
Environment=OMB_UPDATE_SOURCES=fork
Environment=OMB_UPDATE_FORK_REPO=ffstreet/OpenMausBot-X
Environment=OMB_UPDATE_FORK_PRERELEASE=0
```

```sh
systemctl daemon-reload
systemctl enable --now openmausbot-native-update@main.path
openmausbot-native-update main --advertise
```

An administrator can now use **Settings → Updates → Update server** when a
new eligible release is available. The path unit runs only on request. From a
root terminal, `openmausbot-native-update main --apply` starts the same update.

The runner independently resolves the repository's latest formal release and
compares GitHub's SHA-256 digests with the package and its checksum sidecar.
It checks for ongoing work before stopping the service, refreshes the snapshot
while the service is stopped, then switches the current symlink. Snapshots
include mounted data and SQLite databases. Runtime tools, native downloads,
DuckDB extensions and sockets are excluded. Allow sufficient space for the
snapshot and manage retained backup directories according to your host's policy.

If the candidate fails its readiness checks, the runner restores the snapshot
and returns to the previous release. If recovery is interrupted, run
`openmausbot-native-update main --rollback` once the underlying problem is
corrected. Use `journalctl -u openmausbot-native-update@main.service` for details.
