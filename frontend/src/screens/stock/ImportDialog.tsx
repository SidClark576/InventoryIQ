import { useEffect, useState } from "react";
import { DownloadSimpleIcon, UploadSimpleIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { ApiError, bulkImport } from "@/api";
import { useOrgShell } from "@/app/AppLayout";
import { useInventory } from "@/app/inventory-store";
import { TEXT_LINK_CLASS } from "@/components/text-link";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { parseCsv, type CsvRow } from "@/lib/csv";
import { importRows, type RowError } from "@/lib/import-rows";
import { cn } from "@/lib/utils";
import { errorText } from "@/lib/errors";
import { isNativeApp } from "@/native-app";

const MAX_ROWS = 5000;

/** 403/404 mean the import routes are not deployed for this API stage. */
export function isUnavailable(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 403 || err.status === 404);
}

/** Android's WebView ignores download links, so the app hands the file to the share sheet. */
async function shareTemplate() {
  try {
    const response = await fetch("/import-template.csv");
    const native = await import("@/native");
    await native.shareTextFile("import-template.csv", await response.text());
  } catch (err: unknown) {
    toast.error("Couldn't share the template", { description: errorText(err, "Try again.") });
  }
}

type ImportDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUnavailable: () => void;
};

export function ImportDialog({ open, onOpenChange, onUnavailable }: ImportDialogProps) {
  const { items, reloadItems, invalidateTransactions } = useInventory();
  const { plan } = useOrgShell();
  const [status, setStatus] = useState("");
  const [progress, setProgress] = useState(0);
  const [errors, setErrors] = useState<RowError[]>([]);
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setStatus("");
    setProgress(0);
    setErrors([]);
    setDone("");
  }, [open]);

  /** What is wrong with the whole file, checked before anything is sent. */
  function problemWith(rows: readonly CsvRow[]): string | null {
    if (rows.length === 0) return "That file has no rows to import.";
    if (!("name" in rows[0]!.cells)) return 'No "name" column found. The first line must list the columns, as in the template.';
    if (rows.length > MAX_ROWS) return `That file has ${rows.length} rows. Split it into files of up to ${MAX_ROWS}.`;
    if (plan && plan.items !== null && items.length + rows.length > plan.items) {
      return `That file has ${rows.length} rows, and your plan has room for ${Math.max(0, plan.items - items.length)} more items. Nothing was imported.`;
    }
    return null;
  }

  async function handleFile(file: File | undefined) {
    if (!file || busy) return;
    setErrors([]);
    setDone("");
    setProgress(0);
    const rows = parseCsv(await file.text());
    const problem = problemWith(rows);
    if (problem) {
      setStatus(problem);
      return;
    }
    setBusy(true);
    setStatus(`Importing ${rows.length} rows…`);
    const result = await importRows(rows, bulkImport, (sent) => {
      setProgress(Math.round((sent / rows.length) * 100));
      setStatus(`Imported ${sent} of ${rows.length} rows…`);
    });
    setBusy(false);
    if (result.stopped && result.done === 0 && isUnavailable(result.stopped)) {
      setStatus("Import isn't available on this workspace yet. Add items one at a time for now.");
      onUnavailable();
      return;
    }
    const failed = result.errors.length;
    const summary = `Imported ${result.inserted} item${result.inserted === 1 ? "" : "s"}${failed ? `, ${failed} failed` : ""}.`;
    setErrors(result.errors.slice(0, 20));
    void reloadItems();
    invalidateTransactions();
    if (result.stopped) {
      const reason = result.stopped instanceof TypeError ? "no connection" : errorText(result.stopped, "import failed");
      setStatus(`Stopped after ${result.done} of ${rows.length} rows (${reason.replace(/\.$/, "")}). Check Stock, then import a file with only the missing rows.`);
      if (result.inserted > 0) setDone(summary);
      toast.error("Import stopped before it finished", { description: summary });
      return;
    }
    setStatus("Done");
    setDone(summary);
    if (result.inserted === 0) toast.error(summary);
    else toast.success(summary);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next); // closing halfway would leave part of the file out
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import items</DialogTitle>
          <DialogDescription>
            Columns: name, category, quantity, price, lowStockThreshold, barcode. Only name is required. Each row becomes
            a new item.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <a
            href="/import-template.csv"
            download
            onClick={(event) => {
              if (!isNativeApp()) return;
              event.preventDefault();
              void shareTemplate();
            }}
            className={cn(TEXT_LINK_CLASS, "inline-flex items-center gap-2 self-start text-sm")}
          >
            <DownloadSimpleIcon />
            Download template
          </a>
          <label
            id="import-drop-zone"
            className="flex cursor-pointer flex-col items-center gap-2 rounded-3xl border border-dashed border-border px-6 py-8 text-center transition-colors focus-within:ring-[3px] focus-within:ring-ring/50 hover:bg-muted/40"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              void handleFile(event.dataTransfer.files[0]);
            }}
          >
            <UploadSimpleIcon className="size-8 text-muted-foreground" />
            <span className="text-sm text-muted-foreground">
              Drop a CSV here or <span className="font-medium text-foreground underline underline-offset-4">browse</span>
            </span>
            <input
              id="import-file-input"
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                // Clear the input so picking the same file again (e.g. after fixing it) fires change.
                event.target.value = "";
                void handleFile(file);
              }}
            />
          </label>
          {status ? (
            <div id="import-status" className="flex flex-col gap-2" aria-live="polite">
              <span id="import-status-text" className="text-sm">
                {status}
              </span>
              <div className="h-2 overflow-hidden rounded-full bg-muted">
                <div
                  id="import-progress-bar"
                  className="h-full w-full origin-left bg-primary transition-transform"
                  style={{ transform: `scaleX(${progress / 100})` }}
                />
              </div>
            </div>
          ) : null}
          {errors.length ? (
            <div id="import-errors" className="max-h-32 overflow-y-auto text-xs text-destructive">
              {errors.map((error) => (
                <p key={`${error.line}-${error.field}`}>
                  Line {error.line}: {error.field} {error.message}.
                </p>
              ))}
            </div>
          ) : null}
          {done ? (
            <p id="import-success" className="text-sm font-medium text-success">
              {done}
            </p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
