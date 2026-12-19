#!/usr/bin/env node
// Build desktop (electron-vite) and web (vite) bundles in parallel after
// generating shared theme/openui assets (issue #1844).
//
// `electron-vite build` writes to `out/{main,preload,renderer}` while
// `vite build --config vite.web.config.ts` writes to `out/web`, so the two
// builds have disjoint outputs and share only the generated CSS/spec inputs.
import { spawn } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rootNodeModules = path.resolve(desktopDir, "../../node_modules");

function run(command, args, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: desktopDir, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${label} exited with ${signal ? `signal ${signal}` : `code ${code}`}`));
    });
  });
}

await Promise.all([
  run(process.execPath, ["scripts/generate-theme-css.mjs"], "themes:generate"),
  run(process.execPath, ["scripts/generate-openui-spec.mjs"], "openui:generate"),
]);

const electronViteBin = path.join(rootNodeModules, "electron-vite/bin/electron-vite.js");
const viteBin = path.join(rootNodeModules, "vite/bin/vite.js");

await Promise.all([
  run(process.execPath, [electronViteBin, "build"], "electron-vite build"),
  run(process.execPath, [viteBin, "build", "--config", "vite.web.config.ts"], "build:web"),
]);
