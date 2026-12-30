import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { readEnvPath } from "./env-path";
import { slugifyProjectName } from "./worktree-branch";

// Ported from @oh-my-pi/pi-utils src/dirs.ts (v18.17.0): profile validation.
const PROFILE_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const WINDOWS_RESERVED_BASENAME_RE = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\..*)?$/i;

/** Strict profile validation used by OMP's CLI before selecting a source. */
export function normalizeProfileName(profile: string | undefined): string | undefined {
  const normalized = profile?.trim();
  if (!normalized || normalized === "default") return undefined;
  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.endsWith(".") ||
    !PROFILE_NAME_RE.test(normalized) ||
    WINDOWS_RESERVED_BASENAME_RE.test(normalized)
  ) {
    throw new Error("Invalid OMP profile name.");
  }
  return normalized;
}

/**
 * Mirrors omp's readProfileFromEnvSafe: OMP_PROFILE wins over PI_PROFILE when
 * defined (an explicitly-empty OMP_PROFILE selects the default profile);
 * invalid names resolve to undefined. Never throws.
 */
export function resolveProfile(env: NodeJS.ProcessEnv = process.env): string | undefined {
  try {
    return normalizeProfileName(env.OMP_PROFILE !== undefined ? env.OMP_PROFILE : env.PI_PROFILE);
  } catch {
    return undefined;
  }
}

/**
 * Exact port of omp's sessions-root resolution (pi-utils src/dirs.ts:228-330).
 * Call lazily at every use — the XDG branch is existence-gated and can flip
 * while the app runs.
 */
export function getSessionsRoot(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): string {
  const pathApi = platform === "win32" ? path.win32 : path;
  const profile = resolveProfile(env);
  const configName = env.PI_CONFIG_DIR || ".omp"; // directory NAME under $HOME
  const configRoot = profile
    ? pathApi.join(home, configName, "profiles", profile)
    : pathApi.join(home, configName);
  const defaultAgent = pathApi.join(configRoot, "agent");
  // PI_CODING_AGENT_DIR applies only to the DEFAULT profile (ignored when a
  // named profile is active).
  const agentDir =
    !profile && env.PI_CODING_AGENT_DIR
      ? pathApi.resolve(env.PI_CODING_AGENT_DIR)
      : defaultAgent;
  const isDefault = agentDir === defaultAgent;
  if ((platform === "linux" || platform === "darwin") && isDefault) {
    const xdg = env.XDG_DATA_HOME;
    if (xdg) {
      // XDG flattens the agent/ prefix, and only applies if the dir ALREADY EXISTS.
      const candidate = profile
        ? pathApi.join(xdg, "omp", "profiles", profile)
        : pathApi.join(xdg, "omp");
      try {
        if (fs.existsSync(candidate)) return pathApi.join(candidate, "sessions");
      } catch {
        // fall through to the default
      }
    }
  }
  return pathApi.join(agentDir, "sessions");
}

export function getArchiveRoot(sessionsRoot: string): string {
  return path.join(path.dirname(sessionsRoot), "archive", "sessions");
}

/**
 * Exact port of omp's data-root resolution for root-level data files
 * (e.g. marketplaces.json, plugins/). Mirrors getSessionsRoot's XDG existence
 * gate, without appending `agent/`.
 */
export function getOmpDataRoot(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): string {
  const pathApi = platform === "win32" ? path.win32 : path;
  const profile = resolveProfile(env);
  const configName = env.PI_CONFIG_DIR || ".omp";
  const configRoot = profile
    ? pathApi.join(home, configName, "profiles", profile)
    : pathApi.join(home, configName);
  const defaultAgent = pathApi.join(configRoot, "agent");
  const agentDir =
    !profile && env.PI_CODING_AGENT_DIR
      ? pathApi.resolve(env.PI_CODING_AGENT_DIR)
      : defaultAgent;
  const isDefault = agentDir === defaultAgent;
  if ((platform === "linux" || platform === "darwin") && isDefault) {
    const xdg = env.XDG_DATA_HOME;
    if (xdg) {
      const candidate = profile
        ? pathApi.join(xdg, "omp", "profiles", profile)
        : pathApi.join(xdg, "omp");
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch {
        // fall through to configRoot
      }
    }
  }
  return configRoot;
}

/**
 * Resolves omp's `marketplaces.json` path under the data root, falling back to
 * the config root when omp hasn't migrated an existing config-root registry yet.
 */
export function getMarketplacesRegistryPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): string {
  const pathApi = platform === "win32" ? path.win32 : path;
  const dataRoot = getOmpDataRoot(env, platform, home);
  const primary = pathApi.join(dataRoot, "marketplaces.json");
  const profile = resolveProfile(env);
  const configName = env.PI_CONFIG_DIR || ".omp";
  const configRoot = profile
    ? pathApi.join(home, configName, "profiles", profile)
    : pathApi.join(home, configName);
  if (dataRoot !== configRoot) {
    try {
      if (!fs.existsSync(primary)) {
        const fallback = pathApi.join(configRoot, "marketplaces.json");
        if (fs.existsSync(fallback)) return fallback;
      }
    } catch {
      // ignore fs errors and return primary
    }
  }
  return primary;
}

// ADR-0003: per-lineage session dirs, direct children of the sessions root.
// The char class excludes both separators deliberately: this predicate gates a
// recursive delete (archive.ts:deleteSessionFiles), and a `.+` here would let a
// corrupt registry value like `omp-ui--x/../..--<uuid>` escape the root.
const LINEAGE_DIR_RE = /^omp-ui--[^/\\]+-[0-9a-f-]{36}$/;

/**
 * Stable per-project directory slug: the basename run through the shared
 * project-name slug rule. Shared by lineage dir names, worktree paths, and
 * the worktree branch prefix — one slug convention for all three.
 */
export function projectSlug(projectCwd: string): string {
  return slugifyProjectName(path.basename(projectCwd));
}

export function mintLineageDirName(projectCwd: string): string {
  return `omp-ui--${projectSlug(projectCwd)}--${randomUUID()}`;
}

export function isLineageDirName(name: string): boolean {
  return LINEAGE_DIR_RE.test(name);
}

export function ompBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "omp.exe" : "omp";
}

export function cloudflaredBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "cloudflared.exe" : "cloudflared";
}

/** The app-managed cloudflared binary path inside omp-ui's bin/ directory. */
export function managedCloudflaredPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): string {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  return pathApi.join(managedOmpDir(env, platform, home), cloudflaredBinaryName(platform));
}

export interface ResolvedCloudflaredBinary {
  path: string;
  source: "env" | "system" | "managed";
}

/**
 * Resolves the cloudflared binary in precedence order:
 * 1. `OMP_UI_CLOUDFLARED_PATH` env override ("env")
 * 2. System PATH + standard system bin dirs ("system")
 * 3. App-managed copy in `managedCloudflaredPath()` ("managed")
 */
export function resolveCloudflaredBinary(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
  exists: (candidate: string) => boolean = fs.existsSync,
): ResolvedCloudflaredBinary | null {
  // An explicit platform must be deterministic on every host.
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const binName = cloudflaredBinaryName(platform);
  const envOverride = env.OMP_UI_CLOUDFLARED_PATH?.trim();
  if (envOverride) {
    try {
      if (exists(envOverride)) return { path: envOverride, source: "env" };
    } catch {
      // keep looking
    }
  }

  const systemCandidates: string[] = [];
  const delimiter = platform === "win32" ? ";" : path.posix.delimiter;
  for (const dir of (readEnvPath(env, platform) ?? "").split(delimiter)) {
    if (dir) systemCandidates.push(pathApi.join(dir, binName));
  }
  if (platform !== "win32") {
    systemCandidates.push(path.posix.join("/usr/local/bin", binName));
    systemCandidates.push(path.posix.join("/opt/homebrew/bin", binName));
    systemCandidates.push(path.posix.join(home, ".local", "bin", binName));
  }
  for (const candidate of systemCandidates) {
    try {
      if (exists(candidate)) return { path: candidate, source: "system" };
    } catch {
      // keep looking
    }
  }

  const managed = managedCloudflaredPath(env, platform, home);
  try {
    if (exists(managed)) return { path: managed, source: "managed" };
  } catch {
    // ignore
  }
  return null;
}

/**
 * The directory omp-ui installs and updates its own private copy of the omp
 * binary into (overridable via `OMP_UI_INSTALL_DIR`). App-scoped under the
 * user's data home, so it never collides with a bun-global or Homebrew omp.
 */
export function managedOmpDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): string {
  if (env.OMP_UI_INSTALL_DIR) return env.OMP_UI_INSTALL_DIR;
  if (platform === "win32") {
    return path.win32.join(env.LOCALAPPDATA ?? path.win32.join(home, "AppData", "Local"), "omp-ui", "bin");
  }
  return path.posix.join(home, ".local", "share", "omp-ui", "bin");
}

/** The managed binary path itself. */
export function managedOmpPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): string {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  return pathApi.join(managedOmpDir(env, platform, home), ompBinaryName(platform));
}

/**
 * Electron launched from a .desktop/AppImage may lack ~/.bun/bin on PATH, so
 * resolution checks an explicit override, then the app-managed copy, then PATH,
 * then known install spots. First existing hit wins; null → caller surfaces a
 * user-facing error.
 *
 * The app-managed copy ranks above PATH on purpose: once omp-ui installs or
 * updates it, resolveOmpBinary returns it regardless of where a previous omp
 * lived (bun global, Homebrew, …), so an update actually takes effect instead
 * of silently losing to a stale copy earlier on PATH.
 */
export function resolveOmpBinary(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
  exists: (candidate: string) => boolean = fs.existsSync,
): string | null {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const candidates: string[] = [];
  if (env.OMP_UI_OMP_PATH) candidates.push(env.OMP_UI_OMP_PATH);
  candidates.push(managedOmpPath(env, platform, home));
  const delimiter = platform === "win32" ? ";" : path.posix.delimiter;
  for (const dir of (readEnvPath(env, platform) ?? "").split(delimiter)) {
    if (dir) candidates.push(pathApi.join(dir, ompBinaryName(platform)));
  }
  candidates.push(pathApi.join(home, ".bun", "bin", ompBinaryName(platform)));
  if (platform !== "win32") {
    candidates.push(path.posix.join("/usr/local/bin", ompBinaryName(platform)));
    candidates.push(path.posix.join(home, ".local", "bin", ompBinaryName(platform)));
  }
  for (const candidate of candidates) {
    try {
      if (exists(candidate)) return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

/**
 * Canonical checkout path key shared by SessionManager checkout reservations
 * and RoutineScheduler per-Project concurrency lanes (#1450). Normalizes
 * separators, strips trailing slashes (preserving root "/"), and folds case on
 * win32 so trailing-slash or drive-letter-case variants map to the same Project.
 */
export function canonicalCheckoutKey(
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): string {
  // The explicit parameter must be deterministic on any host: `path` is
  // path.win32 on a Windows runner, so a "linux" call resolved with drive
  // injection (D:/…) in the nightly's core lane. `path.posix` is the same
  // module object as `path` on POSIX hosts.
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const resolved =
    pathApi.resolve(cwd).replace(/[\\/]+/g, "/").replace(/\/+$/, "") || "/";
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}
