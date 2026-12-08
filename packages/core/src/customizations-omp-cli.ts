// `omp plugin` and `omp skill` CLI wrapper for the Customizations Store (#1641).
// Node only: invokes `omp` via execFile (never shell) with strict argument validation.
import { execFile } from "node:child_process";
import * as os from "node:os";
import { isObject } from "./guards";
import type { OmpConfigRunner } from "./omp-settings";
import type {
  CustomizationsBrowseSkillshareRequest,
  CustomizationsDiscoverPluginsRequest,
  CustomizationsManageMarketplaceRequest,
  CustomizationsPluginActionRequest,
  CustomizationsPluginActionResult,
  CustomizationsSkillshareActionRequest,
  CustomizationsSkillshareActionResult,
  OmpInstalledPlugin,
  OmpMarketplaceSummary,
  OmpPluginCatalogEntry,
  SkillshareSearchItem,
  SkillshareSearchResult,
} from "./customizations-types";

export const OMP_PLUGIN_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,62}[A-Za-z0-9])?$/;
export const OMP_PLUGIN_ID = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,62}[A-Za-z0-9])?@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,62}[A-Za-z0-9])?$/;

const READ_TIMEOUT_MS = 15_000;
const MUTATION_TIMEOUT_MS = 90_000;
const MAX_BUFFER_BYTES = 4 * 1024 * 1024;
// eslint-disable-next-line no-control-regex -- stripping ANSI escape codes
const ANSI_RE = /\x1b\[[0-9;]*m/g;

export interface OmpCliContext {
  ompPath: string | null;
  projectCwd?: string | null;
  env?: NodeJS.ProcessEnv;
}

export function execOmpCliRunner(ompPath: string, timeoutMs: number): OmpConfigRunner {
  return (args, opts) =>
    new Promise((resolve, reject) => {
      execFile(
        ompPath,
        [...args],
        {
          cwd: opts.cwd,
          env: { ...opts.env, NO_COLOR: "1" },
          timeout: timeoutMs,
          maxBuffer: MAX_BUFFER_BYTES,
          windowsHide: true,
        },
        (err, stdout, stderr) => {
          if (err) {
            const detail = stderr.trim() || stdout.trim() || err.message;
            reject(new Error(detail));
            return;
          }
          resolve(stdout);
        },
      );
    });
}

function getRunner(ctx: OmpCliContext, timeoutMs: number, injected?: OmpConfigRunner): OmpConfigRunner {
  if (injected) return injected;
  if (!ctx.ompPath) {
    throw new Error("omp binary is not available");
  }
  return execOmpCliRunner(ctx.ompPath, timeoutMs);
}

function resolveCwd(ctx: OmpCliContext): string {
  return ctx.projectCwd && ctx.projectCwd.trim().length > 0 ? ctx.projectCwd : os.homedir();
}

function validateSafeArg(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(`${label} cannot be empty`);
  }
  if (trimmed.startsWith("-")) {
    throw new Error(`${label} cannot start with "-"`);
  }
  if (/[\0\r\n]/.test(trimmed)) {
    throw new Error(`${label} contains disallowed control characters`);
  }
  return trimmed;
}

export function validateOmpPluginId(pluginId: string): string {
  const trimmed = pluginId.trim();
  if (trimmed.length === 0 || trimmed.length > 128) {
    throw new Error(`Invalid plugin id: ${pluginId}`);
  }
  if (trimmed.includes("@")) {
    if (!OMP_PLUGIN_ID.test(trimmed)) {
      throw new Error(`Invalid plugin id: ${pluginId}`);
    }
    return trimmed;
  }
  if (!OMP_PLUGIN_NAME.test(trimmed)) {
    throw new Error(`Invalid plugin name: ${pluginId}`);
  }
  return trimmed;
}

function parseJsonOutput(raw: string): unknown {
  const cleaned = raw.replace(ANSI_RE, "").trim();
  if (cleaned.length === 0) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    // Some CLI builds print log lines before the JSON payload; try the last JSON block.
    const startObj = cleaned.indexOf("{");
    const startArr = cleaned.indexOf("[");
    const start =
      startObj === -1 ? startArr : startArr === -1 ? startObj : Math.min(startObj, startArr);
    if (start >= 0) {
      try {
        return JSON.parse(cleaned.slice(start));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Lists configured omp plugin marketplaces. */
export async function listMarketplaces(
  ctx: OmpCliContext,
  run?: OmpConfigRunner,
): Promise<OmpMarketplaceSummary[]> {
  const runner = getRunner(ctx, READ_TIMEOUT_MS, run);
  const stdout = await runner(["plugin", "marketplace", "list", "--json"], {
    cwd: resolveCwd(ctx),
    env: ctx.env ?? process.env,
  });
  const parsed = parseJsonOutput(stdout);
  const rows = Array.isArray(parsed)
    ? parsed
    : isObject(parsed) && Array.isArray(parsed.marketplaces)
      ? parsed.marketplaces
      : [];

  const out: OmpMarketplaceSummary[] = [];
  for (const row of rows) {
    if (!isObject(row)) continue;
    const name = str(row.name);
    if (!name) continue;
    out.push({
      name,
      source: str(row.source) ?? str(row.repo) ?? str(row.url) ?? "",
      pluginCount: numOrNull(row.pluginCount ?? row.plugin_count ?? row.count),
    });
  }
  return out;
}

/** Adds, removes, or updates an omp plugin marketplace. */
export async function manageMarketplace(
  ctx: OmpCliContext,
  req: CustomizationsManageMarketplaceRequest,
  run?: OmpConfigRunner,
): Promise<{ ok: boolean; output: string }> {
  const timeoutMs = req.action === "remove" ? READ_TIMEOUT_MS : MUTATION_TIMEOUT_MS;
  const runner = getRunner(ctx, timeoutMs, run);
  const args: string[] = ["plugin", "marketplace", req.action];

  if (req.action === "add" || req.action === "remove") {
    const target = validateSafeArg(req.target ?? "", "marketplace target");
    args.push(target);
  } else if (req.target && req.target.trim().length > 0) {
    args.push(validateSafeArg(req.target, "marketplace target"));
  }

  const output = await runner(args, {
    cwd: resolveCwd({ ...ctx, projectCwd: req.projectCwd ?? ctx.projectCwd }),
    env: ctx.env ?? process.env,
  });
  return { ok: true, output: output.replace(ANSI_RE, "").trim() };
}

/** Discovers available plugins from configured omp marketplaces. */
export async function discoverPlugins(
  ctx: OmpCliContext,
  req: CustomizationsDiscoverPluginsRequest = {},
  run?: OmpConfigRunner,
): Promise<OmpPluginCatalogEntry[]> {
  const runner = getRunner(ctx, READ_TIMEOUT_MS, run);
  const args = ["plugin", "discover", "--json"];
  if (req.marketplace && req.marketplace.trim().length > 0) {
    args.push("--marketplace", validateSafeArg(req.marketplace, "marketplace"));
  }
  if (req.query && req.query.trim().length > 0) {
    args.push(validateSafeArg(req.query, "search query"));
  }

  const stdout = await runner(args, {
    cwd: resolveCwd({ ...ctx, projectCwd: req.projectCwd ?? ctx.projectCwd }),
    env: ctx.env ?? process.env,
  });
  const parsed = parseJsonOutput(stdout);
  const rows = Array.isArray(parsed)
    ? parsed
    : isObject(parsed) && Array.isArray(parsed.plugins)
      ? parsed.plugins
      : [];

  const out: OmpPluginCatalogEntry[] = [];
  for (const row of rows) {
    if (!isObject(row)) continue;
    const name = str(row.name);
    const marketplace = str(row.marketplace) ?? "";
    const id = str(row.id) ?? (name && marketplace ? `${name}@${marketplace}` : name);
    if (!id || !name) continue;
    const bundledKind =
      row.bundledKind === "plugins" || row.bundledKind === "external_plugins"
        ? row.bundledKind
        : null;
    const tags = Array.isArray(row.tags)
      ? row.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : [];
    out.push({
      id,
      name,
      displayName: str(row.displayName ?? row.display_name) ?? name,
      marketplace,
      description: str(row.description) ?? "",
      category: str(row.category),
      author: str(row.author),
      version: str(row.version),
      homepage: str(row.homepage),
      bundledKind,
      hasLsp: row.hasLsp === true || row.has_lsp === true,
      tags,
    });
  }
  return out;
}

/** Lists installed omp plugins, with best-effort `upgrade --dry-run` update detection. */
export async function listInstalledPlugins(
  ctx: OmpCliContext,
  run?: OmpConfigRunner,
): Promise<OmpInstalledPlugin[]> {
  const runner = getRunner(ctx, READ_TIMEOUT_MS, run);
  const opts = { cwd: resolveCwd(ctx), env: ctx.env ?? process.env };

  const stdout = await runner(["plugin", "list", "--json"], opts);
  const parsed = parseJsonOutput(stdout);
  const rows = Array.isArray(parsed)
    ? parsed
    : isObject(parsed) && Array.isArray(parsed.plugins)
      ? parsed.plugins
      : [];

  const updatesById = new Map<string, string>();
  try {
    const dryStdout = await runner(["plugin", "upgrade", "--dry-run", "--json"], opts);
    const dryParsed = parseJsonOutput(dryStdout);
    const dryRows = Array.isArray(dryParsed)
      ? dryParsed
      : isObject(dryParsed) && Array.isArray(dryParsed.updates)
        ? dryParsed.updates
        : [];
    for (const u of dryRows) {
      if (!isObject(u)) continue;
      const id = str(u.id) ?? str(u.name);
      const next = str(u.available ?? u.nextVersion ?? u.latest ?? u.version);
      if (id && next) updatesById.set(id, next);
    }
  } catch {
    // Best-effort: ignore upgrade dry-run failures.
  }

  const out: OmpInstalledPlugin[] = [];
  for (const row of rows) {
    if (!isObject(row)) continue;
    const name = str(row.name);
    const marketplace = str(row.marketplace) ?? "";
    const id = str(row.id) ?? (name && marketplace ? `${name}@${marketplace}` : name);
    if (!id || !name) continue;
    const scope = row.scope === "project" ? "project" : "user";
    out.push({
      id,
      name,
      marketplace,
      scope,
      enabled: row.enabled !== false,
      version: str(row.version),
      updateAvailable: str(row.updateAvailable ?? row.update_available) ?? updatesById.get(id) ?? null,
    });
  }
  return out;
}

/** Runs an `omp plugin` lifecycle action (`install|uninstall|enable|disable|upgrade`). */
export async function runPluginAction(
  ctx: OmpCliContext,
  req: CustomizationsPluginActionRequest,
  run?: OmpConfigRunner,
): Promise<CustomizationsPluginActionResult> {
  const pluginId = validateOmpPluginId(req.pluginId);
  const dryRun = req.dryRun === true;
  const timeoutMs =
    dryRun || req.action === "enable" || req.action === "disable"
      ? READ_TIMEOUT_MS
      : MUTATION_TIMEOUT_MS;
  const runner = getRunner(ctx, timeoutMs, run);

  const args: string[] = ["plugin", req.action, pluginId];
  if (req.scope) {
    args.push("--scope", req.scope.kind);
  }
  if (dryRun) {
    args.push("--dry-run");
  }
  if (req.force === true) {
    args.push("--force");
  }

  const cwd =
    req.scope?.kind === "project"
      ? req.scope.projectCwd
      : resolveCwd({ ...ctx, projectCwd: req.projectCwd ?? ctx.projectCwd });

  const stdout = await runner(args, { cwd, env: ctx.env ?? process.env });
  const output = stdout.replace(ANSI_RE, "").trim();
  const needsRestart = !dryRun && (req.action === "install" || req.action === "uninstall" || req.action === "upgrade");
  return { ok: true, output, dryRun, needsRestart };
}

/** Searches skillshare via `omp skill search <query> --json`. */
export async function searchSkillshare(
  ctx: OmpCliContext,
  req: CustomizationsBrowseSkillshareRequest,
  run?: OmpConfigRunner,
): Promise<SkillshareSearchResult> {
  const query = validateSafeArg(req.query, "search query");
  const runner = getRunner(ctx, READ_TIMEOUT_MS, run);
  const stdout = await runner(["skill", "search", query, "--json"], {
    cwd: resolveCwd({ ...ctx, projectCwd: req.projectCwd ?? ctx.projectCwd }),
    env: ctx.env ?? process.env,
  });

  const parsed = parseJsonOutput(stdout);
  const rows = Array.isArray(parsed)
    ? parsed
    : isObject(parsed) && Array.isArray(parsed.skills)
      ? parsed.skills
      : isObject(parsed) && Array.isArray(parsed.items)
        ? parsed.items
        : [];

  const items: SkillshareSearchItem[] = [];
  for (const row of rows) {
    if (!isObject(row)) continue;
    const id = str(row.id) ?? str(row.name);
    if (!id) continue;
    items.push({
      id,
      name: str(row.name) ?? id,
      description: str(row.description) ?? "",
      downloads: numOrNull(row.downloads ?? row.installs),
      author: str(row.author),
      version: str(row.version),
      homepage: str(row.homepage ?? row.url),
    });
  }
  return { query, items, error: null };
}

/** Runs an `omp skill` action (`install|uninstall|update`). */
export async function runSkillshareAction(
  ctx: OmpCliContext,
  req: CustomizationsSkillshareActionRequest,
  run?: OmpConfigRunner,
): Promise<CustomizationsSkillshareActionResult> {
  const spec = validateSafeArg(req.spec, "skill spec");
  const timeoutMs = req.action === "uninstall" ? READ_TIMEOUT_MS : MUTATION_TIMEOUT_MS;
  const runner = getRunner(ctx, timeoutMs, run);

  const args: string[] = ["skill", req.action, spec];
  if (req.action === "install" && req.allowScripts === true) {
    args.push("--allow-scripts");
  }

  try {
    const stdout = await runner(args, {
      cwd: resolveCwd({ ...ctx, projectCwd: req.projectCwd ?? ctx.projectCwd }),
      env: ctx.env ?? process.env,
    });
    return { ok: true, output: stdout.replace(ANSI_RE, "").trim() };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const requiresAllowScripts = /--allow-scripts|allow-scripts|contains scripts/i.test(message);
    if (requiresAllowScripts) {
      return { ok: false, output: message, requiresAllowScripts: true };
    }
    throw err;
  }
}
