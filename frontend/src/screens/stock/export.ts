import { toast } from "sonner";
import { toCsv } from "@/lib/csv";
import { errorText } from "@/lib/errors";
import { isNativeApp } from "@/native-app";
import { localDate, REPORT_HEADERS, type ReportGroup } from "@/lib/stock-report";

/** The paper sheet as CSV: a category heading row ("CAN GOODS:") before each group's rows. */
export function downloadReportCsv(groups: readonly ReportGroup[], asOf: Date, suffix = ""): void {
  const csv = toCsv(
    REPORT_HEADERS,
    groups.flatMap((group) => [
      [`${group.category.toUpperCase()}:`, "", "", "", "", "", ""],
      ...group.rows.map((row) => [row.name, row.category, row.description, row.price, row.starting, row.stockIn, row.now]),
    ]),
  );
  const name = `panindo_stock_report_${localDate(asOf)}${suffix}.csv`;
  if (isNativeApp()) {
    void import("@/native")
      .then((native) => native.shareTextFile(name, csv))
      .catch((err: unknown) => toast.error("Couldn't share the report", { description: errorText(err, "Try again.") }));
    return;
  }
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
