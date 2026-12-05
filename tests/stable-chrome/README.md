# Standard Chrome install UI lab

Use this lab to verify the **Load unpacked** path in ordinary Google Chrome Stable, not Chrome for Testing. The lab starts a new, unsigned-in browser in a temporary user-data directory. It never installs Chrome, changes browser policy, or loads an extension by command-line flag or debugging API. The profile does not isolate the extension from the OS account; use a disposable desktop and only extensions you trust.

## What the workflow verifies

The **Stable Chrome install UI** workflow uses the regular Chrome installation in GitHub's `macos-15` or `windows-2025` runner image. It does not fall back to Chrome for Testing. Each job opens `chrome://extensions/` through the native address bar, verifies Developer mode is off and the probe is absent, enables Developer mode, opens the system folder chooser, selects the unpacked lab probe and checks that the manager reports it enabled. It then closes Chrome and removes the profile. Chromium's loopback debugging connection reads the management page and records its state; it does not navigate, click, or install.

Windows Server 2025 is an automated Windows desktop, not Windows 11 on physical hardware. The hosted Chrome may show a managed-browser banner; this lab does not change its policies or establish that other managed installations allow unpacked extensions. The macOS job uses the hosted image's graphical session; a locked or inactive session, missing permissions, or a system modal can prevent the test from running. On either platform a job that cannot confirm foreground ownership or observe the native chooser is not a pass. GitHub provides logs and captures after the job, not an interactive remote desktop. The [Windows Chrome for Testing lab](../windows-chrome/README.md) and the existing extension workflow cover separate behaviors and are not substitutes for this install check.

The [hosted preflight](https://github.com/SueBwj/MattePulp/actions/runs/47516777385) passed on macOS 15 and Windows Server 2025 with Google Chrome Stable 158.0.8127.89. Both jobs selected the intended folder, observed the enabled lab probe, closed Chrome, and removed its temporary profile.

Artifacts distinguish Developer mode with **Load unpacked** visible, the OS folder picker, and the enabled extension. The workflow uses the committed lab probe, not a release ZIP. Use the workflow's run page to inspect the two jobs; after the workflow lands on the default branch, use **Run workflow** there to refresh the probe. Do not publish artifacts from a signed-in session or a chooser that displays real files.

## Rerun on a disposable desktop

Use the standard Google Chrome Stable installation, Node.js 22 or later and an unlocked, interactive, English-language disposable desktop. On Windows, the script uses Windows PowerShell 5.1 and its desktop UI Automation framework. On macOS, the shell and System Events must already be permitted to control the test desktop; capturing the picker also needs existing screen capture access. Do not enable permissions or unlock a personal desktop for this lab.

```sh
node tests/stable-chrome/desktop.mjs tests/windows-chrome/probe <evidence-directory>
```

Keep the test desktop idle while the script runs. For a trusted candidate, record the original ZIP's hash and pass the fully extracted directory whose root directly contains `manifest.json`. This checks installation and enablement only. Exercise toolbar clicks and reading behavior separately; success with the probe is not evidence that a candidate ZIP installs.
