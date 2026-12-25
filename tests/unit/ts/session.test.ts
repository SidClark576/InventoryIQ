import assert from "node:assert/strict";
import { test } from "node:test";

const store = new Map<string, string>();
Object.assign(globalThis, {
  sessionStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
  },
});
const session = await import("../../../frontend/src/session.ts");

test("the saved login comes back after a restart, and is gone after logout", () => {
  let saved: string | null = null;
  session.onSessionChange(() => {
    saved = session.readSession();
  });
  session.setSessionToken("token");
  session.setUserEmail("owner@example.com");
  session.setCurrentOrg("org");
  session.setCurrentOrgName("Store");
  session.setCurrentRole("owner");
  session.setCurrentCurrency("PHP");
  session.setInviteToken("invite");
  assert.ok(saved);

  store.clear();
  session.restoreSession(saved);
  assert.equal(session.getSessionToken(), "token");
  assert.equal(session.getUserEmail(), "owner@example.com");
  assert.equal(session.getCurrentOrg(), "org");
  assert.equal(session.getCurrentOrgName(), "Store");
  assert.equal(session.getCurrentRole(), "owner");
  assert.equal(session.getCurrentCurrency(), "PHP");
  assert.equal(session.getInviteToken() || "", "");

  session.clearSession();
  assert.equal(saved, null);
});
