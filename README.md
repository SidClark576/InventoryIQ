# InventoryIQ

Multi-tenant inventory app. The frontend is a Vite TypeScript build published on **Cloudflare Pages** (`https://app.panindo.app`; the old `theinventoryiq.netlify.app` redirects there). Backend is AWS Lambda + API Gateway + DynamoDB in `us-east-1` (account `023202272390`, profile `inventoryiq`).

## Stack

- Frontend: Vite TypeScript in `frontend/src`, HTML pages in `frontend/`. Cloudflare Pages runs `npm run build` and publishes `frontend/dist` (`frontend/public/_redirects` and `_headers` are copied in). [`netlify.toml`](netlify.toml) only redirects the old address
- API: `https://d1g2j27343.execute-api.us-east-1.amazonaws.com/prod/proxy`
- Auth: stateless HS256 JWT (`X-Session-Token`)
- Data: DynamoDB (see [ARCHITECTURE.md](ARCHITECTURE.md))

## Local

```bash
npm install
npm run dev          # Vite on http://localhost:8000
npm run build        # typecheck + production build → frontend/dist
```

Playwright (needs `.env.test` — copy [`.env.example`](.env.example)):

```bash
npx playwright test
```

## Android app

[`android/`](android) wraps the same web build with Capacitor (`app.panindo`). Native code the web app calls lives in `frontend/src/native.ts`. Needs JDK 21 and the Android SDK (platform 37, build tools 37.0.0).

```bash
npm run build && npx cap sync android    # run after every frontend change
cd android && ./gradlew assembleDebug    # app/build/outputs/apk/debug/app-debug.apk
```

The app talks to the live API unless `VITE_API_BASE` is set for the build. Two things wait on the Play Console: a release signing key, and `frontend/public/.well-known/assetlinks.json` with the Play signing fingerprint. Until that file is live, invite and reset emails open the browser.

Ads and subscriptions use Google's test ads until the release build gets the real IDs from AdMob:

```bash
VITE_ADMOB_AD_UNIT=ca-app-pub-XXXX/YYYY npm run build && npx cap sync android
cd android && ./gradlew bundleRelease -PadmobAppId=ca-app-pub-XXXX~ZZZZ
```

Play Console needs two subscriptions, `panindo_pro` and `panindo_business`, each with a monthly and a yearly base plan.

## AWS

Use profile `inventoryiq` (assumes `OrganizationAccountAccessRole` in `023202272390`). Cursor MCP is pointed at that profile in [`.cursor/mcp.json`](.cursor/mcp.json).

```bash
AWS_PROFILE=inventoryiq bash scripts/aws_inventory.sh
python3 scripts/provision_org_infra.py          # dry-run
# python3 scripts/provision_org_infra.py --apply
bash scripts/deploy_lambdas.sh                  # prints zip + update-function-code
```

Do not auto-deploy from CI. Package locally, then run the printed `aws lambda update-function-code` commands.

## Docs

- [AGENTS.md](AGENTS.md) — conventions
- [ARCHITECTURE-ESSENTIALS.md](ARCHITECTURE-ESSENTIALS.md) — production-failure rules
- [docs/aws-live-inventory.md](docs/aws-live-inventory.md) — live account snapshot
