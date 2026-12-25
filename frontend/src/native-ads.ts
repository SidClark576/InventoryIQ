// Android app only: one labelled Google ad on Today for Free stores. Load it with a dynamic import behind isNativeApp().
import {
  AdMob,
  AdmobConsentStatus,
  NativeAdFeed,
  NativeAdPluginEvents,
  NativeAdTemplate,
} from "@capacitor-community/admob";

const AD_UNIT = import.meta.env.VITE_ADMOB_AD_UNIT;
/** Dialogs, menus and toasts live in the page, and the ad is drawn above the page: hide it while one is open. */
const COVERS = "[data-base-ui-portal], [data-sonner-toast]";

let ready: Promise<boolean> | undefined;

/** Asks for consent where the law needs it (Google decides), then starts the ad SDK. False: no ads for this person. */
function prepare(): Promise<boolean> {
  ready ??= (async () => {
    let consent = await AdMob.requestConsentInfo();
    if (consent.isConsentFormAvailable && consent.status === AdmobConsentStatus.REQUIRED) {
      consent = await AdMob.showConsentForm();
    }
    if (!consent.canRequestAds) return false;
    await AdMob.initialize();
    return true;
  })().catch((err: unknown) => {
    ready = undefined; // offline at start: try again the next time Today opens
    throw err;
  });
  return ready;
}

/** The page area between the header and the tab bar; the ad must not slide over either. */
function visibleArea() {
  const top = document.querySelector("header.sticky")?.getBoundingClientRect().bottom ?? 0;
  const bar = document.querySelector("nav.fixed")?.getBoundingClientRect();
  const bottom = bar?.height ? bar.top : window.innerHeight;
  return { x: 0, y: top, width: window.innerWidth, height: Math.max(0, bottom - top) };
}

function themeColor(name: string): string | undefined {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value.startsWith("#") ? value : undefined; // the plugin only reads hex
}

/** Shows an ad in `slot` until `signal` aborts. `onEmpty` runs when Google has no ad to show. */
export async function showTodayAd(slot: HTMLElement, signal: AbortSignal, onEmpty: () => void): Promise<void> {
  const allowed = await prepare();
  if (signal.aborted) return; // the consent form can stay open longer than Today does
  if (!allowed) return onEmpty();
  const feed = await NativeAdFeed.create({
    feedId: "today",
    template: NativeAdTemplate.Small,
    ...(AD_UNIT ? { adId: AD_UNIT } : { isTesting: true }),
    visibleArea,
    style: {
      backgroundColor: themeColor("--card"),
      borderColor: themeColor("--border"),
      borderWidth: 1,
      cornerRadius: 24,
      headlineColor: themeColor("--foreground"),
      bodyColor: themeColor("--muted-foreground"),
      callToActionBackgroundColor: themeColor("--primary"),
      callToActionTextColor: themeColor("--primary-foreground"),
    },
  });
  if (signal.aborted) return void feed.destroy();
  let observer: MutationObserver | undefined;
  signal.addEventListener("abort", () => {
    observer?.disconnect();
    void feed.destroy();
  });
  await feed.addListener(NativeAdPluginEvents.FailedToLoad, onEmpty);
  if (signal.aborted) return;
  feed.attach("today", slot);

  let covered = false;
  const check = () => {
    const next = document.querySelector(COVERS) !== null;
    if (next === covered) return;
    covered = next;
    if (covered) void feed.pause().catch(() => undefined);
    else feed.resume();
  };
  observer = new MutationObserver(check);
  observer.observe(document.body, { childList: true, subtree: true });
  check();
}

/** Where the law gives people a way to change their ad choices, the app has to offer it. */
export async function needsAdChoices(): Promise<boolean> {
  const { privacyOptionsRequirementStatus } = await AdMob.requestConsentInfo();
  return String(privacyOptionsRequirementStatus) === "REQUIRED"; // the package does not export this enum
}

export async function openAdChoices(): Promise<void> {
  await AdMob.showPrivacyOptionsForm();
}
