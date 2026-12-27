import { useNavigate } from "react-router";
import { CheckIcon } from "@phosphor-icons/react";
import { useSheetParams } from "@/app/use-sheet-params";
import { Button } from "@/components/ui/button";
import type { StartStep } from "@/lib/start-steps";
import { cn } from "@/lib/utils";

const STEP_TEXT: Record<StartStep["id"], { title: string; how: string; action: string }> = {
  add: { title: "Add your items", how: "Scan a barcode or type a name.", action: "Add your first item" },
  count: { title: "Count what you have", how: "Set how many of each are on the shelf.", action: "Count your stock" },
  sell: { title: "Record what sells", how: "Tap − when you sell and + when you restock.", action: "Record a sale" },
};

export function StartSteps({ steps }: { steps: readonly StartStep[] }) {
  const navigate = useNavigate();
  const { openNew } = useSheetParams();
  const next = steps.find((step) => !step.done)?.id ?? "add";

  return (
    <section aria-labelledby="start-steps-heading" className="rounded-3xl border border-border bg-card">
      <h2 id="start-steps-heading" className="px-5 py-4 font-heading text-lg font-semibold">
        3 steps to start
      </h2>
      <ol>
        {steps.map(({ id, done }, index) => (
          <li key={id} className="flex items-center gap-3 border-t border-border px-5 py-4">
            <span
              className={cn(
                "flex size-8 shrink-0 items-center justify-center rounded-full border-2 border-primary text-sm font-semibold tabular-nums",
                done && "bg-primary text-primary-foreground",
              )}
            >
              {done ? <CheckIcon aria-hidden weight="bold" className="size-4" /> : index + 1}
            </span>
            <div className="min-w-0">
              <p className="font-semibold">
                {STEP_TEXT[id].title}
                {done ? <span className="sr-only"> (Done)</span> : null}
              </p>
              <p className="text-sm text-muted-foreground">{STEP_TEXT[id].how}</p>
            </div>
          </li>
        ))}
      </ol>
      <div className="px-5 pb-5">
        <Button type="button" size="lg" className="w-full sm:w-auto" onClick={() => void (next === "add" ? openNew() : navigate("/stock"))}>
          {STEP_TEXT[next].action}
        </Button>
      </div>
    </section>
  );
}
