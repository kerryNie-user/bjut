$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot\..\.."
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$file = (Get-Item "..\..\outputs\release\BJUT-$version-Windows-x64.exe").FullName
$hosts = "$env:windir\System32\drivers\etc\hosts"
$before = Get-Content $hosts -Raw
$env:GRADE_ARCHIVE_DISABLE_BACKGROUND = "1"
$dir = "$env:ProgramFiles\BJUT"
function Invoke-BjutInstaller($path) {
    $proc = Start-Process -FilePath $path -ArgumentList "/VERYSILENT","/NORESTART","/SUPPRESSMSGBOXES","/LOG=$env:TEMP\bjut-setup.log" -PassThru
    if (-not $proc.WaitForExit(120000) -or $proc.ExitCode -ne 0) {
        Get-Content "$env:TEMP\bjut-setup.log" -Tail 40
        throw "Installer failed"
    }
}
function Test-BjutServer {
    for ($i = 0; $i -lt 40; $i++) {
        try {
            $status = Invoke-RestMethod "http://127.0.0.1:4319/api/updates" -TimeoutSec 2 -NoProxy
            if ($status.current -eq $version) { break }
        } catch { Start-Sleep -Seconds 1 }
    }
    if ($status.current -ne $version) {throw "Version mismatch"}
    if ((Get-Content $hosts -Raw) -notmatch '127\.0\.0\.1\s+bjut\.com') { throw "Domain missing" }
    $session = Invoke-RestMethod "http://127.0.0.1:4319/api/session" -NoProxy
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
if ((Get-Content $hosts -Raw).Trim() -ne $before.Trim()) {throw "Hosts cleanup failed"}
if (Test-Path "$dir\bjut-server.exe") {throw "Uninstall failed"}
Write-Output "Clean removal OK"
