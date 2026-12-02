# Windows Chrome lab

This lab runs desktop Chrome in its own temporary profile. It does not use the installed Chrome profile, install an extension system-wide, or sign in. Run only extension code you trust, preferably in a disposable Windows VM or account: a separate Chrome profile is not an OS sandbox.

## Observe a hosted run

1. In GitHub Actions, select **Windows Chrome lab** and **Run workflow**. The workflow is also run by pull requests that change the lab.
2. Open the **desktop** job and download **windows-chrome-observations** from the run summary. It has four window captures and `measurements.json` with the Windows edition, Chrome version, desktop DPI, browser device pixel ratio and viewport width.
3. Compare the 100% and 125% captures at each render scale. Expected device pixel ratios are 1 and 1.25 in the 1× session, and 2 and 2.5 in the 2× session. Each session starts with the probe waiting; the extension action changes it to received, then back to waiting.

The job uses Windows Server with a visible Chrome window. It sends the native `Ctrl+Shift+Y` action shortcut and two zoom-in keystrokes; it does not emulate a mobile device or send JavaScript clicks. Chrome's forced render scale does not change Windows display scaling or measure a physical high-DPI monitor. GitHub provides logs and captures after the run, not a remote desktop. The bundled probe tests the lab, not MattePulp's production extension, HTTPS rules, or a signed-in reading site.

## Try an unpacked extension interactively

On an interactive Windows desktop, use PowerShell 7.4 or later and extract the official [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) download for Windows. Regular branded Chrome releases do not accept the extension-loading flag used by this launcher.

```powershell
./tools/windows-chrome.ps1 -ChromePath ./chrome-win64/chrome.exe `
  -ExtensionDirectory ./unpacked-extension -Url https://example.org -Scale 1
```

Open the extension from the Chrome toolbar and use its controls normally. Use Chrome's own zoom menu or keyboard shortcuts. Close the Chrome window to remove its profile, then repeat with `-Scale 2`; omit `-Scale` to use the desktop's native scale. Use a public or local disposable test page, not a signed-in profile. If the extension requires HTTPS, use a page with a trusted HTTPS certificate; the launcher does not turn off certificate checks.

PowerShell 7.4 and Node.js can also run the bundled probe on a disposable Windows desktop. Keep focus on its Chrome window while the test runs:

```powershell
./tests/windows-chrome/desktop.ps1 -ChromePath ./chrome-win64/chrome.exe `
  -Evidence "$env:TEMP/mattepulp-chrome-observations"
```

For another automated scenario, call the same launcher with `-OnLaunch { param($browser, $profile) ... }` to drive the window before the launcher stops Chrome and removes its profile. The hosted workflow only uploads observations of the bundled test page; do not add captures of accounts or other real data.
