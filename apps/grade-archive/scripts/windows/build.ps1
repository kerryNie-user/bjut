$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot\..\.."
& node "..\..\tools\check-payload.mjs" ".\backend\target\release\bjut-server.exe"
if ($LASTEXITCODE -ne 0) { throw "Native server content check failed" }
$verify = Start-Process -FilePath ".\backend\target\release\bjut-server.exe" -ArgumentList "--verify-ui", "dist" -WorkingDirectory (Get-Location).Path -Wait -PassThru
if ($verify.ExitCode -ne 0) { throw "Protected UI verification failed" }
$compiler = Get-Command ISCC.exe -ErrorAction SilentlyContinue
if ($compiler) {
    $iscc = $compiler.Source
} else {
    $iscc = Join-Path ([Environment]::GetFolderPath("ProgramFilesX86")) 'Inno Setup 6\ISCC.exe'
}
if (-not (Test-Path $iscc)) { throw "Install Inno Setup 6 first" }
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
& $iscc "/DAppVersion=$version" "$PSScriptRoot\BJUT.iss"
if ($LASTEXITCODE -ne 0) { throw "Failed to package Windows installer" }
$file = Get-Item "..\..\outputs\release\BJUT-$version-Windows-x64.exe"
$hasher = [Security.Cryptography.SHA256]::Create()
try {
    $sha = [BitConverter]::ToString($hasher.ComputeHash([IO.File]::ReadAllBytes($file.FullName))).Replace("-", "").ToLowerInvariant()
    [IO.File]::WriteAllText($file.FullName + ".sha256", $sha + "  " + $file.Name + [Environment]::NewLine)
} finally {
    $hasher.Dispose()
}
