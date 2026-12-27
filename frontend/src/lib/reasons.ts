/**
 * Stock change reasons. The backend has no reason field: the reason travels in the
 * free-text `notes` of PUT /items/{id}, and the server derives stock_in / stock_out
 * from the quantity difference.
 */
export const REASONS = ["Sold", "Waste", "Damaged", "Received", "Count fix"] as const;

export type Reason = (typeof REASONS)[number];

export type Direction = "add" | "remove";

const REMOVE_ONLY: readonly Reason[] = ["Sold", "Waste", "Damaged"];

export function reasonAllows(reason: Reason | null, direction: Direction): boolean {
  if (!reason || reason === "Count fix") return true;
  if (reason === "Received") return direction === "add";
  return direction === "remove" && REMOVE_ONLY.includes(reason);
}

export function reasonNote(reason: Reason | null, direction: Direction, amount: number): string {
  return storedNote(reason ?? "", direction === "add" ? amount : -amount);
}

export function storedNote(reason: string, delta: number): string {
  const amount = Math.abs(delta);
  const effective = reason || (delta > 0 ? "Received" : "Sold");
  if (effective === "Undo" || effective === "Count fix") return effective;
  if (effective === "Waste" || effective === "Damaged") return `${effective}: ${amount}`;
  return `${effective} ${amount}`;
}
