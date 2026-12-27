import { getAllItems, type InventoryItem, type OrgRecord } from "@/api";
import { getCurrentOrg, getSessionToken } from "@/session";

type Preload = { token: string; orgID: string; orgs: OrgRecord[] | null; items: Promise<InventoryItem[]> | null };

// Login loads these while its loading screen is up. The app shell takes each one once instead of asking again.
let preload: Preload | null = null;

/** The preload, unless it belongs to another login or store. */
function current(): Preload | null {
  return preload?.token === getSessionToken() && preload.orgID === getCurrentOrg() ? preload : null;
}

export function preloadStore(orgs: OrgRecord[] | null): Promise<InventoryItem[]> {
  const items = getAllItems();
  preload = { token: getSessionToken(), orgID: getCurrentOrg(), orgs, items };
  return items;
}

export function takeOrgs(): OrgRecord[] | null {
  const taken = current();
  const orgs = taken?.orgs ?? null;
  if (taken) taken.orgs = null;
  return orgs;
}

export function takeItems(): Promise<InventoryItem[]> | null {
  const taken = current();
  const items = taken?.items ?? null;
  if (taken) taken.items = null;
  return items;
}
