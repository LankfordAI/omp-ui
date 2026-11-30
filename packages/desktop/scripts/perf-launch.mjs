// Launch trace on the production bundle (docs/development.md, "Launch trace").
//
//   npm run build
//   npm run perf:launch --workspace @omp-ui/desktop -- [--runs=7] [--label=run] [--out=FILE]
//
// Boots the built app (out/main + out/renderer, loadFile branch) headless N
// times against a throwaway registry, reads the renderer's launch marks
// (omp-ui:entry-evaluated / first-state / interactive) and paint/resource
// timings over CDP, times three no-session interactions (Settings cold and
// warm, command palette), and prints one JSON object with per-run values and
// per-field medians. Never builds, never writes under out/ (electron-builder
// ships out/**). Linux only: Chromium's headless Ozone platform.
//
// Every function passed to `cdp.run` is serialized and evaluated in the page.
/* global window, document, requestAnimationFrame */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Cdp, pageTarget, waitFor } from "./lib/cdp.mjs";

if (process.platform !== "linux") {
  console.error("perf:launch: Linux only (headless Ozone is unavailable on this platform)");
  process.exit(1);
}

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
if (!existsSync(join(desktopDir, "out", "main", "index.js")) || !existsSync(join(desktopDir, "out", "renderer", "index.html"))) {
  console.error("perf:launch: run npm run build first");
  process.exit(2);
}

const argv = process.argv.slice(2);
const flag = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const runs = Number(flag("runs") ?? 7);
const label = flag("label") ?? "run";
const outFile = flag("out");
if (!Number.isInteger(runs) || runs < 1) {
  console.error("perf:launch: --runs must be a positive integer");
  process.exit(1);
}

const electron = createRequire(import.meta.url)("electron");

// Resource Timing records nothing for file:// loads, so the boot scripts are
// read from the built index.html: the entry module plus its modulepreload
// links, i.e. the static import graph every launch evaluates.
const rendererDir = join(desktopDir, "out", "renderer");
const bootScripts = [...readFileSync(join(rendererDir, "index.html"), "utf8").matchAll(/<(?:script type="module"[^>]*\ssrc|link rel="modulepreload"[^>]*\shref)="([^"]+\.js)"/g)].map(
  (m) => join(rendererDir, m[1]),
);
const bootScriptBytes = bootScripts.reduce((sum, file) => sum + statSync(file).size, 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** OS-chosen free loopback port; mirrors dev-headless.mjs. */
async function freePort() {
  const srv = createServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}

const CHORDS = {
  settings: [",", "Comma", 188, 2],
  palette: ["k", "KeyK", 75, 2],
  escape: ["Escape", "Escape", 27, 0],
};

/** Resolves two frames after the first [role="dialog"] appears; yields elapsed ms. */
function armDialogProbe() {
  const start = performance.now();
  window.__ompPerfProbe = new Promise((done) => {
    const tick = () => {
      if (document.querySelector('[role="dialog"]') !== null) {
        requestAnimationFrame(() => requestAnimationFrame(() => done(performance.now() - start)));
      } else {
        requestAnimationFrame(tick);
      }
    };
    tick();
  });
  return true;
}

async function probe(cdp, chord, stage) {
  stage.name = `dialog after ${chord[0]}`;
  await cdp.run(armDialogProbe);
  await cdp.key(...chord);
  const ms = await Promise.race([
    cdp.run(() => window.__ompPerfProbe),
    sleep(30_000).then(() => {
      throw new Error(`timeout waiting for ${stage.name}`);
    }),
  ]);
  stage.name = "dialog to close";
  await cdp.key(...CHORDS.escape);
  await waitFor(() => cdp.run(() => document.querySelector('[role="dialog"]') === null), 15_000, stage.name);
  return ms;
}

function collect() {
  const mark = (name) => performance.getEntriesByName(name)[0]?.startTime ?? null;
  const nav = performance.getEntriesByType("navigation")[0];
  const fcp = performance.getEntriesByName("first-contentful-paint")[0];
  return {
    timeOrigin: performance.timeOrigin,
    entryEvaluatedMs: mark("omp-ui:entry-evaluated"),
    firstStateMs: mark("omp-ui:first-state"),
    interactiveMs: mark("omp-ui:interactive"),
    fcpMs: fcp === undefined ? null : fcp.startTime,
    domInteractiveMs: nav === undefined ? null : nav.domInteractive,
  };
}

async function oneRun(index) {
  const scratch = mkdtempSync(join(tmpdir(), "omp-ui-perf-"));
  const registry = join(scratch, "registry.json");
  writeFileSync(registry, JSON.stringify({ schemaVersion: 1, settings: { gettingStartedSeen: true, desktopNotifications: false } }), { mode: 0o600 });
  const port = await freePort();
  const env = { ...process.env, OMP_UI_HEADLESS: "1", OMP_UI_REGISTRY_PATH: registry, OMP_UI_CDP_PORT: String(port) };
  // The loadFile branch of src/main/index.ts: the production renderer bundle.
  delete env.ELECTRON_RENDERER_URL;
  const stage = { name: "app page target" };
  const spawnedAt = Date.now();
  const child = spawn(electron, [".", "--ozone-platform=headless", "--ozone-override-screen-size=1600,1000"], {
    cwd: desktopDir,
    env,
    stdio: "ignore",
  });
  const exited = new Promise((r) => child.once("exit", r));
  let cdp = null;
  try {
    const target = await waitFor(() => pageTarget(port, (u) => u.endsWith("/renderer/index.html")), 60_000, stage.name);
    cdp = await Cdp.connect(target.webSocketDebuggerUrl, { baseDir: desktopDir });
    await cdp.send("Performance.enable");
    // A headless window is not guaranteed OS focus; key events need a focused page.
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    stage.name = "omp-ui:interactive mark";
    await waitFor(() => cdp.run(() => performance.getEntriesByName("omp-ui:interactive").length > 0), 60_000, stage.name);
    const page = await cdp.run(collect);
    const { metrics } = await cdp.send("Performance.getMetrics");
    const metric = (name) => metrics.find((m) => m.name === name)?.value ?? null;
    const settingsColdMs = await probe(cdp, CHORDS.settings, stage);
    const settingsWarmMs = await probe(cdp, CHORDS.settings, stage);
    const paletteMs = await probe(cdp, CHORDS.palette, stage);
    const mainMs = page.timeOrigin - spawnedAt;
    return {
      run: index + 1,
      mainMs,
      entryEvaluatedMs: page.entryEvaluatedMs,
      firstStateMs: page.firstStateMs,
      interactiveMs: page.interactiveMs,
      fcpMs: page.fcpMs,
      domInteractiveMs: page.domInteractiveMs,
      totalToInteractiveMs: mainMs + page.interactiveMs,
      bootScriptCount: bootScripts.length,
      bootScriptBytes,
      scriptDurationMs: metric("ScriptDuration") === null ? null : metric("ScriptDuration") * 1000,
      taskDurationMs: metric("TaskDuration") === null ? null : metric("TaskDuration") * 1000,
      heapUsedBytes: metric("JSHeapUsedSize"),
      settingsColdMs,
      settingsWarmMs,
      paletteMs,
    };
  } catch (err) {
    throw new Error(
      `run ${index + 1} failed while waiting for ${stage.name}: ${err.message}. ` +
        "Another headless instance may hold the single-instance lock of the @omp-ui/desktop-dev-headless userData.",
      { cause: err },
    );
  } finally {
    cdp?.close();
    child.kill("SIGTERM");
    const killer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    await exited;
    clearTimeout(killer);
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function median(values) {
  const nums = values.filter((v) => typeof v === "number").sort((a, b) => a - b);
  if (nums.length === 0) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

const results = [];
try {
  for (let i = 0; i < runs; i++) results.push(await oneRun(i));
} catch (err) {
  console.error(`perf:launch: ${err.message}`);
  process.exit(1);
}
const medianRow = {};
for (const key of Object.keys(results[0])) {
  if (key !== "run") medianRow[key] = median(results.map((r) => r[key]));
}
const report = { label, runs: results, median: medianRow };
const json = JSON.stringify(report, null, 2);
if (outFile !== null) writeFileSync(resolve(outFile), `${json}\n`);
console.log(json);
process.exit(0);
