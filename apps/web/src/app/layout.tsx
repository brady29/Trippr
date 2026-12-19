import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import "./globals.css";
import { AppShell } from "@/components/app-shell";
import { AUTH_BOOT_SCRIPT } from "@/lib/session-hint";
import { THEME_BOOT_SCRIPT } from "@/lib/theme";
import { Providers } from "./providers";

// Newsreader for titles and the logo, Public Sans for text, Chivo Mono for codes and times; all SIL Open Font License
// (see fonts/OFL.txt) and bundled, so builds never download fonts. Newsreader is cut down to the weights titles use
// (500, and 600 and 700 where a title is set bolder), with its optical sizes kept: 94 KB instead of 132 KB. Chivo Mono
// isn't preloaded: no first screen leads with it, so it shouldn't compete with the text faces on a slow connection.
const newsreader = localFont({ src: "./fonts/newsreader-latin-wght500-700-normal.woff2", weight: "500 700", variable: "--font-newsreader", display: "swap" });
const publicSans = localFont({ src: "./fonts/public-sans-latin-wght-normal.woff2", weight: "100 900", variable: "--font-public-sans", display: "swap" });
const chivoMono = localFont({ src: "./fonts/chivo-mono-latin-wght-normal.woff2", weight: "100 900", variable: "--font-chivo-mono", display: "swap", preload: false });
const FONT_VARS = [newsreader, publicSans, chivoMono].map((f) => f.variable).join(" ");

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
  // The top of every screen is the black board.
  themeColor: "#000000",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // data-theme is set before paint by the boot script, so React must not warn about it.
    <html lang="en" className={FONT_VARS} suppressHydrationWarning>
      <head>
        <title>Gadaboo</title>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT + AUTH_BOOT_SCRIPT }} />
      </head>
      <body className="min-h-dvh antialiased">
        <Providers>
          <AppShell>{children}</AppShell>
        </Providers>
      </body>
    </html>
  );
}
