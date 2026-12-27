import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

// Logo B "Stocked": a P of 9 rounded boxes on a 3x4 grid (docs/brand/b-symbol.svg), bottom shelf first.
// index.html has the same boxes for the first paint.
export const CELLS = [
  [48, 188],
  [48, 132], [104, 132], [160, 132],
  [48, 76], [160, 76],
  [48, 20], [104, 20], [160, 20],
] as const;

/** `loading`: "stock" restacks the boxes (full screens), "ripple" dims them in turn (inside buttons). */
export function BrandMark({ className, loading }: { className?: string; loading?: "stock" | "ripple" }) {
  return (
    <svg viewBox="0 0 256 256" aria-hidden className={cn("size-7 shrink-0 fill-primary", loading && `brand-${loading}`, className)}>
      {CELLS.map(([x, y], n) => (
        <rect key={`${x}-${y}`} x={x} y={y} width="48" height="48" rx="8" style={{ "--n": n } as CSSProperties} />
      ))}
    </svg>
  );
}
