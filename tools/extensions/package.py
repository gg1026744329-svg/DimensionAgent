from pathlib import Path
import hashlib,json,zipfile, tempfile, shutil, subprocess
import argparse

parser = argparse.ArgumentParser(description="Build v0.7.38 optional extensions from verified release payloads.")
parser.add_argument("--core", required=True, type=Path, help="v0.7.38 release directory containing native, runtime and ui")
parser.add_argument("--full", required=True, type=Path, help="Matching gateway-enabled release directory")
parser.add_argument("--ratkin", required=True, type=Path, help="Compatible Ratkin resource archive")
parser.add_argument("--output", required=True, type=Path)
args = parser.parse_args()
core, full, out = args.core, args.full, args.output
out.mkdir(exist_ok=True, parents=True)
scripts = Path(__file__).resolve().parent
def sha(b):return hashlib.sha256(b).hexdigest()
def put(z,n,b):
 z.writestr(n,b)
def add_scripts(z,name,plan,guide):
 src='add-'+name+'.ps1'
 cmd='@echo off\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0extension\\'+src+'" %*\r\nif errorlevel 1 (pause & exit /b 1)\r\npause\r\n'
 put(z,'添加扩展.cmd',cmd.encode('ascii'))
 put(z,'extension/'+src,(scripts/src).read_bytes())
 put(z,'extension/files.json',json.dumps(plan,indent=2).encode())
 put(z,'README.txt',('请先退出 DimensionAgent，解压整个 ZIP，再双击「添加扩展.cmd」。默认检测当前用户的官方安装目录；自定义位置可在命令行执行 添加扩展.cmd "安装目录"。\r\n'+guide).encode('utf-8-sig'))
with tempfile.TemporaryDirectory(dir=out) as work:
    overlay = Path(work)
    shutil.copytree(core/'ui', overlay/'ui')
    for name in ['qq-bridge-settings-ui.js','index.html','app.js','client-settings-ui.js','global-search-ui.js',
                 'studio-workstations-ui.js','i18n-en.js','i18n-en-backend.js','ui-refresh.css','plugin-market-ui.js']:
        shutil.copyfile(full/'ui'/name, overlay/'ui'/name)
    hash_tool = scripts.parent/'hash-versions.js'
    subprocess.run(['node',hash_tool,overlay/'ui'],check=True)
    subprocess.run(['node',hash_tool,overlay/'ui','--check'],check=True)
    for n in ['native/DImensionagent-native.exe','runtime/qq-bridge-sandbox.mjs']:
        (overlay/n).parent.mkdir(exist_ok=True)
        shutil.copyfile(full/n,overlay/n)
    with zipfile.ZipFile(out/'DimensionAgent-0.7.38-QQ-Expansion.zip','w',zipfile.ZIP_DEFLATED,compresslevel=7) as z:
        plan = []
        for f in sorted(overlay.rglob('*')):
            if not f.is_file(): continue
            n = f.relative_to(overlay).as_posix()
            b = f.read_bytes()
            base = sha((core/n).read_bytes()) if (core/n).exists() else None
            if sha(b) == base: continue
            plan.append(dict(path=n, sha256=sha(b), base=base))
            put(z,'extension/payload/'+n,b)
        add_scripts(z,'qq',plan,'本包适用于 v0.7.38。添加后可在扩展中枢配置 QQ / TIM 与 OneBot。')
with zipfile.ZipFile(args.ratkin) as old,zipfile.ZipFile(out/'DimensionAgent-0.7.38-Ratkin-Expansion.zip','w',zipfile.ZIP_DEFLATED) as z:
 plan=[]
 for n in old.namelist():
  if not n.startswith('ui/'):continue
  b=old.read(n);assert sha(b)==sha((core/n).read_bytes());plan.append(dict(path=n,sha256=sha(b)));put(z,'extension/'+n,b)
 if not plan: raise ValueError('Ratkin resource archive contains no UI files')
 add_scripts(z,'ratkin',plan,'鼠族资源已随安装包集成。本扩展可补回对应资源。游戏与 Mod 素材保留原作者权利，不适用客户端源码许可证。')

