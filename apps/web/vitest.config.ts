import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests (src/**/*.test.ts, Node) and component tests (src/**/*.test.tsx, jsdom). Playwright specs live in e2e/
// and run with `pnpm test:e2e`.
export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    environment: "node",
    environmentMatchGlobs: [["src/**/*.test.tsx", "jsdom"]],
  },
});
