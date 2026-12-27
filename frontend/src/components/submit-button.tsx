import type { ReactNode } from "react";
import { BrandMark } from "@/components/brand-mark";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type SubmitButtonProps = {
  pending: boolean;
  pendingText: string;
  disabled?: boolean;
  children: ReactNode;
};

/** Full-width form button that shows its own progress, so the form does not move while it waits. */
export function SubmitButton({ pending, pendingText, disabled = false, children }: SubmitButtonProps) {
  return (
    <>
      <Button type="submit" className={cn("w-full", pending && "disabled:opacity-100")} disabled={pending || disabled}>
        {pending ? (
          <>
            <BrandMark loading="ripple" className="size-4 fill-current" />
            {pendingText}
          </>
        ) : (
          children
        )}
      </Button>
      <span role="status" className="sr-only">
        {pending ? pendingText : ""}
      </span>
    </>
  );
}
