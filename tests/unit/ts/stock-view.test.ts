import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { clampDelta } from "../../../frontend/src/screens/stock/stepper.ts";
import { serialize } from "../../../frontend/src/lib/quantity-queue.ts";
import { bulkDeleteNeedsConfirm, filterItems, groupingFromParam, matchesQuery, sameBarcode } from "../../../frontend/src/screens/stock/stock-view.ts";

describe("clampDelta", () => {
  test("stops at zero", () => {
    assert.equal(clampDelta(0, -1), 0);
    assert.equal(clampDelta(1, -1), -1);
    assert.equal(clampDelta(3, -5), -3);
    assert.equal(clampDelta(0, 1), 1);
  });
});

describe("groupingFromParam", () => {
  test("defaults to category; status only when asked", () => {
    assert.equal(groupingFromParam(null), "category");
    assert.equal(groupingFromParam("category"), "category");
    assert.equal(groupingFromParam("junk"), "category");
    assert.equal(groupingFromParam("status"), "status");
  });
});

describe("filterItems", () => {
  test('"order" keeps out and low items', () => {
    const items = [
      { name: "a", quantity: 0 },
      { name: "b", quantity: 3, lowStockThreshold: 5 },
      { name: "c", quantity: 50 },
    ];
    assert.deepEqual(
      filterItems(items, "order", "").map((item) => item.name),
      ["a", "b"],
    );
  });
});

describe("matchesQuery", () => {
  test("matches the size in description", () => {
    assert.equal(matchesQuery({ name: "Coke", description: "1.5L" }, "1.5l"), true);
    assert.equal(matchesQuery({ name: "Coke", description: "1.5L" }, "330ml"), false);
  });
});

describe("serialize", () => {
  test("a write queued behind another gets its result, not a stale store read", async () => {
    const queue = new Map<string, Promise<number>>();
    let release = (_value: number) => {};
    const first = new Promise<number>((resolve) => (release = resolve));
    const seen: (number | undefined)[] = [];
    void serialize(queue, "a", (previous) => {
      seen.push(previous);
      return first;
    });
    const second = serialize(queue, "a", async (previous) => {
      seen.push(previous);
      return 3;
    });
    release(2);
    assert.equal(await second, 3);
    assert.deepEqual(seen, [undefined, 2]);
  });
  test("the queue forgets a key once its last write settles", async () => {
    const queue = new Map<string, Promise<number>>();
    await serialize(queue, "a", async () => 1);
    await Promise.resolve();
    assert.equal(queue.has("a"), false);
  });
});

describe("bulkDeleteNeedsConfirm", () => {
  test("fewer than 10 selected rows delete without a confirm", () => {
    assert.equal(bulkDeleteNeedsConfirm(9, 50), false);
    assert.equal(bulkDeleteNeedsConfirm(1, 50), false);
  });
  test("10 or more always confirm", () => {
    assert.equal(bulkDeleteNeedsConfirm(10, 50), true);
  });
  test("every shown row selected (Select all) confirms", () => {
    assert.equal(bulkDeleteNeedsConfirm(3, 3), true);
  });
});

test("sameBarcode treats both readings of a UPC label as one code", () => {
  assert.equal(sameBarcode("0012345678905", "012345678905"), true);
  assert.equal(sameBarcode("012345678905", "0012345678905"), true);
  assert.equal(sameBarcode("4800016644290", "4800016644290"), true);
  assert.equal(sameBarcode("0012", "12"), false);
  assert.equal(sameBarcode("", ""), false);
  assert.equal(sameBarcode(undefined, "12"), false);
});
