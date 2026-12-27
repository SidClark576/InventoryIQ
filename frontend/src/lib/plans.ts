/** Product IDs in Play Console, mirrored by PLAN_BY_PRODUCT in lambda/Billing.mjs. */
export const PRODUCTS = { pro: "panindo_pro", business: "panindo_business" } as const;
export type PaidPlan = keyof typeof PRODUCTS;
export const PLAN_NAMES = { free: "Free", pro: "Pro", business: "Business" } as const;
export type Period = "month" | "year";

type StorePeriod = { numberOfUnits: number; unitString?: string };
/** The fields used from the store plugin's Product: one row per base plan and offer. */
export type StoreRow = {
  /** The base plan id. */
  identifier: string;
  /** The Play product id. */
  planIdentifier?: string;
  offerToken?: string;
  priceString: string;
  subscriptionPeriod?: StorePeriod;
  introductoryPrice?: { price: number; subscriptionPeriod: StorePeriod } | null;
};

export type Offer = {
  plan: PaidPlan;
  period: Period;
  price: string;
  /** "14-day" when Google offers this account a free trial. */
  trial: string;
  basePlan: string;
  offerToken?: string;
};

/** One offer per plan and period. Google lists a trial only to accounts that can still have it, so a trial wins. */
export function pickOffers(rows: StoreRow[]): Offer[] {
  const best = new Map<string, Offer>();
  for (const row of rows) {
    const plan = (Object.keys(PRODUCTS) as PaidPlan[]).find((key) => PRODUCTS[key] === row.planIdentifier);
    const period = row.subscriptionPeriod?.unitString;
    if (!plan || (period !== "month" && period !== "year")) continue;
    const intro = row.introductoryPrice?.price === 0 ? row.introductoryPrice.subscriptionPeriod : undefined;
    const trial = intro ? `${intro.numberOfUnits}-${intro.unitString ?? "day"}` : "";
    const key = `${plan}:${period}`;
    if (!best.has(key) || (trial && !best.get(key)?.trial)) {
      best.set(key, { plan, period, price: row.priceString, trial, basePlan: row.identifier, offerToken: row.offerToken });
    }
  }
  return [...best.values()];
}
