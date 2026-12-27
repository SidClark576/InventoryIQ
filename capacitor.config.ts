import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.panindo',
  appName: 'Panindo',
  webDir: 'frontend/dist',
  // The web view is white until its first paint without this.
  backgroundColor: '#EADBC0',
  plugins: { SystemBars: { insetsHandling: 'native', initialViewportFitValueHint: 'cover', style: 'LIGHT' } },
};

export default config;
