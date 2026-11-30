$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$exePath    = Join-Path $projectDir 'node_modules\electron\dist\electron.exe'
$iconPath   = Join-Path $projectDir 'assets\pokequad-app.ico'

$desktopDir = [Environment]::GetFolderPath('Desktop')
$shortcuts  = @(
  (Join-Path $desktopDir 'PokeQuad Deck.lnk'),
  (Join-Path $projectDir 'PokeQuad Deck.lnk')
)

$wsh = New-Object -ComObject WScript.Shell
foreach ($lnkPath in $shortcuts) {
  $sc = $wsh.CreateShortcut($lnkPath)
  $sc.TargetPath       = $exePath
  $sc.Arguments        = '.'
  $sc.WorkingDirectory = $projectDir
  $sc.IconLocation     = "$iconPath,0"
  $sc.Description      = 'PokeQuad Deck — 4 Contas PokeIdle Ultra-Leve'
  $sc.Save()
  Write-Host "Atalho criado: $lnkPath"
}

