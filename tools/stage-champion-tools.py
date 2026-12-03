"""Stage the DimensionAgent MCP package with the toolkit's offline Windows wheels."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys


def source_files(root, names):
    for name in names:
        item = root / name
        if not item.exists():
            raise FileNotFoundError(item)
        files = sorted(p for p in item.rglob("*") if p.is_file()) if item.is_dir() else [item]
        for path in files:
            if "__pycache__" not in path.parts and path.suffix != ".pyc":
                yield path, path.relative_to(root)


def stage(toolkit, destination):
    if sys.platform != "win32" or sys.version_info[:2] != (3, 14):
        raise SystemExit("The supplied wheels require CPython 3.14 on Windows x64.")
    plugin = Path(__file__).resolve().parents[1] / "runtime" / "champion-plugin"
    runtime = list(source_files(toolkit, ["tool.py", "agentkit", "vendor", "examples", "dependencies.txt"]))
    package = list(source_files(plugin, ["bridge.py", "package.json", "skills"]))
    wheels = list(source_files(toolkit, ["wheelhouse"]))
    digest = hashlib.sha256()
    for label, files in (("runtime", runtime), ("plugin", package), ("wheels", wheels)):
        for path, relative in files:
            digest.update((label + "/" + relative.as_posix()).encode() + b"\0")
            with path.open("rb") as handle:
                digest.update(hashlib.file_digest(handle, "sha256").digest())
    destination.mkdir(parents=True, exist_ok=True)
    release = destination / digest.hexdigest()[:16]
    target = release / "package"
    stamp = release / "ready.json"
    if stamp.is_file() and json.loads(stamp.read_text(encoding="utf-8")).get("sha256") == digest.hexdigest():
        return target
    release.mkdir()
    try:
        for root, files in ((release, runtime), (target, package)):
            for source, relative in files:
                out = root / relative
                out.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, out)
        subprocess.run([sys.executable, "-m", "venv", str(release / ".venv")], check=True)
        python = release / ".venv/Scripts/python.exe"
        subprocess.run([str(python), "-m", "pip", "--disable-pip-version-check", "install", "--no-index",
                        "--no-cache-dir", "--no-compile", "--find-links", str(toolkit / "wheelhouse"),
                        "-r", str(release / "dependencies.txt")], check=True)
        subprocess.run([str(python), "-m", "pip", "--disable-pip-version-check", "check"], check=True)
        server = {"serverName": "champions", "transport": "stdio", "command": python.as_posix(),
                  "args": ["-I", "-B", "bridge.py", release.as_posix()], "toolCallTimeoutMs": 300000}
        rows = [{"insert": [{"id": "dimension-champions", "name": "@deepseek-ai/dsh-mcp-client", "config": server}]}]
        (target / "champions.yml").write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        stamp.write_text(json.dumps({"sha256": digest.hexdigest()}) + "\n", encoding="utf-8")
    except Exception:
        # Only the incomplete directory created by this invocation is disposable.
        if release.resolve().parent == destination.resolve() and not stamp.exists():
            shutil.rmtree(release)
        raise
    return target


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--toolkit", type=Path, required=True)
    parser.add_argument("--destination", type=Path, required=True)
    args = parser.parse_args()
    print(stage(args.toolkit.resolve(strict=True), args.destination.resolve()))
