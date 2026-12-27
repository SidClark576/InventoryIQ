/** True only inside the Android app: Capacitor's native bridge defines this global before page scripts run. */
export function isNativeApp(): boolean {
  const bridge = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return bridge?.isNativePlatform?.() ?? false;
}
