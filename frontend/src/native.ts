// Android app only. Load it with a dynamic import behind isNativeApp(), so the web bundle stays the same.
import { App } from "@capacitor/app";
import { registerPlugin, SystemBars, SystemBarsStyle } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { BarcodeFormat, BarcodeScanner } from "@capacitor-mlkit/barcode-scanning";
import { SecureStorage } from "@aparajita/capacitor-secure-storage";
import { hasOverlayFlag } from "@/lib/overlay-history";
import { openKeptList } from "@/lib/outbox";
import { keepOutbox, outbox } from "@/app/offline";
import { onSessionChange, readSession, restoreSession } from "@/session";

const SESSION_KEY = "session";
const OUTBOX_KEY = "outbox";
const STOCK_FILE = { path: "stock.json", directory: Directory.Data };
/** Back leaves the app here instead of walking through old tabs. */
const ROOT_PATHS = new Set(["/", "/today", "/login"]);

const PagePrinter = registerPlugin<{ print(options: { name: string }): Promise<void> }>("PagePrinter");

/** Loads the saved login before the first render, then keeps the saved copy current. */
export async function startNative(): Promise<void> {
  void App.addListener("backButton", ({ canGoBack }) => {
    const atRoot = ROOT_PATHS.has(window.location.pathname) && !window.location.search;
    if (canGoBack && (hasOverlayFlag(window.history.state) || !atRoot)) window.history.back();
    else void App.minimizeApp();
  });

  // Clock and battery icons follow the app's theme, not the phone's.
  const matchTheme = () => {
    const dark = document.documentElement.classList.contains("dark");
    void SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light });
  };
  matchTheme();
  new MutationObserver(matchTheme).observe(document.documentElement, { attributeFilter: ["class"] });

  try {
    const saved = await SecureStorage.getItem(SESSION_KEY);
    if (saved) restoreSession(saved);
  } catch {
    // Unreadable saved login (for example a reset keystore): show the login form.
  }
  if (outbox) {
    const writeList = (json: string) => SecureStorage.setItem(OUTBOX_KEY, json);
    keepOutbox(await openKeptList(() => SecureStorage.getItem(OUTBOX_KEY), writeList, outbox.restore));
  }

  let write = Promise.resolve();
  onSessionChange(() => {
    // One write at a time, each with the newest values, so a logout can't be overwritten by an older save.
    write = write
      .then(() => {
        const session = readSession();
        return session ? SecureStorage.setItem(SESSION_KEY, session) : SecureStorage.removeItem(SESSION_KEY);
      })
      .catch(() => undefined);
  });
}

export async function readStock(): Promise<string | null> {
  try {
    const { data } = await Filesystem.readFile({ ...STOCK_FILE, encoding: Encoding.UTF8 });
    return typeof data === "string" ? data : null;
  } catch {
    return null;
  }
}

export async function writeStock(json: string): Promise<void> {
  await Filesystem.writeFile({ ...STOCK_FILE, data: json, encoding: Encoding.UTF8 });
}

export async function deleteStock(): Promise<void> {
  await Filesystem.deleteFile(STOCK_FILE).catch(() => undefined);
}

/** Links that open the app. Capacitor holds the one that started it until this listener is added. */
export function onLinkOpened(open: (link: string) => void) {
  return App.addListener("appUrlOpen", ({ url }) => open(url));
}

/** Opens Google's scanner. Resolves to null when the user closes it. */
export async function scanBarcode(): Promise<string | null> {
  const { available } = await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable();
  if (!available) {
    await BarcodeScanner.installGoogleBarcodeScannerModule();
    throw new Error("Getting the scanner ready. Try again in a minute, or type the code.");
  }
  try {
    const { barcodes } = await BarcodeScanner.scan({
      formats: [BarcodeFormat.Ean13, BarcodeFormat.Ean8, BarcodeFormat.UpcA, BarcodeFormat.UpcE, BarcodeFormat.Code128],
    });
    return barcodes[0]?.rawValue ?? null;
  } catch (err: unknown) {
    if (err instanceof Error && /cancel/i.test(err.message)) return null;
    throw err;
  }
}

/** Saves a text file and opens Android's share sheet (Files, Gmail, Messenger, Drive). */
export async function shareTextFile(name: string, text: string): Promise<void> {
  const { uri } = await Filesystem.writeFile({
    path: name,
    data: text,
    directory: Directory.Cache,
    encoding: Encoding.UTF8,
  });
  try {
    await Share.share({ title: name, files: [uri] });
  } catch (err: unknown) {
    if (!(err instanceof Error && /cancel/i.test(err.message))) throw err;
  }
}

/** Android's WebView has no window.print. */
export async function printPage(): Promise<void> {
  await PagePrinter.print({ name: document.title });
  // The WebView fires no afterprint; the print screen closing brings the app back with a resume.
  const resumed = await App.addListener("resume", () => {
    void resumed.remove();
    window.dispatchEvent(new Event("afterprint"));
  });
}
