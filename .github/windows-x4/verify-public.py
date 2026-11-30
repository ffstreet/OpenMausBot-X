import concurrent.futures
import hashlib
import json
from pathlib import Path
import subprocess

release = json.loads(Path("published.json").read_text())
destination = Path("public-check")
destination.mkdir(exist_ok=True)

def verify(asset):
    name = asset["name"]
    result = destination / name
    partial = destination / (name + ".partial")
    if not result.exists():
        for attempt in range(1, 5):
            args = [
                "curl", "-fsSL", "--connect-timeout", "12", "--max-time", "240",
                "--retry", "1", "-C", "-", "-o", str(partial),
            ]
            if attempt % 2 == 0:
                args += ["--noproxy", "*"]
            fetched = subprocess.run(args + [asset["browser_download_url"]], capture_output=True)
            if fetched.returncode == 0 and partial.stat().st_size == asset["size"]:
                partial.replace(result)
                break
            if fetched.returncode == 33:
                partial.unlink(missing_ok=True)
        else:
            raise RuntimeError(f"Could not download {name}")
    assert result.stat().st_size == asset["size"], name
    digest = hashlib.sha256()
    with result.open("rb") as source:
        for data in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(data)
    assert asset["digest"] == "sha256:" + digest.hexdigest(), name
    if name.endswith(".sha256"):
        assert result.read_bytes() == (Path("assets") / name).read_bytes(), name
    print("Public download verified " + name, flush=True)

with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    list(pool.map(verify, release["assets"]))
