import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [".claude/**", "pipelines/**","**/node_modules/**", "**/dist/**", "**/.next/**", "**/.next-e2e/**", "**/.next-*/**", "**/playwright-report/**", "**/next-env.d.ts", "apps/mobile/android/**", "apps/mobile/ios/**", "apps/mobile/www/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  {
    // Every AI feature asks the Model (apps/api/src/ai); only its Gemini adapter talks to the SDK.
    files: ["apps/api/src/**/*.ts"],
    ignores: ["apps/api/src/ai/gemini/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [{ name: "@google/genai", message: "Only src/ai/gemini/ talks to Gemini: ask the Model (src/ai) instead." }] },
      ],
    },
  },
  {
    files: ["apps/api/test/**/*.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
);
