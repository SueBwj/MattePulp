# Package regression verification index

| Item | Historical repair | Contract and inputs | Owner and verification |
| --- | --- | --- | --- |
| P1 | Chrome Web Store icon missing, PR #20 | Build the same committed extension twice and compare ZIP bytes. Decode every manifest icon and check the committed image, license, manifest references and no-host-permission contract. | `npm --prefix extension test` runs `chrome-zip.test.mjs` and `test_chrome_zip.py`; the Chrome extension workflow checks its own ZIP before unpacking. Linux skips the system image decoder check. |
| P2 | macOS product icon, PR #2 | Resolve the built bundle's icon reference and compare every ICNS representation and the system icon with the product source. | Build with `build-macos.sh`, then run `test-macos.sh OUTPUT --fixtures-only`, which invokes `macos-icon.swift`. |

These checks establish results for the commit and artifacts tested, not previously released packages. Formal verification remains pending until independently reviewed checks run against the committed artifacts and their negative controls. Automatic Chrome extension workflow runs do not upload evidence; its manual runs can explicitly opt in. The deferred public package re-verification and the ordinary Chrome install probe are outside this change.
