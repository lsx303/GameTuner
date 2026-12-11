param(
  [Parameter(Mandatory = $true)][string]$RepoRoot,
  [Parameter(Mandatory = $true)][string]$NodeExe,
  [string]$Name = '画质助手'
)

$ErrorActionPreference = 'Stop'
$icon = Join-Path $RepoRoot 'runtime\icon.ico'
if (-not (Test-Path $icon)) { throw "缺少图标：$icon（先运行 scripts/make-icon.py）" }

$desktop = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktop "$Name.lnk"

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $NodeExe
$shortcut.Arguments = '"' + (Join-Path $RepoRoot 'scripts\launch-app.mjs') + '"'
$shortcut.WorkingDirectory = $RepoRoot
$shortcut.IconLocation = "$icon,0"
$shortcut.Description = 'Game Tuner 画质助手'
$shortcut.Save()

Write-Output "shortcut: $shortcutPath"
