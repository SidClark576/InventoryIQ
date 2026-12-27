import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  countByLevel,
  priceOf,
  restockQueue,
  thresholdOf,
} from "../../../frontend/src/lib/dashboardStats.ts";
import { reasonAllows, reasonNote, storedNote } from "../../../frontend/src/lib/reasons.ts";
import { parseCsv, toCsv } from "../../../frontend/src/lib/csv.ts";
import { nextUncounted } from "../../../frontend/src/screens/stock/count.ts";

const asNumber = (value: string): number => value as unknown as number;

describe("thresholdOf / priceOf", () => {
  test("coerces strings and falls back to defaults", () => {
    assert.equal(thresholdOf({}), 10);
    assert.equal(thresholdOf({ lowStockThreshold: asNumber("4") }), 4);
    assert.equal(priceOf({ price: asNumber("2.50") }), 2.5);
    assert.equal(priceOf({ price: asNumber("n/a") }), 0);
  });
});

describe("countByLevel", () => {
  test("counts out, low and ok items", () => {
    const counts = countByLevel([
      { quantity: 0 },
      { quantity: 3, lowStockThreshold: 5 },
      { quantity: 50 },
      { quantity: 9 },
    ]);
    assert.deepEqual(counts, { out: 1, low: 2, ok: 1 });
  });
});

describe("restockQueue", () => {
  test("puts out items first, then the furthest below their alert level", () => {
    const queue = restockQueue([
      { name: "Plenty", quantity: 100 },
      { name: "Half", quantity: 5, lowStockThreshold: 10 },
      { name: "Gone", quantity: 0, lowStockThreshold: 3 },
      { name: "Barely", quantity: 1, lowStockThreshold: 10 },
    ]);
    assert.deepEqual(queue.map((item) => item.name), ["Gone", "Barely", "Half"]);
  });

  test("does not mutate its input", () => {
    const items = Object.freeze([Object.freeze({ name: "B", quantity: 1 }), Object.freeze({ name: "A", quantity: 0 })]);
    assert.doesNotThrow(() => restockQueue(items));
  });
});

describe("reasons", () => {
  test("restricts reasons to the direction they describe", () => {
    assert.equal(reasonAllows("Received", "add"), true);
    assert.equal(reasonAllows("Received", "remove"), false);
    assert.equal(reasonAllows("Waste", "add"), false);
    assert.equal(reasonAllows("Count fix", "add"), true);
    assert.equal(reasonAllows(null, "remove"), true);
  });

  test("formats notes the activity filters understand", () => {
    assert.equal(reasonNote("Waste", "remove", 2), "Waste: 2");
    assert.equal(reasonNote("Damaged", "remove", 1), "Damaged: 1");
    assert.equal(reasonNote("Received", "add", 12), "Received 12");
    assert.equal(reasonNote("Count fix", "add", 3), "Count fix");
    assert.equal(reasonNote(null, "remove", 4), "Sold 4");
    assert.equal(reasonNote(null, "add", 4), "Received 4");
  });

  test("a queued change keeps the word it was saved with", () => {
    assert.equal(storedNote("Used", -5), "Used 5");
    assert.equal(storedNote("", -5), "Sold 5");
    assert.equal(storedNote("", 5), "Received 5");
    assert.equal(storedNote("Undo", 5), "Undo");
    assert.equal(storedNote("Waste", -2), "Waste: 2");
    assert.equal(storedNote("Count fix", -2), "Count fix");
  });
});

describe("csv", () => {
  test("round-trips quotes, commas and empty cells", () => {
    const text = toCsv(["name", "notes"], [["Milk, oat", 'say "hi"'], ["Tea", null]]);
    assert.deepEqual(parseCsv(text).map((row) => row.cells), [
      { name: "Milk, oat", notes: 'say "hi"' },
      { name: "Tea", notes: "" },
    ]);
  });

  test("neutralises formula-like text but keeps negative numbers", () => {
    const text = toCsv(["name", "qty"], [['=HYPERLINK("x")', -2], ["@cmd", 3], ["Milk", 1]]);
    assert.deepEqual(parseCsv(text).map((row) => row.cells), [
      { name: `'=HYPERLINK("x")`, qty: "-2" },
      { name: "'@cmd", qty: "3" },
      { name: "Milk", qty: "1" },
    ]);
  });

  test("skips empty lines, keeps the file's line numbers and handles CRLF", () => {
    assert.deepEqual(parseCsv("name,quantity\r\n\r\nCups,4\r\n,,\r\nTea,1\r\n"), [
      { line: 3, cells: { name: "Cups", quantity: "4" } },
      { line: 5, cells: { name: "Tea", quantity: "1" } },
    ]);
    assert.deepEqual(parseCsv(""), []);
  });
});

describe("nextUncounted", () => {
  const items = [{ itemID: "a" }, { itemID: "b" }, { itemID: "c" }, { itemID: "d" }];
  test("skips counted items after from", () => {
    assert.equal(nextUncounted(items, { b: "3", c: "" }, 0), 2);
  });
  test("wraps past the end and excludes from", () => {
    assert.equal(nextUncounted(items, { a: "1" }, 3), 1);
    assert.equal(nextUncounted(items, { a: "1", b: "1", c: "1" }, 3), null);
  });
  test("treats invalid entries as uncounted and returns null when all counted", () => {
    assert.equal(nextUncounted(items, { b: "1", c: "1", d: "-2" }, 1), 3);
    assert.equal(nextUncounted(items, { a: "0", b: "1", c: "1", d: "2" }, 0), null);
  });
});
