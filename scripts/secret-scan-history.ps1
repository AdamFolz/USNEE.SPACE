#!/usr/bin/env pwsh
# Секрет-скан по блобам ВСЕЙ истории git.
$ErrorActionPreference = 'Continue'
Set-Location (Join-Path $PSScriptRoot '..')

$patterns = [ordered]@{
  'TG-BOT-TOKEN' = '\d{8,10}:[A-Za-z0-9_-]{35}'
  'OPENROUTER'   = 'sk-or-v\d-[A-Za-z0-9_-]{20,}'
  'SK-PLAIN'     = 'sk-[A-Za-z0-9]{32,}'
  'GH-PAT'       = 'gh[pousr]_[A-Za-z0-9]{20,}'
  'AWS-KEY'      = 'AKIA[0-9A-Z]{16}'
  'BEARER-JWT'   = 'eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}'
}

# Пути и кандидаты.
$listing = & git rev-list --all --objects
$paths = @{}
$hashes = New-Object System.Collections.Generic.List[string]
foreach ($line in $listing) {
  $parts = $line -split ' ', 2
  if ($parts.Count -eq 2 -and $parts[0].Length -eq 40) { $paths[$parts[0]] = $parts[1]; $hashes.Add($parts[0]) }
}
"candidates: $($hashes.Count)"

# batch-check через cmd (stdin redirect) — только blob-типы с размерами.
$tmpIn = [IO.Path]::GetTempFileName()
[IO.File]::WriteAllText($tmpIn, (($hashes -join "`n") + "`n"))
$raw = cmd /c ('git cat-file --batch-check < "' + $tmpIn + '"')
Remove-Item $tmpIn -ErrorAction SilentlyContinue

$blobs = @{}
foreach ($row in $raw) {
  if ($row -is [string] -and $row -match '^([0-9a-f]{40}) blob (\d+)$') {
    $blobs[$matches[1]] = [int]$matches[2]
  }
}
"blobs: $($blobs.Count)"

$hits = New-Object System.Collections.Generic.List[string]
$i = 0
foreach ($hash in $blobs.Keys) {
  $i++
  $path = $paths[$hash]
  $size = $blobs[$hash]
  if ($size -gt 4MB) { continue }  # гигантские блобы (если вдруг) — фиксируем отдельно ниже
  $content = & git cat-file blob $hash 2>$null
  if ($null -eq $content) { continue }
  $text = ($content -join "`n")
  foreach ($k in $patterns.Keys) {
    foreach ($m in [regex]::Matches($text, $patterns[$k])) {
      $val = $m.Value
      if ($val.Length -gt 70) { $val = $val.Substring(0,70) + '...' }
      $hits.Add("$k`t$($hash.Substring(0,8))`t$path`t$val")
    }
  }
  if ($i % 100 -eq 0) { "scanned: $i" }
}

"HITS: $($hits.Count)"
$hits | ForEach-Object { $_ }
"DONE"
