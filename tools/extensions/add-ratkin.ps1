param([string]$InstallDir = "$env:LOCALAPPDATA\Programs\DimensionAgent")
$ErrorActionPreference = 'Stop'
$InstallDir = (Resolve-Path -LiteralPath $InstallDir).Path
$config = Get-Content -LiteralPath (Join-Path $InstallDir 'native-client.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($config.ui -notin @('app/native-release/public-0.7.36/ui','app/native-release/public-0.7.36-qq/ui')) { throw '请安装 DimensionAgent v0.7.36，再添加此资源包。' }
$ui = Join-Path $InstallDir $config.ui
$plan = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'files.json') -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($item in $plan) {
    if ($item.path -notmatch '^ui/(ratkin-assets/[\w./-]+|pet-sprites/[\w-]+\.png)$' -or $item.path.Contains('..')) { throw '资源路径异常。' }
    $src = Join-Path $PSScriptRoot $item.path
    if ((Get-FileHash -LiteralPath $src).Hash -ne $item.sha256) { throw "资源校验失败：$src" }
}
foreach ($item in $plan) {
    $dst = Join-Path $ui $item.path.Substring(3)
    if ((Test-Path -LiteralPath $dst) -and (Get-FileHash -LiteralPath $dst).Hash -eq $item.sha256) { continue }
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dst))
    [IO.File]::Copy((Join-Path $PSScriptRoot $item.path),$dst,$true)
}
Write-Host '鼠族资源已就绪。'
