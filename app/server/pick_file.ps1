$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class TelaPickerForeground {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string lpClassName, string lpWindowName);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")]
    public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    public static bool Activate(IntPtr hWnd) {
        keybd_event(0x12, 0, 0, UIntPtr.Zero);
        keybd_event(0x12, 0, 2, UIntPtr.Zero);
        ShowWindow(hWnd, 5);
        SetWindowPos(hWnd, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
        return SetForegroundWindow(hWnd);
    }
}
'@

$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title = if ($env:TELA_PICK_TITLE) { $env:TELA_PICK_TITLE } else { 'Select a video' }
$dialog.Filter = if ($env:TELA_PICK_FILTER) { $env:TELA_PICK_FILTER } else { 'All files (*.*)|*.*' }
$dialog.FilterIndex = 1
$dialog.CheckFileExists = $true
$dialog.CheckPathExists = $true
$dialog.Multiselect = $false
$dialog.RestoreDirectory = $true
if ($env:TELA_PICK_DIR -and (Test-Path -LiteralPath $env:TELA_PICK_DIR -PathType Container)) {
    $dialog.InitialDirectory = $env:TELA_PICK_DIR
}
# The backend starts this helper without a console window. Give the common
# dialog a tiny top-most owner so Windows reliably brings it in front of the
# browser; otherwise the dialog can silently open behind the current window.
$owner = New-Object System.Windows.Forms.Form
$owner.Text = 'Tela native picker owner'
$owner.ShowInTaskbar = $false
$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
$owner.Location = New-Object System.Drawing.Point(-30000, -30000)
$owner.Size = New-Object System.Drawing.Size(1, 1)
$owner.Opacity = 0
$owner.TopMost = $true
$owner.Show()
[System.Windows.Forms.Application]::DoEvents()
# ShowDialog pumps the WinForms message loop, so after it has created the
# native window this timer brings that exact window above the browser and
# gives it activation. FindWindow is filtered by our own process id.
$script:pickerTimer = New-Object System.Windows.Forms.Timer
$script:pickerTimer.Interval = 120
$script:pickerTimerTicks = 0
$script:pickerTimer.Add_Tick({
    $script:pickerTimerTicks++
    $h = [TelaPickerForeground]::FindWindow('#32770', $dialog.Title)
    if ($h -ne [IntPtr]::Zero) {
        [uint32]$windowPid = 0
        [TelaPickerForeground]::GetWindowThreadProcessId($h, [ref]$windowPid) | Out-Null
        if ($windowPid -eq $PID) {
            [TelaPickerForeground]::Activate($h) | Out-Null
        }
    }
    if ($script:pickerTimerTicks -ge 4) {
        $script:pickerTimer.Stop()
    }
})
$script:pickerTimer.Start()
try {
    $result = $dialog.ShowDialog($owner)
} finally {
    $script:pickerTimer.Stop()
    $script:pickerTimer.Dispose()
    $owner.Close()
    $owner.Dispose()
}
if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::Out.Write($dialog.FileName)
    exit 0
}
exit 2
