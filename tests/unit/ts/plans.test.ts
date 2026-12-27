import assert from "node:assert/strict";
import { test } from "node:test";
import { pickOffers, type StoreRow } from "../../../frontend/src/lib/plans.ts";

const row = (over: Partial<StoreRow>): StoreRow => ({
  identifier: "monthly",
  planIdentifier: "panindo_pro",
  offerToken: "base",
  priceString: "₱199.00",
  subscriptionPeriod: { numberOfUnits: 1, unitString: "month" },
  introductoryPrice: null,
  ...over,
});
const trial = row({ offerToken: "trial", introductoryPrice: { price: 0, subscriptionPeriod: { numberOfUnits: 14, unitString: "day" } } });

test("the free trial is offered when Google lists one, in either order, at the normal price", () => {
  for (const rows of [[row({}), trial], [trial, row({})]]) {
    assert.deepEqual(pickOffers(rows), [
      { plan: "pro", period: "month", price: "₱199.00", trial: "14-day", basePlan: "monthly", offerToken: "trial" },
    ]);
  }
  assert.equal(pickOffers([row({})])[0]?.trial, "");
});

test("plans and periods stay apart; products and periods we don't sell are left out", () => {
  const offers = pickOffers([
    row({}),
    row({ identifier: "yearly", subscriptionPeriod: { numberOfUnits: 1, unitString: "year" } }),
    row({ planIdentifier: "panindo_business" }),
    row({ planIdentifier: "something_else" }),
    row({ subscriptionPeriod: { numberOfUnits: 1, unitString: "week" } }),
    row({ planIdentifier: "panindo_business", subscriptionPeriod: undefined }),
  ]);
  assert.deepEqual(offers.map((o) => `${o.plan}:${o.period}`), ["pro:month", "pro:year", "business:month"]);
});

test("a discounted first month is not called a free trial", () => {
  const half = row({ introductoryPrice: { price: 99, subscriptionPeriod: { numberOfUnits: 1, unitString: "month" } } });
  assert.equal(pickOffers([half])[0]?.trial, "");
});
