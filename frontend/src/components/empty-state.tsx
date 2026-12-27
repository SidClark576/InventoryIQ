import type { ReactNode } from "react";
import { CELLS } from "@/components/brand-mark";
import { cn } from "@/lib/utils";

const STOCKED = 4;

export function EmptyState({ text, className, children }: { text: string; className?: string; children?: ReactNode }) {
  return (
    <div className={cn("flex flex-col items-center gap-4 px-6 py-12 text-center", className)}>
      <svg data-empty-art aria-hidden viewBox="40 12 176 232" className="h-20 shrink-0 fill-primary stroke-primary">
        {CELLS.map(([x, y], n) => (
          <rect
            key={`${x}-${y}`}
            x={x}
            y={y}
            width="48"
            height="48"
            rx="8"
            strokeWidth="5"
            className={n < STOCKED ? undefined : "fill-none opacity-50 [stroke-dasharray:14_10]"}
          />
        ))}
      </svg>
      <p className="max-w-xs font-medium text-balance">{text}</p>
      {children}
    </div>
  );
}
