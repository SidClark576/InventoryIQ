import assert from "node:assert/strict";
import { test } from "node:test";
import { importRows } from "../../../frontend/src/lib/import-rows.ts";

const file = (count: number) => Array.from({ length: count }, (_, i) => ({ line: i + 2, cells: { name: `r${i}` } }));

test("a file goes out in batches, and errors carry the file's line numbers", async () => {
  const sizes: number[] = [];
  const progress: number[] = [];
  const result = await importRows(
    file(250),
    async (rows) => {
      sizes.push(rows.length);
      return { inserted: rows.length - 1, errors: [{ row: 1, field: "price", message: "bad" }] };
    },
    (done) => progress.push(done),
  );
  assert.deepEqual(sizes, [100, 100, 50]);
  assert.deepEqual(progress, [100, 200, 250]);
  assert.deepEqual([result.done, result.inserted, result.stopped], [250, 247, undefined]);
  assert.deepEqual(result.errors.map((error) => error.line), [2, 102, 202]);
});

test("a batch without an answer is sent again under the same key; the next batch gets a new one", async () => {
  const keys: string[] = [];
  const result = await importRows(
    file(150),
    async (rows, key) => {
      keys.push(key);
      if (keys.length === 1) throw new TypeError("Failed to fetch");
      return { inserted: rows.length };
    },
    () => undefined,
    0,
  );
  assert.equal(result.inserted, 150);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[1], keys[2]);
});

test("a refusal stops the import, is not repeated, and keeps what is already in", async () => {
  let calls = 0;
  const refusal = Object.assign(new Error("The Free plan holds 100 items."), { status: 402 });
  const result = await importRows(
    file(300),
    async (rows) => {
      calls += 1;
      if (calls === 2) throw refusal;
      return { inserted: rows.length };
    },
    () => undefined,
    0,
  );
  assert.deepEqual([calls, result.done, result.inserted, result.stopped], [2, 100, 100, refusal]);
});
