import { useEffect, useRef, useState } from "react";
import { useTheme } from "next-themes";
import { useOrgShell } from "@/app/AppLayout";
import { isNativeApp } from "@/native-app";

/** Android app, Free stores only. Google draws the ad, with its own "Ad" label, over this empty slot. */
export function TodayAd() {
  const { plan } = useOrgShell();
  const { resolvedTheme } = useTheme();
  const slot = useRef<HTMLDivElement>(null);
  const [empty, setEmpty] = useState(false);
  const wanted = isNativeApp() && plan?.id === "free" && !empty;

  useEffect(() => {
    const element = slot.current;
    if (!wanted || !element) return;
    const leaving = new AbortController();
    void import("@/native-ads")
      .then(({ showTodayAd }) => showTodayAd(element, leaving.signal, () => setEmpty(true)))
      .catch(() => {
        // An ad problem must never get in the way of the stock list.
        if (!leaving.signal.aborted) setEmpty(true);
      });
    return () => leaving.abort();
  }, [wanted, resolvedTheme]);

  return wanted ? <div ref={slot} data-testid="today-ad" className="h-32 w-full rounded-3xl" /> : null;
}
