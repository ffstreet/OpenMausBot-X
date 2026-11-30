from base64 import b64encode
import hashlib
import json
from pathlib import Path, PurePosixPath
import struct
import sys
import zipfile

import yaml

version = "0.1.187-x4"
installer = f"OpenMausBot-{version}-setup.exe"
portable = f"OpenMausBot-{version}-x64.zip"
asset_names = (
    installer, f"{installer}.sha256", portable, f"{portable}.sha256",
    f"{installer}.blockmap", "latest.yml",
)

def digest(source, algorithm):
    with source.open("rb") as stream:
        return hashlib.file_digest(stream, algorithm).digest()

def pe(stream):
    assert stream.read(2) == b"MZ"
    stream.seek(0x3C)
    (offset,) = struct.unpack("<I", stream.read(4))
    stream.seek(offset)
    assert stream.read(4) == b"PE\0\0"
    return struct.unpack("<H", stream.read(2))[0]

def has_authenticode(stream):
    stream.seek(0x3C)
    (header_offset,) = struct.unpack("<I", stream.read(4))
    optional = header_offset + 24
    stream.seek(optional)
    (magic,) = struct.unpack("<H", stream.read(2))
    directories = {0x10B: 96, 0x20B: 112}[magic]
    stream.seek(optional + directories + 32)
    offset, size = struct.unpack("<II", stream.read(8))
    return bool(offset and size)

if sys.argv[1] == "stage":
    root = Path("assets")
    setup_path = root / installer
    with setup_path.open("rb") as stream:
        assert pe(stream) in (0x14C, 0x8664)
        print(f'Installer Authenticode signature present: {has_authenticode(stream)}')
    with zipfile.ZipFile(root / portable) as archive:
        members = {PurePosixPath(name): name for name in archive.namelist()}
        [app] = [path for path in members if path.name == "OpenMausBot.exe"]
        with archive.open(members[app]) as stream:
            assert pe(stream) == 0x8664
        resources = app.parent / "resources"
        for name in ("app.asar", "server/index.js", "ui/index.html", "cua-driver.exe"):
            assert resources / name in members, name
        feed_path = resources / "app-update.yml"
        if feed_path in members:
            feed = yaml.safe_load(archive.read(members[feed_path]))
            assert feed["owner"] == "ffstreet" and feed["repo"] == "OpenMausBot-x"
    metadata = yaml.safe_load((root / "latest.yml").read_text())
    assert metadata["version"] == version
    assert metadata["path"] == installer
    sha512 = b64encode(digest(setup_path, "sha512")).decode()
    assert metadata["sha512"] == sha512
    [file] = [file for file in metadata["files"] if file["url"] == installer]
    assert file["sha512"] == sha512 and file["size"] == setup_path.stat().st_size
    assert (root / f"{installer}.blockmap").stat().st_size > 0
    for name in (installer, portable):
        sha = digest(root / name, "sha256").hex()
        (root / f"{name}.sha256").write_text(f"{sha}  {name}\n")
    print("Verified NSIS, x64 ZIP, and Windows updater manifest")
elif sys.argv[1] == "release":
    before = json.loads(Path("release-before.json").read_text())
    after = json.loads(Path("release-after.json").read_text())
    for field in ("id", "tag_name", "draft", "prerelease"):
        assert before[field] == after[field], field
    assert after["tag_name"] == "v" + version and not after["draft"]
    before_assets = {item["name"]: item for item in before["assets"]}
    after_assets = {item["name"]: item for item in after["assets"]}
    assert set(after_assets) == before_assets.keys() | set(asset_names)
    for name, old in before_assets.items():
        for field in ("id", "size", "state", "digest"):
            assert after_assets[name][field] == old[field], (name, field)
    for name in asset_names:
        asset = after_assets[name]
        staged = Path("assets") / name
        assert asset["state"] == "uploaded" and asset["size"] == staged.stat().st_size, name
        assert asset["digest"] == "sha256:" + digest(staged, "sha256").hex(), name
    print("Verified new release assets and original asset identities")
