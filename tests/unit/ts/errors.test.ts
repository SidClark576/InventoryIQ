import assert from "node:assert/strict";
import { test } from "node:test";
import { errorText, isNetworkError } from "../../../frontend/src/lib/errors.ts";

test("errorText uses the Error message, else the fallback", () => {
  assert.equal(errorText(new Error("Boom"), "Fallback"), "Boom");
  assert.equal(errorText(new Error(""), "Fallback"), "Fallback");
  assert.equal(errorText("not an error", "Fallback"), "Fallback");
  assert.equal(errorText(null), "");
});

test("no signal reads as plain words in the app, and other errors are not mistaken for it", (t) => {
  Object.assign(globalThis, { Capacitor: { isNativePlatform: () => true } });
  t.after(() => Reflect.deleteProperty(globalThis, "Capacitor"));
  for (const err of [new TypeError("Failed to fetch"), new TypeError("Load failed"), new DOMException("signal timed out", "TimeoutError")]) {
    assert.match(errorText(err, "Fallback"), /^No internet connection/);
  }
  assert.equal(errorText(new Error("Boom"), "Fallback"), "Boom");
  assert.equal(isNetworkError(new TypeError("x is not a function")), false);
  assert.equal(isNetworkError(new Error("Failed to fetch items")), false);
});

test("on the website no signal keeps the browser's own message", () => {
  assert.equal(errorText(new TypeError("Failed to fetch"), "Fallback"), "Failed to fetch");
});
