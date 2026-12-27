"""Bundle the reviewed public client only. Never use a deployed data directory as input."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

SOURCE = Path(__file__).absolute().parents[1]
RUNTIME = "gameqa.mjs gameqa-domain.mjs gameqa-export.mjs builtin-project-checks.mjs codex-skills.mjs codex-guide-links.mjs codex-plugins.mjs hermes-mixed-jest.cjs hermes-work-gateway.py attachment-reader.mjs coplay-protocol.mjs cross-harness-mcp.mjs hermes-work.mjs hermes-project-checks.mjs hermes-work-session.py local-dsh-discovery.mjs plugin-host-guard.mjs plugin-host.mjs".split()
BUILTIN_SKILLS = (
    "work-file-verification", "work-local-tools", "work-visual-review", "work-computer", "work-office", "ratkin-routing",
    "plan-day", "check-budget", "check-dates", "verify-sources", "compare-files",
    "build-checklist", "prepare-brief", "plan-trip", "draft-reply",
)
OPTIONAL_RUNTIME = "website-egress.mjs website-guide.mjs website-sandbox-proxy.mjs website-sandbox.mjs".split()
LINUX = "dimension-desktop-helper dimension-exec-helper dimension-sandbox-root.sh dimension-software-helper dimension-userns.py dimension-workspace-root.py".split()

def copy(source, dest):
    if not source.is_file() or source.is_symlink():
        raise ValueError(f"Expected regular distribution file: {source}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, dest)

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def copy_public_ui(release_ui, dest_ui):
    # Package the version-controlled client and the separately distributed Ratkin payload.
    for asset in sorted(release_ui.rglob("*")):
        if not asset.is_file():
            continue
        rel = asset.relative_to(release_ui)
        resource = rel.parts[0] == "ratkin-assets" or (
            rel.parts[0] == "pet-sprites" and re.fullmatch(r"(chashugu|xingren|jinyucao)(-(sheet|stand|prompt-sheet))?[.]png", asset.name))
        if resource and asset.suffix not in {".json", ".png", ".webp"}:
            raise ValueError(f"Unexpected Ratkin resource: {rel}")
        if resource or (SOURCE / "ui" / rel).is_file():
            copy(asset, dest_ui/rel)
    for required in ["index.html", "ratkin-avatar-engine.js", "ratkin-assets/manifest.json",
                     "partner-skills.js", "partner-spaces.js", "work-partners.js", "work-partners.css",
                     "portable-web.js", "esm-lexer.js"]:
        if not (dest_ui/required).is_file():
            raise ValueError(f"Missing client component: {required}")

def package():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("install", "work", "compiler", "webview", "output"):
        parser.add_argument("--" + arg, required=True, type=Path)
    a = parser.parse_args()
    # Preserve short drive aliases for NSIS when packaging on Windows.
    work = a.work.absolute()
    work.mkdir(parents=True, exist_ok=True)
    build = Path(tempfile.mkdtemp(prefix="package-", dir=work))
    payload = build/"payload"
    prefix = Path("app/native-release/public-0.7.38")
    dest = payload/prefix
    config = json.loads((a.install/"native-client.json").read_text(encoding="utf-8-sig"))
    release = (a.install/config["ui"]).resolve().parent
    if release.parent != (a.install/"app/native-release").resolve():
        raise ValueError("Expected the active immutable application release")
    copy(a.install/"DImensionagent.exe", payload/"DImensionagent.exe")
    for name in ["native/DImensionagent-native.exe", "runtime/node/node.exe", "runtime/webview2/WebView2Loader.dll"]:
        copy(release/name, dest/name)
    computer = release/"native/DimensionAgent-computer.exe"
    if computer.is_file():
        copy(computer, dest/"native/DimensionAgent-computer.exe")
    copy(release/"native/Dimension-gameqa.exe", dest/"native/Dimension-gameqa.exe")
    for skill in BUILTIN_SKILLS:
        rel = Path("runtime/champion-plugin/skills") / skill / "SKILL.md"
        copy(release/rel, dest/rel)
    for data in ("categories_2026_06_25.json", "table_2026_06_25.csv"):
        rel = Path("runtime/champion-plugin/skills/ratkin-routing/references") / data
        copy(release/rel, dest/rel)
    for name in RUNTIME:
        copy(release/"runtime"/name, dest/"runtime"/name)
    for name in OPTIONAL_RUNTIME:
        src = release/"runtime"/name
        if src.is_file():
            copy(src, dest/"runtime"/name)
    for name in LINUX:
        src = release/"linux"/name
        if src.is_file():
            copy(src, dest/"linux"/name)
    copy_public_ui(release/"ui", dest/"ui")
    copy(SOURCE/"LICENSE",payload/"licenses/LICENSE")
    copy(SOURCE/"third_party/webview2/1.0.4314.35/LICENSE.txt",payload/"licenses/WebView2.txt")
    for name in ["NODE-LICENSE.txt","RIPGREP-COPYING.txt"]:
        copy(work/name,payload/"licenses"/name)
    copy(a.install/"app/native-runtime/cli-kit/bin/rg.exe",payload/"app/native-runtime/cli-kit/bin/rg.exe")
    for name in ["package.json","package-lock.json"]:
        copy(SOURCE/"runtime"/name,dest/"runtime"/name)
    subprocess.run(["npm.cmd","ci","--ignore-scripts","--omit=dev","--no-audit","--no-fund","--prefer-offline"],cwd=dest/"runtime",check=True)
    subprocess.run(["node",SOURCE/"tools/hash-versions.js",dest/"ui"],check=True)
    subprocess.run(["node",SOURCE/"tools/hash-versions.js",dest/"ui","--check"],check=True)
    public={key:(prefix/path).as_posix() for key,path in {
        "backend":"native/DImensionagent-native.exe","ui":"ui","loader":"runtime/webview2/WebView2Loader.dll",
        "node":"runtime/node/node.exe","pluginHost":"runtime/plugin-host.mjs","icon":"ui/DimensionAgent.ico",
        "splash":"ui/splash.png"}.items()}
    public["data"] = "data"
    (payload/"native-client.json").write_text(json.dumps(public,indent=2),encoding="utf-8")
    files=sorted(f for f in payload.rglob("*") if f.is_file())
    user_name = os.environ.get("USERNAME", "").strip()
    local_parts = [rb"(?<![A-Za-z])[A-Z]:[\\/]+" + re.escape(SOURCE.name).encode()]
    if user_name:
        local_parts.insert(0, rb"(?<![A-Za-z])[A-Z]:[\\/]+Users[\\/]+" + re.escape(user_name).encode())
    forbidden = re.compile(
        b"(?i:(?:" + b"|".join(local_parts) + b"))|"
        rb"-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----[\r\n]+[A-Za-z0-9+/]{32}|"
        rb"gh[pousr]_[A-Za-z0-9]{36,}|(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{40,}"
    )
    manifest={}
    for f in files:
        rel=f.relative_to(payload)
        if f.is_symlink() or f.suffix.lower() in {".db",".sqlite",".sqlite3",".vhdx",".log",".pem",".pfx",".pdb"} or f.name.lower() in {"settings.json","hosts.yml",".npmrc",".env","cookies","login data"}:
            raise ValueError(f"Unexpected private or mutable file: {rel}")
        data=f.read_bytes()
        if forbidden.search(data) or (f.suffix.lower() in {".exe",".dll"} and forbidden.search(data.replace(b"\0",b""))):
            raise ValueError(f"Potential private material: {rel}")
        manifest[rel.as_posix()]=hashlib.sha256(data).hexdigest()
    (build/"manifest.json").write_text(json.dumps(manifest,indent=2),encoding="utf-8")
    uninstall=build/"remove.nsh"
    commands=['Delete "$INSTDIR\\'+str(f.relative_to(payload)).replace('$','$$')+'"' for f in files]
    directories=sorted((d for d in payload.rglob("*") if d.is_dir()),key=lambda d:-len(d.parts))
    commands+=['RMDir "$INSTDIR\\'+str(d.relative_to(payload)).replace('$','$$')+'"' for d in directories]
    # The optional gateway installs an immutable sibling release. Only remove known files.
    addon = prefix.with_name(prefix.name+"-qq")
    addon_files = [f.relative_to(dest) for f in files if f.is_relative_to(dest)]
    addon_files += [Path("runtime/qq-bridge-sandbox.mjs"), Path("ui/qq-bridge-settings-ui.js")]
    for rel in addon_files:
        commands.append('Delete "$INSTDIR'+chr(92)+str(addon/rel).replace('$','$$')+'"')
    addon_dirs = {parent for rel in addon_files for parent in rel.parents}
    for rel in sorted(addon_dirs,key=lambda d:-len(d.parts)):
        commands.append('RMDir "$INSTDIR'+chr(92)+str(addon/rel).replace('$','$$')+'"')
    uninstall.write_text("\n".join(commands),encoding="utf-8-sig")
    a.output.parent.mkdir(parents=True,exist_ok=True)
    subprocess.run([a.compiler,"/V2","/INPUTCHARSET","UTF8",f"/DPAYLOAD={payload}",f"/DWEBVIEW={a.webview.absolute()}",
                    f"/DDIST_EXE={a.output.absolute()}",f"/DREMOVE_LIST={uninstall}",SOURCE/"tools/windows-client.nsi"],check=True)
    print(f"Packaged {len(files)} approved files; manifest: {build/'manifest.json'}",flush=True)
if __name__=="__main__":
    package()
