import type { MetadataRoute } from "next";

/** Lets phones install Gadaboo like an app; with the service worker, saved trips open without a connection. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Gadaboo",
    short_name: "Gadaboo",
    description: "Plan a group trip together: routes, bookings, expenses and checks, and the trip on your phone offline.",
    start_url: "/",
    display: "standalone",
    background_color: "#1f2b4d",
    theme_color: "#1f2b4d",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon.svg", sizes: "any", type: "image/svg+xml" },
    ],
    // Share to Gadaboo (spec feature 5): on Android, sharing a link, text or photo to the installed app opens /share.
    // The service worker takes the POST, keeps the files for the page, and sends it on to /share.
    share_target: {
      action: "/share",
      method: "POST",
      enctype: "multipart/form-data",
      params: { title: "title", text: "text", url: "url", files: [{ name: "files", accept: ["image/*", "application/pdf", ".pdf"] }] },
    },
  };
}
