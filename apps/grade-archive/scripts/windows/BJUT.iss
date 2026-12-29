#ifndef AppVersion
#error Pass /DAppVersion=x.y.z
#endif
[Setup]
AppId=cn.local.grade-archive
AppName=BJUT
AppVersion={#AppVersion}
AppPublisher=kerryNie-user
AppPublisherURL=https://github.com/kerryNie-user/bjut
DefaultDirName={autopf}\BJUT
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
DisableFinishedPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
PrivilegesRequired=admin
SetupIconFile=BJUT.ico
UninstallDisplayIcon={app}\BJUT.ico
OutputDir=..\..\..\..\outputs\release
OutputBaseFilename=BJUT-{#AppVersion}-Windows-x64
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no

[Files]
Source: "..\..\backend\target\release\bjut-server.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\dist\*"; DestDir: "{app}\dist"; Flags: ignoreversion recursesubdirs
Source: "..\..\dist\LICENSE.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "BJUT.ico"; DestDir: "{app}"; Flags: ignoreversion

[InstallDelete]
Type: filesandordirs; Name: "{app}\dist\assets"

[Icons]
Name: "{autoprograms}\BJUT"; Filename: "{app}\bjut-server.exe"; Parameters: "--open"; IconFilename: "{app}\BJUT.ico"; WorkingDir: "{app}"; AppUserModelID: "cn.local.grade-archive"

[Registry]
Root: HKLM; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "BJUT"; ValueData: """{app}\bjut-server.exe"" --serve"; Flags: uninsdeletevalue

[Run]
Filename: "{sys}\reg.exe"; Parameters: "DELETE HKCU\Software\Microsoft\Windows\CurrentVersion\Run /v GradeArchive /f"; Flags: runhidden waituntilterminated runasoriginaluser
Filename: "{sys}\reg.exe"; Parameters: "DELETE HKCU\Software\Microsoft\Windows\CurrentVersion\Run /v BJUTNetworkAutoLogin /f"; Flags: runhidden waituntilterminated runasoriginaluser
Filename: "{app}\bjut-server.exe"; Parameters: "--apply-domain"; Flags: runhidden waituntilterminated
Filename: "{app}\bjut-server.exe"; Parameters: "--open"; Flags: nowait runasoriginaluser; Check: OpenAfterInstall
Filename: "{app}\bjut-server.exe"; Parameters: "--serve"; Flags: nowait runasoriginaluser; Check: StartAfterUpdate

[UninstallRun]
Filename: "{app}\bjut-server.exe"; Parameters: "--remove-domain"; Flags: runhidden waituntilterminated; RunOnceId: "BJUT-domain"

[Code]
function OpenAfterInstall(): Boolean;
begin
  Result := not WizardSilent;
end;

function StartAfterUpdate(): Boolean;
begin
  Result := not OpenAfterInstall();
end;

procedure StopServer();
var
  ResultCode: Integer;
  Cmd: String;
begin
  Cmd := '-NoProfile -NonInteractive -Command "Get-Process -Name bjut-server -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq ''' + ExpandConstant('{app}\bjut-server.exe') + ''' } | Stop-Process -Force"';
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), Cmd, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopServer();
  Result := '';
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then StopServer();
end;
