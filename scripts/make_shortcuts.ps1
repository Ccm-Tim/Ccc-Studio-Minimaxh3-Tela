# Recreate the two Ccc Studio shortcuts in the project root and on the Desktop.
# Shortcuts call runtime\pythonw.exe + launcher.pyw directly, so they do not
# depend on the legacy .bat / .vbs files under 旧启动器（备用）.
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Pyw = Join-Path $Root 'runtime\pythonw.exe'
$Launcher = Join-Path $Root 'launcher.pyw'
$IconWebui = Join-Path $Root 'assets\icons\ccai-logo-blue-A.ico'
$IconStudio = Join-Path $Root 'assets\icons\ccai-logo-orange.ico'

if (-not (Test-Path -LiteralPath $Pyw)) { throw "runtime\pythonw.exe not found: $Pyw" }
if (-not (Test-Path -LiteralPath $Launcher)) { throw "launcher.pyw not found: $Launcher" }
if (-not (Test-Path -LiteralPath $IconStudio)) { throw "icon not found: $IconStudio" }

$ws = New-Object -ComObject WScript.Shell
$Desktop = [Environment]::GetFolderPath('Desktop')
$Specs = @(
    @{ Name = 'Ccc Studio.lnk'; Icon = $IconStudio; Arg = 'studio'; Description = 'Ccc Studio — 项目视频工作台' },
    @{ Name = '旧WebUI.lnk'; Icon = $IconWebui; Arg = 'webui'; Description = '旧WebUI（部分功能仍待完善）' }
)
foreach ($spec in $Specs) {
    foreach ($dir in @($Root, $Desktop)) {
        $path = Join-Path $dir $spec.Name
        $shortcut = $ws.CreateShortcut($path)
        $shortcut.TargetPath = $Pyw
        $shortcut.Arguments = '"' + $Launcher + '" ' + $spec.Arg
        $shortcut.WorkingDirectory = $Root
        $shortcut.IconLocation = $spec.Icon + ',0'
        $shortcut.Description = $spec.Description
        $shortcut.WindowStyle = 1
        $shortcut.Save()
        Write-Output ("created " + $path)
    }
}
