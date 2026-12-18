import type { MetadataRoute } from "next";

/** Lets phones install Gadaboo like an app; with the service worker, saved trips open without a connection. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Gadaboo",
    short_name: "Gadaboo",
    description: "Plan a group trip together: routes, bookings, expenses and checks, and the trip on your phone offline.",
    start_url: "/",
    display: "standalone",
    background_color: "#0a0a0a",
    theme_color: "#0a0a0a",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon.svg", sizes: "any", type: "image/svg+xml" },
    ],
    // Share a TikTok, an Instagram post, a photo or a PDF to Gadaboo (Android; spec feature 5). The service worker
    // takes the POST, keeps the files for /share and opens it.
    share_target: {
      action: "/share",
      method: "POST",
      enctype: "multipart/form-data",
      params: { title: "title", text: "text", url: "url", files: [{ name: "files", accept: ["image/*", "application/pdf", ".heic", ".heif", ".pdf"] }] },
    },
  };
}
