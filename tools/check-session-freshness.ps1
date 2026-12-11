<#
check-session-freshness.ps1
Проверяет сессии OpenCode по текущему каталогу: если сессия старше 7 дней,
печатает предупреждение и список файлов, изменённых позже сессии.
Read-only. Ничего не правит.

Запуск:  powershell -File tools\check-session-freshness.ps1 [-Directory <путь>] [-Days 7]
Код выхода: 0 — чисто, 1 — есть устаревшие сессии.
#>
[CmdletBinding()]
param(
    [string]$Directory = (Get-Location).Path,
    [int]$Days = 7
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function Find-Sqlite {
    $cmd = Get-Command sqlite3.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $p = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages\Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe\platform-tools\sqlite3.exe'
    if (Test-Path $p) { return $p }
    throw 'sqlite3.exe не найден (winget install Google.PlatformTools).'
}

function Find-Db {
    foreach ($p in @(
        (Join-Path $env:USERPROFILE '.local\share\opencode\opencode.db'),
        (Join-Path $env:LOCALAPPDATA 'opencode\opencode.db')
    )) { if (Test-Path $p) { return $p } }
    throw 'opencode.db не найден.'
}

$dir = $Directory.Replace('\', '/').TrimEnd('/').ToLowerInvariant()
$db = Find-Db
$sqlite = Find-Sqlite

$sql = @"
select v.id, hex(coalesce(v.title,'')), v.time_updated,
       coalesce((select max(time_created) from session_message m where m.session_id=v.id), v.time_updated)
from session_v2 v
where lower(replace(v.directory,'\','/')) like '$dir%'
union all
select s.id, hex(coalesce(s.title,'')), s.time_updated,
       coalesce((select max(time_created) from message m where m.session_id=s.id), s.time_updated)
from session s
where lower(replace(s.directory,'\','/')) like '$dir%'
  and not exists (select 1 from session_v2 v2 where v2.id = s.id);
"@

$rows = & $sqlite -readonly -separator "`t" $db $sql 2>$null
if ($LASTEXITCODE -ne 0) { throw "sqlite3 вернул $LASTEXITCODE" }

$cutoff = [DateTimeOffset]::UtcNow.AddDays(-$Days).ToUnixTimeMilliseconds()
$stale = @()
foreach ($line in $rows) {
    if (-not $line) { continue }
    $f = $line -split "`t"
    $last = [long]$f[3]
    if ($last -ge $cutoff) { continue }
    $title = ''
    if ($f[1]) {
        $bytes = [byte[]]::new($f[1].Length / 2)
        for ($i = 0; $i -lt $bytes.Length; $i++) { $bytes[$i] = [Convert]::ToByte($f[1].Substring($i * 2, 2), 16) }
        $title = [Text.Encoding]::UTF8.GetString($bytes)
    }
    $stale += [pscustomobject]@{ Id = $f[0]; Title = $title; Last = [DateTimeOffset]::FromUnixTimeMilliseconds($last).LocalDateTime }
}

if (-not $stale) { Write-Host "Свежо: сессий старше $Days дн. по $Directory нет."; exit 0 }

$skip = '\\(\.git|node_modules|dist|build|\.next|\.cache|\.venv|__pycache__)\\'
$isGit = Test-Path (Join-Path $Directory '.git')

Write-Warning "По $Directory есть сессии старше $Days дн. Продолжение в них даст агенту устаревший контекст."
foreach ($s in $stale | Sort-Object Last -Descending) {
    Write-Host ''
    Write-Host ("СЕССИЯ {0}  {1:yyyy-MM-dd HH:mm}  {2}" -f $s.Id, $s.Last, $s.Title) -ForegroundColor Yellow
    $files = @(Get-ChildItem $Directory -Recurse -File -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTime -gt $s.Last -and $_.FullName -notmatch $skip } |
        Sort-Object LastWriteTime -Descending | Select-Object -First 10)
    if (-not $files) { Write-Host '  файлов новее нет'; continue }
    foreach ($file in $files) {
        Write-Host ("  новее: {0:yyyy-MM-dd HH:mm}  {1}" -f $file.LastWriteTime, $file.FullName.Substring($Directory.Length).TrimStart('\'))
    }
}

if ($isGit) {
    Write-Host ''
    $head = & git -C $Directory log -1 --format='%h %ad %s' --date=short 2>$null
    if ($head) { Write-Host "Последний коммит: $head" }
}

Write-Host ''
Write-Host 'Если в проекте уже другие правки — начинай новую сессию и вводи агента через .agents/HANDOFF.md.'
exit 1
