/**
 * Google Play subscriptions. A store's plan is what Google says it is, never what the phone says.
 *
 *   POST /orgs/{id}/subscription {purchaseToken}  (behind Proxy, owner only) -> check with Google, save the plan
 *   {"job": "refresh"} from the daily schedule    -> re-check every subscribed store: renewals, lapses, refunds
 *
 * Saved on the Organizations row: plan, planExpiresAt (epoch seconds), planRenews, planToken. _org.py reads them.
 * The app buys with sha256(orgID) as Google's obfuscated account id, so a purchase only ever counts for that store.
 */
import crypto from "crypto";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";

let Sentry = { init() {}, wrapHandler: (fn) => fn, captureException() {} };
try {
    Sentry = await import("@sentry/aws-serverless");
} catch {
    console.warn("Sentry package not bundled; continuing without it");
}
if (process.env.SENTRY_DSN) Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 0.1 });

const ORGS_TABLE    = process.env.ORGS_TABLE    || "Organizations";
const MEMBERS_TABLE = process.env.MEMBERS_TABLE || "OrgMembers";
const PLAY_API = process.env.PLAY_API || "https://androidpublisher.googleapis.com"; // tests point this at a fake
const PURCHASES = `${PLAY_API}/androidpublisher/v3/applications/app.panindo/purchases`;
const PLAN_BY_PRODUCT = { panindo_pro: "pro", panindo_business: "business" };
const RANK = { pro: 1, business: 2 };
const ENTITLED = new Set(["ACTIVE", "IN_GRACE_PERIOD", "CANCELED"].map((s) => `SUBSCRIPTION_STATE_${s}`));

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
function report(err, orgID) {
    console.error(JSON.stringify({ level: "ERROR", function: "Billing", orgID, error: err.message }));
    Sentry.captureException(err, { tags: { orgID } });
}

const now = () => Math.floor(Date.now() / 1000);

class Refused extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const respond = (statusCode, body) => ({
    statusCode,
    headers: { "Content-Type": "application/json" }, // Proxy adds the CORS headers
    body: JSON.stringify(body),
});

// ── Google ────────────────────────────────────────────────

async function serviceAccount() {
    if (process.env.PLAY_KEY) return JSON.parse(process.env.PLAY_KEY);
    if (!process.env.PLAY_KEY_PARAM) throw new Refused(503, "Subscriptions are not set up yet.");
    // client-ssm ships in the Lambda Node runtime (no npm dependency).
    const { SSMClient, GetParameterCommand } = await import("@aws-sdk/client-ssm");
    const out = await new SSMClient({}).send(
        new GetParameterCommand({ Name: process.env.PLAY_KEY_PARAM, WithDecryption: true }));
    return JSON.parse(out.Parameter.Value);
}

let access = { token: "", until: 0 };

async function accessToken() {
    if (access.until > now()) return access.token;
    const key = await serviceAccount();
    const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({
        iss: key.client_email,
        scope: "https://www.googleapis.com/auth/androidpublisher",
        aud: key.token_uri,
        iat: now(),
        exp: now() + 3600,
    })}`;
    const signature = crypto.sign("RSA-SHA256", Buffer.from(unsigned), key.private_key).toString("base64url");
    const res = await fetch(key.token_uri, {
        method: "POST",
        body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion: `${unsigned}.${signature}`,
        }),
        signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`Google sign-in failed: ${res.status}`);
    const data = await res.json();
    access = { token: data.access_token, until: now() + data.expires_in - 60 };
    return access.token;
}

async function google(url, method = "GET") {
    return fetch(url, {
        method,
        headers: { Authorization: `Bearer ${await accessToken()}`, "Content-Type": "application/json" },
        body: method === "POST" ? "{}" : undefined,
        signal: AbortSignal.timeout(3000),
    });
}

/** The purchase as Google knows it, or null when Google no longer has it. */
async function readPurchase(token) {
    const res = await google(`${PURCHASES}/subscriptionsv2/tokens/${encodeURIComponent(token)}`);
    if ([400, 404, 410].includes(res.status)) return null;
    if (!res.ok) throw new Error(`Google Play lookup failed: ${res.status}`);
    const sub = await res.json();
    // An upgrade can list the old and the new product: the best one that is still running counts.
    const lines = (sub.lineItems ?? [])
        .map((line) => ({
            product: line.productId,
            plan: PLAN_BY_PRODUCT[line.productId],
            expiresAt: Math.floor(Date.parse(line.expiryTime) / 1000) || 0,
            renews: line.autoRenewingPlan?.autoRenewEnabled === true,
        }))
        .filter((line) => line.plan && line.expiresAt > now())
        .sort((a, b) => RANK[b.plan] - RANK[a.plan]);
    return {
        state: sub.subscriptionState,
        account: sub.externalAccountIdentifiers?.obfuscatedExternalAccountId,
        replaces: sub.linkedPurchaseToken,
        needsAck: sub.acknowledgementState === "ACKNOWLEDGEMENT_STATE_PENDING",
        line: ENTITLED.has(sub.subscriptionState) ? lines[0] : undefined,
    };
}

/** Google refunds a purchase nobody acknowledged within 3 days. */
async function acknowledge(product, token) {
    const res = await google(
        `${PURCHASES}/subscriptions/${product}/tokens/${encodeURIComponent(token)}:acknowledge`, "POST");
    if (!res.ok) throw new Error(`Google Play acknowledge failed: ${res.status}`);
}

// ── Store plan ────────────────────────────────────────────

async function savePlan(orgID, token, line, previousToken) {
    await db.send(new UpdateCommand({
        TableName: ORGS_TABLE,
        Key: { orgID },
        UpdateExpression: "SET #plan = :plan, planExpiresAt = :until, planRenews = :renews, planToken = :token",
        // Another purchase saved since we read the row must not be overwritten.
        ConditionExpression: "attribute_exists(orgID) AND attribute_not_exists(deletedAt) AND "
            + (previousToken ? "planToken = :previous" : "attribute_not_exists(planToken)"),
        ExpressionAttributeNames: { "#plan": "plan" },
        ExpressionAttributeValues: {
            ":plan": line.plan, ":until": line.expiresAt, ":renews": line.renews, ":token": token,
            ...(previousToken ? { ":previous": previousToken } : {}),
        },
    }));
}

async function activate(orgID, user, token) {
    const member = (await db.send(new GetCommand({ TableName: MEMBERS_TABLE, Key: { orgID, userID: user } }))).Item;
    if (member?.status !== "active" || member.role !== "owner") {
        throw new Refused(403, "Only the owner can change the plan.");
    }
    const purchase = await readPurchase(token);
    if (!purchase) throw new Refused(400, "Google Play does not know this purchase.");
    if (purchase.account !== crypto.createHash("sha256").update(orgID).digest("hex")) {
        throw new Refused(409, "This subscription belongs to another store.");
    }
    if (purchase.state === "SUBSCRIPTION_STATE_PENDING") {
        throw new Refused(409, "Google Play is still waiting for the payment. Your plan starts once it goes through.");
    }
    if (!purchase.line) throw new Refused(409, "This subscription is not active.");

    const org = (await db.send(new GetCommand({ TableName: ORGS_TABLE, Key: { orgID }, ConsistentRead: true }))).Item;
    if (!org || org.deletedAt) throw new Refused(404, "Organization not found");
    const other = org.planToken && org.planToken !== token && purchase.replaces !== org.planToken;
    // Refusing leaves the purchase unacknowledged, so Google refunds it: nobody pays twice for one store.
    if (other && org.planExpiresAt > now() && (org.planRenews || RANK[org.plan] > RANK[purchase.line.plan])) {
        throw new Refused(409, "This store already has a subscription. Google refunds this one within a few days.");
    }
    await savePlan(orgID, token, purchase.line, org.planToken);
    if (purchase.needsAck) {
        // The plan is saved either way, and the daily refresh tries this again well inside the 3 days.
        await acknowledge(purchase.line.product, token).catch((err) => report(err, orgID));
    }
    return { plan: purchase.line.plan };
}

async function refresh() {
    // shortcut: reads the whole Organizations table once a day; add an index on planToken past a few thousand stores
    let failed = 0;
    let checked = 0;
    let ExclusiveStartKey;
    do {
        const page = await db.send(new ScanCommand({
            TableName: ORGS_TABLE,
            FilterExpression: "attribute_exists(planToken) AND attribute_not_exists(deletedAt)",
            ExclusiveStartKey,
        }));
        for (const org of page.Items ?? []) {
            try {
                await refreshOne(org);
                checked += 1;
            } catch (err) {
                if (err.name === "ConditionalCheckFailedException") continue; // bought or deleted meanwhile
                failed += 1;
                report(err, org.orgID);
            }
        }
        ExclusiveStartKey = page.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    if (failed) throw new Error(`${failed} of ${checked + failed} subscriptions could not be checked`); // the schedule retries
    return { checked };
}

async function refreshOne(org) {
    const { orgID, planToken } = org;
    const purchase = await readPurchase(planToken);
    if (purchase?.line) {
        await savePlan(orgID, planToken, purchase.line, planToken);
        if (purchase.needsAck) await acknowledge(purchase.line.product, planToken);
        return;
    }
    // A 404 can also mean our own setup broke, so it never ends a plan that is still paid for.
    if (!purchase && org.planExpiresAt > now()) throw new Error("Google Play does not know a purchase that is still paid for");
    // On hold or paused can come back under the same token, so keep checking it. Anything else is over.
    const mayReturn = ["SUBSCRIPTION_STATE_ON_HOLD", "SUBSCRIPTION_STATE_PAUSED"].includes(purchase?.state);
    await db.send(new UpdateCommand({
        TableName: ORGS_TABLE,
        Key: { orgID },
        UpdateExpression: `REMOVE #plan, planExpiresAt, planRenews${mayReturn ? "" : ", planToken"}`,
        ConditionExpression: "planToken = :token",
        ExpressionAttributeNames: { "#plan": "plan" },
        ExpressionAttributeValues: { ":token": planToken },
    }));
}

// ── Entry point ───────────────────────────────────────────

export const handler = Sentry.wrapHandler(async (event) => {
    if (event.job === "refresh") return refresh();
    const user = (event.headers?.["x-iq-user"] || "").trim().toLowerCase();
    const orgID = event.pathParameters?.id;
    let status = 200;
    let message = "";
    try {
        if (!user) throw new Refused(401, "Unauthorized");
        let token;
        try {
            token = JSON.parse(event.body || "{}").purchaseToken;
        } catch {
            token = undefined;
        }
        if (!orgID || typeof token !== "string" || !token || token.length > 2000) {
            throw new Refused(400, "purchaseToken is required");
        }
        return respond(200, await activate(orgID, user, token));
    } catch (err) {
        if (err.name === "ConditionalCheckFailedException") {
            status = 409;
            message = "The plan just changed. Try again.";
        } else {
            status = err.status || 500;
            message = err.status ? err.message : "Internal Server Error";
        }
        if (status === 500) report(err, orgID);
        return respond(status, { error: message });
    }
});
