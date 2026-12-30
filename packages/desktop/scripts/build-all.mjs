#!/usr/bin/env node
// Build desktop (electron-vite) and web (vite) bundles in parallel after
// generating shared theme/openui assets (issue #1844).
//
// `electron-vite build` writes to `out/{main,preload,renderer}` while
// `vite build --config vite.web.config.ts` writes to `out/web`, so the two
// builds have disjoint outputs and share only the generated CSS/spec inputs.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const requireFromDesktop = createRequire(path.join(desktopDir, "package.json"));

function resolvePackageBin(pkgName, binName = pkgName) {
  const pkgJsonPath = requireFromDesktop.resolve(`${pkgName}/package.json`);
  const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
  const rel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.[binName];
  if (!rel) throw new Error(`No bin "${binName}" declared in ${pkgJsonPath}`);
  return path.resolve(path.dirname(pkgJsonPath), rel);
}

function runSequential(command, args, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: desktopDir, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${label} exited with ${signal ? `signal ${signal}` : `code ${code}`}`));
    });
  });
}

async function runParallel(tasks) {
  const children = new Set();
  let firstError = null;
  const promises = tasks.map(
    ({ command, args, label }) =>
      new Promise((resolve) => {
        const child = spawn(command, args, { cwd: desktopDir, stdio: "inherit" });
        children.add(child);
        const fail = (err) => {
          if (firstError === null) {
            firstError = err;
            for (const sibling of children) {
              if (sibling !== child && sibling.exitCode === null && sibling.signalCode === null) {
                sibling.kill("SIGTERM");
              }
            }
          }
        };
        child.on("error", (err) => {
          children.delete(child);
          fail(err);
          resolve();
        });
        child.on("exit", (code, signal) => {
          children.delete(child);
          if (code !== 0) {
            fail(new Error(`${label} exited with ${signal ? `signal ${signal}` : `code ${code}`}`));
          }
          resolve();
        });
      }),
  );
  await Promise.all(promises);
  if (firstError !== null) throw firstError;
}

await runSequential(process.execPath, ["scripts/generate-theme-css.mjs"], "themes:generate");
await runSequential(process.execPath, ["scripts/generate-openui-spec.mjs"], "openui:generate");

const electronViteBin = resolvePackageBin("electron-vite");
const viteBin = resolvePackageBin("vite");

// Vite/Rollup client builds exceed Node 22's default 2 GB heap cap on <= 8 GiB
// runners such as GitHub's macos-15 (issue #2003). Give each bundler 4 GiB
// unless the caller already configured --max-old-space-size, and serialize the
// two renderer builds on <= 8 GiB hosts so they do not compete for RAM.
const hasHeapLimit = /(?:^|\s)--max-old-space-size(?:=|\s|$)/.test(process.env.NODE_OPTIONS ?? "");
const heapArgs = hasHeapLimit ? [] : ["--max-old-space-size=4096"];
const bundleTasks = [
  { command: process.execPath, args: [...heapArgs, electronViteBin, "build"], label: "electron-vite build" },
  { command: process.execPath, args: [...heapArgs, viteBin, "build", "--config", "vite.web.config.ts"], label: "build:web" },
];

const LOW_MEM_BYTES = 8 * 1024 ** 3;
if (os.totalmem() <= LOW_MEM_BYTES) {
  for (const task of bundleTasks) {
    await runSequential(task.command, task.args, task.label);
  }
} else {
  await runParallel(bundleTasks);
}
