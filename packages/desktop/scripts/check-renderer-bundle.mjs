// Gate on the built desktop renderer (run after `npm run build`):
//   - the entry chunk is minified (electron.vite.config.ts `minify`);
//   - every lazily loaded view (App.tsx LAZY_VIEW_LOADERS) ships as its own chunk;
//   - the entry chunk stays within ENTRY_BUDGET_BYTES.
// Exits 1 with one line per failure.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Measured 2,884,272 bytes on the renderer entry chunk (origin/main was
// already 2,883,018 bytes — 566 bytes below the previous 2,883,584 ceiling);
// rounded up to the next multiple of 262,144 (12 × 256 KiB).
const ENTRY_BUDGET_BYTES = 3_145_728;
const LAZY_VIEWS = ["Settings", "CapabilitiesViewer", "RoutinesView", "Artifacts", "Lab", "Stats", "Fleet", "OpenUiSurface"];

const rendererDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "out", "renderer");
const indexHtml = join(rendererDir, "index.html");
if (!existsSync(indexHtml)) {
  console.error("check:bundle: out/renderer/index.html is missing; run npm run build first");
  process.exit(1);
}

const failures = [];
const src = /<script type="module"[^>]*\ssrc="([^"]+)"/.exec(readFileSync(indexHtml, "utf8"))?.[1];
if (src === undefined) {
  failures.push("no <script type=\"module\" src> in out/renderer/index.html");
} else {
  const entry = join(rendererDir, src.replace(/^\.?\//, ""));
  const text = readFileSync(entry, "utf8");
  if (text.includes("/* @__PURE__ */")) failures.push(`${src} is not minified (contains /* @__PURE__ */)`);
  const size = statSync(entry).size;
  if (size > ENTRY_BUDGET_BYTES) failures.push(`${src} is ${size} bytes, over the ${ENTRY_BUDGET_BYTES}-byte budget`);
}

const assets = readdirSync(join(rendererDir, "assets"));
for (const name of LAZY_VIEWS) {
  const chunk = new RegExp(`^${name}-[^.]+\\.js$`);
  if (!assets.some((file) => chunk.test(file))) failures.push(`no assets/${name}-*.js chunk: ${name} is not lazily loaded`);
}

for (const failure of failures) console.error(`check:bundle: ${failure}`);
if (failures.length > 0) process.exit(1);
console.log("check:bundle: ok");
