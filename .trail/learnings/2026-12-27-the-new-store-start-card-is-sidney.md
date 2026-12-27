---
title: "The new-store start card is judged by a store's history, and never holds back loaded numbers"
author: Sidney
date: 2026-12-27
branch: feat/friendly-screens
id: l-1496938d
scope: repo
status: active
src: agent
touches:
  - frontend/src/lib/start-steps.ts
  - frontend/src/screens/today/TodayScreen.tsx
  - frontend/src/lib/reasons.ts
  - tests/e2e/friendly.spec.ts
---

## Decided
The three start steps are worked out from the store's own items and activity, never saved. The card goes for good after a first sale, or once any activity is more than 7 days old. Numbers and the restock list show as soon as items load; only the headline depends on activity, for about 3 seconds. Item names wrap in full on phones because cut names made two flavours look the same.

## Tried and ruled out
- Judging by current quantities: selling the last item brought the setup card back.
- Holding all of Today until activity loads: on weak signal that hides numbers the phone already has.
- Copying from the Open UI recordings on GitHub (21ar/open-ui): they show other companies' apps and have no licence. Ideas only.

## Watch out
- Check phone layouts at 360px, not only 390px; a long item name can push the page wider than the phone.
- Old records say "Used" and new ones say "Sold"; both must keep counting as sales.

In the code: `frontend/src/lib/start-steps.ts`, `frontend/src/screens/today/TodayScreen.tsx`, `frontend/src/lib/reasons.ts`, `tests/e2e/friendly.spec.ts`.
