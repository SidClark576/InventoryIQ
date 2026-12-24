import assert from "node:assert/strict";
import { test } from "node:test";
import { emailLinkRoute } from "../../../frontend/src/app/legacyHtml.ts";

test("invite and reset links keep their token", () => {
  assert.equal(emailLinkRoute("https://app.panindo.app/accept.html?token=a-b_1"), "/accept?token=a-b_1");
  assert.equal(emailLinkRoute("https://app.panindo.app/reset-password.html?token=x"), "/reset-password?token=x");
  assert.equal(emailLinkRoute("https://app.panindo.app/accept?token=x"), "/accept?token=x");
});

test("any other address is ignored", () => {
  for (const link of [
    "https://evil.example/accept.html?token=x",
    "http://app.panindo.app/accept.html?token=x",
    "https://app.panindo.app.evil.example/accept?token=x",
    "https://app.panindo.app/team",
    "app.panindo://accept?token=x",
    "not a link",
  ]) {
    assert.equal(emailLinkRoute(link), null, link);
  }
});
