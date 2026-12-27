// Android app only: Google Play subscriptions. Load it with a dynamic import behind isNativeApp().
import { NativePurchases, PURCHASE_TYPE } from "@capgo/native-purchases";
import { activateSubscription } from "@/api";
import { pickOffers, PRODUCTS, type Offer } from "@/lib/plans";

const SUBS = { productType: PURCHASE_TYPE.SUBS };
const PURCHASED = "1";

/** Ties a purchase to one store. Billing.mjs computes the same value and refuses any other. */
async function storeAccount(orgID: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(orgID));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function purchasesFor(orgID: string) {
  const { purchases } = await NativePurchases.getPurchases({ ...SUBS, appAccountToken: await storeAccount(orgID) });
  return purchases.filter((purchase) => purchase.purchaseToken && purchase.purchaseState === PURCHASED);
}

export async function loadOffers(): Promise<Offer[]> {
  const { products } = await NativePurchases.getProducts({ ...SUBS, productIdentifiers: Object.values(PRODUCTS) });
  return pickOffers(products);
}

/** Opens Google's payment sheet, then has the server check the purchase. False when the user closed the sheet. */
export async function subscribe(orgID: string, offer: Offer, renews: boolean): Promise<boolean> {
  const [current] = await purchasesFor(orgID);
  if (current?.productIdentifier === PRODUCTS[offer.plan]) {
    // Already paid, but the server never heard of it.
    await activateSubscription(orgID, current.purchaseToken ?? "");
    return true;
  }
  if (renews && !current) {
    throw new Error("Another Google account pays for this store's plan. Cancel it there first, then upgrade here.");
  }
  let token: string | undefined;
  try {
    const purchase = await NativePurchases.purchaseProduct({
      ...SUBS,
      productIdentifier: PRODUCTS[offer.plan],
      planIdentifier: offer.basePlan,
      offerToken: offer.offerToken,
      appAccountToken: await storeAccount(orgID),
      // The server acknowledges after it has saved the plan, so a purchase that never reaches it is refunded by Google.
      autoAcknowledgePurchases: false,
      // An upgrade replaces the old subscription; without this the store would pay for both.
      ...(current
        ? {
            oldPurchaseToken: current.purchaseToken,
            oldProductIdentifier: current.productIdentifier,
            replacementMode: "CHARGE_PRORATED_PRICE" as const,
          }
        : {}),
    });
    token = purchase.purchaseToken;
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    if (code === "USER_CANCELED") return false;
    if (code === "PURCHASE_PENDING") {
      throw new Error("Google Play is waiting for your payment. Your plan starts once it goes through.");
    }
    if (code === "ITEM_ALREADY_OWNED") {
      throw new Error("This Google account already has this subscription, for another store or with a payment problem. Check it in Google Play.");
    }
    throw err;
  }
  if (!token) throw new Error("Google Play sent no receipt. Tap Restore purchase in a minute.");
  await activateSubscription(orgID, token);
  return true;
}

/**
 * Reports purchases this phone's Google account already made for the store. False when there are none.
 * `newOnly` skips those the server has already acknowledged.
 */
export async function syncPurchases(orgID: string, newOnly = false): Promise<boolean> {
  const purchases = (await purchasesFor(orgID)).filter((purchase) => !newOnly || !purchase.isAcknowledged);
  for (const purchase of purchases) await activateSubscription(orgID, purchase.purchaseToken ?? "");
  return purchases.length > 0;
}

export async function manageSubscription(): Promise<void> {
  await NativePurchases.manageSubscriptions();
}
