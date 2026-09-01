[CmdletBinding()]
param(
  [string]$Domain = "bjut.com",
  [switch]$Remove
)

$Domain = $Domain.Trim().ToLowerInvariant()
if ($Domain.Length -gt 253 -or $Domain -notmatch '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$') {
  throw "本地域名无效"
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  $arguments = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$PSCommandPath`"", "-Domain", "`"$Domain`"")
  if ($Remove) { $arguments += "-Remove" }
  $elevated = Start-Process -FilePath "powershell.exe" -Verb RunAs -ArgumentList $arguments -Wait -PassThru
  if ($elevated.ExitCode -ne 0) { throw "管理员 hosts 更新失败，退出码：$($elevated.ExitCode)" }
  exit
}

$hostsPath = Join-Path $env:SystemRoot "System32\drivers\etc\hosts"
$begin = "# BEGIN BJUT APP"
$end = "# END BJUT APP"
$legacyBegin = "# GradeArchive bjut.com begin"
$legacyEnd = "# GradeArchive bjut.com end"
$block = @($begin, "127.0.0.1 $Domain www.$Domain", $end)
$existing = Get-Content -LiteralPath $hostsPath
$kept = New-Object System.Collections.Generic.List[string]
$inside = $false
foreach ($line in $existing) {
  if ($line -eq $begin -or $line -eq $legacyBegin) { $inside = $true; continue }
  if ($line -eq $end -or $line -eq $legacyEnd) { $inside = $false; continue }
  if (-not $inside) { $kept.Add($line) }
}
if (-not $Remove) {
  if ($kept.Count -gt 0 -and $kept[$kept.Count - 1] -ne "") { $kept.Add("") }
  foreach ($line in $block) { $kept.Add($line) }
}
[System.IO.File]::WriteAllLines($hostsPath, $kept, [System.Text.UTF8Encoding]::new($false))
Clear-DnsClientCache
