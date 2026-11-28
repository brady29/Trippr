import type { MetadataRoute } from "next";

/** Lets phones install Trippr like an app; with the service worker, saved trips open without a connection. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Trippr",
    short_name: "Trippr",
    description: "Plan a group trip together: routes, bookings, expenses and checks, and the trip on your phone offline.",
    start_url: "/",
    display: "standalone",
    background_color: "#1b1c1f",
    theme_color: "#1b1c1f",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon.svg", sizes: "any", type: "image/svg+xml" },
    ],
  };
}
