import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

export default defineConfig({
  main: {
    build: {
      minify: "esbuild",
      externalizeDeps: { exclude: ["@omp-ui/core", "@omp-ui/server", "@omp-ui/relay", "ws"] },
      // ws require()s these optional native accelerators inside try/catch and falls back to JS.
      rollupOptions: {
        // browser-pane-smoke is the Electron-runtime smoke of the pane host
        // (spec 5.7); knowledge-vault-smoke is the Node-posture smoke of the
        // Knowledge vault host tools (#769); plan-verifier-smoke is the
        // Electron-runtime smoke of the plan verifier window (#820).
        // electron-builder.yml excludes them all from the package.
        input: {
          index: resolve("src/main/index.ts"),
          "firefox-native-worker": resolve("src/main/firefox/native-worker.ts"),
          "browser-pane-smoke": resolve("src/main/browser-pane-smoke.ts"),
          "knowledge-vault-smoke": resolve("src/main/knowledge-vault-smoke.ts"),
          "plan-verifier-smoke": resolve("src/main/plan-verifier-smoke.ts"),
          "artifact-library-smoke": resolve("src/main/artifact-library-smoke.ts"),
        },
        external: ["bufferutil", "utf-8-validate"],
        // Shared chunks sit beside index.js, not in chunks/: modules resolving
        // bundled assets through __dirname (plan-verifier, clock-stamper,
        // backend) assume __dirname is out/main.
        output: { chunkFileNames: "[name]-[hash].js" },
      },
    },
  },
  preload: {
    plugins: [{
      name: "self-contained-sandbox-preloads",
      generateBundle(_options, bundle) {
        for (const output of Object.values(bundle)) {
          if (output.type === "chunk" && !output.isEntry) throw new Error(`Sandbox preloads cannot load local chunks: ${output.fileName}`);
        }
      },
    }],
    build: {
      minify: "esbuild",
      externalizeDeps: { exclude: ["@omp-ui/core"] },
      rollupOptions: {
        input: {
          index: resolve("src/preload/index.ts"),
          "artifact-runtime": resolve("src/preload/artifact-runtime.ts"),
        },
        output: { format: "cjs", entryFileNames: "[name].js" },
      },
    },
  },
  renderer: {
    plugins: [react(), tailwindcss()],
    build: {
      // Three pages ship: the app (index.html — unchanged default entry), the
      // private main-owned plan verifier surface (issue #312 follow-up), and
      // the private main-owned browser-clock stamper. electron-builder ships
      // them via `out/**`; the WEB build config (vite.web.config.ts)
      // deliberately never lists the private pages, so the remote client
      // cannot load them.
      // electron-vite's renderer preset defaults minify to false; the web build
      // (vite.web.config.ts) already ships these sources minified.
      minify: "esbuild",
      reportCompressedSize: false,
      rollupOptions: {
        input: {
          index: resolve("src/renderer/index.html"),
          planVerifier: resolve("src/renderer/plan-verifier.html"),
          clockStamper: resolve("src/renderer/clock-stamper.html"),
          soloCanvasPainter: resolve("src/renderer/solo-canvas-painter.html"),
        },
      },
    },
  },
});
