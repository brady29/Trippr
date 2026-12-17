import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  // The shared packages ship TypeScript source.
  transpilePackages: ["@gadaboo/contracts", "@gadaboo/rules"],
  poweredByHeader: false,
  // Lets the e2e server build alongside a running dev server.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  // The left menu's account button sits in the bottom-left corner. End-to-end runs against the dev server
  // (NEXT_DIST_DIR=.next-e2e) hide it: in the bottom-right corner it covers the chat's Send button.
  devIndicators: process.env.NEXT_DIST_DIR === ".next-e2e" ? false : { position: "bottom-right" },
  // Hardening headers on every page. No CSP yet: Clerk, MapLibre's workers and Sentry need a carefully tuned one.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // SAMEORIGIN, not DENY: "Save for offline" opens the trip's pages in hidden same-origin frames.
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          // Gadaboo's own pages may use the microphone (voice notes, feature 15) and the camera (feature 8); nothing embedded may.
          { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=(self)" },
        ],
      },
    ];
  },
};

export default config;
