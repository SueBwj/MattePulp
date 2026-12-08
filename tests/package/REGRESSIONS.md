# Package regression verification index

| Item | Historical repair | Contract and inputs | Owner and verification |
| --- | --- | --- | --- |
| P1 | Chrome Web Store icon missing, PR #20 | Build the same committed extension twice and compare ZIP bytes. Decode every manifest icon and check the committed image, license, manifest references and no-host-permission contract. | `chrome-zip.test.mjs` and `test_chrome_zip.py`, run by `npm --prefix extension test`. |
| P2 | macOS product icon, PR #2 | Resolve the built bundle's icon reference and compare the ICNS and system icon with the product source. | `macos-icon.swift` against the bundle built by `build-macos.sh`. |

Automatic workflow runs do not upload evidence. Manual workflow runs can explicitly opt in. The deferred public package re-verification and the ordinary Chrome install probe are outside this change.
