---
title: "The Android app wraps the web app with Capacitor; a separate Kotlin app was built, compared and dropped"
author: Sidney
date: 2026-12-24
id: l-ca5f68a3
scope: repo
status: active
src: agent
touches:
  - README.md
  - frontend/src/app/App.tsx
  - frontend/src/app/legacyHtml.ts
  - frontend/src/components/barcode-scan-dialog.tsx
  - frontend/src/main.tsx
  - frontend/src/screens/stock/ImportDialog.tsx
  - frontend/src/screens/stock/StockScreen.tsx
  - frontend/src/screens/stock/export.ts
  - frontend/src/screens/stock/stock-view.ts
  - frontend/src/screens/stock/use-print-report.ts
---

## Decided
The Android app is the existing web app inside Capacitor. The owner compared it side by side with a Kotlin version of the login and stock screens on 2026-12-24 and chose Capacitor: every screen already works, and one codebase serves web and phone.

## Tried and ruled out
- Native Kotlin and Compose: about 1.2 s faster to open on the emulator (2.4 s against 3.6 s) and a much smaller download (1.6 MB against 24 MB), but every screen would have to be written and maintained twice.
- `npm audit fix` for the new advisories in development-only tools: it upgraded the whole build toolchain, and the shipped packages had no advisories.

## Watch out
- Invite and reset emails keep opening the browser until the web app publishes the Play signing fingerprint. That fingerprint exists only after the app is created in the Play Console.
- The link that starts the app is delivered once, to the first listener. Removing and re-adding that listener during the first redirect loses the link.
- Web and phone scanners can read one UPC label differently (13 digits with a leading 0, or 12), so scans are matched on either form.

In the code: `frontend/src/native.ts`, `EmailLinks` in `frontend/src/app/App.tsx`, `sameBarcode` in `frontend/src/screens/stock/stock-view.ts`, `android/app/src/main/AndroidManifest.xml`. Missing file: `frontend/public/.well-known/assetlinks.json`.
