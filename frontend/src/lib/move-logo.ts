import { flushSync } from "react-dom";

let moves = 0;

/**
 * Runs a screen change while the logo glides from its old place to its new one (index.css, [data-logo-move]).
 * Without view transitions, or with reduced motion, the screen just changes.
 */
export function moveLogo(update: () => void): void {
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    update();
    return;
  }
  const { dataset } = document.documentElement;
  const move = String(++moves);
  dataset.logoMove = move;
  void document.startViewTransition(() => flushSync(update)).finished.finally(() => {
    // A newer move cuts this one short and still needs the attribute.
    if (dataset.logoMove === move) delete dataset.logoMove;
  });
}
