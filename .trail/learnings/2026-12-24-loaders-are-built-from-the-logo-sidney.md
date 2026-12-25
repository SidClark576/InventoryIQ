---
title: "Loaders are built from the logo's own boxes in plain CSS, not an animation package"
author: Sidney
date: 2026-12-24
branch: feat/loading-motion
id: l-440957a1
scope: repo
status: active
src: agent
touches:
  - android/app/src/main/java/app/panindo/MainActivity.java
---

## Decided
The loader is the Panindo logo restacking its boxes ("Stocking"), which the owner chose over a ripple and a scan line. Plain CSS is enough for nine boxes. The full loading screen is skipped for quick logins and has a minimum time once shown, because a loader that appears for an instant reads as a flash. Login hands the store list and items it already fetched to the app, because a nicer animation should not hide a repeated request.

## Tried and ruled out
- Motion, Lottie, Rive and Capacitor's splash plugin: a new package for nine moving boxes.
- A scan line as the loader: can read as "scan now".
- A picture as the Android window background: Capacitor's system bar code needs a plain colour there and turns the bars black.
- Holding the launch logo over the page a moment longer: dark theme blinks light once.

## Watch out
- The logo boxes are written in three places that must stay in step: the web component, the first-paint HTML and the Android launch drawable.
- An emulator without a window uses software graphics, which drops blocks of the dark page background. Check with real graphics before calling it a bug.
- React's development mode runs effects twice, so items load twice there. Count requests on a production build.

In the code: `frontend/src/components/brand-mark.tsx`, `brand-screen.tsx`, `frontend/index.html`, `android/app/src/main/res/drawable/ic_splash.xml`, `frontend/src/app/login-preload.ts`, `frontend/src/lib/move-logo.ts`; emulator flag `-gpu host`.
