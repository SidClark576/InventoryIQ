import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  hasOverlayFlag,
  shouldPopHistoryOnUiClose,
  withOverlayFlag,
  withoutOverlayFlag,
} from "../../../frontend/src/lib/overlay-history.ts";

describe("overlay history", () => {
  test("push keeps the router state and marks the overlay", () => {
    const next = withOverlayFlag({ idx: 2, key: "abc" });
    assert.equal(next.idx, 2);
    assert.equal(next.key, "abc");
    assert.equal(next.iqOverlay, true);
  });

  test("a missing or plain router state is not an overlay entry", () => {
    assert.equal(hasOverlayFlag(null), false);
    assert.equal(hasOverlayFlag({ idx: 1 }), false);
    assert.equal(hasOverlayFlag({ iqOverlay: true }), true);
  });

  test("UI close pops history only when this overlay pushed it", () => {
    assert.equal(shouldPopHistoryOnUiClose(false, { iqOverlay: true }), true);
    assert.equal(shouldPopHistoryOnUiClose(true, { iqOverlay: true }), false);
    assert.equal(shouldPopHistoryOnUiClose(false, { idx: 1 }), false);
  });

  test("dropping the flag keeps the router state", () => {
    const next = withoutOverlayFlag({ idx: 2, iqOverlay: true });
    assert.equal(next.idx, 2);
    assert.equal("iqOverlay" in next, false);
  });
});
