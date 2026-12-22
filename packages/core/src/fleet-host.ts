/**
 * Fleet dispatch (issue #899, ADR-0061): the Node half on the owning host.
 * The resource sampler and the OS / package-manager probes (issue #905)
 * behind `fleet:hostReport`, the staged dispatch prompt — written into
 * the lineage dir at accept time, delivered on the initialCommands rail, and
 * unlinked once omp acknowledges the prompt — and the fleet send inbox on
 * the same rail (issue #959).
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  parseFleetMachineTags,
  type FleetHostCapabilities,
  type FleetHostGpu,
  type FleetHostOs,
  type FleetPackageManager,
  type FleetSendMode,
} from "./fleet";
import { writeTextAtomic } from "./atomic-write";
import { withoutAgentEnv } from "./child-env";
import {
  removeLineageArtifact,
  writeLineageArtifact,
} from "./lineage-artifact";
import type { HostStats } from "./types";

export const FLEET_PROMPT_ARTIFACT = "fleet-prompt.md";

/** Stages the dispatch prompt; dies with the lineage dir like every lineage artifact. */
export function stageFleetPrompt(absLineageDir: string, text: string): string {
  return writeLineageArtifact(
    absLineageDir,
    path.join(absLineageDir, FLEET_PROMPT_ARTIFACT),
    text,
  );
}

/** The staged prompt; null when absent, unreadable, or blank. */
export function readFleetPrompt(absLineageDir: string): string | null {
  try {
    const text = fs.readFileSync(
      path.join(absLineageDir, FLEET_PROMPT_ARTIFACT),
      "utf8",
    );
    return text.trim() === "" ? null : text;
  } catch {
    return null;
  }
}

/** Removes the staged prompt after omp acknowledged it; absent is success. */
export function consumeFleetPrompt(absLineageDir: string): void {
  removeLineageArtifact(path.join(absLineageDir, FLEET_PROMPT_ARTIFACT));
}

export const FLEET_INBOX_ARTIFACT = "fleet-inbox.json";

/** One omp-ui_session_send message staged for a dispatched session (issue #959). */
export interface FleetInboxEntry {
  id: string;
  text: string;
  mode: FleetSendMode;
}

function isFleetInboxEntry(value: unknown): value is FleetInboxEntry {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 3) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    v.id !== "" &&
    typeof v.text === "string" &&
    v.text !== "" &&
    (v.mode === "queue" || v.mode === "steer")
  );
}

/** The staged messages in order; [] when absent, unreadable, or malformed. */
export function readFleetInbox(absLineageDir: string): FleetInboxEntry[] {
  try {
    const parsed: unknown = JSON.parse(
      fs.readFileSync(path.join(absLineageDir, FLEET_INBOX_ARTIFACT), "utf8"),
    );
    return Array.isArray(parsed) && parsed.every(isFleetInboxEntry) ? parsed : [];
  } catch {
    return [];
  }
}

/** Appends one message; it rides initialCommands until omp answers it. */
export function stageFleetInbox(absLineageDir: string, entry: FleetInboxEntry): void {
  writeTextAtomic(
    path.join(absLineageDir, FLEET_INBOX_ARTIFACT),
    JSON.stringify([...readFleetInbox(absLineageDir), entry]),
  );
}

/** Drops message `id` once omp answered it; removes the file when empty. */
export function consumeFleetInbox(absLineageDir: string, id: string): void {
  const file = path.join(absLineageDir, FLEET_INBOX_ARTIFACT);
  const rest = readFleetInbox(absLineageDir).filter((e) => e.id !== id);
  if (rest.length === 0) removeLineageArtifact(file);
  else writeTextAtomic(file, JSON.stringify(rest));
}

export interface HostResources {
  cpuCount: number;
  /** 0..1 over the sample window; null when the window saw no ticks. */
  cpuUtilization: number | null;
  totalMemoryBytes: number;
  availableMemoryBytes: number;
}

function cpuTicks(): { idle: number; total: number } {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

/**
 * Available memory: Linux reads `MemAvailable` from /proc/meminfo (it counts
 * reclaimable page cache); every other platform, and any read failure, uses
 * `os.freemem()`. On macOS that under-counts reclaimable pages, which only
 * makes placement conservative there.
 */
function availableMemory(): number {
  if (process.platform === "linux") {
    try {
      const match = /^MemAvailable:\s+(\d+)\s+kB/m.exec(
        fs.readFileSync("/proc/meminfo", "utf8"),
      );
      if (match !== null) return Number(match[1]) * 1024;
    } catch {
      // fall through to os.freemem()
    }
  }
  return os.freemem();
}

/** Two `os.cpus()` snapshots `intervalMs` apart: utilization is 1 - idle/total over every core. */
export async function sampleHostResources(
  intervalMs = 200,
): Promise<HostResources> {
  const before = cpuTicks();
  await delay(intervalMs);
  const after = cpuTicks();
  const totalDelta = after.total - before.total;
  const idleDelta = after.idle - before.idle;
  const cpuUtilization =
    totalDelta > 0
      ? Math.min(1, Math.max(0, 1 - idleDelta / totalDelta))
      : null;
  return {
    cpuCount: os.cpus().length,
    cpuUtilization,
    totalMemoryBytes: os.totalmem(),
    availableMemoryBytes: availableMemory(),
  };
}

/** Shares one sample per window between fleet reports and the session card. */
export function createCachedHostResources(
  ttlMs = 5_000,
  sample: () => Promise<HostResources> = sampleHostResources,
): () => Promise<HostResources> {
  let cached: { at: number; value: Promise<HostResources> } | null = null;
  return () => {
    const now = Date.now();
    if (cached !== null && now - cached.at < ttlMs) return cached.value;
    const entry = { at: now, value: sample() };
    cached = entry;
    // A failed sample is not cached: the next call samples again.
    entry.value.catch(() => {
      if (cached === entry) cached = null;
    });
    return entry.value;
  };
}

/** Space on the drive holding `target`; null when it cannot be read. */
export async function sampleDisk(target: string): Promise<HostStats["disk"]> {
  try {
    const { blocks, bavail, bsize } = await fs.promises.statfs(target);
    return { totalBytes: blocks * bsize, availableBytes: bavail * bsize };
  } catch {
    return null;
  }
}

/** Seams for the OS and package-manager probes; every default reads the real host. */
export interface HostProbeDeps {
  platform?: NodeJS.Platform;
  /** Default process.env: the environment fleet exec children inherit. */
  env?: NodeJS.ProcessEnv;
  /** Default: stat isFile, then access X_OK (F_OK on win32). */
  isExecutableFile?: (p: string) => Promise<boolean>;
  /** Default: utf8 read. */
  readFile?: (p: string) => Promise<string>;
  /** Default: execFile with a 2 s timeout; resolves stdout trimmed. */
  run?: (file: string, args: string[]) => Promise<string>;
  osVersion?: () => string;
  osRelease?: () => string;
  osType?: () => string;
}

const PROBE_RUN_TIMEOUT_MS = 2_000;

async function defaultIsExecutableFile(p: string): Promise<boolean> {
  try {
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(p);
    } catch (err) {
      // winget.exe under WindowsApps is an app execution alias (a reparse
      // point stat may fail to follow); its existence is what counts.
      if (process.platform !== "win32") throw err;
      const link = await fs.promises.lstat(p);
      return link.isFile() || link.isSymbolicLink();
    }
    if (!stat.isFile()) return false;
    await fs.promises.access(
      p,
      process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK,
    );
    return true;
  } catch {
    return false;
  }
}

function defaultRun(file: string, args: string[]): Promise<string> {
  // Executor form (not Promise.withResolvers): core's tsconfig lib is ES2022.
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { env: withoutAgentEnv(), encoding: "utf8", timeout: PROBE_RUN_TIMEOUT_MS, windowsHide: true },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(stdout.trim());
      },
    );
  });
}

/**
 * os-release(5) `KEY=value` lines: blanks and `#` comments skipped, one pair
 * of matching `"` or `'` quotes stripped, `\"`, `\\`, `\$` unescaped.
 */
export function parseOsRelease(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      (value[0] === '"' || value[0] === "'") &&
      value.at(-1) === value[0]
    ) {
      value = value.slice(1, -1);
    }
    fields[key] = value.replace(/\\(["\\$])/g, "$1");
  }
  return fields;
}

async function linuxOs(
  readFile: (p: string) => Promise<string>,
): Promise<FleetHostOs> {
  for (const file of ["/etc/os-release", "/usr/lib/os-release"]) {
    let text: string;
    try {
      text = await readFile(file);
    } catch {
      continue;
    }
    const fields = parseOsRelease(text);
    return {
      name: fields.PRETTY_NAME || fields.NAME || "Linux",
      version: fields.VERSION_ID || null,
    };
  }
  return { name: "Linux", version: null };
}

async function darwinOs(
  run: (file: string, args: string[]) => Promise<string>,
): Promise<FleetHostOs> {
  try {
    return {
      name: "macOS",
      version: (await run("/usr/bin/sw_vers", ["-productVersion"])) || null,
    };
  } catch {
    return { name: "macOS", version: null };
  }
}

/** `os.version()` still says "Windows 10" on Windows 11; build 22000 and up is 11. */
function windowsOs(
  osVersion: () => string,
  osRelease: () => string,
): FleetHostOs {
  let name = "";
  let version: string | null = null;
  try {
    name = osVersion().trim();
  } catch {
    // name stays empty
  }
  try {
    version = osRelease().trim() || null;
  } catch {
    // version stays null
  }
  const build = Number(version?.split(".")[2]);
  if (
    Number.isFinite(build) &&
    build >= 22000 &&
    name.startsWith("Windows 10")
  ) {
    name = `Windows 11${name.slice("Windows 10".length)}`;
  }
  return { name: name || "Windows", version };
}

/** The member's OS for `fleet:hostReport`; never throws, any failure lands on the platform fallback. */
export async function detectHostOs(
  deps: HostProbeDeps = {},
): Promise<FleetHostOs> {
  const platform = deps.platform ?? process.platform;
  const osRelease = deps.osRelease ?? os.release;
  switch (platform) {
    case "linux":
      return linuxOs(deps.readFile ?? ((p) => fs.promises.readFile(p, "utf8")));
    case "darwin":
      return darwinOs(deps.run ?? defaultRun);
    case "win32":
      return windowsOs(deps.osVersion ?? os.version, osRelease);
    default: {
      let name = platform as string;
      let version: string | null = null;
      try {
        name = (deps.osType ?? os.type)() || name;
        version = osRelease() || null;
      } catch {
        // keep what was read
      }
      return { name, version };
    }
  }
}

interface ManagerFallback {
  /** Environment variable the path sits under; absent means `path` is absolute. */
  env?: string;
  path: string;
}

interface ManagerProbe {
  name: string;
  binary: string;
  fallbacks: ManagerFallback[];
  /** Not reported when this manager was found (yum is dnf's compatibility name). */
  unless?: string;
}

const PACKAGE_MANAGER_TABLE: Partial<Record<NodeJS.Platform, ManagerProbe[]>> =
  {
    linux: [
      { name: "dnf", binary: "dnf", fallbacks: [] },
      { name: "yum", binary: "yum", fallbacks: [], unless: "dnf" },
      { name: "apt", binary: "apt-get", fallbacks: [] },
      { name: "zypper", binary: "zypper", fallbacks: [] },
      { name: "pacman", binary: "pacman", fallbacks: [] },
      { name: "apk", binary: "apk", fallbacks: [] },
      {
        name: "brew",
        binary: "brew",
        fallbacks: [{ path: "/home/linuxbrew/.linuxbrew/bin/brew" }],
      },
      { name: "flatpak", binary: "flatpak", fallbacks: [] },
      { name: "snap", binary: "snap", fallbacks: [] },
    ],
    darwin: [
      {
        name: "brew",
        binary: "brew",
        fallbacks: [
          { path: "/opt/homebrew/bin/brew" },
          { path: "/usr/local/bin/brew" },
        ],
      },
      {
        name: "port",
        binary: "port",
        fallbacks: [{ path: "/opt/local/bin/port" }],
      },
    ],
    win32: [
      {
        name: "winget",
        binary: "winget.exe",
        fallbacks: [
          { env: "LOCALAPPDATA", path: "Microsoft\\WindowsApps\\winget.exe" },
        ],
      },
      {
        name: "choco",
        binary: "choco.exe",
        fallbacks: [
          { env: "ChocolateyInstall", path: "bin\\choco.exe" },
          { env: "ProgramData", path: "chocolatey\\bin\\choco.exe" },
        ],
      },
      {
        name: "scoop",
        binary: "scoop.cmd",
        fallbacks: [
          { env: "SCOOP", path: "shims\\scoop.cmd" },
          { env: "USERPROFILE", path: "scoop\\shims\\scoop.cmd" },
        ],
      },
    ],
  };

/** Windows environment names are case-insensitive; everywhere else they are exact. */
function envValue(
  env: NodeJS.ProcessEnv,
  name: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform !== "win32") return env[name];
  const lower = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower) return env[key];
  }
  return undefined;
}

/**
 * Package managers found on this host, in table order. PATH is the one fleet
 * exec children inherit; a manager found only at a known install location is
 * reported with `onPath: false`. Path handling follows `platform`, so the
 * probe runs on any host under test.
 */
export async function detectPackageManagers(
  deps: HostProbeDeps = {},
): Promise<FleetPackageManager[]> {
  const platform = deps.platform ?? process.platform;
  const table = PACKAGE_MANAGER_TABLE[platform];
  if (table === undefined) return [];
  const env = deps.env ?? process.env;
  const isExecutableFile = deps.isExecutableFile ?? defaultIsExecutableFile;
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const pathDirs = (envValue(env, "PATH", platform) ?? "")
    .split(pathApi.delimiter)
    .filter((dir) => dir !== "");

  const probe = async (
    manager: ManagerProbe,
  ): Promise<FleetPackageManager | null> => {
    for (const dir of pathDirs) {
      const candidate = pathApi.join(dir, manager.binary);
      if (await isExecutableFile(candidate))
        return { name: manager.name, path: candidate, onPath: true };
    }
    for (const fallback of manager.fallbacks) {
      let candidate = fallback.path;
      if (fallback.env !== undefined) {
        const base = envValue(env, fallback.env, platform);
        if (base === undefined || base === "") continue;
        candidate = pathApi.join(base, fallback.path);
      }
      if (await isExecutableFile(candidate))
        return { name: manager.name, path: candidate, onPath: false };
    }
    return null;
  };

  const found = await Promise.all(table.map(probe));
  const names = new Set(found.flatMap((m) => (m === null ? [] : [m.name])));
  return found.filter(
    (m, i): m is FleetPackageManager =>
      m !== null &&
      (table[i].unless === undefined || !names.has(table[i].unless)),
  );
}

// ── Host capability probes (Phase 5) ────────────────────────────────────────

export interface HostCapabilitiesProbeOptions {
  tags?: readonly string[];
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  /** Default: execFile with a 2 s timeout; resolves stdout trimmed. */
  exec?: (file: string, args: string[]) => Promise<string>;
  /** Default: stat isFile, then access X_OK (F_OK on win32). */
  isExecutableFile?: (p: string) => Promise<boolean>;
  /** Default: checks if a directory path exists (for ANDROID_HOME / ANDROID_SDK_ROOT). */
  isDirectory?: (p: string) => Promise<boolean>;
}

export interface CachedCapabilitiesProbeOptions extends Omit<HostCapabilitiesProbeOptions, "tags"> {
  /** Refresh interval in milliseconds; default 10 minutes (600_000 ms). */
  refreshMs?: number;
  /** Optional clock for testing. */
  now?: () => number;
}

export interface CachedCapabilitiesProbe {
  /** Synchronous, non-blocking read of the latest probed capabilities merged with live `tags`. */
  read(tags: readonly string[]): FleetHostCapabilities;
  /** Trigger or await an immediate probe refresh (never throws). */
  refresh(): Promise<FleetHostCapabilities>;
  /** Stops any background refresh scheduling. */
  dispose(): void;
}

const DEFAULT_CAPABILITIES_REFRESH_MS = 600_000;

function normalizeCapabilityPlatform(platform: NodeJS.Platform): FleetHostCapabilities["platform"] {
  if (platform === "linux" || platform === "darwin" || platform === "win32") return platform;
  return "other";
}

async function defaultIsDirectory(p: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function hasExecutableOnPath(
  binaries: readonly string[],
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  isExecutableFile: (p: string) => Promise<boolean>,
): Promise<boolean> {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const pathDirs = (envValue(env, "PATH", platform) ?? "")
    .split(pathApi.delimiter)
    .filter((dir) => dir !== "");
  for (const dir of pathDirs) {
    for (const bin of binaries) {
      const names = platform === "win32" && !/\.(exe|cmd|bat)$/i.test(bin) ? [`${bin}.exe`, `${bin}.cmd`, bin] : [bin];
      for (const name of names) {
        try {
          if (await isExecutableFile(pathApi.join(dir, name))) return true;
        } catch {
          // ignore individual probe failures
        }
      }
    }
  }
  return false;
}

function parseNvidiaSmiCsv(stdout: string): FleetHostGpu[] {
  const gpus: FleetHostGpu[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;
    const comma = line.lastIndexOf(",");
    if (comma <= 0) {
      gpus.push({ name: line, vramMb: null, vendor: "nvidia" });
      continue;
    }
    const name = line.slice(0, comma).trim();
    if (name === "") continue;
    const rawMem = line.slice(comma + 1).trim();
    const parsedMem = Number(rawMem);
    const vramMb = Number.isFinite(parsedMem) && parsedMem > 0 ? Math.round(parsedMem) : null;
    gpus.push({ name, vramMb, vendor: "nvidia" });
  }
  return gpus;
}

function parseRocmSmiOutput(stdout: string): FleetHostGpu[] {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
  if (lines.length === 0) return [];
  const gpus: FleetHostGpu[] = [];
  // CSV form from `rocm-smi --showproductname --showmeminfo vram --csv`
  const header = lines[0]!.toLowerCase();
  if (header.includes(",")) {
    const cols = header.split(",").map((c) => c.trim());
    const nameIdx = cols.findIndex((c) => c.includes("card series") || c.includes("card model") || c.includes("product"));
    const vramIdx = cols.findIndex((c) => c.includes("vram total memory"));
    for (const row of lines.slice(1)) {
      const parts = row.split(",").map((p) => p.trim().replace(/^"|"$/g, ""));
      const name = (nameIdx >= 0 ? parts[nameIdx] : parts[1]) ?? "";
      if (name === "") continue;
      let vramMb: number | null = null;
      if (vramIdx >= 0 && parts[vramIdx] !== undefined) {
        const bytes = Number(parts[vramIdx]);
        if (Number.isFinite(bytes) && bytes > 0) {
          vramMb = Math.round(bytes / (1024 * 1024));
        }
      }
      gpus.push({ name, vramMb, vendor: "amd" });
    }
    return gpus;
  }
  // Plain text fallback from `rocm-smi --showproductname`
  for (const line of lines) {
    const match = /Card\s+(?:series|model)\s*:\s*(.+)$/i.exec(line);
    if (match !== null) {
      const name = match[1]!.trim();
      if (name !== "") gpus.push({ name, vramMb: null, vendor: "amd" });
    }
  }
  return gpus;
}

async function probeGpus(
  platform: NodeJS.Platform,
  arch: string,
  exec: (file: string, args: string[]) => Promise<string>,
): Promise<FleetHostGpu[]> {
  const gpus: FleetHostGpu[] = [];

  // Apple Silicon (darwin + arm64)
  if (platform === "darwin" && arch === "arm64") {
    let brand = "";
    let memBytes = 0;
    try {
      brand = (await exec("sysctl", ["-n", "machdep.cpu.brand_string"])).trim();
    } catch {
      // fall through to default Apple Silicon label
    }
    try {
      const raw = (await exec("sysctl", ["-n", "hw.memsize"])).trim();
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) memBytes = parsed;
    } catch {
      // vramMb stays null
    }
    gpus.push({
      name: brand || "Apple Silicon",
      vramMb: memBytes > 0 ? Math.round(memBytes / (1024 * 1024)) : null,
      vendor: "apple",
    });
    return gpus;
  }

  // NVIDIA (linux, win32, etc.)
  try {
    const out = await exec("nvidia-smi", [
      "--query-gpu=name,memory.total",
      "--format=csv,noheader,nounits",
    ]);
    gpus.push(...parseNvidiaSmiCsv(out));
  } catch {
    // nvidia-smi unavailable or timed out
  }

  // AMD ROCm (linux)
  if (platform === "linux") {
    try {
      const out = await exec("rocm-smi", ["--showproductname", "--showmeminfo", "vram", "--csv"]);
      gpus.push(...parseRocmSmiOutput(out));
    } catch {
      try {
        const out = await exec("rocm-smi", ["--showproductname"]);
        gpus.push(...parseRocmSmiOutput(out));
      } catch {
        // rocm-smi unavailable or timed out
      }
    }
  }

  return gpus;
}

const TOOLCHAIN_BINARIES: ReadonlyArray<{ name: string; binaries: readonly string[] }> = [
  { name: "docker", binaries: ["docker"] },
  { name: "podman", binaries: ["podman"] },
  { name: "rust", binaries: ["rustc"] },
  { name: "go", binaries: ["go"] },
  { name: "python", binaries: ["python3", "python"] },
  { name: "node", binaries: ["node"] },
  { name: "bun", binaries: ["bun"] },
];

/**
 * Probes GPUs, toolchains, platform, and arch on this host. Never throws;
 * GPU commands use a 2 s timeout and degrade cleanly to [].
 */
export async function probeHostCapabilities(
  opts: HostCapabilitiesProbeOptions = {},
): Promise<FleetHostCapabilities> {
  const platform = opts.platform ?? process.platform;
  const arch = (opts.arch ?? process.arch).toLowerCase();
  const env = opts.env ?? process.env;
  const exec = opts.exec ?? defaultRun;
  const isExecutableFile = opts.isExecutableFile ?? defaultIsExecutableFile;
  const isDirectory = opts.isDirectory ?? defaultIsDirectory;

  const [
    gpus,
    binaryChecks,
    hasNvcc,
    hasRocmSmi,
    hasXcodebuild,
    hasAndroidSdk,
  ] = await Promise.all([
    probeGpus(platform, arch, exec),
    Promise.all(
      TOOLCHAIN_BINARIES.map(async (tc) => ({
        name: tc.name,
        found: await hasExecutableOnPath(tc.binaries, platform, env, isExecutableFile),
      })),
    ),
    hasExecutableOnPath(["nvcc"], platform, env, isExecutableFile),
    platform === "linux" ? hasExecutableOnPath(["rocm-smi"], platform, env, isExecutableFile) : Promise.resolve(false),
    platform === "darwin" ? hasExecutableOnPath(["xcodebuild"], platform, env, isExecutableFile) : Promise.resolve(false),
    (async (): Promise<boolean> => {
      for (const key of ["ANDROID_HOME", "ANDROID_SDK_ROOT"]) {
        const dir = envValue(env, key, platform);
        if (dir !== undefined && dir.trim() !== "") {
          try {
            if (await isDirectory(dir.trim())) return true;
          } catch {
            // ignore
          }
        }
      }
      return false;
    })(),
  ]);

  const foundMap = new Map(binaryChecks.map((b) => [b.name, b.found]));
  const toolchains: string[] = [];
  const pushTool = (name: string, present: boolean): void => {
    if (present && !toolchains.includes(name)) toolchains.push(name);
  };
  pushTool("docker", foundMap.get("docker") === true);
  pushTool("podman", foundMap.get("podman") === true);
  pushTool("cuda", hasNvcc || gpus.some((g) => g.vendor === "nvidia"));
  pushTool("rocm", hasRocmSmi || gpus.some((g) => g.vendor === "amd"));
  pushTool("xcode", hasXcodebuild);
  pushTool("android-sdk", hasAndroidSdk);
  pushTool("rust", foundMap.get("rust") === true);
  pushTool("go", foundMap.get("go") === true);
  pushTool("python", foundMap.get("python") === true);
  pushTool("node", foundMap.get("node") === true);
  pushTool("bun", foundMap.get("bun") === true);

  return {
    platform: normalizeCapabilityPlatform(platform),
    arch,
    gpus,
    toolchains,
    tags: parseFleetMachineTags(opts.tags ?? []),
  };
}

/**
 * Non-blocking cached host capabilities probe: kicks off an async warm-up probe
 * immediately at construction and refreshes asynchronously once every `refreshMs`
 * (default 10 minutes). `read(tags)` always returns immediately with the latest
 * cached hardware/toolchains merged with the live normalized `tags`.
 */
export function createCachedCapabilitiesProbe(
  opts: CachedCapabilitiesProbeOptions = {},
): CachedCapabilitiesProbe {
  const platform = opts.platform ?? process.platform;
  const arch = (opts.arch ?? process.arch).toLowerCase();
  const refreshMs = opts.refreshMs ?? DEFAULT_CAPABILITIES_REFRESH_MS;
  const now = opts.now ?? Date.now;

  let cached: Omit<FleetHostCapabilities, "tags"> = {
    platform: normalizeCapabilityPlatform(platform),
    arch,
    gpus: [],
    toolchains: [],
  };
  let lastProbeAt = 0;
  let inFlight: Promise<FleetHostCapabilities> | null = null;
  let disposed = false;

  const runProbe = (): Promise<FleetHostCapabilities> => {
    if (inFlight !== null) return inFlight;
    inFlight = probeHostCapabilities(opts)
      .then((result) => {
        if (!disposed) {
          cached = {
            platform: result.platform,
            arch: result.arch,
            gpus: result.gpus,
            toolchains: result.toolchains,
          };
          lastProbeAt = now();
        }
        return result;
      })
      .catch(() => ({
        ...cached,
        tags: [],
      }))
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };

  // Warm up asynchronously at boot without blocking the caller.
  void runProbe();

  return {
    read(tags: readonly string[]): FleetHostCapabilities {
      if (!disposed && inFlight === null && lastProbeAt > 0 && now() - lastProbeAt >= refreshMs) {
        void runProbe();
      }
      return {
        platform: cached.platform,
        arch: cached.arch,
        gpus: cached.gpus.map((g) => ({ ...g })),
        toolchains: [...cached.toolchains],
        tags: parseFleetMachineTags(tags),
      };
    },
    refresh(): Promise<FleetHostCapabilities> {
      return runProbe();
    },
    dispose(): void {
      disposed = true;
    },
  };
}
