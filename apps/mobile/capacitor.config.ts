import type { CapacitorConfig } from "@capacitor/cli";

/**
 * The Gadaboo app (spec feature 8): the live site in a native shell. Every web release reaches the app at once; the
 * shell adds the camera, push, location, the share sheet, haptics and sharing into Gadaboo from other apps.
 */
const config: CapacitorConfig = {
  appId: "ca.gadaboo.app",
  appName: "Gadaboo",
  // Shown only when the site can't load at all (www/index.html); everything else comes from server.url.
  webDir: "www",
  server: {
    url: "https://gadaboo.ca",
    cleartext: false,
    // Pages the app may open inside itself: Gadaboo and Clerk's sign-in. Anything else opens in the browser.
    allowNavigation: ["gadaboo.ca", "*.gadaboo.ca", "*.clerk.accounts.dev", "*.clerk.com"],
  },
  ios: {
    contentInset: "automatic",
    // The scheme other apps (and the share extension) open: ca.gadaboo.app://share?text=...
    scheme: "Gadaboo",
  },
  android: {
    allowMixedContent: false,
  },
  plugins: {
    PushNotifications: {
      presentationOptions: ["badge", "sound", "alert"],
    },
  },
};

export default config;
