import { useEffect, useRef } from "react";
import { shouldPopHistoryOnUiClose, withOverlayFlag, withoutOverlayFlag } from "@/lib/overlay-history";

type OverlayEntry = {
  close: () => void;
  popped: boolean;
};

const stack: OverlayEntry[] = [];
let ignorePops = 0;
let listening = false;

function onPop() {
  if (ignorePops > 0) {
    ignorePops -= 1;
    return;
  }
  const top = stack.pop();
  if (!top) return;
  top.popped = true;
  top.close();
  top.popped = false;
  stack.push(top);
  window.history.pushState(withOverlayFlag(window.history.state), "");
}

function ensureListener() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("popstate", onPop);
}

export function dropOverlayHistoryFlag() {
  if (typeof window === "undefined") return;
  window.history.replaceState(withoutOverlayFlag(window.history.state), "");
}

export function useOverlayHistory(open: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    ensureListener();
    const entry: OverlayEntry = {
      close: () => onCloseRef.current(),
      popped: false,
    };
    stack.push(entry);
    window.history.pushState(withOverlayFlag(window.history.state), "");
    return () => {
      const index = stack.lastIndexOf(entry);
      if (index >= 0) stack.splice(index, 1);
      if (shouldPopHistoryOnUiClose(entry.popped, window.history.state)) {
        ignorePops += 1;
        window.history.back();
      }
    };
  }, [open]);
}
