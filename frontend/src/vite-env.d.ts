/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Set by `npm run dev:local` to the local API runner (scripts/local_api.py). */
  readonly VITE_API_BASE?: string;
  /** AdMob native ad unit for the Android app. Without it the app shows Google's test ads. */
  readonly VITE_ADMOB_AD_UNIT?: string;
}
