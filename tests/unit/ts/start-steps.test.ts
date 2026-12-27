import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { startSteps } from "../../../frontend/src/lib/start-steps.ts";

const store = { canEdit: true, itemsReady: true, txReady: true, items: [], transactions: [] };
const done = (input: Partial<Parameters<typeof startSteps>[0]>) =>
  startSteps({ ...store, ...input })?.filter((step) => step.done).map((step) => step.id);

describe("startSteps", () => {
  test("a new store has three open steps in order", () => {
    assert.deepEqual(startSteps(store), [
      { id: "add", done: false },
      { id: "count", done: false },
      { id: "sell", done: false },
    ]);
  });

  test("each step ticks from the store's own data", () => {
    assert.deepEqual(done({ items: [{ name: "Milo", quantity: 0 }] }), ["add"]);
    assert.deepEqual(done({ items: [{ name: "Milo", quantity: "3" as unknown as number }] }), ["add", "count"]);
    assert.deepEqual(done({ items: [{ name: "Milo", quantity: 3 }], transactions: [{ changeType: "create" }, { changeType: "stock_in" }] }), ["add", "count"]);
  });

  test("no card once a sale is recorded", () => {
    assert.equal(startSteps({ ...store, items: [{ quantity: 1 }], transactions: [{ changeType: "stock_out" }] }), null);
  });

  test("the card does not come back when a store in use sells out or deletes its items", () => {
    const transactions = [{ changeType: "stock_out", quantityBefore: 1, quantityAfter: 0 }];
    assert.equal(startSteps({ ...store, items: [{ quantity: 0 }], transactions }), null);
    assert.equal(startSteps({ ...store, items: [], transactions }), null);
  });

  test("the count step stays ticked when stock that was counted is back at 0", () => {
    const items = [{ quantity: 0 }];
    assert.deepEqual(done({ items, transactions: [{ changeType: "create", quantityAfter: 2 }] }), ["add", "count"]);
    assert.deepEqual(done({ items, transactions: [{ changeType: "create", quantityAfter: 0 }] }), ["add"]);
  });

  test("no card for a viewer, or before items and activity have loaded", () => {
    assert.equal(startSteps({ ...store, canEdit: false }), null);
    assert.equal(startSteps({ ...store, itemsReady: false }), null);
    assert.equal(startSteps({ ...store, txReady: false }), null);
  });

  test("no card when activity is cut off at 200 rows: that store is in use", () => {
    const edits = (count: number) => Array.from({ length: count }, () => ({ changeType: "update" }));
    assert.equal(startSteps({ ...store, transactions: edits(200) }), null);
    assert.notEqual(startSteps({ ...store, transactions: edits(199) }), null);
  });

  test("no card for a store in use whose activity goes back more than 7 days", () => {
    const now = Date.parse("2026-12-27T08:00:00Z");
    const added = (createdAt?: string) => ({ ...store, items: [{ quantity: 5 }], transactions: [{ changeType: "create", createdAt }] });
    assert.equal(startSteps(added("2026-12-20T07:59:59Z"), now), null);
    assert.notEqual(startSteps(added("2026-12-20T08:00:00Z"), now), null);
    for (const unreadable of [undefined, "", "soon"]) assert.notEqual(startSteps(added(unreadable), now), null);
  });
});
