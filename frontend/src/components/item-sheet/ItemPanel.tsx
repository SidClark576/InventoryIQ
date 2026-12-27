import { useState } from "react";
import { TrashIcon } from "@phosphor-icons/react";
import type { InventoryItem } from "@/api";
import { useOrgShell } from "@/app/AppLayout";
import { useInventory } from "@/app/inventory-store";
import { useStockActions } from "@/app/use-stock-actions";
import { LevelGauge } from "@/components/charts/level-gauge";
import { RollingNumber } from "@/components/rolling-number";
import { ExpiryBadge, StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { expiryOf, priceOf, quantityOf, stockLevelOf, thresholdOf } from "@/lib/dashboardStats";
import { formatDay, formatMoney } from "@/lib/format";
import { AdjustControls } from "./AdjustControls";
import { ItemEditForm } from "./ItemEditForm";
import { ItemHistory } from "./ItemHistory";

type ItemPanelProps = {
  item: InventoryItem;
  onDeleted: () => void;
};

export function ItemPanel({ item, onDeleted }: ItemPanelProps) {
  const { deleteItems } = useStockActions();
  const { offline } = useInventory();
  const { canEdit } = useOrgShell();
  const [deleting, setDeleting] = useState(false);
  const quantity = quantityOf(item);
  const threshold = thresholdOf(item);
  const level = stockLevelOf(item);
  const itemID = item.itemID ?? "";

  async function remove() {
    setDeleting(true);
    const deleted = await deleteItems([item]);
    setDeleting(false);
    if (deleted.length) onDeleted();
  }

  return (
    <>
      <SheetHeader className="gap-1 pr-14 pb-2">
        <SheetDescription className="text-xs">{item.category || "Uncategorized"}</SheetDescription>
        <SheetTitle className="text-xl leading-tight font-semibold text-balance">{item.name || "Untitled item"}</SheetTitle>
      </SheetHeader>
      <div className="flex flex-col gap-6 px-6 pb-8">
        <div className="flex flex-col gap-3 rounded-3xl bg-muted/60 p-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <p className="flex flex-wrap items-baseline gap-2">
              <span id="item-quantity" className="font-heading text-[min(3.75rem,20vw)] leading-none max-md:leading-[1.15] font-semibold tracking-tight tabular-nums">
                <RollingNumber value={quantity} />
              </span>
              <span className="text-sm text-muted-foreground">on hand</span>
            </p>
            <div className="flex flex-col items-end gap-1.5">
              <StatusBadge level={level} />
              <ExpiryBadge item={item} />
            </div>
          </div>
          <LevelGauge quantity={quantity} threshold={threshold} level={level} className="bg-background" />
          <dl className="flex flex-wrap gap-x-6 gap-y-3 text-xs text-muted-foreground">
            <div>
              <dt>Alert at</dt>
              <dd className="text-sm font-medium text-foreground tabular-nums">{threshold}</dd>
            </div>
            <div>
              <dt>Unit price</dt>
              <dd className="text-sm font-medium text-foreground tabular-nums">{formatMoney(priceOf(item))}</dd>
            </div>
            <div>
              <dt>Value</dt>
              <dd className="text-sm font-medium text-foreground tabular-nums">
                {formatMoney(priceOf(item) * quantity)}
              </dd>
            </div>
            {expiryOf(item) ? (
              <div>
                <dt>Expires</dt>
                <dd className="text-sm font-medium text-foreground tabular-nums">{formatDay(expiryOf(item))}</dd>
              </div>
            ) : null}
          </dl>
        </div>

        {canEdit ? (
          <>
            <AdjustControls item={item} />
            <Separator />
            <ItemEditForm item={item} />
            <Separator />
          </>
        ) : null}
        {itemID ? <ItemHistory itemID={itemID} /> : null}
        {canEdit ? (
          <>
            <Separator />
            <Button
              type="button"
              variant="destructive"
              className="self-start"
              disabled={deleting || offline}
              onClick={() => void remove()}
            >
              <TrashIcon />
              {deleting ? "Deleting…" : "Delete item"}
            </Button>
          </>
        ) : null}
      </div>
    </>
  );
}
