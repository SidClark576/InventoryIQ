import { useState } from "react";
import { cn } from "@/lib/utils";

export function RollingNumber({ value, className }: { value: number; className?: string }) {
  const [shown, setShown] = useState({ value, roll: "" });
  if (shown.value !== value) {
    setShown({ value, roll: value > shown.value ? "slide-in-from-bottom-3" : "slide-in-from-top-3" });
  }
  return (
    <span
      key={shown.value}
      className={cn("inline-block", shown.roll && "duration-[180ms] fade-in-0 motion-safe:animate-in", shown.roll, className)}
    >
      {shown.value}
    </span>
  );
}
