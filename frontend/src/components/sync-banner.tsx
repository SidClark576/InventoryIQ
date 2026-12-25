import { useState } from "react";
import { CloudSlashIcon, WarningIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { useInventory } from "@/app/inventory-store";
import { changeNote, outbox } from "@/app/offline";
import { useOverlayHistory } from "@/hooks/use-overlay-history";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { plural } from "@/lib/format";
import type { StockChange } from "@/lib/outbox";

const WHEN = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function SyncBanner({ canEdit }: { canEdit: boolean }) {
  const { offline, stockAt, waiting } = useInventory();
  const [open, setOpen] = useState(false);
  const refused = waiting.filter((change) => change.problem);
  const unsent = waiting.length - refused.length;
  const listOpen = open && refused.length > 0;
  useOverlayHistory(listOpen, () => setOpen(false));
  if (!outbox) return null;
  const queue = outbox;
  const discard = (change: StockChange) => {
    queue.remove(change.key);
    toast(`${change.name}: change discarded`, {
      id: change.key,
      action: { label: "Undo", onClick: () => queue.putBack(change) },
      duration: 10_000,
    });
  };

  return (
    <>
      <div role="status">
        {offline ? (
          <p className="mb-4 flex items-start gap-2 rounded-2xl border border-border bg-muted/50 px-4 py-2 text-sm">
            <CloudSlashIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>
              <strong className="font-medium">Offline.</strong>{" "}
              {stockAt ? `Showing stock from ${WHEN.format(stockAt)}. ` : ""}
              {unsent
                ? `${plural(unsent, "change")} will send when you're online.`
                : canEdit && stockAt
                  ? "You can still add and remove stock."
                  : ""}
            </span>
          </p>
        ) : null}
      </div>
      {refused.length ? (
        <div role="alert" className="mb-4 flex items-center gap-2 rounded-2xl border border-destructive/40 px-4 py-2 text-sm">
          <WarningIcon aria-hidden className="size-4 shrink-0 text-destructive" />
          <span className="mr-auto">
            {plural(refused.length, "change")} {refused.length === 1 ? "needs" : "need"} attention
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
            Review
          </Button>
        </div>
      ) : null}
      <Dialog open={listOpen} onOpenChange={setOpen}>
        <DialogContent
          className="max-h-[90svh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-lg"
          finalFocus={() => (refused.length ? true : document.getElementById("main"))}
        >
          <DialogHeader>
            <DialogTitle>Needs attention</DialogTitle>
            <DialogDescription>Choose what to do with each stock change.</DialogDescription>
          </DialogHeader>
          <ul className="-m-1 min-h-0 divide-y divide-border overflow-y-auto p-1">
            {refused.map((change) => (
              <li key={change.key} className="flex flex-col gap-2 py-3 text-sm first:pt-0 last:pb-0">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate font-medium">{change.name}</span>
                  <span className="font-semibold tabular-nums">
                    {change.delta > 0 ? `+${change.delta}` : `−${-change.delta}`}
                  </span>
                </div>
                <p className="text-muted-foreground">
                  {changeNote(change)}, {WHEN.format(new Date(change.at))}. {change.problem}
                </p>
                <div className="flex gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => queue.retry(change.key)}>
                    Try again
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => discard(change)}>
                    Discard
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </>
  );
}
