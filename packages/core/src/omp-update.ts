import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { withoutAgentEnv } from "./child-env";
import { downloadFileAtomically } from "./download";
import { parseSha256Sums } from "./app-update";
import { defaultDownloadFetch, defaultFetch, type DownloadFetchLike, type FetchLike } from "./fetch";
import { resolveOmpBinary } from "./paths";
import { compareVersions, parseSemver } from "./semver";
import type { OmpUpdateInfo } from "./types";

// Pure, transport- and UI-agnostic omp install/update logic. The Electron main
// process (or a future packages/server) drives this over IPC/dialogs; nothing
// here touches Electron.

export const OMP_NPM_LATEST_URL =
  "https://registry.npmjs.org/@oh-my-pi/pi-coding-agent/latest";
export const OMP_GITHUB_REPO = "can1357/oh-my-pi";
export const OMP_RELEASE_BASE = `https://github.com/${OMP_GITHUB_REPO}/releases/download`;

import { MIN_SUPPORTED_OMP } from "./harness-floor";
export { MIN_SUPPORTED_OMP };

/**
 * True when OMP_UI_OMP_PATH names an existing file (paths.ts resolution
 * precedence): a dev pin outranks the managed copy, so installing into the
 * managed path would be silently ignored. One rule for the local card's
 * suppression and the fleet member's stage refusal.
 */
export function ompPinActive(
  env: NodeJS.ProcessEnv = process.env,
  exists: (p: string) => boolean = existsSync,
): boolean {
  const pinned = env.OMP_UI_OMP_PATH;
  return pinned !== undefined && exists(pinned);
}

/** Ownership manifest omp's `canSelfUpdate()` reads two levels above its binary. */
export const OMP_MANAGER_MANIFEST = { manager: "omp-ui", name: "omp-ui" } as const;

/** `<root>/manager.json` for a binary at `<root>/bin/omp`. */
export function ompManagerManifestPath(binaryPath: string): string {
  return path.join(path.dirname(path.dirname(binaryPath)), "manager.json");
}

/**
 * Declares omp-ui ownership of the managed install so omp (≥18.16) refuses
 * both `update.auto` and `omp update` against it (issue #1062). Never writes
 * under a pin: OMP_UI_OMP_PATH names a directory omp-ui does not own. Only
 * stamps a root whose binary exists; idempotent for an existing omp-ui
 * manifest. Foreign, invalid, or unreadable manifests are left untouched and
 * throw; returns true when ownership is established.
 */
export function stampOmpManager(
  binaryPath: string,
  opts: { pinned?: boolean; exists?: (p: string) => boolean } = {},
): boolean {
  const pinned = opts.pinned ?? ompPinActive();
  const exists = opts.exists ?? existsSync;
  if (pinned || !exists(binaryPath)) return false;
  const file = ompManagerManifestPath(binaryPath);
  let source: string;
  try {
    source = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    mkdirSync(path.dirname(file), { recursive: true });
    // Never overwrite a manifest another owner created after our read.
    writeFileSync(file, `${JSON.stringify(OMP_MANAGER_MANIFEST)}\n`, { flag: "wx" });
    return true;
  }
  const manifest: unknown = JSON.parse(source);
  if (
    manifest === null || typeof manifest !== "object" ||
    !("manager" in manifest) || typeof manifest.manager !== "string" || manifest.manager.length === 0
  ) {
    throw new Error(`invalid omp ownership manifest at ${file}`);
  }
  if (manifest.manager !== OMP_MANAGER_MANIFEST.manager) {
    throw new Error(`omp ownership conflict at ${file}: managed by ${manifest.manager}`);
  }
  return true;
}

/** Extracts `omp/<X.Y.Z>` (the shape of `omp --version`) from output. */
export function parseOmpVersion(output: string): string | null {
  const raw = /omp\/(\S+)/.exec(output)?.[1];
  if (!raw) return null;
  const s = parseSemver(raw);
  return s ? `${s.major}.${s.minor}.${s.patch}` : null;
}

/**
 * The GitHub release asset name for a platform/arch, matching omp's own
 * installer (`omp-<platform>-<arch>`, `.exe` on Windows). Null on an
 * unsupported combination.
 */
export function ompAssetName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  const p =
    platform === "linux" ? "linux" : platform === "darwin" ? "darwin" : platform === "win32" ? "windows" : null;
  const a = arch === "x64" || arch === "arm64" ? arch : arch === "ia32" ? "x64" : null;
  if (!p || !a) return null;
  return `omp-${p}-${a}${p === "windows" ? ".exe" : ""}`;
}


/** Runs `omp --version` and resolves with its stdout. Inject for tests. */
export type VersionRunner = (ompPath: string) => Promise<string>;

export const execVersionRunner: VersionRunner = (ompPath) =>
  new Promise((resolve, reject) => {
    execFile(ompPath, ["--version"], { env: withoutAgentEnv(), timeout: 10_000 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });

/** Reads the installed version, or null when the run fails. */
export async function readInstalledOmpVersion(
  ompPath: string,
  runner: VersionRunner = execVersionRunner,
): Promise<string | null> {
  try {
    return parseOmpVersion(await runner(ompPath));
  } catch {
    return null;
  }
}

/**
 * Process-lifetime cache of {@link readInstalledOmpVersion}: a binary at a
 * given path keeps its version until an update replaces it (which invalidates
 * the entry below). A failed read is not cached — the next caller retries.
 */
const installedVersionCache = new Map<string, string>();

/**
 * Bumped by every reset. A cache write only lands when the generation it read
 * under is still current: an `omp --version` spawn that started before a
 * download replaced the binary would otherwise cache the old version after the
 * reset deleted nothing, pinning pre-19.4.11 layer semantics for the whole
 * process (#1688).
 */
let installedVersionGeneration = 0;

/**
 * The installed omp's version, memoized per path; null when the binary is
 * absent or unreadable. Version gates (`supportsExtensionListUnion`,
 * `supportsOutReplies`) read through this so a spawn or an MCP list does not
 * shell out to `omp --version` every time.
 */
export async function readInstalledOmpVersionCached(
  ompPath: string | null,
  runner: VersionRunner = execVersionRunner,
): Promise<string | null> {
  if (ompPath === null) return null;
  const cached = installedVersionCache.get(ompPath);
  if (cached !== undefined) return cached;
  const generation = installedVersionGeneration;
  const version = await readInstalledOmpVersion(ompPath, runner);
  if (version !== null && generation === installedVersionGeneration) {
    installedVersionCache.set(ompPath, version);
  }
  return version;
}

/** Test seam / post-update hook: forget memoized versions (all paths, or one). */
export function resetInstalledOmpVersionCache(ompPath?: string): void {
  installedVersionGeneration += 1;
  if (ompPath === undefined) installedVersionCache.clear();
  else installedVersionCache.delete(ompPath);
}

/** Latest published omp version from the npm registry, or null on failure. */
export async function fetchLatestOmpVersion(
  fetchImpl: FetchLike = defaultFetch,
): Promise<string | null> {
  try {
    const res = await fetchImpl(OMP_NPM_LATEST_URL);
    if (!res.ok) return null;
    const body = (await res.json()) as { version?: unknown };
    if (typeof body?.version !== "string") return null;
    const s = parseSemver(body.version);
    return s ? `${s.major}.${s.minor}.${s.patch}` : null;
  } catch {
    return null;
  }
}

/**
 * Downloads the prebuilt omp binary for this host and validates the temporary
 * executable before atomically replacing the managed copy.
 */
export async function downloadOmp(opts: {
  version: string;
  targetPath: string;
  fetchImpl?: DownloadFetchLike;
  /**
   * Verifies the downloaded file actually runs as omp before it shadows any
   * existing copy. Defaults to {@link execVersionRunner}; pass `null` to skip
   * (low-level callers/tests that write a stub body).
   */
  verifyRunner?: VersionRunner | null;
  onProgress?: (percent: number | null) => void;
  /** Checked immediately before the atomic rename (fleet maintenance revoke). */
  shouldCommit?: () => void;
}): Promise<void> {
  const asset = ompAssetName();
  if (!asset) {
    throw new Error(`unsupported platform/arch for omp binary (${process.platform}/${process.arch})`);
  }
  const version = opts.version.replace(/^v/, "");
  const fetchImpl = opts.fetchImpl ?? defaultDownloadFetch;
  // GitHub publishes SHA256SUMS.txt alongside the assets (same convention as
  // the app updater, security review finding 5). When it exists and names the
  // asset the digest is authoritative: a mismatch fails the download even if
  // the binary prints a correct version. Older tags without the file fall
  // back to the version probe alone.
  const sums = await fetchOmpSha256Sums(`v${version}`, fetchImpl);
  const expectedSha256 = sums?.get(asset) ?? undefined;
  if (sums !== null && expectedSha256 === undefined) {
    console.warn("[omp-update] SHA256SUMS.txt for v%s does not name %s", version, asset);
  } else if (sums === null) {
    console.warn("[omp-update] no SHA256SUMS.txt for v%s; version probe only", version);
  }
  await downloadFileAtomically({
    url: `${OMP_RELEASE_BASE}/v${version}/${asset}`,
    targetPath: opts.targetPath,
    description: `omp ${version}`,
    fetchImpl,
    mode: process.platform === "win32" ? undefined : 0o755,
    onProgress: opts.onProgress,
    expectedSha256,
    validateTemp:
      opts.verifyRunner === null
        ? undefined
        : async (tempPath) => {
            const runner = opts.verifyRunner ?? execVersionRunner;
            // The managed copy outranks PATH, so only commit a candidate that
            // proves it can execute as omp.
            const installed = await readInstalledOmpVersion(tempPath, runner);
            if (installed === null) {
              throw new Error(`downloaded omp binary failed validation (${tempPath})`);
            }
          },
  });
  // The atomic rename replaced the binary at this path: a memoized version for
  // it now describes the old build (#1688).
  resetInstalledOmpVersionCache(opts.targetPath);
}

/** SHA256SUMS.txt from an omp release tag, or null on any failure. Same
 * parsing as the app updater; the release base differs (omp's repo). */
async function fetchOmpSha256Sums(
  tag: string,
  fetchImpl: DownloadFetchLike,
): Promise<Map<string, string> | null> {
  try {
    const res = await fetchImpl(`${OMP_RELEASE_BASE}/${tag}/SHA256SUMS.txt`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    return parseSha256Sums(Buffer.from(await res.arrayBuffer()).toString("utf8"));
  } catch {
    return null;
  }
}

/**
 * One-shot snapshot of the omp install/update situation. Non-fatal failures
 * (no network, `--version` failing) degrade individual fields instead of
 * throwing; only unexpected wiring errors land in `error`.
 */
export async function checkOmpUpdate(opts: {
  installPath?: string | null;
  fetchImpl?: FetchLike;
  runner?: VersionRunner;
} = {}): Promise<OmpUpdateInfo> {
  const installPath = opts.installPath !== undefined ? opts.installPath : resolveOmpBinary();
  const info: OmpUpdateInfo = {
    installPath,
    installedVersion: null,
    latestVersion: null,
    updateAvailable: false,
    belowMinimum: false,
    error: null,
  };
  try {
    if (installPath) info.installedVersion = await readInstalledOmpVersion(installPath, opts.runner);
    info.latestVersion = await fetchLatestOmpVersion(opts.fetchImpl);
    if (info.latestVersion !== null && info.installedVersion !== null) {
      info.updateAvailable = compareVersions(info.installedVersion, info.latestVersion) < 0;
    }
    info.belowMinimum =
      info.installedVersion !== null &&
      compareVersions(info.installedVersion, MIN_SUPPORTED_OMP) < 0;
  } catch (e) {
    info.error = {
      kind: "unreachable",
      message: e instanceof Error ? e.message : String(e),
    };
  }
  return info;
}
