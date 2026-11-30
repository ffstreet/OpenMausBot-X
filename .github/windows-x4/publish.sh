#!/bin/bash
set -euo pipefail
repo=ffstreet/OpenMausBot-x
tag=v0.1.187-x4
build=46439526717
expected=9790aa748e1bd1bd13d021ae149826fadc3792b9
test "$GITHUB_REPOSITORY" = "$repo"
gh api "repos/$repo/actions/runs/$build" --jq '.conclusion' | grep -Fx success
test "$(gh api "repos/$repo/actions/runs/$build" --jq '.head_sha')" = 5c7ae2dbbdbb743a1cdcdff5efb7f8864005c090
test "$(gh api "repos/$repo/git/ref/tags/$tag" --jq '.object.sha')" = 623aa9261678738f0852c0f52d498e011d228c46
test "$(gh api "repos/$repo/git/tags/623aa9261678738f0852c0f52d498e011d228c46" --jq '.object.sha')" = "$expected"
gh api "repos/$repo/releases/tags/$tag" > release-before.json
jq -e '.id == 463446384 and (.draft | not) and (.prerelease | not)' release-before.json >/dev/null
gh api "repos/$repo/actions/artifacts/15387868813/zip" > windows-installer.artifact.zip
printf '%s  windows-installer.artifact.zip\n' bddc4a8e3b3ec8bdeaa581c86c27d7ec7a49b1fa3b60a0936ffc1415324011ae | sha256sum -c -
unzip -q windows-installer.artifact.zip -d assets
if ! python3 -c 'import yaml'; then
  python3 -m venv .venv
  . .venv/bin/activate
  python3 -m pip install PyYAML==6.0.3
fi
python3 .github/windows-x4/verify.py stage
(cd assets && sha256sum -c ./*.sha256)
installer=OpenMausBot-0.1.187-x4-setup.exe
zip=OpenMausBot-0.1.187-x4-x64.zip
for file in "$installer" "$installer.sha256" "$zip" "$zip.sha256" "$installer.blockmap" latest.yml; do
  if gh release upload "$tag" --repo "$repo" "assets/$file"; then
    continue
  fi
  digest=$(sha256sum "assets/$file" | cut -d' ' -f1)
  gh api "repos/$repo/releases/463446384/assets" |
    jq -e --arg name "$file" --arg digest "sha256:$digest" '
      any(.[]; .name == $name and .state == "uploaded" and .digest == $digest)
    '
done
gh api "repos/$repo/releases/tags/$tag" > release-after.json
python3 .github/windows-x4/verify.py release
jq --slurpfile before release-before.json '
  ($before[0].assets | map(.id)) as $original
  | .assets |= map(select(.id as $id | $original | index($id) | not))
' release-after.json > published.json
python3 .github/windows-x4/verify-public.py
jq -r '.body' release-after.json > notes-updated.md
cat .github/windows-x4/notes-windows.md >> notes-updated.md
gh release edit "$tag" --repo "$repo" --notes-file notes-updated.md
gh api "repos/$repo/releases/tags/$tag" --jq '.body' | grep -Fx '## Windows x64'
