# Turning on offline stock changes (Android app)

Do these in order, with `AWS_PROFILE=inventoryiq`; the IAM script also needs `ROLLOUT_LIVE=1`. The web app does not change.

1. Permission: `.venv/bin/python scripts/apply_iam.py --only UpdateItem --apply`. It adds reading `InventoryTransactions`. Without it every stock change from the app fails and waits on the phone.
2. Code: deploy `lambda/UpdateItem.py` to the existing `UpdateItem` function (`scripts/deploy_lambdas.sh`). No new function, route or table.
3. Only then give people an app build with this change. An older server answers it with 428, and the changes wait on the phone until step 2 is done.
4. Check on a real phone: airplane mode on, add 4 to an item, close the app, open it (the number is still +4), airplane mode off. Activity shows one "Received 4".

Then the website and store listing can say the app works offline: stock in and out, not counting or adding items.
