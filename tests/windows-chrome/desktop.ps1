#Requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ChromePath,
    [Parameter(Mandatory)][string]$Evidence
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;

public static class ChromeWindow {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr window);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(
        IntPtr window, int attribute, out Rect bounds, int size);
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
}
'@

function Wait-For($Read, [string]$Expected) {
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
        $value = & $Read
        if ($value) { return $value }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Did not observe $Expected."
}

function Read-Chrome($Browser, [string]$State, [string]$Dpr) {
    $pattern = 'MattePulp Windows Chrome lab \| ' + $State + ' \| DPR ' +
        [regex]::Escape($Dpr) + ' \| width (\d+)'
    Wait-For {
        $Browser.Refresh()
        if ($Browser.HasExited) { throw 'Chrome exited before the desktop observation.' }
        $handle = $Browser.MainWindowHandle
        if ($handle -ne [IntPtr]::Zero -and [ChromeWindow]::IsZoomed($handle) -and
            [ChromeWindow]::GetForegroundWindow() -eq $handle -and $Browser.MainWindowTitle -match $pattern) {
            [pscustomobject]@{ Window = $handle; Width = [int]$Matches[1] }
        }
    } "a maximized foreground Chrome window reporting '$State', DPR $Dpr (last title: $($Browser.MainWindowTitle))"
}

function Send-ChromeKeys($Window, [string]$Keys) {
    if ([ChromeWindow]::GetForegroundWindow() -ne $Window) { throw 'Chrome lost foreground focus.' }
    $keyboard.SendKeys($Keys)
}

function Save-ChromeWindow($Window, [string]$Path) {
    if ([ChromeWindow]::GetForegroundWindow() -ne $Window -or -not [ChromeWindow]::IsZoomed($Window)) {
        throw 'Capture requires a maximized foreground Chrome window.'
    }
    $bounds = [ChromeWindow+Rect]::new()
    # DWM's visible bounds exclude the invisible resize border, which can expose other windows.
    $extendedFrameBounds = 9
    if ([ChromeWindow]::DwmGetWindowAttribute($Window, $extendedFrameBounds, [ref]$bounds, 16) -ne 0) {
        throw 'Could not read the visible Chrome window bounds.'
    }
    $size = [Drawing.Size]::new($bounds.Right - $bounds.Left, $bounds.Bottom - $bounds.Top)
    $bitmap = [Drawing.Bitmap]::new($size.Width, $size.Height)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $size)
        if ([ChromeWindow]::GetForegroundWindow() -ne $Window) { throw 'Chrome lost focus during capture.' }
        $bitmap.Save($Path, [Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}

$evidencePath = (New-Item -ItemType Directory -Path $Evidence -Force).FullName
$temp = [IO.Directory]::CreateTempSubdirectory('mattepulp-chrome-test-').FullName
$server = $null
try {
    $portFile = Join-Path $temp 'port'
    $info = [Diagnostics.ProcessStartInfo]::new((Get-Command node -CommandType Application).Source)
    $info.ArgumentList.Add((Join-Path $PSScriptRoot 'serve.mjs'))
    $info.ArgumentList.Add($portFile)
    $server = [Diagnostics.Process]::Start($info)
    $port = Wait-For {
        if ($server.HasExited) { throw 'The loopback fixture server exited early.' }
        if (Test-Path -LiteralPath $portFile) { Get-Content -LiteralPath $portFile -Raw }
    } 'the loopback reading page port'
    $url = "http://127.0.0.1:$port/"
    [void][ChromeWindow]::SetThreadDpiAwarenessContext([IntPtr](-4))
    $keyboard = New-Object -ComObject WScript.Shell
    $launcher = Join-Path $PSScriptRoot '../../tools/windows-chrome.ps1'
    $measurements = foreach ($case in @(@{ Scale = '1'; ZoomedDpr = '1.25' }, @{ Scale = '2'; ZoomedDpr = '2.5' })) {
        $scale = $case.Scale
        $session = & $launcher -ChromePath $ChromePath -ExtensionDirectory (Join-Path $PSScriptRoot 'probe') `
            -Url $url -Scale $scale -OnLaunch {
                param($browser, $profile)
                # The Windows lab must accept trusted browser input without borrowing a profile or faking page zoom.
                $ready = Read-Chrome $browser 'waiting' $scale
                Send-ChromeKeys $ready.Window '^+y'
                $active = Read-Chrome $browser 'received' $scale
                Save-ChromeWindow $active.Window (Join-Path $evidencePath "scale-$scale-zoom-100.png")
                Send-ChromeKeys $active.Window '^='
                $intermediateDpr = if ($scale -eq '1') { '1.1' } else { '2.2' }
                [void](Read-Chrome $browser 'received' $intermediateDpr)
                Send-ChromeKeys $active.Window '^='
                $zoomed = Read-Chrome $browser 'received' $case.ZoomedDpr
                if ($zoomed.Width -ge $active.Width) { throw 'The browser viewport did not narrow after zooming in.' }
                Save-ChromeWindow $zoomed.Window (Join-Path $evidencePath "scale-$scale-zoom-125.png")
                Send-ChromeKeys $zoomed.Window '^+y'
                [void](Read-Chrome $browser 'waiting' $case.ZoomedDpr)
                [pscustomobject]@{
                    Profile = $profile
                    DesktopDpi = [ChromeWindow]::GetDpiForWindow($active.Window)
                    WidthAt100 = $active.Width
                    WidthAt125 = $zoomed.Width
                }
            }
        if (Test-Path -LiteralPath $session.Profile) { throw 'The temporary Chrome profile was not removed.' }
        [pscustomobject]@{
            renderScale = $scale
            windowsDpi = $session.DesktopDpi
            at100Percent = @{ devicePixelRatio = $scale; viewportCssWidth = $session.WidthAt100 }
            at125Percent = @{ devicePixelRatio = $case.ZoomedDpr; viewportCssWidth = $session.WidthAt125 }
            extensionAction = 'waiting, received, waiting'
            profileRemoved = $true
        }
    }
    $result = [pscustomobject]@{
        os = (Get-CimInstance Win32_OperatingSystem).Caption
        chrome = (Get-Item -LiteralPath $ChromePath).VersionInfo.ProductVersion
        scenarios = $measurements
    } | ConvertTo-Json -Depth 4
    Set-Content -LiteralPath (Join-Path $evidencePath 'measurements.json') -Value $result
    Write-Output $result
} finally {
    if ($server) {
        if (-not $server.HasExited) { $server.Kill(); $server.WaitForExit() }
        $server.Dispose()
    }
    Remove-Item -LiteralPath $temp -Recurse -Force
}
