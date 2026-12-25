import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, beforeEach, test } from "node:test";

// lambda/Billing.mjs against a fake Google Play and a fake DynamoDB, both plain HTTP on localhost.
type Row = Record<string, unknown>;
type Line = { productId: string; expiryTime: string; autoRenewingPlan?: { autoRenewEnabled: boolean } };
type Purchase = {
  subscriptionState: string;
  lineItems?: Line[];
  externalAccountIdentifiers?: { obfuscatedExternalAccountId: string };
  acknowledgementState?: string;
  linkedPurchaseToken?: string;
};

const purchases = new Map<string, Purchase>();
const acked: string[] = [];
let playDown = false;
let ackDown = false;
let org: Row = {};
let role = "owner";
/** Runs once, between the Lambda reading the store and writing its plan. */
let meanwhile: (() => void) | undefined;

async function bodyOf(req: IncomingMessage) {
  let text = "";
  for await (const chunk of req) text += String(chunk);
  return text;
}

const google = createServer((req, res) => {
  void (async () => {
    await bodyOf(req);
    const url = decodeURIComponent(req.url ?? "");
    const reply = (status: number, body: unknown) => res.writeHead(status).end(JSON.stringify(body));
    if (url === "/token") return reply(200, { access_token: "t", expires_in: 3600 });
    if (playDown) return reply(503, {});
    const ack = /subscriptions\/(\w+)\/tokens\/(.+):acknowledge$/.exec(url);
    if (ack) {
      if (ackDown) return reply(500, {});
      acked.push(`${ack[1]}:${ack[2]}`);
      return reply(200, {});
    }
    const found = purchases.get(url.split("/tokens/")[1] ?? "");
    return found ? reply(200, found) : reply(404, {});
  })();
});

const toItem = (row: Row) =>
  Object.fromEntries(
    Object.entries(row).map(([k, v]) => [k, typeof v === "number" ? { N: String(v) } : typeof v === "boolean" ? { BOOL: v } : { S: String(v) }]),
  );
const fromValue = (v: Record<string, unknown>) => ("N" in v ? Number(v.N) : Object.values(v)[0]);

const dynamo = createServer((req, res) => {
  void (async () => {
    const input = JSON.parse(await bodyOf(req));
    const op = String(req.headers["x-amz-target"]).split(".")[1];
    const reply = (body: unknown, status = 200) =>
      res.writeHead(status, { "content-type": "application/x-amz-json-1.0" }).end(JSON.stringify(body));
    if (op === "GetItem") {
      return reply({ Item: toItem(input.TableName === "OrgMembers" ? { orgID: "o1", userID: "me@b.co", role, status: "active" } : org) });
    }
    if (op === "Scan") return reply({ Items: org.planToken ? [toItem(org)] : [] });
    const values = Object.fromEntries(
      Object.entries(input.ExpressionAttributeValues as Record<string, Record<string, unknown>>).map(([k, v]) => [k, fromValue(v)]),
    );
    meanwhile?.();
    meanwhile = undefined;
    const holds = String(input.ConditionExpression).split(" AND ").every((term) => {
      const call = /^(attribute_exists|attribute_not_exists)\((\w+)\)$/.exec(term);
      if (call) return (org[call[2]!] !== undefined) === (call[1] === "attribute_exists");
      const equal = /^(\w+) = (:\w+)$/.exec(term);
      assert.ok(equal, `the fake database does not know the condition ${term}`);
      return org[equal[1]!] === values[equal[2]!];
    });
    if (!holds) return reply({ __type: "ConditionalCheckFailedException", message: "no" }, 400);
    if (String(input.UpdateExpression).startsWith("REMOVE")) {
      for (const name of String(input.UpdateExpression).replace("REMOVE ", "").split(", ")) delete org[name.replace("#", "")];
    } else {
      Object.assign(org, { plan: values[":plan"], planExpiresAt: values[":until"], planRenews: values[":renews"], planToken: values[":token"] });
    }
    return reply({});
  })();
});

const listen = (server: typeof google) =>
  new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
const play = await listen(google);
Object.assign(process.env, {
  PLAY_API: play,
  PLAY_KEY: JSON.stringify({
    client_email: "play@example.iam.gserviceaccount.com",
    token_uri: `${play}/token`,
    private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }),
  }),
  AWS_ENDPOINT_URL: await listen(dynamo),
  AWS_REGION: "us-east-1",
  AWS_ACCESS_KEY_ID: "local",
  AWS_SECRET_ACCESS_KEY: "local",
});
console.error = () => undefined;
const path = "../../../lambda/Billing.mjs";
const lambda = (await import(path)) as { handler: (event: Row, context: Row) => Promise<{ statusCode: number; body: string }> };
const context = { functionName: "Billing", awsRequestId: "test", getRemainingTimeInMillis: () => 30_000 };
const handler = (event: Row) => lambda.handler(event, { ...context });

after(() => {
  google.close();
  dynamo.close();
});

const DAY = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const account = (orgID: string) => ({ obfuscatedExternalAccountId: createHash("sha256").update(orgID).digest("hex") });
function purchase(over: Partial<Purchase> = {}, product = "panindo_pro", days = 30): Purchase {
  return {
    subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
    lineItems: [{ productId: product, expiryTime: inDays(days), autoRenewingPlan: { autoRenewEnabled: true } }],
    externalAccountIdentifiers: account("o1"),
    acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING",
    ...over,
  };
}
const buy = (token: string) =>
  handler({ httpMethod: "POST", headers: { "x-iq-user": "me@b.co" }, pathParameters: { id: "o1" }, body: JSON.stringify({ purchaseToken: token }) });

beforeEach(() => {
  purchases.clear();
  acked.length = 0;
  playDown = ackDown = false;
  org = { orgID: "o1", name: "Store" };
  role = "owner";
  meanwhile = undefined;
});

test("a real purchase turns the plan on and is acknowledged", async () => {
  purchases.set("t1", purchase());
  assert.equal((await buy("t1")).statusCode, 200);
  assert.equal(org.plan, "pro");
  assert.equal(org.planRenews, true);
  assert.ok(Number(org.planExpiresAt) > Date.now() / 1000 + 29 * 86_400);
  assert.deepEqual(acked, ["panindo_pro:t1"]);
});

test("refuses purchases that are made up, for another store, unpaid, expired or not one of ours", async () => {
  purchases.set("other", purchase({ externalAccountIdentifiers: account("o2") }));
  purchases.set("unbound", purchase({ externalAccountIdentifiers: undefined }));
  purchases.set("pending", purchase({ subscriptionState: "SUBSCRIPTION_STATE_PENDING" }));
  purchases.set("expired", purchase({ subscriptionState: "SUBSCRIPTION_STATE_EXPIRED" }, "panindo_pro", -1));
  purchases.set("held", purchase({ subscriptionState: "SUBSCRIPTION_STATE_ON_HOLD" }));
  purchases.set("strange", purchase({}, "something_else"));
  for (const [token, status] of [["fake", 400], ["other", 409], ["unbound", 409], ["pending", 409], ["expired", 409], ["held", 409], ["strange", 409], ["", 400]] as const) {
    assert.equal((await buy(token)).statusCode, status, token);
  }
  assert.equal(org.plan, undefined);
  assert.deepEqual(acked, []);
});

test("only the owner can activate a plan", async () => {
  purchases.set("t1", purchase());
  role = "admin";
  assert.equal((await buy("t1")).statusCode, 403);
  assert.equal(org.plan, undefined);
});

test("an upgrade replaces Pro; an older Pro purchase can't undo it", async () => {
  purchases.set("t1", purchase());
  purchases.set("t2", purchase({ linkedPurchaseToken: "t1" }, "panindo_business"));
  await buy("t1");
  await buy("t2");
  assert.equal(org.plan, "business");
  assert.equal((await buy("t1")).statusCode, 409);
  assert.equal(org.plan, "business");
});

test("a second subscription for a store that already pays is refused, so Google refunds it", async () => {
  purchases.set("t1", purchase());
  purchases.set("t2", purchase({}, "panindo_business"));
  await buy("t1");
  acked.length = 0;
  assert.equal((await buy("t2")).statusCode, 409);
  assert.deepEqual([org.planToken, acked], ["t1", []]);
  org.planRenews = false; // the first one was cancelled: the store may move on
  assert.equal((await buy("t2")).statusCode, 200);
  assert.equal(org.plan, "business");
});

test("a store deleted or changed while Google answers is left alone", async () => {
  purchases.set("t1", purchase());
  meanwhile = () => (org.deletedAt = "now");
  assert.equal((await buy("t1")).statusCode, 409);
  assert.equal(org.plan, undefined);
  delete org.deletedAt;
  meanwhile = () => (org.planToken = "someone-else");
  assert.equal((await buy("t1")).statusCode, 409);
  assert.equal(org.planToken, "someone-else");
  assert.deepEqual(acked, []);
  org = { orgID: "o1", deletedAt: "before" };
  assert.equal((await buy("t1")).statusCode, 404);
});

test("the plan is saved even when acknowledging fails, and the daily check acknowledges it", async () => {
  purchases.set("t1", purchase());
  ackDown = true;
  assert.equal((await buy("t1")).statusCode, 200);
  assert.deepEqual(acked, []);
  ackDown = false;
  await handler({ job: "refresh" });
  assert.deepEqual(acked, ["panindo_pro:t1"]);
});

test("the daily check follows renewals, cancellations, payment holds and refunds", async () => {
  purchases.set("t1", purchase());
  await buy("t1");
  purchases.set("t1", purchase({}, "panindo_pro", 60));
  await handler({ job: "refresh" });
  assert.ok(Number(org.planExpiresAt) > Date.now() / 1000 + 59 * 86_400);

  const ending = purchase({ subscriptionState: "SUBSCRIPTION_STATE_CANCELED" }, "panindo_pro", 5);
  ending.lineItems![0]!.autoRenewingPlan = { autoRenewEnabled: false };
  purchases.set("t1", ending);
  await handler({ job: "refresh" });
  assert.deepEqual([org.plan, org.planRenews], ["pro", false]);

  purchases.set("t1", purchase({ subscriptionState: "SUBSCRIPTION_STATE_ON_HOLD" }));
  await handler({ job: "refresh" });
  assert.deepEqual([org.plan, org.planToken], [undefined, "t1"]);
  purchases.set("t1", purchase());
  await handler({ job: "refresh" });
  assert.equal(org.plan, "pro");

  purchases.set("t1", purchase({ subscriptionState: "SUBSCRIPTION_STATE_EXPIRED" }, "panindo_pro", -1));
  await handler({ job: "refresh" });
  assert.deepEqual(org, { orgID: "o1", name: "Store" });
});

test("a Google outage or a broken setup never takes away a paid plan, and the job reports it", async () => {
  purchases.set("t1", purchase());
  await buy("t1");
  playDown = true;
  await assert.rejects(handler({ job: "refresh" }));
  playDown = false;
  purchases.clear();
  await assert.rejects(handler({ job: "refresh" }));
  assert.equal(org.plan, "pro");
  org.planExpiresAt = 1;
  await handler({ job: "refresh" });
  assert.equal(org.plan, undefined);
});
