# DimensionAgent 全栈自动化回归门禁脚本（Stage 3 Engineering Gate）
# 用法：powershell -ExecutionPolicy Bypass -File tools\verify-regression-gate.ps1 [-RunCppTests]
param(
    [string]$SourceRoot = "L:\DimensionAgent-src",
    [string]$DeployRoot = "L:\DimensionAgent",
    [switch]$RunCppTests
)

$ErrorActionPreference = "Stop"

# 1. 定位嵌入式 Node 运行时
$ptrFile = Join-Path $DeployRoot "native-client.json"
$nodeExe = ""
if (Test-Path -LiteralPath $ptrFile) {
    $ptr = Get-Content -LiteralPath $ptrFile -Raw | ConvertFrom-Json
    if ($ptr.node) {
        $cand = Join-Path $DeployRoot $ptr.node
        if (Test-Path -LiteralPath $cand) { $nodeExe = $cand }
    }
}
if (-not $nodeExe) {
    $latestRel = Get-ChildItem -LiteralPath (Join-Path $DeployRoot "app/native-release") -Directory | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($latestRel) { $nodeExe = Join-Path $latestRel.FullName "runtime\node\node.exe" }
}
if (-not (Test-Path -LiteralPath $nodeExe)) { throw "未找到嵌入式 node.exe: $nodeExe" }

Write-Host "[1/5] 校验全部前端 JS 与运行时 MJS 语法..."
$uiDir = Join-Path $SourceRoot "ui"
$jsTargets = @(Get-ChildItem "$uiDir\*.js") + @(Get-ChildItem "$SourceRoot\runtime\*.mjs") + @(Get-Item "$SourceRoot\tools\hash-versions.js")
foreach ($f in $jsTargets) {
    & $nodeExe --check $f.FullName
    if ($LASTEXITCODE -ne 0) { throw "语法检查未通过: $($f.FullName)" }
}
Write-Host "  -> 通过 ($($jsTargets.Count) 个模块)"

Write-Host "[2/5] 校验严格 CSP 合规性（禁止 HTML 内联事件属性与冲突标记）..."
$inlineHits = Select-String -Path "$uiDir\*.js","$uiDir\*.html" -Pattern '<[^>]*\bon(click|error|load|change|input|submit|keydown|keyup|mousedown|mouseup)\s*='
if ($inlineHits) {
    $inlineHits | ForEach-Object { Write-Error "$($_.Filename):$($_.LineNumber): $($_.Line.Trim())" }
    throw "检测到违反严格 CSP 的内联事件属性"
}
$conflictHits = Select-String -Path "$uiDir\*.js","$uiDir\*.css","$uiDir\*.html","$SourceRoot\runtime\*.mjs" -Pattern '^<<<<<<< |^=======$|^>>>>>>> '
if ($conflictHits) { throw "检测到未解决的合并冲突标记" }
Write-Host "  -> 通过（零内联事件、零冲突标记）"

Write-Host "[3/5] 校验静态资源 ?v= 哈希与 importmap SHA-256 CSP 指纹..."
& $nodeExe (Join-Path $SourceRoot "tools\hash-versions.js") $uiDir --check
if ($LASTEXITCODE -ne 0) { throw "静态资源哈希或 CSP 指纹失配，请先运行 hash-versions.js" }

Write-Host "[4/5] 校验 Linux 沙盒脚本 LF 换行符..."
foreach ($lf in @("dimension-userns.py", "dimension-sandbox-root.sh", "dimension-workspace-root.py")) {
    $lp = Join-Path $SourceRoot "linux\$lf"
    $bytes = [System.IO.File]::ReadAllBytes($lp)
    if ($bytes -contains 13) { throw "Linux 脚本包含 CRLF 回车符: $lp" }
}
Write-Host "  -> 通过（全部 Linux 脚本均为纯 LF）"

Write-Host "[5/5] 校验原生二进制静态 CRT（零外部 VC++ 运行库依赖）..."
$vsVars = "G:\VSBuildTools\VC\Auxiliary\Build\vcvars64.bat"
$buildDir = Join-Path $SourceRoot "build"
if ((Test-Path -LiteralPath $vsVars) -and (Test-Path -LiteralPath "$buildDir\DImensionagent-native.exe")) {
    $deps = cmd /c "call `"$vsVars`" >nul && dumpbin /dependents `"$buildDir\DImensionagent-native.exe`" `"$buildDir\DImensionagent.exe`""
    if ($deps -match 'MSVCP140|VCRUNTIME140|api-ms-win-crt') {
        throw "检测到动态 VC++ CRT DLL 依赖，违反 /MT 静态链接门禁"
    }
    Write-Host "  -> 通过（零 MSVCP140 / VCRUNTIME140 依赖）"
}

if ($RunCppTests) {
    Write-Host "[Extra] 运行 C++ 核心回归测试..."
    foreach ($t in @("http_test", "preview_test", "workspaces_test", "store_test", "runs_test", "work_cli_broker_test")) {
        $exe = Join-Path $buildDir "$t.exe"
        if (-not (Test-Path -LiteralPath $exe)) { continue }
        if ($t -eq "http_test") {
            & $exe
        } else {
            $tdir = Join-Path $buildDir "test-data\$($t -replace '_test$','')"
            Remove-Item -LiteralPath $tdir -Recurse -Force -ErrorAction SilentlyContinue
            & $exe $tdir
        }
        if ($LASTEXITCODE -ne 0) { throw "C++ 回归单测失败: $t" }
    }
    Write-Host "  -> C++ 核心回归测试全部通过"
}

& $nodeExe --test (Join-Path $SourceRoot "tests/ui-recovery.test.mjs")
if ($LASTEXITCODE -ne 0) { throw "UI recovery regression tests failed" }
Write-Host "ALL_REGRESSION_GATES_PASSED"
