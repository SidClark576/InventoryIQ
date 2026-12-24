export const OVERLAY_FLAG = "iqOverlay";

export function historyStateRecord(state: unknown): Record<string, unknown> {
  if (state && typeof state === "object" && !Array.isArray(state)) {
    return { ...(state as Record<string, unknown>) };
  }
  return {};
}

export function withOverlayFlag(state: unknown): Record<string, unknown> {
  return { ...historyStateRecord(state), [OVERLAY_FLAG]: true };
}

export function hasOverlayFlag(state: unknown): boolean {
  return Boolean(state && typeof state === "object" && (state as Record<string, unknown>)[OVERLAY_FLAG] === true);
}

export function shouldPopHistoryOnUiClose(closedByPop: boolean, state: unknown): boolean {
  return !closedByPop && hasOverlayFlag(state);
}

export function withoutOverlayFlag(state: unknown): Record<string, unknown> {
  const next = historyStateRecord(state);
  delete next[OVERLAY_FLAG];
  return next;
}
