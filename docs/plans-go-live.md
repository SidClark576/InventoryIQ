# Turning on plans, subscriptions and ads

Nothing here is live yet. Until `PLANS_ON=1`, stores have no item limit, 5 seats, no Plan screen and no ads. Do these in order.

## Google

1. Play Console: developer account with payout details.
2. Two subscriptions, `panindo_pro` and `panindo_business`, each with a monthly and a yearly base plan. Prices are in `site/terms/`. Pro monthly gets a 14-day free trial for new customers.
3. A Google Cloud service account with access to this app's orders and subscriptions in Play Console, and its JSON key.
4. AdMob: the app, one native ad unit, and a consent message for the regions that need one.

## AWS

1. SSM SecureString `/panindo/play-service-account` holding the JSON key.
2. Lambda `Billing` (Node 24, 256 MB, 15 s) with `PLAY_KEY_PARAM=/panindo/play-service-account`, role from `scripts/iam/Billing.json`.
3. `scripts/apply_iam.py --apply` for AddItem, RestoreItem, OrgInvites and Proxy, then `scripts/deploy_lambdas.sh --apply`.
4. A daily EventBridge schedule that sends `{"job":"refresh"}` to `Billing`, with 2 retries and the `panindo-jobs-dlq` queue. **Without it, paying stores drop to Free two days after their first renewal while Google keeps charging them.**
5. Existing stores: set `plan` = `pro` and `planExpiresAt` one year ahead, without a `planToken`, so nobody loses anything on launch day.
6. Last, `PLANS_ON=1` on AddItem, RestoreItem, OrgInvites and Orgs. If BulkImport or BulkImportAsync is ever deployed, set it there too, with read access to `Organizations` and `InventoryIQ/index/orgID-index`.

## Check with a license tester

Buy Pro, upgrade to Business, cancel, restore on a second phone, and get a refund. The plan must follow each time, at the latest after the next daily refresh.
