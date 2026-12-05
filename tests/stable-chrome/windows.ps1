#Requires -Version 5.1
param([string]$Action, [string]$Target, [string]$Value, [string]$Capture)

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
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr window, int id);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect bounds);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr size, string text);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr size, StringBuilder text);
    private delegate bool ChildWindow(IntPtr window, IntPtr state);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr window, ChildWindow read, IntPtr state);
    public static IntPtr FolderEdit(IntPtr dialog, int buttonTop) {
        IntPtr found = IntPtr.Zero;
        int bottom = int.MinValue;
        EnumChildWindows(dialog, (window, state) => {
            var name = new StringBuilder(100);
            GetClassName(window, name, name.Capacity);
            Rect bounds;
            if (name.ToString() == "Edit" && IsWindowVisible(window) && IsWindowEnabled(window) &&
                GetWindowRect(window, out bounds) && bounds.Bottom <= buttonTop && bounds.Bottom > bottom) {
                bottom = bounds.Bottom;
                found = window;
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Rect bounds, int size);
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
}
'@
$keyboard = New-Object -ComObject WScript.Shell

function Get-BrowserForeground([bool]$Dialog) {
    $handle = [NativeDialog]::GetForegroundWindow()
    $class = [Text.StringBuilder]::new(100)
    [void][NativeDialog]::GetClassName($handle, $class, $class.Capacity)
    if (($class.ToString() -eq '#32770') -ne $Dialog) { return }
    if ($Dialog) {
        $title = [Text.StringBuilder]::new(100)
        [void][NativeDialog]::GetWindowText($handle, $title, $title.Capacity)
        if ($title.ToString().TrimEnd('.') -ne 'Select the extension directory') { return }
    }
    for ($window = $handle; $window -ne [IntPtr]::Zero; $window = [NativeDialog]::GetWindow($window, 4)) {
        $owner = 0
        [void][NativeDialog]::GetWindowThreadProcessId($window, [ref]$owner)
        if ($owner -eq $browser.Id) { return $handle }
        # Chrome can create the picker in a utility process but passes its browser window as owner.
        if (-not $Dialog) { return }
    }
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

function Press-Key([bool]$Dialog, [byte]$Key, [byte]$Modifier = 0) {
    if (-not (Get-BrowserForeground $Dialog)) { throw 'Isolated Chrome lost focus; no keys were sent.' }
    if ($Modifier) { [NativeDialog]::keybd_event($Modifier, 0, 0, [UIntPtr]::Zero) }
    [NativeDialog]::keybd_event($Key, 0, 0, [UIntPtr]::Zero)
    [NativeDialog]::keybd_event($Key, 0, 2, [UIntPtr]::Zero)
    if ($Modifier) { [NativeDialog]::keybd_event($Modifier, 0, 2, [UIntPtr]::Zero) }
}

function Save-Picker([string]$Path) {
    $handle = Wait-BrowserForeground $true
    Add-Type -AssemblyName System.Drawing
    [void][NativeDialog]::SetProcessDPIAware()
    $bounds = [NativeDialog+Rect]::new()
    # The extended frame omits invisible borders that would expose other windows.
    if ([NativeDialog]::DwmGetWindowAttribute($handle, 9, [ref]$bounds, 16) -ne 0) {
        throw 'Could not read visible picker bounds.'
    }
    $image = [Drawing.Bitmap]::new(($bounds.Right - $bounds.Left), ($bounds.Bottom - $bounds.Top))
    $graphics = [Drawing.Graphics]::FromImage($image)
    try {
        $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $image.Size)
        if ((Get-BrowserForeground $true) -ne $handle) { throw 'The picker lost focus during capture.' }
        $image.Save($Path, [Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $graphics.Dispose()
        $image.Dispose()
    }
}

$enter = 0x0D
switch ($Action) {
    'open' {
        if (-not $keyboard.AppActivate($browser.Id)) { throw 'Could not activate isolated Chrome.' }
        $handle = Wait-BrowserForeground $false
        Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
        $window = [Windows.Automation.AutomationElement]::FromHandle($handle)
        $address = $window.FindFirst([Windows.Automation.TreeScope]::Descendants,
            [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'Address and search bar'))
        if (-not $address) { throw 'Could not locate the native Chrome address bar.' }
        $address.SetFocus()
        $edit = $address.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
        $edit.SetValue('chrome://extensions/')
        if ($edit.Current.Value -ne 'chrome://extensions/') { throw 'The native address bar did not accept the extensions URL.' }
        Press-Key $false $enter
    }
    'tab' { Press-Key $false 0x09 }
    'space' { Press-Key $false 0x20 }
    'picker' {
        Save-Picker $Value
        'Observed the isolated Chrome native folder dialog (#32770).'
    }
    'choose' {
        $handle = Wait-BrowserForeground $true
        [void][NativeDialog]::SetProcessDPIAware()
        $select = [NativeDialog]::GetDlgItem($handle, 1)
        $label = [Text.StringBuilder]::new(100)
        [void][NativeDialog]::GetWindowText($select, $label, $label.Capacity)
        $bounds = [NativeDialog+Rect]::new()
        if ($label.ToString().Replace('&', '') -ne 'Select Folder' -or
            -not [NativeDialog]::GetWindowRect($select, [ref]$bounds)) {
            throw 'Could not locate the native Select Folder button.'
        }
        # The common dialog puts the Folder field nearest to the confirm button; Search is above the file list.
        $field = [NativeDialog]::FolderEdit($handle, $bounds.Top)
        if ($field -eq [IntPtr]::Zero) { throw 'Could not locate the native Folder field.' }
        [void][NativeDialog]::SendMessage($field, 0x000C, [IntPtr]::Zero, $Value)
        $text = [Text.StringBuilder]::new($Value.Length + 1)
        [void][NativeDialog]::SendMessage($field, 0x000D, [IntPtr]$text.Capacity, $text)
        if ($text.ToString() -ne $Value) { throw 'The native Folder field did not accept the path.' }
        Save-Picker $Capture
        if ((Get-BrowserForeground $true) -ne $handle -or -not [NativeDialog]::IsWindowEnabled($select)) {
            throw 'The picker lost focus or Select Folder is disabled.'
        }
        if (-not [NativeDialog]::SetCursorPos([int](($bounds.Left + $bounds.Right) / 2), [int](($bounds.Top + $bounds.Bottom) / 2))) {
            throw 'Could not move to Select Folder.'
        }
        [NativeDialog]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
        [NativeDialog]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
        [void](Wait-BrowserForeground $false)
    }
    'close' {
        if (-not $browser.HasExited -and (-not $browser.CloseMainWindow() -or -not $browser.WaitForExit(5000))) {
            & taskkill.exe /PID $browser.Id /T /F | Out-Null
            if (-not $browser.WaitForExit(5000)) { throw 'Isolated Chrome did not exit.' }
        }
    }
    default { throw "Unknown action: $Action" }
}
