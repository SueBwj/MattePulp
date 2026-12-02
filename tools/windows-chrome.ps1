#Requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ChromePath,
    [Parameter(Mandatory)][string]$ExtensionDirectory,
    [uri]$Url = 'about:blank',
    [ValidateSet('Native', '1', '2')][string]$Scale = 'Native',
    [scriptblock]$OnLaunch
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or -not [Environment]::UserInteractive) {
    throw 'Run from an interactive Windows desktop using PowerShell 7.'
}
if (-not $Url.IsAbsoluteUri -or ($Url.Scheme -notin 'http', 'https' -and $Url -ne 'about:blank')) {
    throw 'Use an HTTP or HTTPS test page, or about:blank.'
}
$extension = (Get-Item -LiteralPath $ExtensionDirectory).FullName
if (-not (Test-Path -LiteralPath (Join-Path $extension 'manifest.json') -PathType Leaf)) {
    throw 'Select an unpacked extension directory containing manifest.json.'
}
if ($extension.Contains(',')) {
    throw 'Chrome treats commas in the extension directory as separators. Use a directory without commas.'
}

$info = [Diagnostics.ProcessStartInfo]::new((Get-Item -LiteralPath $ChromePath).FullName)
$profile = [IO.Directory]::CreateTempSubdirectory('mattepulp-chrome-').FullName
$browser = $null
try {
    foreach ($arg in @("--user-data-dir=$profile", "--load-extension=$extension", '--no-first-run',
            '--no-default-browser-check', '--disable-background-networking', '--disable-sync', '--start-maximized')) {
        $info.ArgumentList.Add($arg)
    }
    if ($Scale -ne 'Native') { $info.ArgumentList.Add("--force-device-scale-factor=$Scale") }
    $info.ArgumentList.Add($Url.AbsoluteUri)
    $browser = [Diagnostics.Process]::Start($info)
    if ($OnLaunch) {
        & $OnLaunch $browser $profile
    } else {
        Write-Host 'Chrome for Testing is using a temporary profile. Close Chrome to remove it.'
        $browser.WaitForExit()
        if ($browser.ExitCode -ne 0) { throw "Chrome exited with code $($browser.ExitCode)." }
    }
} finally {
    try {
        if ($browser) {
            if (-not $browser.HasExited) {
                $browser.Refresh()
                # Graceful shutdown lets Chrome's network process close the profile cache before deletion.
                if (-not $browser.CloseMainWindow() -or -not $browser.WaitForExit(10000)) {
                    $browser.Kill($true)
                    $browser.WaitForExit()
                }
            }
            $browser.Dispose()
        }
    } finally {
        Remove-Item -LiteralPath $profile -Recurse -Force
    }
}
