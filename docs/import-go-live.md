# Turning on CSV import

**Done on 2026-12-25, except step 4.** Kept for a rebuild or an undo. No new API route, bucket or table is needed. Do these in order, with `AWS_PROFILE=inventoryiq`; the IAM script also needs `ROLLOUT_LIVE=1`.

1. Role: `.venv/bin/python scripts/apply_iam.py --only BulkImport --apply`. It says "skip switch", because the function does not exist yet.
2. Code: `bash scripts/deploy_lambdas.sh` packs `lambda/BulkImport.zip` without uploading anything. Create the function `BulkImport` from it: `python3.14`, handler `BulkImport.lambda_handler`, role `panindo-BulkImport`, 256 MB, **9 s** (Proxy stops waiting after 10 s), and AddItem's `SENTRY_DSN`. Set its log group to 7 days, as the privacy page says.
3. Permission to call it: `.venv/bin/python scripts/apply_iam.py --only Proxy --apply`.
4. Check: import the template on app.panindo.app into a test store, then delete the item.

If plans are already on, also set `PLANS_ON=1` on `BulkImport`.

To undo: delete the function. Imports then fail as before, and nothing else depends on it.
