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
- One transaction removes the login and memberships and marks the person's own stores as deleted. The background job on user removal then erases the data. This keeps the account dead even if the erasure fails and has to be retried.
- An owner whose store has other people must pick a new owner first. The delete dialog has that step, because no other screen can do it.
- Stock and activity in other people's stores stay, with the person's email removed.
- The server asks Google Play about every purchase and never trusts the phone, because a phone can send anything. A purchase carries a hash of the store's id, so it counts for that store only.
- The server confirms a purchase to Google only after saving the plan, so that Google refunds any purchase it refuses.
- Renewals and refunds are picked up by a daily check, with two days of slack on expiry dates, because that needs no public endpoint.
- Limits, the Plan screen and ads hang on one server switch, so the code can ship before the Play account exists.
- Use a native ad inside the page, with Google's own "Ad" label, because it can take the app's colours without covering anything.

## Tried and ruled out
- Native Kotlin and Compose: about 1.2 s faster to open on the emulator (2.4 s against 3.6 s) and a much smaller download (1.6 MB against 24 MB), but every screen would have to be written and maintained twice.
- `npm audit fix` for the new advisories in development-only tools: it upgraded the whole build toolchain, and the shipped packages had no advisories.
- Replacing the email with a placeholder name such as "deleted-user": anyone could sign up with that name and read those rows, because items can be looked up by user name when no store is selected.
- Letting the old background job run as it was: it deleted everything the person had ever added, also in stores owned by others.
- Putting the endpoint in the login service: that needs a new API Gateway route. Going through the proxy needs none.
- Google's push messages for renewals (Pub/Sub): another Google service and a public endpoint to protect, for news that can wait a day.
- A banner ad: it floats over the page and covers the tab bar or the content.
- Hiding that the ad is an ad: Google bans accounts for it.
- Counting free trials ourselves: Google already allows one per Google account.

## Watch out
- Invite and reset emails keep opening the browser until the web app publishes the Play signing fingerprint. That fingerprint exists only after the app is created in the Play Console.
- The link that starts the app is delivered once, to the first listener. Removing and re-adding that listener during the first redirect loses the link.
- Web and phone scanners can read one UPC label differently (13 digits with a leading 0, or 12), so scans are matched on either form.

In the code: `frontend/src/native.ts`, `EmailLinks` in `frontend/src/app/App.tsx`, `sameBarcode` in `frontend/src/screens/stock/stock-view.ts`, `android/app/src/main/AndroidManifest.xml`. Missing file: `frontend/public/.well-known/assetlinks.json`.
- Never delete a user row by hand. It leaves the memberships and the store behind.
- Roll out the permissions and the background job before the new endpoint.
- Error reports used to include local variables, which would have held the typed password. That is now off for every Python function.

In the code: `close_account` in `lambda/Orgs.py`, `lambda/CascadeDeleteUser.py`, `include_local_variables` in `lambda/_logging.py`, `DELETING#<email>` rows in the `AuthAttempts` table.
- Without the daily check, paying stores drop to Free two days after their first renewal while Google keeps charging them.
- The ad's Android button needs its own style, or its text is cut off.
- Real purchases can only be tested with a Play Console account and a licence tester.

In the code: `lambda/Billing.mjs`, `plan_of` and `over_item_limit` in `lambda/_org.py`, `frontend/src/native-store.ts`, `frontend/src/native-ads.ts`, `docs/plans-go-live.md`, switch `PLANS_ON=1`.
