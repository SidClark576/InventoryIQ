import type { InventoryItem } from "@/api";
import { quantityAfterOf, type Transaction } from "./activity.ts";
import { quantityOf } from "./dashboardStats.ts";

export type StartStep = { id: "add" | "count" | "sell"; done: boolean };

type StoreState = {
  canEdit: boolean;
  itemsReady: boolean;
  txReady: boolean;
  items: readonly InventoryItem[];
  transactions: readonly Transaction[];
};

const FULL_ACTIVITY_PAGE = 200;
const SETUP_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function startSteps({ canEdit, itemsReady, txReady, items, transactions }: StoreState, now = Date.now()): StartStep[] | null {
  if (!canEdit || !itemsReady || !txReady || transactions.length >= FULL_ACTIVITY_PAGE) return null;
  if (transactions.some((tx) => tx.changeType === "stock_out")) return null;
  if (transactions.some((tx) => now - Date.parse(tx.createdAt ?? "") > SETUP_WEEK_MS)) return null;
  const counted = items.some((item) => quantityOf(item) > 0) || transactions.some((tx) => Number(quantityAfterOf(tx)) > 0);
  return [
    { id: "add", done: items.length > 0 },
    { id: "count", done: counted },
    { id: "sell", done: false },
  ];
}
