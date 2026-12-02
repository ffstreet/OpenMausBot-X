#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

export PATH=/usr/sbin:/usr/bin:/sbin:/bin
install_dir=${OMB_INSTALL_DIR:-/opt/omb}
data_dir=${OMB_DATA_DIR:?Set OMB_DATA_DIR in the host updater configuration}
backups=${OMB_BACKUP_DIR:-/var/backups}
state=${OMB_SERVER_UPDATE_DIR:-/var/lib/openmausbot-update}
repo=${OMB_UPDATE_FORK_REPO:-ffstreet/OpenMausBot-X}
node_bin=${OMB_NODE_BIN:-/opt/node24/bin/node}
port=${OMB_PORT:-8799}
unit=openmausbot.service
base=http://127.0.0.1:$port
status=$state/status
request=$state/request/request
marker=$status/draining
transaction=$status/transaction
dbs=(messages.db runtime.db bursts.db)
version_re='[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}-x[1-9][0-9]{0,8}'
curl_args=(--fail --silent --show-error --connect-timeout 10 --proto '=https' --proto-redir '=https' --location)
local_curl=(curl --fail --silent --show-error --noproxy '*' --max-time 3)
exclude_dbs=()
for db in "${dbs[@]}"; do
  for suffix in '' -wal -shm -journal; do exclude_dbs+=(--exclude="/$db$suffix"); done
done

die() { echo "$*" >&2; exit 1; }

check_path() {
  local path=$1 mode
  [[ $path =~ ^/[A-Za-z0-9/._-]+$ && $(realpath -e -- "$path") == "$path" ]] || die "Expected a canonical directory: $path"
  while :; do
    [[ -d $path && $(stat -c %u -- "$path") = 0 ]] || die "Root must own $path"
    mode=$(stat -c %a -- "$path")
    (( (8#$mode & 0022) == 0 )) || die "Group or others can write $path"
    [[ $path == / ]] && break
    path=$(dirname -- "$path")
  done
}

put_status() {
  local name=$1 temp
  shift
  temp=$(mktemp "$status/.status.XXXXXX")
  printf '%s\n' "$@" > "$temp"
  chmod 0644 "$temp"
  mv -fT -- "$temp" "$status/$name"
}

write_run() {
  put_status last "run=$run" "state=$1" "at=$(date +%s)" "version=${target:-}" ${2:+"result=$2"}
}

health() {
  "${local_curl[@]}" "$base/api/health" 2>/dev/null |
    jq -e --arg version "$1" '.version == $version and .static == true and .doctor.problems == []' >/dev/null
}

ready() {
  local version=$1 release=$2 html asset actual expected
  for ((attempt=0; attempt<90; attempt++)); do
    if systemctl is-active --quiet "$unit" && health "$version"; then
      html=$("${local_curl[@]}" "$base/") || return
      asset=$(printf '%s\n' "$html" | sed -nE 's|.*src="(/assets/[A-Za-z0-9._-]+\.js)".*|\1|p' | head -n 1)
      if [[ -z $asset || ! -f $release/dist$asset ]]; then
        echo "Version $version did not serve its installed web app." >&2
        return 1
      fi
      actual=$("${local_curl[@]}" "$base$asset" | sha256sum) || return
      expected=$(sha256sum "$release/dist$asset") || return
      if [[ ${actual%% *} == "${expected%% *}" ]]; then return 0; fi
      echo "Served JavaScript for $version did not match its installed file." >&2
      return 1
    fi
    sleep 1
  done
  echo "Version $version did not pass the local health check." >&2
  return 1
}

switch_release() {
  rm -f -- "$install_dir/.update-current" &&
    ln -s -- "$1" "$install_dir/.update-current" &&
    mv -Tf -- "$install_dir/.update-current" "$install_dir/current"
}

snapshot() {
  local db
  mkdir "$backup/data" "$backup/sqlite"
  rsync -aHAX --numeric-ids "${exclude_dbs[@]}" -- "$data_dir/" "$backup/data/"
  for db in "${dbs[@]}"; do
    [[ -e $data_dir/$db ]] || continue
    [[ -f $data_dir/$db && ! -L $data_dir/$db ]] || return 1
    sqlite3 -batch -readonly -cmd '.timeout 5000' "$data_dir/$db" ".backup '$backup/sqlite/$db'"
    [[ $(sqlite3 -batch -readonly "$backup/sqlite/$db" 'PRAGMA quick_check;') == ok ]] || return 1
  done
  printf '%s\n' "$old" > "$backup/previous-release"
}

restore_snapshot() {
  local db
  rsync -aHAX --checksum --delete --numeric-ids "${exclude_dbs[@]}" -- "$backup/data/" "$data_dir/" || return
  for db in "${dbs[@]}"; do
    [[ ! -L $data_dir/$db ]] || return 1
    rm -f -- "$data_dir/$db-wal" "$data_dir/$db-shm" "$data_dir/$db-journal" || return
    if [[ -f $backup/sqlite/$db ]]; then
      if [[ -e $data_dir/$db ]]; then
        # SQLite restores in place, including databases mounted as a file.
        sqlite3 -batch "$data_dir/$db" ".restore '$backup/sqlite/$db'" || return
      else
        install -m 0600 -- "$backup/sqlite/$db" "$data_dir/$db" || return
      fi
      [[ $(sqlite3 -batch -readonly "$data_dir/$db" 'PRAGMA quick_check;') == ok ]] || return 1
    else
      rm -f -- "$data_dir/$db" || return
    fi
  done
}

recover() {
  [[ -f $transaction ]] || return 0
  local phase
  mapfile -t recovery < "$transaction"
  phase=${recovery[0]:-}
  old=${recovery[1]:-}
  backup=${recovery[2]:-}
  [[ $old == "$install_dir/versions/"* && ${old##*/} =~ ^$version_re$ && -d $old ]] || return 1
  case $phase in
    stopped) ;;
    switched)
      [[ $backup == "$backups/omb-before-"* && -f $backup/previous-release && $(cat "$backup/previous-release") == "$old" ]] || return 1
      systemctl stop "$unit" && switch_release "$old" && restore_snapshot || return 1
      ;;
    *) return 1 ;;
  esac
  systemctl start "$unit" && ready "${old##*/}" "$old" || return 1
  rm -f -- "$transaction"
}

select_release() {
  jq -er '
    def release_asset($name):
      first(.assets[] | select(.name == $name and .state == "uploaded" and (.digest | strings | test("^sha256:[a-f0-9]{64}$"))));
    [ .[] | select(.draft == false and .prerelease == false)
      | select(.tag_name | strings | test("^v[0-9]{1,9}[.][0-9]{1,9}[.][0-9]{1,9}-x[1-9][0-9]{0,8}$"))
      | .tag_name[1:] as $version
      | ("openmausbot-" + $version + "-linux-x64.tgz") as $archive
      | { version: $version, package: release_asset($archive), sidecar: release_asset($archive + ".sha256") }
      | select(.package != null and .sidecar != null)
    ] | sort_by(.version | scan("[0-9]+") | tonumber) | last // empty
  ' "$1"
}

workspace_idle() {
  local url expr=''
  for url in api/workspace-backup/status api/routines 'api/bots?messages=0&tail=0'; do
    case $url in
      api/workspace-backup/status) expr='.busy == false and .pendingRestore == false' ;;
      api/routines) expr='.runs | arrays | all(.status != "running" and .status != "queued")' ;;
      *) expr='(.bots | type == "array") and (.groups | type == "array") and (.botQueuedMessages | type == "object") and
        all(.bots[]; .busy != true and all(.tasks[]?; .busy != true)) and
        all(.groups[]; .working != true and (.busyBotId | not) and ((.queue // []) | length == 0)) and
        all(.botQueuedMessages[]; length == 0)' ;;
    esac
    "${local_curl[@]}" "$base/$url" | jq -e "$expr" >/dev/null || return
  done
}

assignments_idle() {
  [[ ! -e $data_dir/runtime.db ]] ||
    [[ $(sqlite3 -batch -readonly -cmd '.timeout 5000' "$data_dir/runtime.db" "SELECT count(*) FROM assignments WHERE status IN ('running','queued');") == 0 ]]
}

download() {
  local name=$1 digest=$2
  curl "${curl_args[@]}" --max-time 120 --retry 2 -o "$work/$name" "https://github.com/$repo/releases/download/v$target/$name"
  printf '%s  %s\n' "${digest#sha256:}" "$work/$name" | sha256sum --check --status -
}

main() {
  [[ $EUID = 0 && $(uname -sm) == 'Linux x86_64' ]] || die 'This runner requires root on Linux x86_64.'
  [[ $repo =~ ^[A-Za-z0-9_-][A-Za-z0-9_.-]*/[A-Za-z0-9_-][A-Za-z0-9_.-]*$ && $port =~ ^[0-9]{1,5}$ ]] || die 'Invalid GitHub repository or port.'
  check_path "$install_dir"
  check_path "$install_dir/versions"
  check_path "$backups"
  check_path "$state"
  check_path "$status"
  [[ -d $state/request && ! -L $state/request ]] || die 'Missing request directory.'
  [[ $data_dir =~ ^/[A-Za-z0-9/._-]+$ && $data_dir != / && $(realpath -e -- "$data_dir") == "$data_dir" && -d $data_dir ]] || die 'Invalid data directory.'
  exec 9>/run/lock/openmausbot-release.lock
  if ! flock -w 10 9; then
    if [[ ${1:-} != --recover ]]; then rm -f -- "$request"; fi
    die 'Another deployment holds the lock.'
  fi

  run=$(sed -nE 's/^run=([0-9]{1,9})$/\1/p' "$status/last" 2>/dev/null || true)
  if [[ ${1:-} == --recover ]]; then
    if [[ ! -f $transaction ]]; then
      rm -f -- "$marker"
      return 0
    fi
    if recover; then write_run done rolled-back; rm -f -- "$marker"; else write_run done rollback-failed; return 1; fi
    return
  fi
  [[ -e $request || -L $request ]] || return 0
  # The only instruction from the server is the presence of this file.
  local requested_at
  requested_at=$(stat -c %Y -- "$request")
  rm -f -- "$request"
  run=$(("${run:-0}" + 1))
  result=refused
  work=''
  backup=''
  target=''
  staged=''
  previous_finish=$(sed -nE 's/^at=([0-9]{1,12})$/\1/p' "$status/last" 2>/dev/null || true)
  trap finish EXIT
  trap 'exit 1' HUP INT TERM
  if [[ -f $transaction ]]; then result=rollback-failed; return 1; fi
  if (( $(date +%s) - requested_at > 120 )); then return; fi
  if (( $(date +%s) - ${previous_finish:-0} < 60 )); then result=too-soon; return; fi

  write_run running
  old=$(realpath -e -- "$install_dir/current")
  current=${old##*/}
  [[ -L $install_dir/current && $old == "$install_dir/versions/$current" && $current =~ ^$version_re$ ]]
  [[ $(jq -er .version "$old/package.json") == "$current" && -x $node_bin ]]
  local node_major
  node_major=$("$node_bin" -p 'process.versions.node.split(".")[0]')
  [[ $node_major =~ ^[0-9]+$ ]] && (( node_major >= 24 )) || die "Node 24 or later is required."
  health "$current"

  work=$(mktemp -d "$install_dir/versions/.update.XXXXXX")
  curl "${curl_args[@]}" --max-time 30 --retry 2 -H 'Accept: application/vnd.github+json' \
    -o "$work/releases.json" "https://api.github.com/repos/$repo/releases?per_page=20"
  if ! select_release "$work/releases.json" > "$work/selected.json"; then
    if jq -e 'type == "array"' "$work/releases.json" >/dev/null; then result=older; return; fi
    return 1
  fi
  target=$(jq -er .version "$work/selected.json")
  if [[ $target == "$current" || $(printf '%s\n' "$target" "$current" | sort -V | tail -n 1) != "$target" ]]; then result=older; return; fi
  local new="$install_dir/versions/$target" archive="openmausbot-$target-linux-x64.tgz"
  [[ ! -e $new && ! -L $new ]] || die "A release directory already exists: $new"
  download "$archive.sha256" "$(jq -er .sidecar.digest "$work/selected.json")"
  download "$archive" "$(jq -er .package.digest "$work/selected.json")"
  # Require exactly one checksum for the expected basename.
  local checksum_line
  checksum_line=$(cat "$work/$archive.sha256")
  [[ $checksum_line =~ ^([a-fA-F0-9]{64})[[:blank:]][[:blank:]\*](.+)$ && ${BASH_REMATCH[2]} == "$archive" ]]
  printf '%s  %s\n' "${BASH_REMATCH[1]}" "$work/$archive" | sha256sum --check --status -
  tar -xzf "$work/$archive" --no-same-owner --no-same-permissions -C "$work"
  jq -e --arg version "$target" '.name == "openmausbot" and .version == $version and .ombSystemdUpdate == 1' "$work/package/package.json" >/dev/null
  [[ -f $work/package/cli.js && -f $work/package/dist/index.html && -f $work/package/dist-server/index.js ]]
  [[ $(jq -er .version "$work/package/dist-server/package.json") == "$target" ]] || die "Server bundle version does not match $target."
  local npm_cli="$(dirname -- "$node_bin")/../lib/node_modules/npm/bin/npm-cli.js"
  "$node_bin" "$npm_cli" install --prefix "$work/package" --cache "$work/npm-cache" --registry=https://registry.npmjs.org/ --userconfig=/dev/null --globalconfig=/dev/null --omit=dev --ignore-scripts --no-audit --no-fund

  local needed free
  needed=$(du -s -B1 -- "$data_dir" | cut -f1)
  free=$(df -B1 --output=avail "$backups" | tail -n 1)
  if (( free < needed + 128 * 1024 * 1024 )); then result=no-room; return; fi
  if ! workspace_idle || ! assignments_idle; then result=busy; return; fi

  touch "$marker"
  local code
  code=$(curl --silent --show-error --noproxy '*' --max-time 20 -o "$work/drain.json" -w '%{http_code}' -X POST "$base/api/updates/server/drain")
  if [[ $code == 409 || $code == 503 ]]; then result=busy; return; fi
  [[ $code == 200 ]] && jq -e '.ready == true' "$work/drain.json" >/dev/null
  if ! assignments_idle; then result=busy; return; fi

  backup=$(mktemp -d "$backups/omb-before-$current.XXXXXX")
  put_status transaction stopped "$old" "$backup"
  systemctl stop "$unit"
  snapshot
  chmod -R a+rX "$work/package"
  chmod --reference="$old" "$work/package"
  mv -T -- "$work/package" "$new"
  staged=$new
  put_status transaction switched "$old" "$backup"
  switch_release "$new"
  systemctl start "$unit"
  ready "$target" "$new"
  rm -f -- "$transaction"
  result=updated
}

finish() {
  local code=$?
  trap - EXIT HUP INT TERM
  set +e
  if [[ -f $transaction && $result != rollback-failed ]]; then
    local phase
    phase=$(head -n 1 "$transaction")
    if recover; then
      if [[ $phase == switched ]]; then result=rolled-back; else result=refused; fi
    else
      result=rollback-failed
    fi
  fi
  if [[ $result != rollback-failed ]]; then
    rm -f -- "$marker"
    if [[ -n $staged && $result != updated && $(realpath -e -- "$install_dir/current") != "$staged" ]]; then rm -rf -- "$staged"; fi
    if [[ -n $backup && $result == refused ]]; then rm -rf -- "$backup"; fi
  fi
  [[ -z $work ]] || rm -rf -- "$work"
  echo "OpenMausBot update: $result ${target:-}"
  write_run done "$result" || exit 1
  [[ $result != rollback-failed ]] || exit 1
  exit "$code"
}

main "$@"
