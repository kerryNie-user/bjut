$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot\..\.."
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$file = (Get-Item "..\..\outputs\release\BJUT-$version-Windows-x64.exe").FullName
$hosts = "$env:windir\System32\drivers\etc\hosts"
$before = Get-Content $hosts -Raw
$env:GRADE_ARCHIVE_DISABLE_BACKGROUND = "1"
$dir = "$env:ProgramFiles\BJUT"
# The hosted image may have the default IIS site on port 80. Production never stops another server.
if ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted') {
    Get-NetTCPConnection -LocalPort 80 -State Listen -ErrorAction SilentlyContinue | Format-Table LocalAddress, OwningProcess
    $iis = Get-Service -Name W3SVC -ErrorAction SilentlyContinue
    if ($iis -and $iis.Status -eq 'Running') {
        Write-Output "Releasing port 80 on the disposable runner"
        Stop-Service -Name W3SVC -Force
        $iis.WaitForStatus("Stopped", [TimeSpan]::FromSeconds(30))
    }
}
function Invoke-BjutInstaller($path) {
    $proc = Start-Process -FilePath $path -ArgumentList "/VERYSILENT","/NORESTART","/SUPPRESSMSGBOXES","/LOG=$env:TEMP\bjut-setup.log" -PassThru
    if (-not $proc.WaitForExit(120000) -or $proc.ExitCode -ne 0) {
        Get-Content "$env:TEMP\bjut-setup.log" -Tail 40
        throw "Installer failed"
    }
}
function Test-BjutServer {
    $check = Start-Process -FilePath "$dir\bjut-server.exe" -ArgumentList "--verify-ui","dist" -WorkingDirectory $dir -Wait -PassThru
    if ($check.ExitCode -ne 0) { throw "Installed encrypted resources failed validation" }
    if ((Get-FileHash "$dir\dist\ui.bjut").Hash -ne (Get-FileHash "dist\ui.bjut").Hash) { throw "UI package mismatch" }
    if ((Get-FileHash "$dir\bjut-server.exe").Hash -ne (Get-FileHash "backend\target\release\bjut-server.exe").Hash) { throw "Server mismatch" }
    Write-Output "Installed encrypted UI and native server verified"
    for ($i = 0; $i -lt 40; $i++) {
        try {
            $status = Invoke-RestMethod "http://127.0.0.1:4319/api/updates" -TimeoutSec 2 -NoProxy
            if ($status.current -eq $version) { break }
        } catch { Start-Sleep -Seconds 1 }
    }
    if ($status.current -ne $version) {throw "Version mismatch"}
    if ((Get-Content $hosts -Raw) -notmatch '127\.0\.0\.1\s+bjut\.com') { throw "Domain missing" }
    $session = Invoke-RestMethod "http://127.0.0.1:4319/api/session" -NoProxy
    $addresses = [Net.Dns]::GetHostAddresses('bjut.com')
    if (!$addresses -or ($addresses | Where-Object { ![Net.IPAddress]::IsLoopback($_) })) { throw "Domain is not local" }
    Get-NetTCPConnection -LocalPort 80,4319 -State Listen -ErrorAction SilentlyContinue | Format-Table LocalAddress, LocalPort, OwningProcess
    $domain = Invoke-RestMethod "http://bjut.com/api/session" -NoProxy
    if (-not $session.csrfToken -or $session.csrfToken -ne $domain.csrfToken) { throw "Local domain routing failed" }
    if ((Invoke-WebRequest "http://bjut.com/settings" -NoProxy).Content -notmatch 'id="root"') { throw "React static assets missing" }
    if ((Get-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run').BJUT -notmatch 'bjut-server.exe') { throw "Login startup missing" }
    Write-Output "Windows native service, local domain, installed version $version and login startup OK"
}
Invoke-BjutInstaller $file
Test-BjutServer
Invoke-BjutInstaller $file
Test-BjutServer
Invoke-BjutInstaller "$dir\unins000.exe"
for ($i = 0; $i -lt 30 -and (Test-Path "$dir\bjut-server.exe"); $i++) { Start-Sleep -Seconds 1 }
if ((Get-Content $hosts -Raw).Trim() -ne $before.Trim()) {throw "Hosts cleanup failed"}
if (Test-Path "$dir\bjut-server.exe") {throw "Uninstall failed"}
Write-Output "Clean removal OK"
