import { useState } from "react";
import { MinusIcon, PlusIcon } from "@phosphor-icons/react";
import type { InventoryItem } from "@/api";
import { useInventory } from "@/app/inventory-store";
import { useStockActions } from "@/app/use-stock-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { quantityOf } from "@/lib/dashboardStats";
import { reasonAllows, REASONS, type Direction, type Reason } from "@/lib/reasons";

type AdjustControlsProps = {
  item: InventoryItem;
  /** Pre-selects a reason, e.g. "Received" from Today's Receive action. */
  initialReason?: Reason | null;
};

export function AdjustControls({ item, initialReason = null }: AdjustControlsProps) {
  const { setQuantityOptimistic } = useStockActions();
  const { pendingIDs, offline } = useInventory();
  const [amount, setAmount] = useState("1");
  const [reason, setReason] = useState<Reason | null>(initialReason);
  const [error, setError] = useState("");
  // The cached row already includes taps still saving, so checks run against the number on screen.
  const current = quantityOf(item);
  const saving = Boolean(item.itemID && pendingIDs.has(item.itemID));

  function apply(direction: Direction) {
    const units = Number(amount);
    if (!Number.isInteger(units) || units < 1) {
      setError("Enter a whole number of 1 or more.");
      return;
    }
    if (direction === "remove" && units > current) {
      setError(`Only ${current} on hand.`);
      return;
    }
    setError("");
    setQuantityOptimistic(item, direction === "add" ? units : -units, reason);
  }

  return (
    <section aria-labelledby="adjust-heading" className="flex flex-col gap-3">
      <h3 id="adjust-heading" className="text-sm font-semibold">
        Adjust stock
      </h3>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="flex-1"
          disabled={current <= 0 || !reasonAllows(reason, "remove")}
          onClick={() => apply("remove")}
        >
          <MinusIcon />
          Remove
        </Button>
        <Input
          id="adjust-amount"
          type="number"
          min={1}
          step={1}
          inputMode="numeric"
          aria-label="Amount"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              apply(reason === "Received" ? "add" : "remove");
            }
          }}
          className="mx-auto h-10 w-20 touch:min-h-12 text-center text-base font-semibold tabular-nums"
        />
        <Button
          type="button"
          size="lg"
          className="flex-1"
          disabled={!reasonAllows(reason, "add")}
          onClick={() => apply("add")}
        >
          <PlusIcon />
          Add
        </Button>
      </div>
      <div className="flex flex-col gap-1.5">
        <span id="reason-label" className="text-xs text-muted-foreground">
          Reason (optional, saved with the change)
        </span>
        <ToggleGroup
          aria-labelledby="reason-label"
          value={reason ? [reason] : []}
          onValueChange={(value) => setReason((value[0] as Reason | undefined) ?? null)}
          variant="outline"
          size="sm"
          spacing={1}
          className="flex-wrap"
        >
          {REASONS.map((option) => (
            <ToggleGroupItem
              key={option}
              value={option}
              className="aria-pressed:border-primary/50 aria-pressed:bg-primary/12 aria-pressed:text-foreground"
            >
              {option}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <p className="min-h-4 text-xs text-destructive" role="alert">
        {error}
      </p>
      <p className="-mt-2 min-h-4 text-xs text-muted-foreground" role="status">
        {saving ? (offline ? "Saved on this phone. Sends when you're online." : "Saving…") : ""}
      </p>
    </section>
  );
}
