---
title: Offline stock changes wait on the phone and are sent as plus or minus amounts
author: Sidney
date: 2026-12-25
branch: feat/offline-stock
id: l-e105305d
scope: repo
status: active
src: agent
touches:
  - frontend/src/lib/outbox.ts
  - tests/unit/ts/outbox.test.ts
  - frontend/src/app/offline.ts
  - lambda/UpdateItem.py
  - docs/offline-go-live.md
---

## Decided
- Stock in and out made without internet waits in a list on the phone and is sent as +N or -N with its own key. The server adds it to whatever it has now, so two phones both count and a repeat changes nothing.
- The list lives in the secure storage plugin the app already has: encrypted and written in one step, and Android can't clear it the way it can clear web storage.
- Undo sends the opposite of what the server really applied, unless the change was never sent.
- A change that is over 7 days old asks the user first, except when its Undo is also waiting: then both are sent, because the server may already have saved the first one.

## Tried and ruled out
- SQS for the phone's list: it is on Amazon's side, so a phone without signal can't reach it.
- A SQLite plugin: another package for a list that is usually a few entries long.
- A separate server function for +N/-N: the existing update function already had the route and the permissions, bar one read.
- Undo that only deletes the waiting change: after a lost answer the server may already have saved it, and the stock ends up wrong.

## Watch out
- Changes to one item must stay in order, because stock stops at 0: -5 then +5 is not the same as +5 then -5.
- The permission to read the activity table must be live before the new server code, and both before the app build.
- Local tests don't check AWS permissions.

In the code: `frontend/src/lib/outbox.ts`, `frontend/src/app/offline.ts`, `_adjust` in `lambda/UpdateItem.py`, `docs/offline-go-live.md`.
