/**
 * Build the Windows installer with Inno Setup.
 *
 * Layout installed to %LOCALAPPDATA%\Programs\GameTuner:
 *   apps/app, packages/{dsh-bundle,core,dsh-agent}, knowledge, scripts,
 *   node_modules/@game-tuner/core, runtime/icon.ico
 *
 * The installer reuses the Node runtime shipped with the user's DSH install;
 * DeepSeek Harness is required for the AI assistant (the panel still works
 * without it, with a warning).
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const buildRoot = path.join(process.env.TEMP ?? repoRoot, 'GameTunerSetupBuild');
const payload = path.join(buildRoot, 'payload');
const outDir = path.join(repoRoot, 'dist', 'installer');

const copy = (from, to, filter) =>
  fs.cp(from, to, {
    recursive: true,
    force: true,
    ...(filter ? { filter } : {}),
  });

async function writeWithBom(file, text) {
  await fs.writeFile(file, `\uFEFF${text}`, 'utf8');
}

function findInno() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Inno Setup 7', 'ISCC.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
    path.join(process.env['ProgramFiles(x86)'] ?? '', 'Inno Setup 6', 'ISCC.exe'),
    path.join(process.env.ProgramFiles ?? '', 'Inno Setup 6', 'ISCC.exe'),
  ];
  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null;
}

async function ensureBuilt() {
  for (const file of [
    path.join(repoRoot, 'packages', 'core', 'dist', 'index.js'),
    path.join(repoRoot, 'apps', 'app', 'dist', 'index.html'),
    path.join(repoRoot, 'apps', 'app', 'chat-agent.mjs'),
    path.join(repoRoot, 'packages', 'dsh-bundle', 'api.js'),
    path.join(repoRoot, 'runtime', 'icon.ico'),
  ]) {
    try {
      await fs.access(file);
    } catch {
      throw new Error(`缺少构建产物：${path.relative(repoRoot, file)}`);
    }
  }
}

const iscc = findInno();
if (!iscc) {
  throw new Error('未找到 Inno Setup 的 ISCC.exe（安装 Inno Setup 6/7 后重试）');
}

await ensureBuilt();
await fs.rm(buildRoot, { recursive: true, force: true });
await fs.mkdir(payload, { recursive: true });
await fs.mkdir(outDir, { recursive: true });

// --- payload -----------------------------------------------------------
await copy(
  path.join(repoRoot, 'apps', 'app'),
  path.join(payload, 'apps', 'app'),
  (src) => !src.split(path.sep).includes('node_modules'),
);
await fs.rm(path.join(payload, 'apps', 'app', 'src'), { recursive: true, force: true });
await fs.rm(path.join(payload, 'apps', 'app', 'index.html'), { force: true });
await fs.rm(path.join(payload, 'apps', 'app', 'vite.config.ts'), { force: true });
await fs.rm(path.join(payload, 'apps', 'app', 'sdk-client.mjs'), { force: true });

await copy(path.join(repoRoot, 'packages', 'core', 'dist'), path.join(payload, 'packages', 'core', 'dist'));
await copy(path.join(repoRoot, 'packages', 'core', 'package.json'), path.join(payload, 'packages', 'core', 'package.json'));
await fs.mkdir(path.join(payload, 'packages', 'dsh-bundle'), { recursive: true });
for (const file of ['index.js', 'api.js', 'web-port.js', 'package.json']) {
  await copy(
    path.join(repoRoot, 'packages', 'dsh-bundle', file),
    path.join(payload, 'packages', 'dsh-bundle', file),
  );
}

await copy(path.join(repoRoot, 'knowledge'), path.join(payload, 'knowledge'));
await copy(path.join(repoRoot, 'scripts', 'launch-app.mjs'), path.join(payload, 'scripts', 'launch-app.mjs'));
await fs.mkdir(path.join(payload, 'runtime'), { recursive: true });
await copy(path.join(repoRoot, 'runtime', 'icon.ico'), path.join(payload, 'runtime', 'icon.ico'));

// Bundle the Node runtime so the installed app needs nothing else.
const nodeSource = process.execPath;
if (!/node(\.exe)?$/i.test(path.basename(nodeSource))) {
  throw new Error(`构建进程不是 Node：${nodeSource}`);
}
await fs.copyFile(nodeSource, path.join(payload, 'runtime', 'node.exe'));
const nodeLicense = path.join(path.dirname(nodeSource), 'LICENSE');
if (existsSync(nodeLicense)) {
  await fs.copyFile(nodeLicense, path.join(payload, 'runtime', 'NODE-LICENSE.txt'));
}

const coreModule = path.join(payload, 'node_modules', '@game-tuner', 'core');
await fs.mkdir(coreModule, { recursive: true });
await copy(path.join(repoRoot, 'packages', 'core', 'dist'), path.join(coreModule, 'dist'));
await copy(path.join(repoRoot, 'packages', 'core', 'package.json'), path.join(coreModule, 'package.json'));

// --- post-install / pre-uninstall scripts ------------------------------
const postinstall = `param([string]$AppDir)
$ErrorActionPreference = 'Stop'
$node = Join-Path $AppDir 'runtime\\node.exe'
if (-not (Test-Path $node)) { throw '安装包缺少 Node 运行时。' }

$vbs = @"
Set fso = CreateObject("Scripting.FileSystemObject")
base = fso.GetParentFolderName(WScript.ScriptFullName)
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = base
q = Chr(34)
sh.Run q & base & "\\runtime\\node.exe" & q & " " & q & base & "\\scripts\\launch-app.mjs" & q, 0, False
"@
Set-Content -Path (Join-Path $AppDir 'launch.vbs') -Value $vbs -Encoding ASCII
Write-Host '初始化完成'
`;
const preuninstall = `param([string]$AppDir)
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like "*$AppDir*server.mjs*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*--app=http://127.0.0.1:47831*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
`;
await writeWithBom(path.join(payload, 'postinstall.ps1'), postinstall);
await writeWithBom(path.join(payload, 'preuninstall.ps1'), preuninstall);

// --- Inno Setup script --------------------------------------------------
const icon = path.join(repoRoot, 'runtime', 'icon.ico');
const language = path.join(path.dirname(iscc), 'Languages', 'ChineseSimplified.isl');
const languages = existsSync(language)
  ? `[Languages]\nName: "chs"; MessagesFile: "${language}"\n`
  : '';
const iss = `; Generated by scripts/build-installer.mjs
[Setup]
AppId={{8E1B7C2A-4F6D-4C1E-9A3B-2D5F7E8C1A42}
AppName=画质助手
AppVersion=0.2.0
AppVerName=画质助手 0.2.0
AppPublisher=Game Tuner
DefaultDirName={localappdata}\\Programs\\GameTuner
DefaultGroupName=画质助手
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=${outDir}
OutputBaseFilename=GameTuner-Setup
SetupIconFile=${icon}
UninstallDisplayIcon={app}\\runtime\\icon.ico
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=no
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

${languages}
[Files]
Source: "${payload}\\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{userdesktop}\\画质助手"; Filename: "{sys}\\wscript.exe"; Parameters: """{app}\\launch.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\\runtime\\icon.ico"; Comment: "画质助手"
Name: "{group}\\画质助手"; Filename: "{sys}\\wscript.exe"; Parameters: """{app}\\launch.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\\runtime\\icon.ico"
Name: "{group}\\卸载画质助手"; Filename: "{uninstallexe}"

[Run]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\\postinstall.ps1"" -AppDir ""{app}"""; Flags: runhidden waituntilterminated; StatusMsg: "正在初始化运行环境..."
Filename: "{sys}\\wscript.exe"; Parameters: """{app}\\launch.vbs"""; Description: "启动画质助手"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\\preuninstall.ps1"" -AppDir ""{app}"""; Flags: runhidden waituntilterminated

[UninstallDelete]
Type: filesandordirs; Name: "{app}\\runtime"
Type: files; Name: "{app}\\launch.vbs"

[Code]
procedure KillRunning;
var
  Code: Integer;
  ScriptPath: String;
  Script: String;
begin
  ScriptPath := ExpandConstant('{tmp}\\gt-kill.ps1');
  Script := 'Get-CimInstance Win32_Process -Filter "Name=''node.exe''" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like ''*GameTuner*server.mjs*'' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Get-CimInstance Win32_Process -Filter "Name=''msedge.exe''" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like ''*--app=http://127.0.0.1:47831*'' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }';
  SaveStringToFile(ScriptPath, Script, False);
  Exec('powershell.exe', '-NoProfile -ExecutionPolicy Bypass -File "' + ScriptPath + '"',
    '', SW_HIDE, ewWaitUntilTerminated, Code);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then KillRunning;
end;
`;
const issPath = path.join(buildRoot, 'gametuner.iss');
await writeWithBom(issPath, iss);

const compile = spawnSync(iscc, ['/Q', issPath], { stdio: 'inherit' });
if (compile.status !== 0) throw new Error(`ISCC 编译失败（${compile.status}）`);

const finalExe = path.join(outDir, 'GameTuner-Setup.exe');
const stat = await fs.stat(finalExe);
console.log(`installer: ${path.relative(repoRoot, finalExe)} (${(stat.size / 1024 / 1024).toFixed(2)} MB)`);
