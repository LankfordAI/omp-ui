import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { stdout } from "node:process";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const dist = resolve(root, "dist");

rmSync(dist, { recursive: true, force: true });
mkdirSync(resolve(dist, "icons"), { recursive: true });

const entries = [
  ["src/background.ts", "background.js"],
  ["src/content.ts", "content.js"],
  ["src/popup.ts", "popup.js"],
  ["src/options.ts", "options.js"],
];

for (const [entry, outfile] of entries) {
  await build({
    entryPoints: [resolve(root, entry)],
    outfile: resolve(dist, outfile),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["firefox140"],
    sourcemap: false,
    minify: false,
    define: {
      "process.env.NODE_ENV": '"production"',
    },
  });
}

for (const file of ["manifest.json", "popup.html", "options.html", "styles.css"]) {
  cpSync(resolve(root, file), resolve(dist, file));
}
cpSync(resolve(root, "icons"), resolve(dist, "icons"), { recursive: true });

stdout.write(`Built @omp-ui/firefox-companion into ${dist}\n`);
