import { toast } from "sonner";
import { adjustStock, ApiError, type InventoryItem } from "@/api";
import { isNativeApp } from "@/native-app";
import { errorText, isNetworkError } from "@/lib/errors";
import { createOutbox, UnreadableListError, type SendResult, type StockChange } from "@/lib/outbox";
import { reasonNote, type Reason } from "@/lib/reasons";
import { getUserEmail } from "@/session";

type OutboxEvents = {
  changed: () => void;
  saved: (change: StockChange, item: InventoryItem | null, applied: number) => void;
  unreachable: () => void;
  refused: (change: StockChange, status: number, problem: string) => void;
};

let events: OutboxEvents | null = null;
let write: (json: string) => Promise<void> = async () => {};
let writing = Promise.resolve();

export function listenToOutbox(listener: OutboxEvents): () => void {
  events = listener;
  return () => {
    if (events === listener) events = null;
  };
}

export function keepOutbox(writer: (json: string) => Promise<void>): void {
  write = writer;
}

export function changeNote({ reason, delta }: Pick<StockChange, "reason" | "delta">): string {
  if (reason === "Undo") return reason;
  return reasonNote((reason || null) as Reason | null, delta > 0 ? "add" : "remove", Math.abs(delta));
}

const SERVER_WITHOUT_DELTA = 428;
const TRY_LATER: ReadonlySet<number> = new Set([408, 425, SERVER_WITHOUT_DELTA, 429]);

function problemText(status: number, err: unknown): string {
  if (status === 403) return "You no longer have access to change this item.";
  if (status === 404 || status === 410) return "This item was deleted.";
  return errorText(err, "The server didn't accept it.");
}

async function send(change: StockChange): Promise<SendResult> {
  try {
    const { item, applied } = await adjustStock({ ...change, notes: changeNote(change) });
    events?.saved(change, item, applied);
    return { applied };
  } catch (err: unknown) {
    if (isNetworkError(err)) {
      events?.unreachable();
      return "offline";
    }
    if (!(err instanceof ApiError) || err.status >= 500 || TRY_LATER.has(err.status)) return "later";
    const unsure = change.attempted && err.status === 403;
    const problem = `${problemText(err.status, err)}${unsure ? " It may already be saved: check the stock." : ""}`;
    events?.refused(change, err.status, problem);
    return { problem };
  }
}

export const signedInUser = () => getUserEmail().trim().toLowerCase();

export const outbox = isNativeApp()
  ? createOutbox({
      store: (json) => {
        writing = writing
          .then(() => write(json))
          .catch((err: unknown) => {
            toast.error("This phone couldn't store your change", {
              id: "outbox-store",
              description:
                err instanceof UnreadableListError
                  ? "Earlier changes on this phone can't be read right now. Once this one is sent, close the app and open it again."
                  : "Keep the app open until you're online and it has been sent.",
            });
          });
      },
      send,
      user: signedInUser,
      onChange: () => events?.changed(),
    })
  : null;

type SavedStock = { user: string; orgID: string; at: number; items: InventoryItem[] };

let writingStock = Promise.resolve();

export async function readSavedStock(orgID: string): Promise<SavedStock | null> {
  const json = await (await import("@/native")).readStock();
  if (!json) return null;
  try {
    const saved = JSON.parse(json) as Partial<SavedStock>;
    const mine = saved.user === signedInUser() && saved.orgID === orgID && Array.isArray(saved.items);
    return mine ? (saved as SavedStock) : null;
  } catch {
    return null;
  }
}

export function writeSavedStock(orgID: string, at: number, items: readonly InventoryItem[]): void {
  const user = signedInUser();
  if (!user) return;
  writingStock = writingStock
    .then(async () => (await import("@/native")).writeStock(JSON.stringify({ user, orgID, at, items })))
    .catch(() => undefined);
}

export function forgetSavedStock(): void {
  if (outbox) writingStock = writingStock.then(async () => (await import("@/native")).deleteStock());
}
