import { isNativeApp } from "../native-app.ts";

export function isNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === "TimeoutError" || (err instanceof TypeError && /failed to fetch|load failed|networkerror/i.test(err.message));
}

/** User-facing message for a caught value: the Error's message, else `fallback`. */
export function errorText(err: unknown, fallback = ""): string {
  if (isNativeApp() && isNetworkError(err)) return "No internet connection. Check your signal and try again.";
  return err instanceof Error && err.message ? err.message : fallback;
}
