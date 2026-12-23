// Swarm Graduation headless Electron CDP smoke (S1–S5, Milestone 6.3, ADR-0103).
//
//   npm run smoke:swarm --workspace @omp-ui/desktop -- [--keep] [--out=DIR] [chromium switches]
//
// Boots the real app through `scripts/dev-headless.mjs --pane` (full Electron
// main + preload + renderer + remote web bundle) against a throwaway HOME,
// XDG dirs, and registry. Every model call goes to a scripted loopback
// OpenAI-compatible provider (`probe/scripted`, zero API keys) against a
// scratch git repo. Drives S1–S5 over CDP and writes out/swarm-smoke/summary.json
// plus PNG screenshots; exits 0 only when all 5 rows pass.
//
// Every function passed to `cdp.run` is serialized and evaluated in the page.
/* global window, document, HTMLInputElement, HTMLSelectElement, HTMLTextAreaElement, KeyboardEvent, MouseEvent */
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Cdp, pageTarget, waitFor } from "./lib/cdp.mjs";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, "..");

// ---------------------------------------------------------------- flags

const argv = process.argv.slice(2);
const flag = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const keep = argv.includes("--keep");
const outDir = path.resolve(flag("out") ?? path.join(desktopDir, "out", "swarm-smoke"));
const chromiumArgs = argv.filter((a) => a !== "--keep" && !a.startsWith("--out="));

if (process.platform !== "linux") {
  console.error("swarm-smoke: Linux only (dev:headless uses Chromium's headless Ozone platform)");
  process.exit(2);
}

// ---------------------------------------------------------------- omp binary

function resolveOmp() {
  const candidates = [
    process.env.OMP_UI_OMP_PATH,
    path.join(process.env.OMP_UI_INSTALL_DIR ?? path.join(os.homedir(), ".local", "share", "omp-ui", "bin"), "omp"),
    ...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, "omp")),
    path.join(os.homedir(), ".bun", "bin", "omp"),
  ];
  return candidates.find((c) => c !== undefined && fs.existsSync(c)) ?? null;
}
const ompPath = resolveOmp();
if (ompPath === null) {
  console.error("swarm-smoke: no omp binary found (set OMP_UI_OMP_PATH)");
  process.exit(2);
}

// ---------------------------------------------------------------- scratch

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-swarm-smoke-"));
const home = path.join(scratch, "home");
const xdgConfig = path.join(scratch, "config");
const xdgData = path.join(home, ".local", "share");
const dataDir = path.join(scratch, "data");
const registryPath = path.join(dataDir, "registry.json");
const project = path.join(scratch, "proj");
const userData = path.join(xdgConfig, "@omp-ui", "desktop-dev-headless");
for (const dir of [
  path.join(home, ".omp", "agent"),
  xdgConfig,
  path.join(xdgData, "omp", "sessions"),
  dataDir,
  project,
]) {
  fs.mkdirSync(dir, { recursive: true });
}
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

fs.writeFileSync(path.join(project, "README.md"), "# Swarm Smoke Project\n");
const gitInitEnv = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
for (const args of [
  ["init", "-b", "main"],
  ["add", "README.md"],
  ["-c", "user.name=Smoke", "-c", "user.email=smoke@test", "-c", "commit.gpgsign=false", "commit", "-m", "init"],
]) {
  const res = spawnSync("git", args, { cwd: project, env: gitInitEnv, encoding: "utf8" });
  if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
}

// ---------------------------------------------------------------- scripted provider

const COORD_TASK_TAG = "SMOKE_SWARM_TASK";
const WORKER_BRIEF_TAG = "SMOKE_WORKER_BRIEF";
const TRIGGER_APPROVAL_TAG = "SMOKE_TRIGGER_APPROVAL";
const S5_LIVE_TAG = "SMOKE_S5_LIVE_SWARM";
const providerLog = [];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (content) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((p) => (p && typeof p.text === "string" ? p.text : "")).join("\n")
      : "";
const sse = (delta, finish) =>
  `data: ${JSON.stringify({
    id: "swarm-smoke",
    object: "chat.completion.chunk",
    created: 0,
    model: "scripted",
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(finish === null ? {} : { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
  })}\n\n`;

async function scriptedReply(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const joined = messages.map((m) => text(m.content)).join("\n");
  const toolResults = messages.filter((m) => m.role === "tool");
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const lastUserText = lastUser ? text(lastUser.content) : "";
  const isWorker = joined.includes(WORKER_BRIEF_TAG);
  const isS5Live = joined.includes(S5_LIVE_TAG);
  const isCoord = !isWorker && !isS5Live && joined.includes(COORD_TASK_TAG);
  providerLog.push({
    role: isWorker ? "worker" : isCoord ? "coord" : isS5Live ? "s5" : "other",
    tools: toolResults.length,
  });

  if (isCoord) {
    if (toolResults.length === 0) {
      return {
        toolCalls: [
          {
            id: "call_add_worker",
            name: "omp-ui_swarm",
            args: {
              action: "add_member",
              handle: "worker",
              role: "worker",
              workspace: "worktree",
              model: "probe/scripted",
              brief: `${WORKER_BRIEF_TAG}: post an initial update to @coordinator and await steer instructions.`,
            },
          },
        ],
      };
    }
    if (toolResults.length === 1) {
      return {
        toolCalls: [
          {
            id: "call_coord_post",
            name: "omp-ui_swarm_post",
            args: {
              to: ["all"],
              body: "## Coordinator Kickoff\n\nSwarm smoke **markdown** post from `@coordinator` to `@worker`.",
            },
          },
        ],
      };
    }
    return { text: "Coordinator spawned @worker and posted kickoff." };
  }

  if (isWorker) {
    if (joined.includes(TRIGGER_APPROVAL_TAG) && toolResults.length === 0) {
      return {
        toolCalls: [
          {
            id: "call_worker_bash",
            name: "bash",
            args: {
              command:
                "echo 'unlanded smoke commit' > worker-note.txt && git add worker-note.txt && git -c user.name=Smoke -c user.email=smoke@test -c commit.gpgsign=false commit -m 'worker unlanded commit'",
            },
          },
        ],
      };
    }
    return { text: "Worker ready." };
  }

  if (isS5Live) {
    if (toolResults.length === 0 && lastUserText.includes(S5_LIVE_TAG)) {
      return {
        toolCalls: [
          {
            id: "call_s5_post",
            name: "omp-ui_swarm_post",
            args: {
              to: ["all"],
              body: "Live event stream check for S5 narrow web pane.",
            },
          },
        ],
      };
    }
    return { text: "S5 live swarm acknowledged." };
  }

  return { text: "ok" };
}

const provider = createServer((req, res) => {
  if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
    res.writeHead(404).end();
    return;
  }
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    let body = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      // empty body -> plain text reply
    }
    const reply = await scriptedReply(body);
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    if (reply.toolCalls) {
      res.write(
        sse(
          {
            role: "assistant",
            ...(reply.content ? { content: reply.content } : {}),
            tool_calls: reply.toolCalls.map((c, index) => ({
              index,
              id: c.id,
              type: "function",
              function: { name: c.name, arguments: JSON.stringify(c.args) },
            })),
          },
          null,
        ),
      );
      res.write(sse({}, "tool_calls"));
    } else {
      res.write(sse({ role: "assistant", content: reply.text }, null));
      res.write(sse({}, "stop"));
    }
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => provider.listen(0, "127.0.0.1", r));
const providerUrl = `http://127.0.0.1:${provider.address().port}/v1`;

fs.writeFileSync(
  path.join(home, ".omp", "agent", "models.yml"),
  `providers:
  probe:
    baseUrl: ${providerUrl}
    api: openai-completions
    apiKey: none
    models:
      - id: scripted
        name: scripted
        contextWindow: 131072
        maxTokens: 256
        reasoning: false
`,
);
fs.writeFileSync(
  path.join(home, ".omp", "agent", "config.yml"),
  "startup:\n  checkUpdate: false\nretry:\n  enabled: false\n",
);
// Fresh registry: only gettingStartedSeen so Settings -> Swarm default-on seeding runs cleanly.
fs.writeFileSync(registryPath, JSON.stringify({ schemaVersion: 1, settings: { gettingStartedSeen: true } }), {
  mode: 0o600,
});

// ---------------------------------------------------------------- page helpers (run in the page)

const DOM = {
  clickButton: ({ scope, text, label }) => {
    const root = scope === null ? document : document.querySelector(scope);
    if (root === null) return false;
    const btn = [...root.querySelectorAll("button")].find(
      (b) =>
        (label !== null
          ? b.getAttribute("aria-label") === label
          : b.innerText.replace(/\s+/g, " ").trim() === text) && !b.disabled,
    );
    if (btn === undefined) return false;
    btn.click();
    return true;
  },
  clickSelector: (selector) => {
    const el = document.querySelector(selector);
    if (el === null) return false;
    el.click();
    return true;
  },
  fill: ({ selector, value }) => {
    const el = document.querySelector(selector);
    if (el === null) return false;
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : el instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    return true;
  },
  fillAndCommit: ({ selector, value }) => {
    const el = document.querySelector(selector);
    if (el === null) return false;
    el.focus();
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : el instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
    el.blur();
    return true;
  },
  exists: (selector) => document.querySelector(selector) !== null,
  text: (selector) => document.querySelector(selector)?.innerText ?? null,
  overflow: () => ({
    document: document.documentElement.scrollWidth - window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }),
  state: async () => {
    const s = await window.ompBackend.getState();
    return {
      swarmEnabled: s.swarmEnabled === true,
      swarmDefaultSpendCapUsd: s.swarmDefaultSpendCapUsd ?? null,
      swarmModels: s.swarmModels ?? {},
      swarms: s.swarms ?? [],
      sessions: [...s.projects.flatMap((g) => g.sessions), ...s.chats].map((x) => ({
        tabId: x.tabId,
        title: x.title,
        live: x.live,
        swarm: x.swarm ?? null,
        worktree: x.worktree ?? null,
        awaiting: x.awaitingHumanAnswer === true,
        turnRunning: x.turnRunning === true,
      })),
    };
  },
  approvalCard: () => {
    const card = document.querySelector("[data-approval-card]");
    if (card === null) return null;
    return {
      tool: card.querySelector("span.font-mono")?.innerText ?? "",
      buttons: [...card.querySelectorAll("button")].map((b) => b.innerText.trim()),
    };
  },
};

// ---------------------------------------------------------------- summary

const rows = [];
let current = null;
const summary = {
  platform: { os: process.platform, arch: process.arch, node: process.versions.node },
  omp: ompPath,
  ompVersion: spawnSync(ompPath, ["--version"], { encoding: "utf8" }).stdout.trim() || null,
  model: "probe/scripted",
  rows,
  failures: [],
};
function check(name, pass, detail) {
  current.checks.push({ name, pass: pass === true, detail: detail ?? null });
  console.log(
    `${pass === true ? "PASS" : "FAIL"} ${current.id} ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`,
  );
  if (pass !== true) summary.failures.push(`${current.id}: ${name}`);
}
function writeSummary() {
  fs.writeFileSync(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 2));
}

// ---------------------------------------------------------------- boot

const children = [];
function launch(command, args, env, label) {
  const log = fs.openSync(path.join(scratch, `${label}.log`), "a");
  const child = spawn(command, args, { cwd: desktopDir, env, stdio: ["ignore", log, log], detached: true });
  children.push(child);
  return child;
}

async function freePort() {
  const srv = createServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}

const baseEnv = {
  ...process.env,
  HOME: home,
  XDG_CONFIG_HOME: xdgConfig,
  XDG_DATA_HOME: xdgData,
  OMP_UI_REGISTRY_PATH: registryPath,
  OMP_UI_TEST_MODEL: "probe/scripted",
  OMP_UI_OMP_PATH: ompPath,
  OMP_UI_CDP_PORT: String(await freePort()),
};
delete baseEnv.OMP_UI_TEST_ADVISOR;
delete baseEnv.PI_CODING_AGENT_DIR;
delete baseEnv.PI_CONFIG_DIR;

let app;
let remote;
const shot = async (cdp, name) => cdp.screenshot(path.join(outDir, `${name}.png`));

async function cleanup() {
  app?.close();
  remote?.close();
  provider.close();
  for (const child of children) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      // already gone
    }
  }
  await sleep(3_000);
  for (const child of children) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  spawnSync("pkill", ["-KILL", "-f", scratch]);
  if (keep) console.log(`swarm-smoke: scratch kept at ${scratch}`);
  else fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

const watchdog = setTimeout(async () => {
  summary.failures.push("watchdog: smoke exceeded 10 minutes");
  writeSummary();
  await cleanup();
  process.exit(5);
}, 10 * 60_000);

// ---------------------------------------------------------------- shared run state & helpers

const ctx = {
  swarmId: null,
  coordTabId: null,
  workerTabId: null,
  workerBranch: null,
};

async function click(cdp, text, scope = null) {
  await waitFor(() => cdp.run(DOM.clickButton, { scope, text, label: null }), 15_000, `button "${text}"`);
}
async function clickLabel(cdp, label, scope = null) {
  await waitFor(
    () => cdp.run(DOM.clickButton, { scope, text: null, label }),
    15_000,
    `button [aria-label="${label}"]`,
  );
}
async function openSettingsSection(cdp, domainLabel, subTabLabel = null) {
  const modal = '[aria-labelledby="settings-title"]';
  if (!(await cdp.run(DOM.exists, modal))) {
    await clickLabel(cdp, "Settings");
    await waitFor(() => cdp.run(DOM.exists, modal), 15_000, "Settings modal");
  }
  await click(cdp, domainLabel, `${modal} nav[aria-label="Settings domains"]`);
  if (subTabLabel !== null) {
    const tablist = `${modal} [role="tablist"][aria-label="${domainLabel} sections"]`;
    await click(cdp, subTabLabel, tablist);
    await waitFor(
      () =>
        cdp.run(
          ({ scope, text }) => {
            const root = document.querySelector(scope);
            if (root === null) return false;
            const tab = [...root.querySelectorAll('button[role="tab"]')].find(
              (b) => b.innerText.replace(/\s+/g, " ").trim() === text,
            );
            return tab?.getAttribute("aria-selected") === "true";
          },
          { scope: tablist, text: subTabLabel },
        ),
      10_000,
      `Settings sub-tab "${domainLabel} -> ${subTabLabel}" selected`,
    );
  }
}
async function closeSettings(cdp) {
  if (await cdp.run(DOM.exists, '[aria-labelledby="settings-title"]')) {
    await clickLabel(cdp, "Close settings", '[aria-labelledby="settings-title"]').catch(() =>
      cdp.key("Escape", "Escape", 27),
    );
    await waitFor(
      async () => !(await cdp.run(DOM.exists, '[aria-labelledby="settings-title"]')),
      10_000,
      "Settings closed",
    );
  }
}

// ---------------------------------------------------------------- rows (S1–S5)

const ROWS = [
  [
    "S1",
    "Graduated Settings",
    async () => {
      await openSettingsSection(app, "Capabilities", "Experimental");
      const experimentalText = await app.run(DOM.text, '[aria-labelledby="settings-title"]');
      const swarmAbsentFromExperimental =
        typeof experimentalText === "string" && !/\bSwarm\b.*orchestration/i.test(experimentalText);
      const experimentalHasSwarmSwitch = await app.run(
        DOM.exists,
        '[aria-labelledby="settings-title"] [role="switch"][aria-label="Swarm"]',
      );
      check(
        "Swarm absent from Settings -> Experimental",
        swarmAbsentFromExperimental && !experimentalHasSwarmSwitch,
        { experimentalHasSwarmSwitch },
      );

      await openSettingsSection(app, "Capabilities", "Council & Swarm");
      await waitFor(
        () => app.run(DOM.exists, '[aria-labelledby="settings-title"] [role="switch"][aria-label="Swarm"]'),
        10_000,
        "Swarm switch",
      );
      const defaultChecked = await app.run(
        () =>
          document
            .querySelector('[aria-labelledby="settings-title"] [role="switch"][aria-label="Swarm"]')
            ?.getAttribute("aria-checked") ?? null,
      );
      check("Settings -> Swarm enabled by default on fresh registry", defaultChecked === "true", {
        defaultChecked,
      });

      await app.run(DOM.fillAndCommit, {
        selector: '[aria-labelledby="settings-title"] input[aria-label="Default swarm spend cap (USD)"]',
        value: "12.5",
      });
      await app.run(DOM.fillAndCommit, {
        selector: '[aria-labelledby="settings-title"] input[aria-label="Worker model"]',
        value: "probe/scripted",
      });

      await waitFor(async () => {
        const s = await app.run(DOM.state);
        return s.swarmDefaultSpendCapUsd === 12.5 && s.swarmModels?.worker === "probe/scripted";
      }, 15_000, "Swarm settings persisted");

      const s1Shot = await shot(app, "S1-settings-swarm");
      await closeSettings(app);

      // Reload renderer and verify settings survive reload.
      await app.send("Page.reload");
      await waitFor(
        () => app.run(() => typeof window.ompBackend === "object" && document.querySelector("aside") !== null),
        60_000,
        "renderer reloaded after S1",
      );
      await openSettingsSection(app, "Capabilities", "Council & Swarm");
      await waitFor(
        () => app.run(DOM.exists, '[aria-labelledby="settings-title"] [role="switch"][aria-label="Swarm"]'),
        15_000,
        "Swarm switch after reload",
      );
      const afterReload = await app.run(() => ({
        checked:
          document
            .querySelector('[aria-labelledby="settings-title"] [role="switch"][aria-label="Swarm"]')
            ?.getAttribute("aria-checked") ?? null,
        spendCap:
          document.querySelector(
            '[aria-labelledby="settings-title"] input[aria-label="Default swarm spend cap (USD)"]',
          )?.value ?? null,
        workerModel:
          document.querySelector('[aria-labelledby="settings-title"] input[aria-label="Worker model"]')
            ?.value ?? null,
      }));
      check(
        "Global role model and default spend cap persist across reload",
        afterReload.checked === "true" &&
          afterReload.spendCap === "12.5" &&
          afterReload.workerModel === "probe/scripted",
        afterReload,
      );
      await closeSettings(app);
      return s1Shot;
    },
  ],
  [
    "S2",
    "Launch & Swarm Stage Views",
    async () => {
      // Open ProjectQuickOpen via sidebar "New session — pick a project", filter to proj, and press Shift+Enter for NewSessionDialog.
      await clickLabel(app, "New session — pick a project");
      await waitFor(
        () =>
          app.run(
            DOM.exists,
            '[role="dialog"] input[placeholder*="project" i], [role="dialog"] input[type="text"], [role="dialog"] input:not([type])',
          ),
        15_000,
        "ProjectQuickOpen dialog",
      );
      await app.run(() => {
        const input = document.querySelector(
          '[role="dialog"] input[placeholder*="project" i], [role="dialog"] input[type="text"], [role="dialog"] input:not([type])',
        );
        if (input instanceof HTMLInputElement) {
          input.focus();
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "proj");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      await sleep(200);
      await app.key("Enter", "Enter", 13, 8);
      await waitFor(
        () => app.run(DOM.exists, '[role="switch"][aria-label="Run as swarm"]'),
        15_000,
        "NewSessionDialog Run as swarm switch",
      );
      await app.run(DOM.clickSelector, '[role="switch"][aria-label="Run as swarm"]');
      await waitFor(() => app.run(DOM.exists, "#newsession-swarm-approval"), 10_000, "swarm approval select");
      await app.run(DOM.fill, { selector: "#newsession-swarm-approval", value: "always-ask" });
      await app.run(DOM.fill, { selector: "#newsession-title", value: "Smoke Swarm" });
      await app.run(DOM.fill, {
        selector: "#newsession-prompt",
        value: `${COORD_TASK_TAG}: spawn @worker in a worktree and post kickoff.`,
      });
      await click(app, "Start session");

      // Wait for Swarm stage to mount and for both coordinator & @worker posts to land on the board.
      await waitFor(
        () => app.run(DOM.exists, '[role="tablist"][aria-label="Swarm stage views"]'),
        45_000,
        "Swarm stage mounted",
      );
      const ready = await waitFor(async () => {
        const s = await app.run(DOM.state);
        const sw = s.swarms[0];
        if (!sw) return null;
        const coord = s.sessions.find((x) => x.swarm?.swarmId === sw.swarmId && x.swarm?.role === "coordinator");
        const worker = s.sessions.find((x) => x.swarm?.swarmId === sw.swarmId && x.swarm?.role === "worker");
        if (!coord || !worker || !worker.worktree) return null;
        // Wait until coordinator & worker have posted (postCount >= 3: brief + coord + worker),
        // left booting/active, and settled to waiting/idle (#1885).
        if (
          sw.postCount < 3 ||
          sw.waitingCount < 2 ||
          sw.activeCount > 0 ||
          coord.turnRunning ||
          worker.turnRunning
        ) return null;
        return { sw, coord, worker };
      }, 90_000, "coordinator & @worker spawned and posted");
      ctx.swarmId = ready.sw.swarmId;
      ctx.coordTabId = ready.coord.tabId;
      ctx.workerTabId = ready.worker.tabId;
      ctx.workerBranch = ready.worker.worktree.branch;

      // Board view check + overflow
      await click(app, "Board", '[role="tablist"][aria-label="Swarm stage views"]');
      await waitFor(
        () => app.run(DOM.exists, '[data-swarm-roster-member="worker"]'),
        15_000,
        "Board view roster @worker",
      );
      const boardOverflow = await app.run(DOM.overflow);
      const boardShot = await shot(app, "S2-board");

      // Lanes view check + overflow
      await click(app, "Lanes", '[role="tablist"][aria-label="Swarm stage views"]');
      await waitFor(
        () => app.run(DOM.exists, '[data-swarm-lane-row="worker"]'),
        15_000,
        "Lanes view row @worker",
      );
      const lanesOverflow = await app.run(DOM.overflow);
      const lanesShot = await shot(app, "S2-lanes");

      // Constellation view check + overflow
      await click(app, "Constellation", '[role="tablist"][aria-label="Swarm stage views"]');
      await waitFor(
        () => app.run(DOM.exists, "[data-swarm-constellation]"),
        15_000,
        "Constellation view",
      );
      const constOverflow = await app.run(DOM.overflow);
      check(
        "Board -> Lanes -> Constellation switch with zero horizontal overflow",
        boardOverflow.document <= 0 && lanesOverflow.document <= 0 && constOverflow.document <= 0,
        { boardOverflow, lanesOverflow, constOverflow },
      );

      // Click a Constellation speech bubble and assert full-post markdown reader opens.
      await waitFor(
        () => app.run(DOM.exists, "[data-constellation-bubble]"),
        15_000,
        "Constellation speech bubble",
      );
      await app.run(() => {
        const bubble = document.querySelector("[data-constellation-bubble]");
        bubble?.click();
      });
      await waitFor(
        () => app.run(DOM.exists, "[data-constellation-post-inspector]"),
        10_000,
        "Constellation full-post markdown reader",
      );
      const inspectorText = await app.run(DOM.text, "[data-constellation-post-inspector]");
      const constShot = await shot(app, "S2-constellation-reader");
      check(
        "Constellation speech bubble opens full-post markdown reader",
        typeof inspectorText === "string" && inspectorText.trim().length > 0,
        { length: inspectorText?.length ?? 0 },
      );
      // Dismiss post inspector via Escape.
      await app.key("Escape", "Escape", 27);
      await waitFor(
        async () => !(await app.run(DOM.exists, "[data-constellation-post-inspector]")),
        10_000,
        "post inspector dismissed",
      );

      // Click @worker member node and verify Drawer Swap + Finish worktree… + Escape dismiss.
      await waitFor(
        () =>
          app.run(() => {
            const node = document.querySelector('[data-constellation-handle="worker"]');
            if (!node) return false;
            node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
            return true;
          }),
        15_000,
        "Constellation @worker node click",
      );
      await waitFor(
        () => app.run(DOM.exists, 'aside[aria-label="Member details for @worker"]'),
        10_000,
        "Member drawer for @worker",
      );
      const drawerInfo = await app.run(() => {
        const drawer = document.querySelector('aside[aria-label="Member details for @worker"]');
        if (!drawer) return null;
        const buttons = [...drawer.querySelectorAll("button")].map((b) => b.innerText.replace(/\s+/g, " ").trim());
        return { buttons };
      });
      const drawerShot = await shot(app, "S2-member-drawer");
      check(
        "Member drawer exposes Swap and Finish worktree…",
        drawerInfo !== null &&
          drawerInfo.buttons.includes("Swap") &&
          drawerInfo.buttons.includes("Finish worktree…"),
        drawerInfo,
      );

      // Escape dismisses the member drawer.
      await app.key("Escape", "Escape", 27);
      await waitFor(
        async () => !(await app.run(DOM.exists, 'aside[aria-label="Member details for @worker"]')),
        10_000,
        "Member drawer dismissed via Escape",
      );
      check(
        "Escape dismisses member drawer",
        !(await app.run(DOM.exists, 'aside[aria-label="Member details for @worker"]')),
      );

      return [boardShot, lanesShot, constShot, drawerShot];
    },
  ],
  [
    "S3",
    "Live Approvals & Steering",
    async () => {
      // Open the session card's Swarm page so SwarmPane is mounted live alongside SwarmStage.
      // Every visited tab keeps its card mounted, so only a laid-out one counts.
      await waitFor(
        () =>
          app.run(() => {
            const shown = (selector) =>
              [...document.querySelectorAll(selector)].find((el) => el.getClientRects().length > 0);
            const card = shown("[data-session-card]");
            if (card === undefined) {
              shown("[data-session-card-button]")?.click();
              return false;
            }
            if (card.innerText.includes("Members") && card.innerText.includes("Board")) return true;
            card.querySelector('[data-card-row="swarm"]')?.click();
            return false;
          }),
        15_000,
        "session card Swarm page mounted",
      );

      // Steer @worker from SwarmStage steer bar (outside [data-session-card]) to trigger a bash approval prompt under always-ask.
      const steerPosted = await app.run(
        ({ recipient, message }) => {
          const selects = [...document.querySelectorAll('select[aria-label="Recipient"]')];
          const select = selects.find((el) => !el.closest("[data-session-card]"));
          const form = select?.closest("form");
          if (!(select instanceof HTMLSelectElement) || !form) return false;
          const input = form.querySelector('input[aria-label="Steer message"]');
          const button = [...form.querySelectorAll("button")].find(
            (b) => b.innerText.replace(/\s+/g, " ").trim() === "Post",
          );
          if (!(input instanceof HTMLInputElement) || !(button instanceof HTMLButtonElement)) return false;
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, recipient);
          select.dispatchEvent(new Event("change", { bubbles: true }));
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, message);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          button.click();
          return true;
        },
        {
          recipient: "worker",
          message: `${TRIGGER_APPROVAL_TAG}: create and commit worker-note.txt in your worktree`,
        },
      );
      if (!steerPosted) throw new Error("SwarmStage steer bar not found outside [data-session-card]");

      // Wait for live approval surfaces (Attention stack, SwarmStage copper banner, session card SwarmPane pill) without reload.
      const surfaces = await waitFor(async () => {
        const res = await app.run(() => {
          const attention = document.querySelector('[role="group"][aria-label^="Needs attention"]')?.innerText ?? "";
          const stageBanner = [...document.querySelectorAll("button")].find(
            (b) => b.innerText.replace(/\s+/g, " ").trim() === "Open @worker",
          );
          const bannerText = stageBanner?.parentElement?.innerText ?? "";
          const cardPill = [...document.querySelectorAll("button")].find((b) =>
            /^\d+ approvals?$/.test(b.innerText.replace(/\s+/g, " ").trim()),
          );
          return {
            attentionHasWorker: attention.length > 0,
            bannerOk: bannerText.includes("@worker is waiting on you"),
            cardPillText: cardPill?.innerText.replace(/\s+/g, " ").trim() ?? null,
          };
        });
        return res.attentionHasWorker && res.bannerOk && res.cardPillText !== null ? res : null;
      }, 60_000, "live approval banner, attention card, and SwarmPane pill");

      const awaitingShot = await shot(app, "S3-awaiting-approval");
      check(
        "Attention stack, Swarm stage copper banner, and SwarmPane pill update live without reload",
        surfaces.attentionHasWorker && surfaces.bannerOk && surfaces.cardPillText === "1 approval",
        surfaces,
      );

      // Jump to @worker via Open @worker and answer the approval card.
      await click(app, "Open @worker");
      const card = await waitFor(() => app.run(DOM.approvalCard), 20_000, "worker approval card");
      const allowLabel = card.buttons.find((b) => /^Allow( once)?$/i.test(b)) ?? "Allow";
      await click(app, allowLabel, "[data-approval-card]");

      // Wait for @worker to finish its bash commit turn and return to coordinator.
      await waitFor(async () => {
        const s = await app.run(DOM.state);
        const w = s.sessions.find((x) => x.tabId === ctx.workerTabId);
        return w !== undefined && !w.awaiting && !w.turnRunning;
      }, 60_000, "worker finished bash commit after approval");

      // Return to coordinator tab and verify approval pill & copper banner cleared immediately.
      await app.run((tabId) => window.ompBackend.getState().then(() => tabId), ctx.coordTabId);
      await waitFor(
        () =>
          app.run((coordTabId) => {
            const tile = document.querySelector(`aside [data-tab-id="${coordTabId}"], aside button`);
            // Prefer clicking the coordinator's sidebar tile by title "Smoke Swarm"
            const span = [...document.querySelectorAll("aside [data-session-tile-title]")].find((s) =>
              (s.getAttribute("title") ?? "").includes("Smoke Swarm"),
            );
            const btn = span?.closest("button") ?? tile;
            if (!btn) return false;
            btn.click();
            return true;
          }, ctx.coordTabId),
        15_000,
        "return to coordinator tab",
      );

      const cleared = await waitFor(async () => {
        const res = await app.run(() => {
          const banner = [...document.querySelectorAll("button")].find(
            (b) => b.innerText.replace(/\s+/g, " ").trim() === "Open @worker",
          );
          const cardPill = [...document.querySelectorAll("button")].find((b) =>
            /^\d+ approvals?$/.test(b.innerText.replace(/\s+/g, " ").trim()),
          );
          return { hasBanner: banner !== undefined, hasCardPill: cardPill !== undefined };
        });
        return !res.hasBanner && !res.hasCardPill ? res : null;
      }, 15_000, "approval pill and banner cleared");

      const clearedShot = await shot(app, "S3-approval-cleared");
      check(
        "Answering approval prompt clears copper banner and SwarmPane pill immediately",
        !cleared.hasBanner && !cleared.hasCardPill,
        cleared,
      );
      return [awaitingShot, clearedShot];
    },
  ],
  [
    "S4",
    "Pause, Stop, & Unlanded Worktree Recovery",
    async () => {
      // Ensure Swarm stage header is visible on coordinator tab.
      await waitFor(
        () => app.run(DOM.exists, '[role="tablist"][aria-label="Swarm stage views"]'),
        15_000,
        "Swarm stage visible for S4",
      );

      const clickStageHeader = (text) =>
        waitFor(
          () =>
            app.run((btnText) => {
              const hdr = document.querySelector('[role="tablist"][aria-label="Swarm stage views"]')?.closest("header");
              if (!hdr) return false;
              const btn = [...hdr.querySelectorAll("button")].find(
                (b) => b.innerText.replace(/\s+/g, " ").trim() === btnText && !b.disabled,
              );
              if (!btn) return false;
              btn.click();
              return true;
            }, text),
          15_000,
          `SwarmStageHeader button "${text}"`,
        );

      // Pause active swarm.
      await clickStageHeader("Pause");
      await waitFor(async () => {
        const s = await app.run(DOM.state);
        return s.swarms.find((sw) => sw.swarmId === ctx.swarmId)?.status === "paused";
      }, 15_000, "swarm paused");
      const resumeBtnVisible = await waitFor(
        () =>
          app.run(() => {
            const hdr = document.querySelector('[role="tablist"][aria-label="Swarm stage views"]')?.closest("header");
            return hdr !== null && [...hdr.querySelectorAll("button")].some(
              (b) => b.innerText.replace(/\s+/g, " ").trim() === "Resume",
            );
          }),
        10_000,
        "Resume button visible",
      );
      check("Pause transitions active swarm to paused", resumeBtnVisible === true);

      // Resume paused swarm.
      await clickStageHeader("Resume");
      await waitFor(async () => {
        const s = await app.run(DOM.state);
        return s.swarms.find((sw) => sw.swarmId === ctx.swarmId)?.status === "active";
      }, 15_000, "swarm resumed");
      check("Resume transitions paused swarm back to active", true);

      // Stop swarm while @worker holds an unlanded commit.
      await clickStageHeader("Stop");
      await clickStageHeader("Confirm stop");
      await waitFor(async () => {
        const s = await app.run(DOM.state);
        return s.swarms.find((sw) => sw.swarmId === ctx.swarmId)?.status === "closed";
      }, 30_000, "swarm closed");

      // Verify SwarmTether and unlanded worktrees banner remain visible.
      const recovery = await waitFor(async () => {
        const res = await app.run((workerTabId) => {
          const tetherRow = document.querySelector(`[data-swarm-tether-tab="${workerTabId}"]`);
          const tetherGroup = tetherRow?.closest('[role="group"]')?.innerText ?? "";
          const bannerBtn = [...document.querySelectorAll("button")].find(
            (b) => b.innerText.replace(/\s+/g, " ").trim() === "Finish worktree…",
          );
          const hasUnlandedText = document.body.innerText.includes("unlanded worktree");
          return {
            tetherVisible: tetherRow !== null,
            tetherUnlanded: tetherGroup.includes("unlanded"),
            bannerVisible: bannerBtn !== undefined && hasUnlandedText,
          };
        }, ctx.workerTabId);
        return res.tetherVisible && res.tetherUnlanded && res.bannerVisible ? res : null;
      }, 20_000, "SwarmTether and unlanded banner after stop");

      const stoppedShot = await shot(app, "S4-stopped-unlanded");
      check(
        "Stopped swarm preserves SwarmTether and unlanded worktree banner",
        recovery.tetherVisible && recovery.tetherUnlanded && recovery.bannerVisible,
        recovery,
      );

      // Click Finish worktree… in the unlanded banner and assert Finish Worktree modal opens for @worker.
      await app.run(() => {
        const btn = [...document.querySelectorAll("button")].find(
          (b) => b.innerText.replace(/\s+/g, " ").trim() === "Finish worktree…",
        );
        btn?.click();
      });
      const modalTitle = await waitFor(
        () =>
          app.run(() => {
            const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
            const d = dialogs.find((el) => /finish worktree/i.test(el.innerText ?? ""));
            return d ? d.innerText.slice(0, 200) : null;
          }),
        15_000,
        "Finish worktree modal",
      );
      const modalShot = await shot(app, "S4-finish-worktree-modal");
      check(
        "Clicking Finish worktree… opens Finish Worktree modal for @worker",
        typeof modalTitle === "string" &&
          /finish worktree/i.test(modalTitle) &&
          (ctx.workerBranch === null || modalTitle.includes(ctx.workerBranch)),
        { branch: ctx.workerBranch },
      );

      // Cancel modal so the unlanded worktree remains available for S5.
      await click(app, "Cancel");
      await waitFor(
        async () =>
          !(await app.run(() =>
            [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some((el) =>
              /finish worktree/i.test(el.innerText ?? ""),
            ),
          )),
        10_000,
        "Finish worktree modal closed",
      );
      return [stoppedShot, modalShot];
    },
  ],
  [
    "S5",
    "Served Web Pane & Narrow Viewport",
    async () => {
      const paneUrl = fs.readFileSync(path.join(dataDir, "dev-pane-url.txt"), "utf8").trim();
      const helper = path.join(scratch, "pane-client.cjs");
      fs.writeFileSync(
        helper,
        `const { app, BrowserWindow } = require("electron");
app.setPath("userData", ${JSON.stringify(path.join(scratch, "pane-client"))});
app.on("window-all-closed", () => {});
app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 390, height: 844, show: true });
  void win.loadURL(${JSON.stringify(paneUrl)});
});
`,
      );
      const port = await freePort();
      launch(
        require("electron"),
        [
          helper,
          `--remote-debugging-port=${port}`,
          "--ozone-platform=headless",
          "--ozone-override-screen-size=1600,1000",
          ...chromiumArgs,
        ],
        baseEnv,
        "pane-client",
      );
      const target = await waitFor(
        () => pageTarget(port, (u) => u.startsWith("http://127.0.0.1")),
        60_000,
        "pane client page",
      );
      remote = await Cdp.connect(target.webSocketDebuggerUrl, { baseDir: desktopDir });
      await remote.send("Page.enable");
      await remote.send("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await remote.send("Page.reload");
      await waitFor(
        () =>
          remote.run(
            () => typeof window.ompBackend === "object" && (document.querySelector("#root")?.childElementCount ?? 0) > 0,
          ),
        90_000,
        "narrow web pane mounted",
      );

      // Install a live swarm:event listener on the narrow web pane to verify events stream without reload.
      await remote.run(() => {
        window.__smokeSwarmEvents = [];
        window.ompBackend.onSwarmEvent((ev) => {
          window.__smokeSwarmEvents.push(ev);
        });
      });

      // Open Sessions drawer on 390x844 and select @worker via SwarmTether.
      await click(remote, "Sessions");
      await waitFor(
        () => remote.run(DOM.exists, `[data-swarm-tether-tab="${ctx.workerTabId}"]`),
        20_000,
        "narrow web pane SwarmTether @worker",
      );
      await remote.run(DOM.clickSelector, `[data-swarm-tether-tab="${ctx.workerTabId}"]`);
      await waitFor(
        () => remote.run(DOM.exists, 'button[aria-label="Session actions"]'),
        15_000,
        "mobile Session HUD actions button",
      );
      const hudOverflow = await remote.run(DOM.overflow);

      // Open mobile Session HUD sheet and verify Finish worktree… is exposed.
      await clickLabel(remote, "Session actions");
      const hasFinishInHud = await waitFor(
        () =>
          remote.run(() =>
            [...document.body.querySelectorAll("button")].some(
              (b) => b.innerText.replace(/\s+/g, " ").trim() === "Finish worktree…",
            ),
          ),
        15_000,
        "Finish worktree… in mobile Session HUD",
      );
      const hudShot = await shot(remote, "S5-390x844-hud");
      check("390x844 mobile Session HUD exposes Finish worktree…", hasFinishInHud === true);

      // Close Session actions sheet via Escape.
      await remote.key("Escape", "Escape", 27);
      await sleep(300);

      // Trigger a live swarm from desktop via NewSessionDialog and verify the narrow web pane receives live swarm events without reload.
      const prevSwarmIds = new Set((await app.run(DOM.state)).swarms.map((s) => s.swarmId));
      await clickLabel(app, "New session — pick a project");
      await waitFor(
        () =>
          app.run(
            DOM.exists,
            '[role="dialog"] input[placeholder*="project" i], [role="dialog"] input[type="text"], [role="dialog"] input:not([type])',
          ),
        15_000,
        "ProjectQuickOpen dialog (S5)",
      );
      await app.run(() => {
        const input = document.querySelector(
          '[role="dialog"] input[placeholder*="project" i], [role="dialog"] input[type="text"], [role="dialog"] input:not([type])',
        );
        if (input instanceof HTMLInputElement) {
          input.focus();
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "proj");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      await sleep(200);
      await app.key("Enter", "Enter", 13, 8);
      await waitFor(
        () => app.run(DOM.exists, '[role="switch"][aria-label="Run as swarm"]'),
        15_000,
        "NewSessionDialog Run as swarm switch (S5)",
      );
      await app.run(DOM.clickSelector, '[role="switch"][aria-label="Run as swarm"]');
      await app.run(DOM.fill, { selector: "#newsession-title", value: "Smoke Swarm S5" });
      await app.run(DOM.fill, {
        selector: "#newsession-prompt",
        value: `${S5_LIVE_TAG}: verify live event streaming to narrow web pane`,
      });
      await click(app, "Start session");

      const liveSwarmId = await waitFor(async () => {
        const s = await app.run(DOM.state);
        const created = s.swarms.find((sw) => !prevSwarmIds.has(sw.swarmId));
        return created ? created.swarmId : null;
      }, 45_000, "S5 live swarm started");

      const streamed = await waitFor(
        () =>
          remote.run((targetSwarmId) => {
            const evs = window.__smokeSwarmEvents ?? [];
            const matched = evs.filter((e) => e && e.swarmId === targetSwarmId);
            return matched.length > 0 ? { count: matched.length, types: matched.map((e) => e.type) } : null;
          }, liveSwarmId),
        45_000,
        "live swarm events streamed to narrow web pane",
      );
      const finalOverflow = await remote.run(DOM.overflow);
      const liveShot = await shot(remote, "S5-390x844-live");
      check(
        "Live swarm events stream cleanly to 390x844 web pane without reload",
        streamed.count > 0,
        streamed,
      );
      check(
        "390x844 narrow viewport has zero horizontal overflow",
        hudOverflow.document <= 0 && finalOverflow.document <= 0 && finalOverflow.innerWidth === 390,
        { hudOverflow, finalOverflow },
      );
      return [hudShot, liveShot];
    },
  ],
];

// ---------------------------------------------------------------- main

let exitCode = 1;
try {
  console.log(`swarm-smoke: scratch=${scratch} omp=${ompPath} (${summary.ompVersion})`);
  const webBuilt = fs.existsSync(path.join(desktopDir, "out", "web", "index.html"));
  launch(
    process.execPath,
    [path.join(here, "dev-headless.mjs"), "--pane", ...(webBuilt ? ["--no-web-watch"] : []), ...chromiumArgs],
    baseEnv,
    "dev-headless",
  );
  const portFile = path.join(userData, "dev-cdp-port.txt");
  const port = await waitFor(
    () => (fs.existsSync(portFile) ? fs.readFileSync(portFile, "utf8").trim() : null),
    240_000,
    "app CDP port file",
  );
  const target = await waitFor(() => pageTarget(port, (u) => !u.startsWith("devtools:")), 120_000, "app page");
  app = await Cdp.connect(target.webSocketDebuggerUrl, { baseDir: desktopDir });
  await app.send("Page.enable");
  await waitFor(
    () => app.run(() => typeof window.ompBackend === "object" && document.querySelector("aside") !== null),
    120_000,
    "renderer mounted",
  );
  await app.run((cwd) => window.ompBackend.addProject(cwd), project);
  await waitFor(
    async () => (await app.run(() => window.ompBackend.getState())).projects.length === 1,
    15_000,
    "project registered",
  );
  await waitFor(async () => {
    const res = await fetch(fs.readFileSync(path.join(dataDir, "dev-pane-url.txt"), "utf8").trim()).catch(() => null);
    return res !== null && res.ok && !(await res.text()).includes("not built");
  }, 240_000, "web bundle served");

  for (const [id, title, body] of ROWS) {
    current = { id, title, pass: false, checks: [], evidence: null, error: null };
    rows.push(current);
    try {
      current.evidence = await body();
    } catch (err) {
      current.error = err instanceof Error ? err.message : String(err);
      summary.failures.push(`${id}: ${current.error}`);
      console.log(`FAIL ${id} — ${current.error}`);
      try {
        current.evidence = await shot(app, `${id}-failure`);
      } catch {
        // no screenshot available
      }
    }
    current.pass = current.error === null && current.checks.length > 0 && current.checks.every((c) => c.pass);
    writeSummary();
    if (current.error !== null) break;
  }
  summary.providerRequests = providerLog.length;
  exitCode = summary.failures.length === 0 && rows.length === ROWS.length ? 0 : 1;
} catch (err) {
  summary.failures.push(`setup: ${err instanceof Error ? err.message : String(err)}`);
  console.error(err);
} finally {
  writeSummary();
  clearTimeout(watchdog);
  await cleanup();
}
console.log(`swarm-smoke: ${exitCode === 0 ? "PASS" : "FAIL"} — ${path.join(outDir, "summary.json")}`);
process.exit(exitCode);
