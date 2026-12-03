param([string]$InstallDir = "$env:LOCALAPPDATA\Programs\DimensionAgent")
$ErrorActionPreference = 'Stop'
function Read-Sha256($path) {
    $stream = [IO.File]::OpenRead($path)
    $hash = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','') }
    finally { $hash.Dispose(); $stream.Dispose() }
}
$InstallDir = (Resolve-Path -LiteralPath $InstallDir).Path
$manifestFile = Join-Path $InstallDir 'native-client.json'
$config = Get-Content -LiteralPath $manifestFile -Raw -Encoding UTF8 | ConvertFrom-Json
$baseName = 'app/native-release/public-0.7.36'
$addonName = "$baseName-qq"
$plan = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'files.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($config.ui -notin @("$baseName/ui", "$addonName/ui")) { throw '此扩展适用于 DimensionAgent v0.7.36 官方安装包。' }
$running = Get-Process -Name 'DImensionagent','DImensionagent-native' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith("$InstallDir\",[StringComparison]::OrdinalIgnoreCase) }
if ($running) { throw '请先完全退出此安装目录的 DimensionAgent，再运行添加脚本。' }
function Assert-Hash($file, $expected) {
    if ((Read-Sha256 $file) -ne $expected) { throw "文件校验失败：$file" }
}
function Resolve-Entry($root, $relative) {
    $path = [IO.Path]::GetFullPath((Join-Path $root $relative))
    if (!$path.StartsWith("$root\",[StringComparison]::OrdinalIgnoreCase)) { throw '扩展路径异常。' }
    return $path
}
$releaseRoot = Join-Path $InstallDir 'app\native-release'
$core = Join-Path $InstallDir $baseName
$addon = Join-Path $InstallDir $addonName
$payload = Join-Path $PSScriptRoot 'payload'
foreach ($item in $plan) {
    Assert-Hash (Resolve-Entry $payload $item.path) $item.sha256
    if ($item.base) { Assert-Hash (Resolve-Entry $core $item.path) $item.base }
}
$tempId = [Guid]::NewGuid().ToString('N')
$temp = Join-Path $releaseRoot "adding-$tempId"
$configTemp = Join-Path $InstallDir "native-client-$tempId.tmp"
try {
    if (!(Test-Path -LiteralPath $addon)) {
        [void][IO.Directory]::CreateDirectory($temp)
        $changes = @{}
        foreach ($item in $plan) { $changes[$item.path.Replace('/','\')] = $true }
        foreach ($file in Get-ChildItem -LiteralPath $core -File -Recurse) {
            $relative = $file.FullName.Substring($core.Length+1)
            if ($changes.ContainsKey($relative)) { continue }
            $dst = Resolve-Entry $temp $relative
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dst))
            try { [void](New-Item -ItemType HardLink -Path $dst -Target $file.FullName -ErrorAction Stop) }
            catch { [IO.File]::Copy($file.FullName,$dst) }
        }
        foreach ($item in $plan) {
            $dst = Resolve-Entry $temp $item.path
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dst))
            [IO.File]::Copy((Resolve-Entry $payload $item.path),$dst)
            Assert-Hash $dst $item.sha256
        }
        [IO.Directory]::Move($temp,$addon)
    }
    foreach ($item in $plan) { Assert-Hash (Resolve-Entry $addon $item.path) $item.sha256 }
    if ($config.ui -ne "$addonName/ui") {
        foreach ($prop in $config.PSObject.Properties) {
            if ($prop.Value -is [string] -and $prop.Value.StartsWith("$baseName/")) {
                $prop.Value = $addonName + $prop.Value.Substring($baseName.Length)
            }
        }
        [IO.File]::WriteAllText($configTemp,($config | ConvertTo-Json -Depth 12))
        [IO.File]::Replace($configTemp,$manifestFile,(Join-Path $InstallDir "before-$tempId.tmp"))
        [IO.File]::Delete((Join-Path $InstallDir "before-$tempId.tmp"))
    }
    Write-Host 'QQ 扩展已添加。重新启动 DimensionAgent 后，可在扩展中枢打开 QQ / TIM 通道。'
} finally {
    if ([IO.Directory]::Exists($temp)) { [IO.Directory]::Delete($temp,$true) }
    if ([IO.File]::Exists($configTemp)) { [IO.File]::Delete($configTemp) }
}
