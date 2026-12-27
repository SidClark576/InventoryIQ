import { useEffect, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { BarcodeIcon, CaretRightIcon, CheckIcon } from "@phosphor-icons/react";
import { lookupBarcode, type InventoryItem } from "@/api";
import { useInventory } from "@/app/inventory-store";
import { ADDED_MS, useStockActions } from "@/app/use-stock-actions";
import { BarcodeScanDialog } from "@/components/barcode-scan-dialog";
import { Field, TEXTAREA_CLASS } from "@/components/field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { clearEditItem, getEditItem } from "@/session";
import { currencySymbol } from "@/lib/format";
import { cn } from "@/lib/utils";

type Draft = {
  name: string;
  category: string;
  quantity: string;
  threshold: string;
  price: string;
  barcode: string;
  description: string;
  expires: string;
};

const EMPTY: Draft = {
  name: "",
  category: "",
  quantity: "0",
  threshold: "10",
  price: "",
  barcode: "",
  description: "",
  expires: "",
};

function text(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

/** A Stock barcode scan leaves `{ name, category, barcode }` in sessionStorage before opening this sheet. */
function prefilled(): Draft {
  const raw = getEditItem();
  if (!raw) return EMPTY;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || "itemID" in parsed) return EMPTY;
    const prefill = parsed as Record<string, unknown>;
    return {
      ...EMPTY,
      name: text(prefill.name),
      category: text(prefill.category),
      barcode: text(prefill.barcode),
    };
  } catch {
    return EMPTY;
  }
}

type AddItemFormProps = {
  onDone: (created: InventoryItem | null) => void;
};

export function AddItemForm({ onDone }: AddItemFormProps) {
  const { categories, offline } = useInventory();
  const { createItem } = useStockActions();
  const [draft, setDraft] = useState<Draft>(prefilled);
  // One key per form: a retry after a lost response cannot create the item twice.
  const [idemKey] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [added, setAdded] = useState<InventoryItem | null>(null);
  const [more, setMore] = useState(draft.barcode !== "");
  const finish = useRef(onDone);
  finish.current = onDone;
  const [scanOpen, setScanOpen] = useState(false);

  // The prefill is single-use; clear it after the first read so a later empty add sheet starts blank.
  useEffect(() => clearEditItem(), []);

  useEffect(() => {
    if (!added) return;
    const timer = setTimeout(() => finish.current(added), ADDED_MS);
    return () => clearTimeout(timer);
  }, [added]);

  function refuse(id: string, text: string) {
    flushSync(() => {
      setProblem({ id, text });
      if (id === "n-threshold") setMore(true);
    });
    document.getElementById(id)?.focus();
  }

  const invalid = (id: string) =>
    problem?.id === id ? { "aria-invalid": true, "aria-describedby": "add-item-problem" } : undefined;
  const problemAt = (id: string) =>
    problem?.id === id ? (
      <p id="add-item-problem" role="alert" className="text-sm text-destructive">
        {problem.text}
      </p>
    ) : null;

  function patch(partial: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...partial }));
  }

  async function onCode(code: string): Promise<string | void> {
    const product = await lookupBarcode(code);
    setMore(true);
    if (!product) {
      patch({ barcode: code });
      return `No product found for ${code}. The barcode is filled in; add the rest by hand.`;
    }
    setDraft((current) => ({
      ...current,
      barcode: code,
      name: product.name ? String(product.name) : current.name,
      category: product.category ? String(product.category) : current.category,
    }));
    setScanOpen(false);
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = draft.name.trim();
    const quantity = Number(draft.quantity || 0);
    const threshold = Number(draft.threshold || 0);
    const price = Number(draft.price || 0);
    if (!name) return refuse("n-name", "Give the item a name.");
    if (!Number.isInteger(quantity) || quantity < 0) return refuse("n-quantity", "Quantity must be a whole number, 0 or more.");
    if (!Number.isInteger(threshold) || threshold < 0) return refuse("n-threshold", "Low-stock alert must be a whole number, 0 or more.");
    if (!Number.isFinite(price) || price < 0) return refuse("n-price", "Price must be 0 or more.");
    setProblem(null);
    setSaving(true);
    const created = await createItem(
      {
        name,
        category: draft.category.trim() || "Uncategorized",
        quantity,
        lowStockThreshold: threshold,
        price,
        barcode: draft.barcode.trim(),
        description: draft.description.trim(),
        expiresAt: draft.expires,
      },
      idemKey,
    );
    setSaving(false);
    setAdded(created);
  }

  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle className="text-xl font-semibold">Add item</SheetTitle>
        <SheetDescription>Scan a barcode to fill in what we can find.</SheetDescription>
      </SheetHeader>
      <form className="grid grid-cols-[repeat(auto-fit,minmax(max(8rem,40%),1fr))] gap-x-3 gap-y-4 px-6 pb-8" onSubmit={(event) => void onSubmit(event)} noValidate>
        <Field id="n-name" label="Name" className="col-span-full">
          <div className="flex flex-wrap gap-2">
            <Input
              id="n-name"
              autoFocus
              className="flex-[1_1_8rem]"
              value={draft.name}
              placeholder="e.g. Lucky Me Beef Mami"
              onChange={(event) => patch({ name: event.target.value })}
              {...invalid("n-name")}
            />
            <Button type="button" variant="outline" onClick={() => setScanOpen(true)}>
              <BarcodeIcon />
              Scan
            </Button>
          </div>
          {problemAt("n-name")}
        </Field>
        <Field id="n-quantity" label="On hand">
          <Input
            id="n-quantity"
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            className="tabular-nums"
            value={draft.quantity}
            onChange={(event) => patch({ quantity: event.target.value })}
            {...invalid("n-quantity")}
          />
          {problemAt("n-quantity")}
        </Field>
        <Field id="n-price" label={`Unit price (${currencySymbol()})`}>
          <Input
            id="n-price"
            type="number"
            min={0}
            step="0.01"
            inputMode="decimal"
            placeholder="0.00"
            className="tabular-nums"
            value={draft.price}
            onChange={(event) => patch({ price: event.target.value })}
            {...invalid("n-price")}
          />
          {problemAt("n-price")}
        </Field>
        <Button
          type="button"
          variant="ghost"
          aria-expanded={more}
          aria-controls="add-item-more"
          className="col-span-full -mx-3 justify-self-start"
          onClick={() => setMore((open) => !open)}
        >
          <CaretRightIcon aria-hidden className={cn("transition-transform motion-reduce:transition-none", more && "rotate-90")} />
          More details
        </Button>
        <div id="add-item-more" hidden={!more} className="col-span-full grid grid-cols-[repeat(auto-fit,minmax(max(8rem,40%),1fr))] gap-x-3 gap-y-4">
          <Field id="n-barcode" label="Barcode" className="col-span-full">
            <Input
              id="n-barcode"
              inputMode="numeric"
              autoComplete="off"
              value={draft.barcode}
              placeholder="Optional"
              onChange={(event) => patch({ barcode: event.target.value })}
            />
          </Field>
          <Field id="n-threshold" label="Low-stock alert at">
            <Input
              id="n-threshold"
              type="number"
              min={0}
              step={1}
              inputMode="numeric"
              className="tabular-nums"
              value={draft.threshold}
              onChange={(event) => patch({ threshold: event.target.value })}
              {...invalid("n-threshold")}
            />
            {problemAt("n-threshold")}
          </Field>
          <Field id="n-category" label="Category">
            <Input
              id="n-category"
              list="add-item-categories"
              autoComplete="off"
              placeholder="e.g. Noodles"
              value={draft.category}
              onChange={(event) => patch({ category: event.target.value })}
            />
            <datalist id="add-item-categories">
              {categories.map((category) => (
                <option key={category} value={category} />
              ))}
            </datalist>
          </Field>
          <Field id="n-expires" label="Expires" className="col-span-full">
            <Input
              id="n-expires"
              type="date"
              className="tabular-nums"
              value={draft.expires}
              onChange={(event) => patch({ expires: event.target.value })}
            />
          </Field>
          <Field id="n-description" label="Size / description" className="col-span-full">
            <textarea
              id="n-description"
              className={TEXTAREA_CLASS}
              placeholder="e.g. 55g"
              value={draft.description}
              onChange={(event) => patch({ description: event.target.value })}
            />
          </Field>
        </div>
        <div className="col-span-full flex flex-wrap gap-2">
          <Button type="submit" size="lg" className={cn("flex-1", (saving || added) && "disabled:opacity-100")} disabled={saving || added !== null || offline}>
            {added ? <CheckIcon aria-hidden weight="bold" className="motion-safe:animate-in zoom-in-50" /> : null}
            {added ? "Added" : saving ? "Adding…" : offline ? "Needs internet" : "Add item"}
          </Button>
          <Button type="button" size="lg" variant="outline" onClick={() => onDone(null)}>
            Cancel
          </Button>
        </div>
      </form>
      <BarcodeScanDialog
        open={scanOpen}
        onOpenChange={setScanOpen}
        description="Fill in this item from its barcode."
        onCode={onCode}
      />
    </>
  );
}
