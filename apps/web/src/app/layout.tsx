import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import "maplibre-gl/dist/maplibre-gl.css";
import "./globals.css";
import { AppShell } from "@/components/app-shell";
import { THEME_BOOT_SCRIPT } from "@/lib/theme";
import { Providers } from "./providers";

// IBM Plex (SIL Open Font License, see fonts/OFL.txt), bundled so builds never download fonts.
const sans = localFont({
  src: [
    { path: "./fonts/ibm-plex-sans-latin-400-normal.woff2", weight: "400" },
    { path: "./fonts/ibm-plex-sans-latin-500-normal.woff2", weight: "500" },
    { path: "./fonts/ibm-plex-sans-latin-600-normal.woff2", weight: "600" },
    { path: "./fonts/ibm-plex-sans-latin-700-normal.woff2", weight: "700" },
  ],
  variable: "--font-plex-sans",
  display: "swap",
});
const mono = localFont({
  src: [
    { path: "./fonts/ibm-plex-mono-latin-400-normal.woff2", weight: "400" },
    { path: "./fonts/ibm-plex-mono-latin-500-normal.woff2", weight: "500" },
    { path: "./fonts/ibm-plex-mono-latin-600-normal.woff2", weight: "600" },
  ],
  variable: "--font-plex-mono",
  display: "swap",
});

const DESCRIPTION = "Plan the big trip together. Gadaboo drafts a route for your group, checks it for visa days and fixed dates, and keeps ideas, bookings and the budget in one place.";
/** Where the site lives, so a link pasted into the group chat gets its preview. Vercel names its own production address. */
const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000");

// No `title` here on purpose. Every screen is drawn in the browser and names itself there (usePageTitle); a title
// from the framework is re-rendered over it. The <title> below is the one the server sends.
export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  description: DESCRIPTION,
  applicationName: "Gadaboo",
  icons: { icon: "/icons/icon.svg", apple: "/icons/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "Gadaboo", statusBarStyle: "black-translucent" },
  // Invite links get pasted into group chats: say what the link is.
  openGraph: { type: "website", siteName: "Gadaboo", title: "Gadaboo: plan the big trip together", description: DESCRIPTION },
  twitter: { card: "summary_large_image", title: "Gadaboo: plan the big trip together", description: DESCRIPTION },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // The top of every screen is the navy board, which is darker at night.
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#1f2b4d" },
    { media: "(prefers-color-scheme: dark)", color: "#070b15" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // data-theme is set before paint by the boot script, so React must not warn about it.
    <html lang="en" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        <title>Gadaboo</title>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body className="min-h-dvh antialiased">
        <Providers>
          <AppShell>{children}</AppShell>
        </Providers>
      </body>
    </html>
  );
}
