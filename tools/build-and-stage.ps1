param(
    [string]$SourceRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$DeployRoot = "L:\DimensionAgent",
    [string]$BaselineRelease = "",
    [switch]$ActivatePointer
)

$ErrorActionPreference = "Stop"

$vsVars = "G:\VSBuildTools\VC\Auxiliary\Build\vcvars64.bat"
$cmake  = "G:\VSBuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe"
$ninja  = "G:\VSBuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja\ninja.exe"
$wv2    = Join-Path $SourceRoot "third_party\webview2\1.0.4314.35"
$build  = Join-Path $SourceRoot "build"

Write-Host "[1/4] Configuring and compiling Release targets..."
cmd /c "call `"$vsVars`" >nul && `"$cmake`" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_MAKE_PROGRAM=`"$ninja`" -DWEBVIEW2_SDK=`"$($wv2 -replace '\\','/')`" -S `"$($SourceRoot -replace '\\','/')`" -B `"$($build -replace '\\','/')`" && `"$cmake`" --build `"$build`" --target clean && `"$ninja`" -C `"$($build -replace '\\','/')`" DImensionagent-native DImensionagent browser_engine_test host_inspect_test http_test store_test chat_work_bridge_test proactive_reminders_test conversation_services_test brain_space_test file_ops_test hybrid_workspace_test studio_backend_test chat_realism_test chat_knowledge_test living_memory_test model_test runs_test network_proxy_test isolated_bot_pool_test desktop_test work_cli_broker_test cli_context_bus_test work_craft_evolution_test work_checkpoints_test task_handoff_test canvas_engine_test qq_bridge_test"
if ($LASTEXITCODE -ne 0) { throw "Release build failed" }

$deps = & $ninja -C $build -t deps "CMakeFiles/dimension_core.dir/src/conversation_services.cpp.obj"
if ($LASTEXITCODE -ne 0 -or -not ($deps -match 'dimension[/\\]runs\.hpp')) {
    throw "Ninja did not record runs.hpp for conversation_services.cpp"
}

Write-Host "[2/4] Running verification tests..."
$testDir = Join-Path $build "stage-verify-tests"
Remove-Item -LiteralPath $testDir -Recurse -Force -ErrorAction SilentlyContinue
& "$build\browser_engine_test.exe" "$testDir\browser-engine"
if ($LASTEXITCODE -ne 0) { throw "browser_engine_test failed" }
& "$build\host_inspect_test.exe" "$testDir\host-inspect"
if ($LASTEXITCODE -ne 0) { throw "host_inspect_test failed" }
& "$build\http_test.exe"
if ($LASTEXITCODE -ne 0) { throw "http_test failed" }
& "$build\store_test.exe" "$testDir\store"
if ($LASTEXITCODE -ne 0) { throw "store_test failed" }
& "$build\chat_work_bridge_test.exe" "$testDir\bridge"
if ($LASTEXITCODE -ne 0) { throw "chat_work_bridge_test failed" }
& "$build\proactive_reminders_test.exe" "$testDir\proactive"
if ($LASTEXITCODE -ne 0) { throw "proactive_reminders_test failed" }
& "$build\conversation_services_test.exe" "$testDir\conv"
if ($LASTEXITCODE -ne 0) { throw "conversation_services_test failed" }
& "$build\brain_space_test.exe" "$testDir\space"
if ($LASTEXITCODE -ne 0) { throw "brain_space_test failed" }
& "$build\file_ops_test.exe" "$testDir\file_ops"
if ($LASTEXITCODE -ne 0) { throw "file_ops_test failed" }
& "$build\hybrid_workspace_test.exe" "$testDir\hybrid_ws"
if ($LASTEXITCODE -ne 0) { throw "hybrid_workspace_test failed" }
& "$build\studio_backend_test.exe"
if ($LASTEXITCODE -ne 0) { throw "studio_backend_test failed" }
& "$build\chat_realism_test.exe"
if ($LASTEXITCODE -ne 0) { throw "chat_realism_test failed" }
& "$build\chat_knowledge_test.exe" "$testDir\chat_knowledge"
if ($LASTEXITCODE -ne 0) { throw "chat_knowledge_test failed" }
& "$build\living_memory_test.exe" "$testDir\living_memory"
if ($LASTEXITCODE -ne 0) { throw "living_memory_test failed" }
& "$build\model_test.exe"
if ($LASTEXITCODE -ne 0) { throw "model_test failed" }
& "$build\runs_test.exe" "$testDir\runs"
if ($LASTEXITCODE -ne 0) { throw "runs_test failed" }
& "$build\cli_context_bus_test.exe" "$testDir\cli-context-bus"
if ($LASTEXITCODE -ne 0) { throw "cli_context_bus_test failed" }
& "$build\network_proxy_test.exe"
if ($LASTEXITCODE -ne 0) { throw "network_proxy_test failed" }
& "$build\isolated_bot_pool_test.exe"
if ($LASTEXITCODE -ne 0) { throw "isolated_bot_pool_test failed" }
& "$build\work_cli_broker_test.exe" "$testDir\work_cli_broker"
if ($LASTEXITCODE -ne 0) { throw "work_cli_broker_test failed" }
& "$build\work_craft_evolution_test.exe" "$testDir\work_craft_evolution"
if ($LASTEXITCODE -ne 0) { throw "work_craft_evolution_test failed" }
& "$build\work_checkpoints_test.exe" "$testDir\work_checkpoints"
if ($LASTEXITCODE -ne 0) { throw "work_checkpoints_test failed" }
& "$build\task_handoff_test.exe" "$testDir\task_handoff"
if ($LASTEXITCODE -ne 0) { throw "task_handoff_test failed" }
& "$build\canvas_engine_test.exe" "$testDir\canvas_engine"
if ($LASTEXITCODE -ne 0) { throw "canvas_engine_test failed" }
& "$build\qq_bridge_test.exe" "$testDir\qq_bridge"
if ($LASTEXITCODE -ne 0) { throw "qq_bridge_test failed" }

$nativeExe = Join-Path $build "DImensionagent-native.exe"
$computerExe = Join-Path $build "DimensionAgent-computer.exe"
$hostExe   = Join-Path $build "DImensionagent.exe"
# 综合双原生二进制与 ui/ 资产哈希生成唯一不可变发布标识，避免仅修改桌面宿主或前端 UI 时与运行中的旧 Stage 目录撞名
$sha = [System.Security.Cryptography.SHA256]::Create()
$manifestLines = New-Object System.Collections.Generic.List[string]
$manifestLines.Add("native:" + (Get-FileHash -Algorithm SHA256 -LiteralPath $nativeExe).Hash.ToLower())
$manifestLines.Add("computer:" + (Get-FileHash -Algorithm SHA256 -LiteralPath $computerExe).Hash.ToLower())
$manifestLines.Add("host:"   + (Get-FileHash -Algorithm SHA256 -LiteralPath $hostExe).Hash.ToLower())
$uiSourceRoot = (Resolve-Path -LiteralPath (Join-Path $SourceRoot "ui")).Path
Get-ChildItem -LiteralPath $uiSourceRoot -File -Recurse | Sort-Object FullName | ForEach-Object {
    $relPath = $_.FullName.Substring($uiSourceRoot.Length).TrimStart('\', '/').Replace('\', '/')
    $manifestLines.Add("ui/" + $relPath + ":" + (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLower())
}
$manifestBytes = [System.Text.Encoding]::UTF8.GetBytes(($manifestLines -join "`n"))
$hash16 = ([System.BitConverter]::ToString($sha.ComputeHash($manifestBytes)) -replace '-', '').ToLower().Substring(0, 16)
$sha.Dispose()
$relName   = "0.7.28-$hash16-dimension-image"
$relDir    = Join-Path $DeployRoot "app/native-release\$relName"
if (Test-Path -LiteralPath $relDir) {
    # 不可变发版保护：严禁覆盖或删除任何既有 Stage 目录（可能正被客户端进程占用）
    $relName = "0.7.28-$hash16-$((Get-Date).ToString('yyyyMMddHHmmss'))-dimension-image"
    $relDir  = Join-Path $DeployRoot "app/native-release\$relName"
}
if (-not $BaselineRelease) {
    $ptrFile = Join-Path $DeployRoot "native-client.json"
    if (Test-Path -LiteralPath $ptrFile) {
        $ptrRaw = Get-Content -LiteralPath $ptrFile -Raw
        if ($ptrRaw -match 'app/native-release/([^/"\\]+)') {
            $BaselineRelease = $Matches[1]
        }
    }
    if (-not $BaselineRelease) {
        $BaselineRelease = (Get-ChildItem -LiteralPath (Join-Path $DeployRoot "app/native-release") -Directory | Sort-Object LastWriteTime -Descending | Select-Object -First 1).Name
    }
}
$baseDir   = Join-Path $DeployRoot "app/native-release\$BaselineRelease"

$e2eTest = Join-Path $SourceRoot "tests/native-work-browser-blueprint-e2e.mjs"
$e2eNode = Join-Path $baseDir "runtime\node\node.exe"
if (-not (Test-Path -LiteralPath $e2eNode)) { $e2eNode = "node" }
& $e2eNode $e2eTest --output (Join-Path $testDir "native-e2e") --exe $nativeExe --ui (Join-Path $SourceRoot "ui")
if ($LASTEXITCODE -ne 0) { throw "Native Work, WebView2 Browser, Blueprint and Side-Chat E2E check failed" }

Write-Host "[3/4] Staging immutable release payload: $relName ..."
if (Test-Path -LiteralPath $relDir) {
    throw "Refusing to overwrite existing immutable release directory: $relDir"
}
Copy-Item -LiteralPath $baseDir -Destination $relDir -Recurse -Force
Remove-Item -LiteralPath (Join-Path $relDir "native-data") -Recurse -Force -ErrorAction SilentlyContinue
Copy-Item -LiteralPath $nativeExe -Destination (Join-Path $relDir "native\DImensionagent-native.exe") -Force
Copy-Item -LiteralPath $computerExe -Destination (Join-Path $relDir "native\DimensionAgent-computer.exe") -Force
Copy-Item -LiteralPath $hostExe   -Destination (Join-Path $relDir "DImensionagent.exe") -Force

Remove-Item -LiteralPath (Join-Path $relDir "ui") -Recurse -Force
Copy-Item -LiteralPath (Join-Path $SourceRoot "ui") -Destination (Join-Path $relDir "ui") -Recurse -Force
$hashScript = Join-Path $SourceRoot "tools\hash-versions.js"
$stageNode  = Join-Path $relDir "runtime\node\node.exe"
if ((Test-Path -LiteralPath $hashScript) -and (Test-Path -LiteralPath $stageNode)) {
    & $stageNode $hashScript (Join-Path $relDir "ui")
    if ($LASTEXITCODE -ne 0) { throw "hash-versions failed" }
    & $stageNode $hashScript (Join-Path $relDir "ui") --check
    if ($LASTEXITCODE -ne 0) { throw "hash-versions verification failed" }
}
Copy-Item -LiteralPath (Join-Path $SourceRoot "runtime\plugin-host.mjs") -Destination (Join-Path $relDir "runtime\plugin-host.mjs") -Force
Copy-Item -LiteralPath (Join-Path $SourceRoot "runtime\plugin-host-guard.mjs") -Destination (Join-Path $relDir "runtime\plugin-host-guard.mjs") -Force
Copy-Item -LiteralPath (Join-Path $SourceRoot "runtime\local-dsh-discovery.mjs") -Destination (Join-Path $relDir "runtime\local-dsh-discovery.mjs") -Force
Copy-Item -LiteralPath (Join-Path $SourceRoot "runtime\cross-harness-mcp.mjs") -Destination (Join-Path $relDir "runtime\cross-harness-mcp.mjs") -Force
foreach ($file in @('hermes-work.mjs','hermes-project-checks.mjs','hermes-work-session.py')) {
    Copy-Item -LiteralPath (Join-Path $SourceRoot "runtime\$file") -Destination (Join-Path $relDir "runtime\$file") -Force
}
Copy-Item -LiteralPath (Join-Path $SourceRoot "runtime\qq-bridge-sandbox.mjs") -Destination (Join-Path $relDir "runtime\qq-bridge-sandbox.mjs") -Force
foreach ($linuxScript in @("dimension-userns.py", "dimension-sandbox-root.sh", "dimension-workspace-root.py", "dimension-proxy-shim.py")) {
    $srcLinux = Join-Path $SourceRoot "linux\$linuxScript"
    $dstLinux = Join-Path $relDir "linux\$linuxScript"
    if (Test-Path -LiteralPath $srcLinux) {
        $lfText = ([System.IO.File]::ReadAllText($srcLinux, [System.Text.UTF8Encoding]::new($false))) -replace "`r`n", "`n"
        [System.IO.File]::WriteAllText($dstLinux, $lfText, [System.Text.UTF8Encoding]::new($false))
    }
}

if ($ActivatePointer) {
    Write-Host "[4/4] Updating root native-client.json pointer to $relName ..."
    $pointerPath = Join-Path $DeployRoot "native-client.json"
    $pointerPrev = Join-Path $DeployRoot "native-client.prev.json"
    $pointerTmp  = Join-Path $DeployRoot "native-client.json.tmp"
    $cfg = [ordered]@{
        backend             = "app/native-release/$relName/native/DImensionagent-native.exe"
        ui                  = "app/native-release/$relName/ui"
        loader              = "app/native-release/$relName/runtime/webview2/WebView2Loader.dll"
        icon                = "app/native-release/$relName/ui/DimensionAgent.ico"
        node                = "app/native-release/$relName/runtime/node/node.exe"
        pluginHost          = "app/native-release/$relName/runtime/plugin-host.mjs"
        data                = "data"
        splash              = "app/native-release/$relName/ui/splash.png"
    }
    [System.IO.File]::WriteAllText($pointerTmp, ($cfg | ConvertTo-Json -Depth 4), [System.Text.UTF8Encoding]::new($false))
    if (Test-Path -LiteralPath $pointerPath) {
        [System.IO.File]::Replace($pointerTmp, $pointerPath, $pointerPrev, $true)
    } else {
        Move-Item -LiteralPath $pointerTmp -Destination $pointerPath -Force
    }

    $rootExe = Join-Path $DeployRoot "DImensionagent.exe"
    $stamp   = (Get-Date).ToString("yyyyMMddHHmmssfff")
    $oldExe  = Join-Path $DeployRoot "DImensionagent.running-$stamp.exe"
    Get-ChildItem -LiteralPath $DeployRoot -Filter "DImensionagent.running-*.exe" -ErrorAction SilentlyContinue | ForEach-Object {
        Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
    }
    try {
        if (Test-Path -LiteralPath $rootExe) {
            Move-Item -LiteralPath $rootExe -Destination $oldExe -Force -ErrorAction Stop
        }
        Copy-Item -LiteralPath $hostExe -Destination $rootExe -Force -ErrorAction Stop
        Remove-Item -LiteralPath $oldExe -Force -ErrorAction SilentlyContinue
    } catch {
        if (-not (Test-Path -LiteralPath $rootExe) -and (Test-Path -LiteralPath $oldExe)) {
            Move-Item -LiteralPath $oldExe -Destination $rootExe -Force -ErrorAction SilentlyContinue
        }
        Write-Host "NOTE: Root DImensionagent.exe could not be replaced ($($_.Exception.Message)); staged inside $relDir"
    }

    # Rollback, developer junctions and other publishers may still own older releases.
    # Only a cleanup with a verified inventory can retire those directories.
}

Write-Host "DONE: $relDir"
