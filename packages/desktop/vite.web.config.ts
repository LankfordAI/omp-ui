import { readdirSync, rmSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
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
      // Vite keys are relative-to-outDir POSIX paths; normalize on both sides.
      const current = new Set(Object.keys(bundle).map((key) => key.split(sep).join("/")));
      const prune = (dir: string): void => {
        let entries;
        try {
          entries = readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const full = join(dir, entry.name);
          const rel = relative(outDir, full).split(sep).join("/");
          if (entry.isDirectory()) {
            prune(full);
          } else if (!current.has(rel)) {
            try {
              rmSync(full, { force: true });
            } catch {
              // ignore concurrent removal
            }
          }
        }
      };
      prune(outDir);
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
