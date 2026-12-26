#!/usr/bin/env node
// Run electron-vite dev alongside the remote web bundle watcher so `out/web`
// stays current for Remote access and native share clients during `npm run dev`.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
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

const argv = process.argv.slice(2);
const noWebWatch = argv.includes("--no-web-watch");
const forwardedArgs = argv.filter((arg) => arg !== "--no-web-watch");

const electronViteBin = resolvePackageBin("electron-vite");
const viteBin = resolvePackageBin("vite");

let shuttingDown = false;
let viteChild = null;
if (!noWebWatch) {
  viteChild = spawn(
    process.execPath,
    [viteBin, "build", "--watch", "--config", "vite.web.config.ts"],
    { cwd: desktopDir, stdio: ["ignore", "ignore", "inherit"] },
  );
  viteChild.on("exit", (code, signal) => {
    if (!shuttingDown) {
      console.warn(
        `dev: web watcher exited (${signal ?? code ?? "unknown"}); remote clients serve the last built bundle`,
      );
    }
  });
}

const child = spawn(
  process.execPath,
  [electronViteBin, "dev", "--watch", ...forwardedArgs],
  { cwd: desktopDir, stdio: "inherit" },
);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    shuttingDown = true;
    child.kill(signal);
    if (viteChild && viteChild.exitCode === null && viteChild.signalCode === null) {
      viteChild.kill(signal);
    }
  });
}

child.on("exit", (code, signal) => {
  shuttingDown = true;
  if (viteChild && viteChild.exitCode === null && viteChild.signalCode === null) {
    viteChild.kill("SIGTERM");
  }
  process.exit(code ?? (signal ? 1 : 0));
});
