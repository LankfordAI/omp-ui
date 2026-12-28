import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/node_modules", "**/out", "**/dist", "android/**/build/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }],
    },
  },
  {
    files: ["packages/desktop/src/renderer/**", "packages/desktop/src/web/**"],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: [
      "packages/core/**/*.ts",
      "packages/desktop/src/main/**/*.ts",
      "packages/desktop/src/preload/**/*.ts",
      "packages/server/**/*.ts",
      "packages/relay/**/*.ts",
      "packages/host-lite/**/*.ts",
      "packages/desktop/*.ts",
      "packages/desktop/scripts/**/*.{mjs,cjs}",
      "packages/host-lite/scripts/**/*.mjs",
      "scripts/**/*.mjs",
      "android/scripts/**/*.mjs",
    ],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // A .cjs file is CommonJS by definition; require() is its import syntax.
    files: ["**/*.cjs"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    // ADR-0002 backstop: core and the remote server stay transport-agnostic, zero Electron imports.
    files: ["packages/core/**/*.ts", "packages/server/**/*.ts", "packages/relay/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", { patterns: ["electron", "node:electron"] }],
    },
  },
  {
    // ADR-0002 backstop: the renderer takes types only — the core root pulls
    // node-only code (node-pty, fs) into the browser bundle.
    files: ["packages/desktop/src/renderer/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^@omp-ui/core$",
              message: "Import type-only from @omp-ui/core/types.",
            },
          ],
        },
      ],
    },
  },
);
