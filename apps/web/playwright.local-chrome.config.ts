// Temporary (not committed): the repo's e2e config, run with the installed Google Chrome because Playwright's own
// Chromium won't start on this machine.
import base from "./playwright.config";
import { defineConfig } from "@playwright/test";
export default defineConfig({
  ...base,
  projects: (base.projects ?? []).map((p) => ({ ...p, use: { ...p.use, channel: "chrome" } })),
});
