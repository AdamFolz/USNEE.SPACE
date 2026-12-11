param(
  [Parameter(Mandatory = $true)][string[]]$Names
)
$ErrorActionPreference = 'Continue'
$Names = $Names | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ }
$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$root = Split-Path -Parent $PSScriptRoot | Split-Path -Parent | Split-Path -Parent | Split-Path -Parent
$profileDir = Join-Path $env:TEMP 'usnee-tg-render-profile'
foreach ($name in $Names) {
  $png = Join-Path $PSScriptRoot "$name.png"
  if (Test-Path $png) { Remove-Item $png -Force }
  $url = "http://127.0.0.1:8791/docs/design/telegram/$name.html"
  & $edge --headless=new --disable-gpu --no-first-run --hide-scrollbars --allow-file-access-from-files `
    "--user-data-dir=$profileDir" --force-device-scale-factor=1 --window-size=1080,1350 `
    --virtual-time-budget=4000 "--screenshot=$png" $url | Out-Null
  if (Test-Path $png) { "{0}: {1} байт" -f $name, (Get-Item $png).Length } else { "${name}: НЕ снято" }
}
