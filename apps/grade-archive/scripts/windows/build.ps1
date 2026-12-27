$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot\..\.."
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
$sha = (Get-FileHash $file.FullName -Algorithm SHA256).Hash.ToLower()
Set-Content -Encoding ASCII -Path ($file.FullName + ".sha256") -Value ($sha + "  " + $file.Name)
