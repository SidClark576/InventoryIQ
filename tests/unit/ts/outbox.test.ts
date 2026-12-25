import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import { createOutbox, openKeptList, TOO_OLD, UnreadableListError, withChanges, type NewChange, type SendResult, type StockChange } from "../../../frontend/src/lib/outbox.ts";

const DAY = 24 * 60 * 60 * 1000;
const settle = () => new Promise((resolve) => setImmediate(resolve));
const change = (delta: number, extra: Partial<NewChange> = {}): NewChange => ({
  user: "ana@x.ph", orgID: "store", itemID: "milo", name: "Milo", reason: "", delta, ...extra,
});

function setup(answer: (sent: StockChange) => SendResult | Promise<SendResult> = (entry) => ({ applied: entry.delta })) {
  const sent: StockChange[] = [];
  const phone = { json: "[]", user: "ana@x.ph" };
  const make = () => createOutbox({
    store: (json) => { phone.json = json; },
    send: async (entry) => (sent.push(entry), answer(entry)),
    user: () => phone.user,
    onChange: () => {},
  });
  const reopen = () => {
    const outbox = make();
    outbox.restore(phone.json);
    return outbox;
  };
  return { sent, phone, outbox: make(), reopen };
}

describe("createOutbox", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-25T00:00:00Z") }));
  afterEach(() => mock.timers.reset());

  test("quick taps merge into one change, stored on the phone from the first tap", async () => {
    const { outbox, sent, phone } = setup();
    outbox.add(change(-1));
    assert.equal(JSON.parse(phone.json)[0].delta, -1);
    outbox.add(change(-1));
    outbox.add(change(-1, { reason: "Waste" }));
    mock.timers.tick(1000);
    await settle();
    assert.deepEqual(sent.map((entry) => [entry.delta, entry.reason]), [[-2, ""], [-1, "Waste"]]);
    assert.equal(phone.json, "[]");
  });

  test("taps that cancel out leave nothing to send", async () => {
    const { outbox, sent } = setup();
    outbox.add(change(1));
    assert.equal(outbox.add(change(-1)).delta, 0);
    mock.timers.tick(1000);
    await settle();
    assert.deepEqual([sent, outbox.list()], [[], []]);
  });

  test("offline changes survive closing the app and go out in order with the same keys", async () => {
    let online = false;
    const { outbox, sent, reopen } = setup(() => (online ? { applied: 0 } : "offline"));
    outbox.add(change(-3));
    outbox.add(change(5, { itemID: "rice" }));
    mock.timers.tick(1000);
    await settle();
    assert.equal(sent.length, 1, "stops at the first one that can't get through");
    const again = reopen();
    assert.equal(again.list().length, 2);
    online = true;
    await again.drain();
    assert.deepEqual(sent.slice(1).map((entry) => entry.delta), [-3, 5]);
    assert.equal(sent[0]!.key, sent[1]!.key);
    assert.deepEqual(again.list(), []);
  });

  test("a tap while its item is being sent becomes a new change", async () => {
    let finish = (_: SendResult) => {};
    const { outbox, sent } = setup(() => new Promise<SendResult>((resolve) => (finish = resolve)));
    const first = outbox.add(change(-1));
    mock.timers.tick(1000);
    await settle();
    const second = outbox.add(change(-1));
    assert.notEqual(second.key, first.key);
    finish({ applied: -1 });
    await settle();
    assert.deepEqual(outbox.list().map((entry) => entry.key), [second.key]);
    mock.timers.tick(1000);
    await settle();
    finish({ applied: -1 });
    await settle();
    assert.deepEqual(sent.map((entry) => entry.delta), [-1, -1]);
  });

  test("one change the server fails on doesn't block the others", async () => {
    const { outbox } = setup((entry) => (entry.itemID === "milo" ? "later" : { applied: entry.delta }));
    outbox.add(change(-1));
    outbox.add(change(-1, { itemID: "rice" }));
    await outbox.flush();
    assert.deepEqual(outbox.list().map((entry) => [entry.itemID, entry.problem]), [["milo", undefined]]);
  });

  test("a refused change waits for the user, who can try again or discard it", async () => {
    let answer: SendResult = { problem: "Deleted" };
    const { outbox, sent, reopen } = setup(() => answer);
    const { key } = outbox.add(change(-1));
    await outbox.flush();
    await outbox.drain();
    assert.equal(sent.length, 1, "not sent again on its own");
    assert.equal(reopen().list()[0]!.problem, "Deleted");
    answer = { applied: -1 };
    outbox.retry(key);
    await settle();
    assert.deepEqual(outbox.list(), []);
    answer = { problem: "Deleted" };
    const other = outbox.add(change(-2));
    await outbox.flush();
    const [refused] = outbox.list();
    outbox.remove(other.key);
    assert.deepEqual(outbox.list(), []);
    outbox.putBack(refused!);
    outbox.putBack(refused!);
    assert.deepEqual(reopen().list(), [refused], "a discard taken back is stored again, still waiting for the user");
    const before = sent.length;
    await outbox.flush();
    assert.equal(sent.length, before);
  });

  test("a refused change takes its waiting undo along, so trying that undo can't remove stock never added", async () => {
    let answer: SendResult = "offline";
    const { outbox, sent } = setup(() => answer);
    const first = outbox.add(change(4));
    await outbox.flush();
    assert.equal(outbox.undo(first)?.delta, -4);
    answer = { problem: "No access" };
    await outbox.flush();
    assert.deepEqual(outbox.list().map((entry) => [entry.delta, entry.problem]), [[4, "No access"]]);
    outbox.remove(first.key);
    assert.deepEqual([outbox.list(), sent.map((entry) => entry.delta)], [[], [4, 4]]);
  });

  test("undo deletes a change that was never sent", async () => {
    const { outbox, sent } = setup();
    assert.equal(outbox.undo(outbox.add(change(-1))), null);
    await outbox.flush();
    assert.deepEqual([outbox.list(), sent], [[], []]);
  });

  test("undo after a lost answer sends the opposite too, because the server may have saved it", async () => {
    let online = false;
    const { outbox, sent } = setup((entry) => (online ? { applied: entry.delta } : "offline"));
    const first = outbox.add(change(-1));
    await outbox.flush();
    outbox.undo(first);
    assert.equal(withChanges(10, outbox.list()), 10);
    online = true;
    await outbox.flush();
    assert.deepEqual(sent.map((entry) => entry.delta), [-1, -1, 1]);
  });

  test("undo takes back what the server applied, whether it was saved before or after the undo", async () => {
    let online = true;
    const { outbox, sent } = setup((entry) => (online ? { applied: Math.max(entry.delta, -3) } : "offline"));
    const before = outbox.add(change(-5));
    await outbox.flush();
    assert.equal(outbox.undo(before)?.delta, 3);
    await outbox.flush();
    online = false;
    const after = outbox.add(change(-5));
    await outbox.flush();
    outbox.undo(after);
    online = true;
    await outbox.flush();
    assert.deepEqual(sent.map((entry) => entry.delta), [-5, 3, -5, -5, 3]);
  });

  test("changes to one item keep their order when the server fails on the first", async () => {
    let busy = true;
    const { outbox, sent } = setup((entry) => (busy ? "later" : { applied: entry.delta }));
    outbox.add(change(5, { reason: "Received" }));
    outbox.add(change(-5, { reason: "Used" }));
    await outbox.flush();
    assert.deepEqual(sent.map((entry) => entry.delta), [5]);
    busy = false;
    await outbox.drain();
    assert.deepEqual(sent.map((entry) => entry.delta), [5, 5, -5]);
  });

  test("a change older than 7 days asks first, then goes out", async () => {
    const { outbox, sent } = setup();
    const { key } = outbox.add(change(-1));
    mock.timers.setTime(Date.now() + 8 * DAY);
    await outbox.flush();
    assert.equal(outbox.list()[0]!.problem, TOO_OLD);
    outbox.retry(key);
    await settle();
    assert.equal(sent.length, 1);
  });

  test("an undone change older than 7 days still goes out with its undo, because the server may have saved it", async () => {
    let lost = true;
    const { outbox, sent } = setup((entry) => (lost ? "offline" : { applied: entry.delta }));
    const added = outbox.add(change(5));
    await outbox.flush();
    outbox.undo(added);
    mock.timers.setTime(Date.now() + 8 * DAY);
    lost = false;
    await outbox.flush();
    assert.deepEqual(sent.map((entry) => entry.delta), [5, 5, -5]);
    assert.deepEqual(outbox.list(), []);
  });

  test("someone else signing in on the phone never sends or sees these changes", async () => {
    const { outbox, sent, phone } = setup();
    outbox.add(change(-1));
    phone.user = "ben@x.ph";
    await outbox.flush();
    assert.deepEqual([outbox.list(), sent], [[], []]);
    outbox.forget();
    phone.user = "ana@x.ph";
    await outbox.drain();
    assert.equal(sent.length, 1);
  });

  test("damaged saved entries are skipped", () => {
    const { outbox } = setup();
    outbox.restore('[null, {"key":"x"}]');
    assert.deepEqual(outbox.list(), []);
  });
});

test("a kept list that can't be read is never overwritten", async () => {
  const written: string[] = [];
  const write = async (json: string) => void written.push(json);
  const restored: string[] = [];
  const restore = (json: string) => void restored.push(json);
  const blocked = await openKeptList(() => Promise.reject(new Error("keystore")), write, restore);
  await assert.rejects(blocked("[1]"), UnreadableListError);
  assert.deepEqual([written, restored], [[], []]);
  const empty = await openKeptList(async () => null, write, restore);
  await empty("[2]");
  const kept = await openKeptList(async () => "[2]", write, restore);
  await kept("[3]");
  assert.deepEqual([written, restored], [["[2]", "[3]"], ["[2]"]]);
});

test("withChanges stops at zero after each change, like the server", () => {
  const entries = [change(-3), change(2)] as StockChange[];
  assert.equal(withChanges(1, entries), 2);
  assert.equal(withChanges(10, entries), 9);
});
