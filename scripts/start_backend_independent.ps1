# Starts/opens Ccc Studio through the normal launcher, but creates the process
# with Windows WMI so it is not a child of the terminal, IDE, or agent job that
# invoked this helper. The backend then lives under WmiPrvSE.exe and is not
# cleaned up when the caller (e.g. DeepSeek Harness) exits or restarts.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$pythonw = Join-Path $root 'runtime\pythonw.exe'
$launcher = Join-Path $root 'launcher.pyw'
if (-not (Test-Path -LiteralPath $pythonw)) { throw "Embedded runtime not found: $pythonw" }
if (-not (Test-Path -LiteralPath $launcher)) { throw "Launcher not found: $launcher" }

$commandLine = '"' + $pythonw + '" "' + $launcher + '" studio'
$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = $commandLine
    CurrentDirectory = $root
}
if ($result.ReturnValue -ne 0) {
    throw "Win32_Process.Create failed with return value $($result.ReturnValue)"
}
Write-Output "Ccc Studio independent launcher started: PID $($result.ProcessId)"
Write-Output 'It is hosted by WmiPrvSE.exe and is independent of the calling terminal/agent process.'
