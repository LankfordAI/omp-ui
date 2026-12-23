import { readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * In watch mode (`vite build --watch`), keep `out/web/index.html` live across rebuilds
 * so the HTTP server never returns `503 omp-ui web bundle not built` mid-rebuild (#1886).
 * One-shot builds keep `emptyOutDir: true`.
 */
function keepWebBundleLiveInWatch(): Plugin {
  let isWatch = false;
  const outDir = resolve(__dirname, "out/web");
  return {
    name: "keep-web-bundle-live-in-watch",
    config(userConfig) {
      isWatch = Boolean(userConfig.build?.watch);
      if (!isWatch) return;
      return {
        build: {
          emptyOutDir: false,
          watch: {
            exclude: [resolve(__dirname, "out/**")],
          },
        },
      };
    },
    writeBundle(_options, bundle) {
      if (!isWatch) return;
      const assetsDir = join(outDir, "assets");
      const current = new Set(Object.keys(bundle));
      let entries: string[];
      try {
        entries = readdirSync(assetsDir);
      } catch {
        return;
      }
      for (const name of entries) {
        if (!current.has(`assets/${name}`)) {
          try {
            rmSync(join(assetsDir, name), { force: true });
          } catch {
            // ignore concurrent removal
          }
        }
      }
    },
  };
}

// The same renderer, served over HTTP instead of file:// (ADR-0002). `base: "./"` keeps assets
// path-independent; publicDir carries build/icon.png through as the manifest icon.
//
// Tailwind v4's automatic content detection starts from the cwd, and the npm script runs with
// cwd = packages/desktop, which holds both src/renderer and src/web — so the web entry's own JSX
// classes are scanned with no @source directive needed.
export default defineConfig({
  root: resolve(__dirname, "src/web"),
  base: "./",
  publicDir: resolve(__dirname, "build"),
  plugins: [react(), tailwindcss(), keepWebBundleLiveInWatch()],
  build: { outDir: resolve(__dirname, "out/web"), emptyOutDir: true, reportCompressedSize: false },
});
