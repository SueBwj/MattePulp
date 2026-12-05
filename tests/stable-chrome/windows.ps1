#Requires -Version 7.4
param([string]$Action, [string]$Target, [string]$Value)

$ErrorActionPreference = 'Stop'
if ($Action -eq 'version') {
    $info = (Get-Item -LiteralPath $Target).VersionInfo
    if ($info.ProductName -ne 'Google Chrome' -or $info.CompanyName -ne 'Google LLC') {
        throw 'Expected the normal Google Chrome installation.'
    }
    $info.ProductVersion
    return
}
if (-not [Environment]::UserInteractive) { throw 'An interactive desktop is required.' }
$browser = Get-Process -Id ([int]$Target)
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class NativeDialog {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect bounds);
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
}
'@
$keyboard = New-Object -ComObject WScript.Shell

function Get-BrowserForeground([bool]$Dialog) {
    $handle = [NativeDialog]::GetForegroundWindow()
    $owner = 0
    [void][NativeDialog]::GetWindowThreadProcessId($handle, [ref]$owner)
    if ($owner -ne $browser.Id) { return }
    $class = [Text.StringBuilder]::new(100)
    [void][NativeDialog]::GetClassName($handle, $class, $class.Capacity)
    if (($class.ToString() -eq '#32770') -eq $Dialog) { return $handle }
}

function Wait-BrowserForeground([bool]$Dialog) {
    $deadline = [Diagnostics.Stopwatch]::StartNew()
    do {
        $foreground = Get-BrowserForeground $Dialog
        if ($foreground) { return $foreground }
        if ($browser.HasExited) { throw 'Chrome exited before reaching the foreground.' }
        Start-Sleep -Milliseconds 100
    } while ($deadline.Elapsed.TotalSeconds -lt 8)
    throw "Did not observe the isolated Chrome foreground window (native folder dialog: $Dialog)."
}

function Send-Keys([bool]$Dialog, [string]$Keys) {
    if (-not (Get-BrowserForeground $Dialog)) { throw 'Isolated Chrome lost focus; no keys were sent.' }
    $keyboard.SendKeys($Keys)
}

function Encode-Keys([string]$Text) {
    [regex]::Replace($Text, '[+^%~()\[\]{}]', '{$0}')
}

switch ($Action) {
    'open' {
        if (-not $keyboard.AppActivate($browser.Id)) { throw 'Could not activate isolated Chrome.' }
        [void](Wait-BrowserForeground $false)
        Send-Keys $false '^l'
        Send-Keys $false 'chrome://extensions/{ENTER}'
    }
    'tab' { Send-Keys $false '{TAB}' }
    'space' { Send-Keys $false ' ' }
    { $_ -in 'capture', 'picker' } {
        $isDialog = $Action -eq 'picker'
        $handle = Wait-BrowserForeground $isDialog
        Add-Type -AssemblyName System.Drawing
        [void][NativeDialog]::SetProcessDPIAware()
        $bounds = [NativeDialog+Rect]::new()
        if (-not [NativeDialog]::GetWindowRect($handle, [ref]$bounds)) { throw 'Could not read dialog bounds.' }
        $image = [Drawing.Bitmap]::new(($bounds.Right - $bounds.Left), ($bounds.Bottom - $bounds.Top))
        $graphics = [Drawing.Graphics]::FromImage($image)
        try {
            $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $image.Size)
            if ((Get-BrowserForeground $isDialog) -ne $handle) { throw 'The test window lost focus during capture.' }
            $image.Save($Value, [Drawing.Imaging.ImageFormat]::Png)
        } finally {
            $graphics.Dispose()
            $image.Dispose()
        }
        if ($isDialog) { 'Observed the isolated Chrome native folder dialog (#32770).' }
    }
    'choose' {
        Send-Keys $true '%n'
        Send-Keys $true '^a'
        Send-Keys $true ((Encode-Keys $Value) + '{ENTER}')
        if (Get-BrowserForeground $true) {
            Send-Keys $true '%s'
        }
        [void](Wait-BrowserForeground $false)
    }
    'close' {
        if (-not $browser.HasExited -and (-not $browser.CloseMainWindow() -or -not $browser.WaitForExit(5000))) {
            $browser.Kill($true)
            $browser.WaitForExit()
        }
    }
    default { throw "Unknown action: $Action" }
}
